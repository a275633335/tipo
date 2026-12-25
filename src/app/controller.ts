import { DocumentSession } from '../document/session';
import {
  SaveCoordinator,
  errMessage,
  type DraftPayload,
  type SaveIO,
  type SaveStatus,
  type WriteRequest,
} from '../document/saveCoordinator';
import { assessRoundtrip, type CompatibilityReport } from '../document/compatibility';
import { addRecentFile, loadRecentFiles, removeRecentFile, saveRecentFiles } from '../document/recentFiles';
import { classifyDiskChange } from '../document/diskChange';
import { resolveLocalImagePath, sanitizeHref, toLocalImageUrl } from '../document/urlSafety';
import { MarkdownEditor } from '../editor/editor';
import {
  clearEditorSearch,
  getEditorSearchSnapshot,
  jumpEditorSearch,
  replaceActiveEditorMatch,
  replaceAllEditorMatches,
  setEditorSearch,
} from '../editor/searchPlugin';
import { setMathEditHandler } from '../editor/math';
import { extractHeadingsFromMarkdown, extractHeadingsFromProseMirror, pickActiveHeading, type HeadingItem } from '../outline/model';
import { OutlinePanel } from '../outline/outlinePanel';
import { FindBar } from '../components/findBar';
import { MenuBar } from '../components/menuBar';
import { showChoiceDialog, showPromptDialog } from '../components/modal';
import { ThemeController, type StorageLike } from './theme';
import { baseName, dirName, normalizeIpcError, type AppBridge } from './bridge';
import { buildLayout, createBanner, setThemeButtonIcon, type BannerHandle, type LayoutRefs } from './layout';
import type { RecoveryDraft, ReadFileResult } from '../types/document';
import type { SourceEditor } from '../source/sourceEditor';

const NARROW_BREAKPOINT = 900;
const OUTLINE_PREF_KEY = 'md-editor.outlineVisible';
const OUTLINE_WIDTH_KEY = 'md-editor.outlineWidth';
const DEFAULT_OUTLINE_WIDTH = 240;
const MIN_OUTLINE_WIDTH = 160;
const MAX_OUTLINE_WIDTH = 480;
const LARGE_SYNC_GATE_CHARS = 200_000;

type SourceEditorCtor = typeof import('../source/sourceEditor').SourceEditor;

export interface AppControllerOptions {
  bridge: AppBridge;
  storage?: StorageLike;
}

export class AppController {
  readonly layout: LayoutRefs;
  readonly theme: ThemeController;
  private readonly bridge: AppBridge;
  private readonly storage?: StorageLike;
  private outlinePanel: OutlinePanel;
  private findBar: FindBar;
  private readonly menuBar: MenuBar;
  private sidebarPanel: 'outline' | 'recent' = 'outline';
  private session: DocumentSession = DocumentSession.createUntitled('');
  private saveCoordinator!: SaveCoordinator;
  private visualEditor: MarkdownEditor | null = null;
  private sourceEditor: SourceEditor | null = null;
  private sourceCtorPromise: Promise<SourceEditorCtor> | null = null;
  private editorGeneration = 0;

  private outlineVisible = true;
  private outlineUserPref = true;
  private lastNarrow = false;
  private outlineTimer: ReturnType<typeof setTimeout> | null = null;
  private statusCountTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollRaf: number | null = null;
  private outlineLockId: string | null = null;
  private outlineLockTimer: ReturnType<typeof setTimeout> | null = null;
  private currentHeadings: HeadingItem[] = [];
  private lastWindowTitle = '';
  private lastSaveStatus: SaveStatus = { state: 'saved' };
  private compatibilityBypass = false;

  private errorBanner: BannerHandle | null = null;
  private conflictBanner: BannerHandle | null = null;
  private compatBanner: BannerHandle | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private toastEl: HTMLDivElement | null = null;

  private externalCheckTimer: ReturnType<typeof setInterval> | null = null;
  private checkingExternal = false;
  private closing = false;
  private opening = false;
  private unlisteners: Array<() => void> = [];
  private modeSwitchHintShown = false;
  private deferredAuditTimer: ReturnType<typeof setTimeout> | null = null;
  private searchCase = false;
  private searchQuery = '';

  constructor(
    private readonly container: HTMLElement,
    options: AppControllerOptions,
  ) {
    this.bridge = options.bridge;
    this.storage = options.storage;
    this.layout = buildLayout(container);
    this.theme = new ThemeController(document.documentElement, this.storage);
    this.outlinePanel = new OutlinePanel(this.layout.outlineList, {
      onNavigate: (item) => this.navigateOutline(item),
    });
    this.findBar = new FindBar(this.layout.findbarHost, {
      onQueryChange: (q, cs) => this.onSearchQuery(q, cs),
      onStep: (dir) => this.onSearchStep(dir),
      onReplaceCurrent: (rep) => this.onReplaceCurrent(rep),
      onReplaceAll: (rep) => this.onReplaceAll(rep),
      onClose: () => {
        this.clearSearchHighlights();
        this.focusActiveEditor();
      },
    });
    this.menuBar = new MenuBar(this.layout.menuBarHost, (action) => {
      void this.handleMenuAction(action);
    });
    this.layout.menuBarHost.hidden = this.bridge.isDesktop;
    this.layout.topbar.hidden = this.bridge.isDesktop;
    this.applyOutlineWidth(this.loadOutlineWidth());
    this.rebindSaveCoordinator();
  }

  async start(): Promise<void> {
    this.lastNarrow = window.innerWidth < NARROW_BREAKPOINT;
    this.outlineUserPref = this.loadOutlinePref();
    this.outlineVisible = this.outlineUserPref && !this.lastNarrow;

    await this.mountVisual('', false);
    this.rebindSaveCoordinator();
    setMathEditHandler(({ initialValue, block }) =>
      showPromptDialog({
        title: block ? '编辑块级公式' : '编辑行内公式',
        message: '修改 LaTeX 源码；渲染失败时会保留原文并显示错误。',
        initialValue,
        multiline: true,
        placeholder: 'E = mc^2',
        confirmLabel: '应用',
      }),
    );

    this.theme.onChange(() => {
      setThemeButtonIcon(this.layout.themeToggleBtn, this.theme.getEffectiveTheme());
      window.dispatchEvent(new Event('md-theme-change'));
    });
    setThemeButtonIcon(this.layout.themeToggleBtn, this.theme.getEffectiveTheme());

    this.wireDomEvents();
    await this.wireBridgeEvents();
    this.refreshChrome();
    this.updateStatusCounts();
    this.refreshOutlineNow();

    // 首屏编辑区就绪后再异步检查命令行/文件关联打开与恢复草稿，不阻塞初始可编辑时间
    void this.handleStartupFilesAndDrafts();
    this.externalCheckTimer = setInterval(() => void this.checkExternalChange(), 2500);
  }

  getSession(): DocumentSession {
    return this.session;
  }

  getVisualEditor(): MarkdownEditor | null {
    return this.visualEditor;
  }

  getSourceEditor(): SourceEditor | null {
    return this.sourceEditor;
  }

  isOutlineVisible(): boolean {
    return this.outlineVisible;
  }

  isFindBarOpen(): boolean {
    return this.findBar.isOpen();
  }

  private loadOutlinePref(): boolean {
    try {
      const raw = (this.storage ?? localStorage).getItem(OUTLINE_PREF_KEY);
      if (raw === '0') return false;
    } catch {
      // ignore
    }
    return true;
  }

  private clampOutlineWidth(width: number): number {
    const maxAllowed = Math.max(MIN_OUTLINE_WIDTH, Math.min(MAX_OUTLINE_WIDTH, window.innerWidth - 320));
    return Math.max(MIN_OUTLINE_WIDTH, Math.min(maxAllowed, Math.round(width)));
  }

  private loadOutlineWidth(): number {
    try {
      const raw = (this.storage ?? localStorage).getItem(OUTLINE_WIDTH_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed)) return this.clampOutlineWidth(parsed);
    } catch {
      // ignore
    }
    return DEFAULT_OUTLINE_WIDTH;
  }

  private applyOutlineWidth(width: number): void {
    this.layout.shell.style.setProperty('--outline-width', `${width}px`);
  }

  private saveOutlineWidth(width: number): void {
    try {
      (this.storage ?? localStorage).setItem(OUTLINE_WIDTH_KEY, String(width));
    } catch {
      // ignore
    }
  }

  private currentOutlineWidth(): number {
    return this.layout.sidebar.getBoundingClientRect().width || DEFAULT_OUTLINE_WIDTH;
  }

  private wireOutlineResizer(): void {
    const resizer = this.layout.sidebarResizer;
    let drag: { pointerId: number; startX: number; startWidth: number } | null = null;

    const finishDrag = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      drag = null;
      resizer.classList.remove('is-dragging');
      this.layout.shell.classList.remove('is-resizing-outline');
      this.saveOutlineWidth(this.clampOutlineWidth(this.currentOutlineWidth()));
      this.applyOutlineWidth(this.clampOutlineWidth(this.currentOutlineWidth()));
      try { resizer.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };

    resizer.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      drag = { pointerId: e.pointerId, startX: e.clientX, startWidth: this.currentOutlineWidth() };
      resizer.classList.add('is-dragging');
      this.layout.shell.classList.add('is-resizing-outline');
      try { resizer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    resizer.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const next = this.clampOutlineWidth(drag.startWidth + (e.clientX - drag.startX));
      this.applyOutlineWidth(next);
    });
    resizer.addEventListener('pointerup', finishDrag);
    resizer.addEventListener('pointercancel', finishDrag);
    resizer.addEventListener('dblclick', () => {
      this.applyOutlineWidth(DEFAULT_OUTLINE_WIDTH);
      this.saveOutlineWidth(DEFAULT_OUTLINE_WIDTH);
    });
    resizer.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home') return;
      e.preventDefault();
      const delta = e.key === 'Home' ? DEFAULT_OUTLINE_WIDTH - this.currentOutlineWidth() : (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 32 : 12);
      const next = this.clampOutlineWidth(this.currentOutlineWidth() + delta);
      this.applyOutlineWidth(next);
      this.saveOutlineWidth(next);
    });
  }

  private scheduleStatusCounts(): void {
    if (this.statusCountTimer) clearTimeout(this.statusCountTimer);
    this.statusCountTimer = setTimeout(() => {
      this.statusCountTimer = null;
      this.updateStatusCounts();
    }, 120);
  }

  private updateStatusCounts(): void {
    let text = '';
    if (this.session.mode === 'source' && this.sourceEditor) {
      text = this.sourceEditor.getText().replace(/\r\n/g, '\n');
    } else if (this.visualEditor) {
      const doc = this.visualEditor.getEditorView().state.doc;
      text = doc.textBetween(0, doc.content.size, '\n');
    }
    const chars = text.replace(/\s/g, '').length;
    const lines = text.length === 0 ? 1 : text.split('\n').length;
    this.layout.statusCount.textContent = `${chars} 字 · ${lines} 行`;
  }

  private wireSidebarTabs(): void {
    const { sidebarFilesTab, sidebarOutlineTab } = this.layout;
    sidebarFilesTab.addEventListener('mousedown', (e) => e.preventDefault());
    sidebarOutlineTab.addEventListener('mousedown', (e) => e.preventDefault());
    sidebarFilesTab.addEventListener('click', () => this.setSidebarPanel('recent'));
    sidebarOutlineTab.addEventListener('click', () => this.setSidebarPanel('outline'));
  }

  private setSidebarPanel(panel: 'outline' | 'recent'): void {
    this.sidebarPanel = panel;
    const isRecent = panel === 'recent';
    this.layout.sidebarFilesTab.classList.toggle('is-active', isRecent);
    this.layout.sidebarFilesTab.setAttribute('aria-selected', String(isRecent));
    this.layout.sidebarOutlineTab.classList.toggle('is-active', !isRecent);
    this.layout.sidebarOutlineTab.setAttribute('aria-selected', String(!isRecent));
    this.layout.outlineList.hidden = isRecent;
    this.layout.recentList.hidden = !isRecent;
    if (isRecent) this.renderRecentList();
  }

  private renderRecentList(): void {
    const root = this.layout.recentList;
    root.replaceChildren();
    const items = loadRecentFiles(this.storage);
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'recent-empty';
      empty.textContent = '暂无最近打开的文件';
      root.appendChild(empty);
      return;
    }

    for (const entry of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `recent-item${entry.path === this.session.path ? ' is-current' : ''}`;
      btn.title = entry.path;
      btn.dataset.path = entry.path;
      if (entry.path === this.session.path) btn.setAttribute('aria-current', 'true');

      const name = document.createElement('span');
      name.className = 'recent-name';
      name.textContent = baseName(entry.path);
      const dir = document.createElement('span');
      dir.className = 'recent-dir';
      dir.textContent = dirName(entry.path) || entry.path;
      btn.append(name, dir);

      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        void this.openRecentFile(entry.path);
      });
      root.appendChild(btn);
    }
  }

  private recordRecentFile(path: string): void {
    if (!path) return;
    const next = addRecentFile(loadRecentFiles(this.storage), path, Date.now());
    saveRecentFiles(next, this.storage);
    if (this.sidebarPanel === 'recent') this.renderRecentList();
  }

  private removeRecentEntry(path: string): void {
    const next = removeRecentFile(loadRecentFiles(this.storage), path);
    saveRecentFiles(next, this.storage);
    if (this.sidebarPanel === 'recent') this.renderRecentList();
  }

  private async openRecentFile(path: string): Promise<void> {
    let missing = false;
    try {
      const fp = await this.bridge.checkFingerprint(path);
      missing = fp === null;
    } catch (rawErr) {
      missing = normalizeIpcError(rawErr).kind === 'notFound';
    }
    if (missing) {
      this.removeRecentEntry(path);
      this.toast('文件已移动或不存在，已移除该记录');
      return;
    }
    await this.openFilePath(path);
  }

  private async showAboutDialog(): Promise<void> {
    await showChoiceDialog({
      title: '关于 TIPO',
      message:
        'TIPO v0.1.0\n\n一款轻量、安全、专注写作的 Markdown 编辑器。\n追求接近 Typora 的所见即所得体验，同时严格保护原始文本与磁盘数据。\n\n支持可视化与源码双模式、大纲导航与最近打开记录、查找替换、数学公式、Mermaid 图表与代码高亮。\n\n技术栈：Tauri 2 · Milkdown · CodeMirror 6',
      buttons: [{ label: '确定', value: 'ok', primary: true }],
      escapeValue: 'ok',
    });
  }

  private saveOutlinePref(): void {
    try {
      (this.storage ?? localStorage).setItem(OUTLINE_PREF_KEY, this.outlineUserPref ? '1' : '0');
    } catch {
      // ignore
    }
  }

  private rebindSaveCoordinator(): void {
    this.saveCoordinator?.dispose();
    const io: SaveIO = {
      writeFile: (req: WriteRequest) => this.bridge.writeFile(req),
      saveDraft: (draft: DraftPayload) => this.bridge.saveDraft(draft),
      deleteDraft: (id: string) => this.bridge.deleteDraft(id),
    };
    this.saveCoordinator = new SaveCoordinator(this.session, {
      io,
      autosaveDelayMs: 800,
      onStatusChange: (status) => {
        this.lastSaveStatus = status;
        if (status.state === 'saved') this.errorBanner?.remove();
        this.refreshChrome();
      },
      onWriteError: (err) => {
        this.showErrorBanner(`保存失败：${errMessage(err)}。你的修改仍保留在内存和恢复草稿中。`);
        this.refreshChrome();
      },
      onConflict: () => {
        this.showConflictBanner();
        this.refreshChrome();
      },
    });
  }

  private wireDomEvents(): void {
    const l = this.layout;
    l.outlineToggleBtn.addEventListener('mousedown', (e) => e.preventDefault());
    l.outlineToggleBtn.addEventListener('click', () => this.toggleOutline());
    l.modeToggleBtn.addEventListener('click', () => void this.toggleMode());
    l.themeToggleBtn.addEventListener('click', () => this.theme.toggle());
    this.wireOutlineResizer();
    this.wireSidebarTabs();

    l.editorScroll.addEventListener('scroll', () => this.scheduleScrollSpy(), { passive: true });
    const releaseOutlineLock = () => {
      if (this.outlineLockId === null) return;
      this.clearOutlineLock();
      this.scheduleScrollSpy();
    };
    l.editorScroll.addEventListener('wheel', releaseOutlineLock, { passive: true });
    l.editorScroll.addEventListener('touchstart', releaseOutlineLock, { passive: true });
    this.unlisteners.push(() => {
      l.editorScroll.removeEventListener('wheel', releaseOutlineLock);
      l.editorScroll.removeEventListener('touchstart', releaseOutlineLock);
    });
    window.addEventListener('resize', this.onWindowResize);
    this.unlisteners.push(() => window.removeEventListener('resize', this.onWindowResize));

    window.addEventListener('focus', this.onWindowFocusForExternal);
    document.addEventListener('visibilitychange', this.onVisibilityForExternal);
    this.unlisteners.push(() => {
      window.removeEventListener('focus', this.onWindowFocusForExternal);
      document.removeEventListener('visibilitychange', this.onVisibilityForExternal);
    });

    // 非桌面环境（浏览器测试台架）无系统菜单 accelerator，在此补齐快捷键；
    // 桌面环境所有应用级快捷键由原生菜单单一通道触发，避免双触发。
    if (!this.bridge.isDesktop) {
      window.addEventListener('keydown', this.onBrowserKeydown);
      this.unlisteners.push(() => window.removeEventListener('keydown', this.onBrowserKeydown));
    }

    // 拦截编辑器内表单/按钮默认冒泡导致的网页行为，允许键盘快捷键经菜单正常分发
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
  }

  private async wireBridgeEvents(): Promise<void> {
    const unMenu = await this.bridge.onMenuAction((action) => void this.handleMenuAction(action));
    const unOpen = await this.bridge.onOpenFilesPending(() => void this.handlePendingOpenFiles());
    const unClose = await this.bridge.onCloseRequested(() => void this.handleCloseRequest());
    const unDrop = await this.bridge.onDragDropPaths((paths) => void this.handleDroppedPaths(paths));
    this.unlisteners.push(unMenu, unOpen, unClose, unDrop);
  }

  private onWindowResize = (): void => {
    const narrow = window.innerWidth < NARROW_BREAKPOINT;
    if (narrow !== this.lastNarrow) {
      this.outlineVisible = this.outlineUserPref && !narrow;
      this.lastNarrow = narrow;
      this.refreshChrome();
    }
    this.scheduleScrollSpy();
  };

  private onWindowFocusForExternal = (): void => {
    void this.checkExternalChange();
  };

  private onVisibilityForExternal = (): void => {
    if (document.visibilityState === 'visible') void this.checkExternalChange();
  };

  private onBrowserKeydown = (event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (!mod) {
      if (event.key === 'Escape' && this.findBar.isOpen() && !document.querySelector('.md-modal-backdrop')) {
        event.preventDefault();
        this.findBar.close();
      }
      return;
    }
    if (key === 'n' && !event.shiftKey) {
      event.preventDefault();
      void this.newDocument();
    } else if (key === 'o' && !event.shiftKey) {
      event.preventDefault();
      void this.openInteractive();
    } else if (key === 's' && event.shiftKey) {
      event.preventDefault();
      void this.saveAsInteractive();
    } else if (key === 's') {
      event.preventDefault();
      void this.saveInteractive();
    } else if (key === 'f' && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      this.findBar.open({ replace: false });
    } else if ((key === 'f' && event.altKey) || (key === 'h' && event.ctrlKey && !event.metaKey)) {
      event.preventDefault();
      this.findBar.openReplaceFocus();
    } else if (event.key === '/') {
      event.preventDefault();
      void this.toggleMode();
    } else if (key === 'o' && event.shiftKey) {
      event.preventDefault();
      this.toggleOutline();
    }
  };

  private async handleStartupFilesAndDrafts(): Promise<void> {
    try {
      const pending = await this.bridge.drainPendingOpen();
      if (pending.length > 0) {
        await this.openFilePath(pending[0], true);
      }
      await this.checkRecoveryDrafts();
      // 若启动期间收到多次事件可能仍有积压
      await this.handlePendingOpenFiles();
    } catch (err) {
      console.warn('[startup] 启动文件检查失败', err);
    }
  }

  private async handlePendingOpenFiles(): Promise<void> {
    try {
      const paths = await this.bridge.drainPendingOpen();
      for (const p of paths) {
        const ok = await this.openFilePath(p);
        if (!ok) break; // 用户取消或当前文件需先处理，剩余文件留待下次请求
      }
    } catch (err) {
      console.warn('[open] 打开外部请求文件失败', err);
    }
  }

  private async checkRecoveryDrafts(): Promise<void> {
    const drafts = await this.bridge.listDrafts();
    if (!drafts.length) return;
    const newest = drafts[0]!;
    const snippet = newest.text.replace(/\s+/g, ' ').trim().slice(0, 120);
    const where = newest.path ? `原文件：${baseName(newest.path)}` : '未命名文档';
    const choice = await showChoiceDialog<'restore' | 'discard' | 'later'>({
      title: '发现可恢复的未保存草稿',
      message: `检测到 ${drafts.length} 份恢复草稿（${where}）。\n\n最新草稿预览：\n${snippet || '（空内容）'}`,
      buttons: [
        { label: '恢复最新草稿', value: 'restore', primary: true },
        { label: '丢弃这些草稿', value: 'discard', danger: true },
        { label: '暂不处理', value: 'later' },
      ],
      escapeValue: 'later',
    });

    if (choice === 'discard') {
      for (const d of drafts) {
        await this.bridge.deleteDraft(d.id).catch(() => {});
      }
      this.toast('已丢弃恢复草稿');
    } else if (choice === 'restore') {
      await this.restoreDraft(newest);
    }
  }

  private async restoreDraft(draft: RecoveryDraft): Promise<void> {
    try {
      let session: DocumentSession;
      if (draft.path) {
        try {
          const disk = await this.bridge.readFile(draft.path);
          session = DocumentSession.fromReadResult(disk);
          session.bom = draft.bom;
          session.eol = (draft.eol as DocumentSession['eol']) || session.eol;
          session.preferredEol = draft.preferredEol;
          session.setText(draft.text);
        } catch {
          session = DocumentSession.createUntitled(draft.text);
          session.bom = draft.bom;
          session.preferredEol = draft.preferredEol;
          session.path = draft.path;
        }
      } else {
        session = DocumentSession.createUntitled(draft.text);
        session.bom = draft.bom;
        session.preferredEol = draft.preferredEol;
        session.setText(draft.text);
      }
        session.draftId = draft.id;
      await this.applySessionDocument(session, false, 'visual');
      this.saveCoordinator.notifyContentChanged();
      this.toast('已恢复草稿内容');
    } catch (err) {
      this.showErrorBanner(`恢复草稿失败：${String(err)}`);
    }
  }

  private async applySessionDocument(
    nextSession: DocumentSession,
    focusEditor: boolean,
    preferredMode: 'visual' | 'source',
  ): Promise<void> {
    this.editorGeneration++;
    this.destroySource();
    if (this.visualEditor) {
      await this.visualEditor.destroy();
      this.visualEditor = null;
    }

    this.session = nextSession;
    this.compatibilityBypass = false;
    this.conflictBanner?.remove();
    this.conflictBanner = null;
    this.compatBanner?.remove();
    this.compatBanner = null;
    this.errorBanner?.remove();
    this.rebindSaveCoordinator();
    this.outlinePanel.reset();
    void this.bridge.setImageRoot(nextSession.path ? dirName(nextSession.path) : null).catch(() => {});

    await this.mountVisual(nextSession.currentText, false);
    const initialText = nextSession.currentText;
    if (this.deferredAuditTimer) {
      clearTimeout(this.deferredAuditTimer);
      this.deferredAuditTimer = null;
    }
    const openGen = this.editorGeneration;
    const useDeferredAudit = initialText.length > LARGE_SYNC_GATE_CHARS;
    const report: CompatibilityReport | null = useDeferredAudit
      ? null
      : assessRoundtrip(initialText, this.visualEditor!.serializeCanonical());

    if (report && !report.safe && preferredMode === 'visual') {
      // 常规大小文档：无法保证无损则直接进入源码保护原文
      await this.enterSourceModeWithText(initialText, false);
      this.session.setMode('source');
      this.compatBanner = createBanner(
        this.layout.bannerStack,
        'info',
        `已保护原文并以源码模式打开：可视化往返可能改变内容（${report.reasons.slice(0, 2).join('；')}）。`,
        [
          {
            label: '仍尝试可视化编辑',
            primary: true,
            onClick: () => {
              this.compatibilityBypass = true;
              this.compatBanner?.remove();
              const cur = this.sourceEditor?.getText() ?? initialText;
              this.session.setText(cur);
              void this.enterVisualModeWithText(cur, true);
            },
          },
        ],
        true,
      );
    } else if (preferredMode === 'source') {
      await this.enterSourceModeWithText(initialText, false);
      this.session.setMode('source');
    } else {
      this.session.setMode('visual');
      this.showVisualSurface();
      if (useDeferredAudit) {
        this.scheduleDeferredSafetyAudit(initialText, openGen);
      }
    }

    this.refreshChrome();
    this.refreshOutlineNow();
    if (focusEditor) this.focusActiveEditor();
  }

  private scheduleDeferredSafetyAudit(textAtOpen: string, generation: number): void {
    this.deferredAuditTimer = setTimeout(() => {
      this.deferredAuditTimer = null;
      void this.runDeferredSafetyAudit(textAtOpen, generation);
    }, 30);
  }

  private async runDeferredSafetyAudit(textAtOpen: string, generation: number): Promise<void> {
    if (generation !== this.editorGeneration || !this.visualEditor) return;
    const t0 = performance.now();
    let report: CompatibilityReport;
    try {
      report = assessRoundtrip(textAtOpen, this.visualEditor.serializeCanonical());
    } catch (err) {
      report = { safe: false, reasons: [`审计异常：${String(err)}`], unsupportedTypes: [] };
    }
    const auditMs = performance.now() - t0;
    (window as unknown as Record<string, unknown>).__mdLastSafetyAuditMs = auditMs;

    if (report.safe || this.compatibilityBypass || generation !== this.editorGeneration) return;

    if (!this.session.isDirty && this.session.currentText === textAtOpen && this.session.mode === 'visual') {
      // 用户尚未编辑：直接自动切到源码保护原文（仍然 clean、不触发写盘）
      await this.enterSourceModeWithText(textAtOpen, false);
      this.session.setMode('source');
      this.compatBanner = createBanner(
        this.layout.bannerStack,
        'info',
        `已保护原文：后台无损审计发现可视化往返可能改变内容（${report.reasons.slice(0, 2).join('；')}），已自动切换源码模式。`,
        [
          {
            label: '仍尝试可视化编辑',
            primary: true,
            onClick: () => {
              this.compatibilityBypass = true;
              this.compatBanner?.remove();
              const cur = this.sourceEditor?.getText() ?? textAtOpen;
              this.session.setText(cur);
              void this.enterVisualModeWithText(cur, true);
            },
          },
        ],
        true,
      );
      return;
    }

    // 用户在审计完成前已开始输入：绝不回退覆盖其输入，仅给出显式选择
    this.compatBanner?.remove();
    this.compatBanner = createBanner(
      this.layout.bannerStack,
      'warn',
      `后台往返审计提示：当前内容在可视化序列化时可能改变部分结构（${report.reasons.slice(0, 2).join('；')}）。你的输入已保留，请选择编辑方式。`,
      [
        {
          label: '切换源码保护',
          primary: true,
          onClick: () => {
            const cur = this.visualEditor?.getMarkdown() ?? this.session.currentText;
            this.session.setText(cur);
            this.compatBanner?.remove();
            void this.enterSourceModeWithText(cur, true);
          },
        },
        {
          label: '继续可视化编辑',
          onClick: () => {
            this.compatibilityBypass = true;
            this.compatBanner?.remove();
          },
        },
      ],
      true,
    );
  }

  private updateModeToggleBtn(isSource: boolean): void {
    const btn = this.layout.modeToggleBtn;
    btn.title = isSource ? '返回可视化编辑 (Cmd/Ctrl+/)' : '切换到源码模式 (Cmd/Ctrl+/)';
    btn.setAttribute('aria-label', isSource ? '返回可视化编辑' : '切换到源码模式');
    btn.setAttribute('aria-pressed', String(isSource));
  }

  private showVisualSurface(): void {
    const l = this.layout;
    l.shell.classList.remove('mode-source');
    l.shell.classList.add('mode-visual');
    l.visualHost.hidden = false;
    l.sourceHost.hidden = true;
    this.updateModeToggleBtn(false);
  }

  private showSourceSurface(): void {
    const l = this.layout;
    l.shell.classList.remove('mode-visual');
    l.shell.classList.add('mode-source');
    l.visualHost.hidden = true;
    l.sourceHost.hidden = false;
    this.updateModeToggleBtn(true);
  }

  private async mountVisual(markdown: string, focusAfter: boolean): Promise<void> {
    if (this.visualEditor) {
      await this.visualEditor.destroy();
      this.visualEditor = null;
    }
    this.layout.visualHost.replaceChildren();
    const gen = ++this.editorGeneration;
    let active = false;
    const editor = await MarkdownEditor.create({
      root: this.layout.visualHost,
      defaultMarkdown: markdown,
      preserveSource: true,
      listenerDebounceMs: 60,
      onMarkdownUpdated: (md) => {
        if (!active || gen !== this.editorGeneration || this.session.mode !== 'visual') return;
        this.session.setText(md);
        this.saveCoordinator.notifyContentChanged();
        this.refreshChrome();
      },
      onDocUpdated: () => {
        if (!active || gen !== this.editorGeneration) return;
        this.scheduleOutlineRefresh();
      },
      openExternalUrl: (url) => void this.openExternalSafe(url),
      resolveImageUrl: (src) => {
        const abs = resolveLocalImagePath(this.session.path, src);
        if (!abs) return null;
        return toLocalImageUrl(abs, /Windows/i.test(navigator.userAgent));
      },
      onNotify: (msg) => this.toast(msg),
      isDark: () => this.theme.getEffectiveTheme() === 'dark',
      onPasteImage: (data, ext) => this.handleImagePaste(data, ext),
      onImagePasteError: (err) => {
        this.showErrorBanner(`图片粘贴保存失败：${err instanceof Error ? err.message : String(err)}`);
      },
    });
    active = true;
    this.visualEditor = editor;
    if (focusAfter) editor.focus();
  }

  private async loadSourceCtor(): Promise<SourceEditorCtor> {
    if (!this.sourceCtorPromise) {
      this.sourceCtorPromise = import('../source/sourceEditor').then((m) => m.SourceEditor);
    }
    return this.sourceCtorPromise;
  }

  private destroySource(): void {
    if (this.sourceEditor) {
      this.sourceEditor.destroy();
      this.sourceEditor = null;
    }
    this.layout.sourceHost.replaceChildren();
  }

  private async enterSourceModeWithText(markdown: string, focusAfter: boolean): Promise<void> {
    const prevScroll = this.sourceEditor?.getScrollTop() ?? 0;
    const Ctor = await this.loadSourceCtor();
    // 重新创建干净实例：保证源码模式撤销栈只包含本模式会话内的修改（模式间历史不互通）
    this.destroySource();
    this.layout.sourceHost.hidden = false;
    this.sourceEditor = new Ctor({
      parent: this.layout.sourceHost,
      initialText: markdown,
      onChange: (text) => {
        if (this.session.mode !== 'source') return;
        this.session.setText(text);
        this.saveCoordinator.notifyContentChanged();
        this.scheduleOutlineRefresh();
        this.refreshChrome();
      },
    });
    this.sourceEditor.setScrollTop(prevScroll);
    this.showSourceSurface();
    this.session.setMode('source');
    if (focusAfter) this.sourceEditor.focus();
    this.refreshChrome();
  }

  private async enterVisualModeWithText(markdown: string, focusAfter: boolean): Promise<void> {
    const prevScroll = this.layout.editorScroll.scrollTop;
    await this.mountVisual(markdown, false);
    this.session.setMode('visual');
    this.showVisualSurface();
    requestAnimationFrame(() => {
      this.layout.editorScroll.scrollTop = prevScroll;
    });
    if (focusAfter) this.visualEditor?.focus();
    this.refreshChrome();
    this.refreshOutlineNow();
  }

  async toggleMode(): Promise<boolean> {
    if (this.deferredAuditTimer) { clearTimeout(this.deferredAuditTimer); this.deferredAuditTimer = null; }
    if (this.session.mode === 'visual') {
      if (!this.visualEditor) return false;
      if (this.visualEditor.isComposing()) {
        this.toast('输入法组合尚未结束，请完成输入后再切换模式');
        return false;
      }
      const md = this.visualEditor.getMarkdown();
      this.session.setText(md);
      this.syncSourceScrollBeforeSwitch();
      await this.enterSourceModeWithText(md, true);
      this.refreshOutlineNow();
      if (!this.modeSwitchHintShown) {
        this.modeSwitchHintShown = true;
        this.toast('已切换源码模式；两种模式的撤销历史相互独立');
      }
      return true;
    }

    if (!this.sourceEditor) return false;
    const md = this.sourceEditor.getText();
    // 源码 → 可视化前先做往返无损门禁，避免把不安全文本塞进可视化后被覆盖
    const prevText = md;
    await this.enterVisualModeWithText(md, false);
    const canonical = this.visualEditor?.serializeCanonical() ?? md;
    const report = assessRoundtrip(prevText, canonical);
    if (!report.safe && !this.compatibilityBypass) {
      // 回退到原文源码，绝不写入可能改变语义的序列化结果
      await this.enterSourceModeWithText(prevText, true);
      this.compatBanner?.remove();
      this.compatBanner = createBanner(
        this.layout.bannerStack,
        'warn',
        `已保留源码模式以保护内容：可视化往返可能改变以下结构（${report.reasons.slice(0, 2).join('；')}）。`,
        [
          {
            label: '仍尝试可视化编辑',
            onClick: () => {
              this.compatibilityBypass = true;
              this.compatBanner?.remove();
              void this.enterVisualModeWithText(this.sourceEditor?.getText() ?? prevText, true);
            },
          },
        ],
        true,
      );
      return false;
    }

    this.session.setText(md);
    if (this.session.isDirty) this.saveCoordinator.notifyContentChanged();
    this.refreshOutlineNow();
    if (!this.modeSwitchHintShown) {
      this.modeSwitchHintShown = true;
      this.toast('已切换可视化模式；两种模式的撤销历史相互独立');
    }
    return true;
  }

  private syncSourceScrollBeforeSwitch(): void {
    // 当前实现由 enterVisualModeWithText 保留滚动偏移，源码滚动位置缓存于 SourceEditor 实例生命周期内
  }

  focusActiveEditor(): void {
    if (this.session.mode === 'source') this.sourceEditor?.focus();
    else this.visualEditor?.focus();
  }

  private syncActiveToSession(): void {
    if (this.session.mode === 'source' && this.sourceEditor) {
      this.session.setText(this.sourceEditor.getText());
    } else if (this.session.mode === 'visual' && this.visualEditor) {
      this.session.setText(this.visualEditor.getMarkdown());
    }
  }

  async newDocument(): Promise<boolean> {
    if (!(await this.ensureUnsavedHandled())) return false;
    const next = DocumentSession.createUntitled('');
    await this.applySessionDocument(next, true, 'visual');
    return true;
  }

  async openInteractive(): Promise<boolean> {
    if (!(await this.ensureUnsavedHandled())) return false;
    const path = await this.bridge.pickOpenPath();
    if (!path) return false;
    return this.openFilePath(path, true);
  }

  async openFilePath(path: string, alreadyConfirmedUnsaved = false): Promise<boolean> {
    if (this.opening) return false;
    if (!alreadyConfirmedUnsaved && !(await this.ensureUnsavedHandled())) return false;
    if (this.session.path === path) {
      this.recordRecentFile(path);
      this.focusActiveEditor();
      return true;
    }

    this.opening = true;
    try {
      const result = await this.bridge.readFile(path);
      const next = DocumentSession.fromReadResult(result);
      await this.applySessionDocument(next, true, 'visual');
      if (this.session.path) this.recordRecentFile(this.session.path);
      return true;
    } catch (rawErr) {
      const err = normalizeIpcError(rawErr);
      if (err.kind === 'notFound') this.removeRecentEntry(path);
      const detail =
        err.kind === 'notFound'
          ? '文件不存在或已被移动。'
          : err.kind === 'unsupportedEncoding'
            ? err.message
            : err.kind === 'permissionDenied'
              ? `没有读取权限：${err.message}`
              : `读取失败：${errMessage(err)}`;
      await showChoiceDialog({
        title: `无法打开 ${baseName(path)}`,
        message: `${detail}\n\n原文件未被修改，当前文档保持不变。`,
        buttons: [{ label: '知道了', value: 'ok', primary: true }],
        escapeValue: 'ok',
      });
      return false;
    } finally {
      this.opening = false;
    }
  }

  async saveInteractive(): Promise<boolean> {
    if (this.session.conflicted) {
      this.showConflictBanner();
      this.toast('请先处理磁盘外部修改冲突');
      return false;
    }
    this.syncActiveToSession();
    if (!this.session.path) return this.saveAsInteractive();
    if (!this.session.isDirty) {
      await this.saveCoordinator.saveNow();
      return true;
    }
    return this.saveCoordinator.saveNow();
  }

  async saveAsInteractive(): Promise<boolean> {
    this.syncActiveToSession();
    const defaultName = this.session.path ? baseName(this.session.path) : '未命名.md';
    const picked = await this.bridge.pickSavePath(defaultName);
    if (!picked) return false;
    let target = picked.trim();
    const leaf = baseName(target);
    if (!leaf.includes('.')) target = `${target}.md`;

    const ok = await this.saveCoordinator.saveAs(target);
    if (ok) {
      this.conflictBanner?.remove();
      this.errorBanner?.remove();
      this.conflictBanner = null;
      await this.bridge.setImageRoot(dirName(target)).catch(() => {});
      this.recordRecentFile(this.session.path ?? target);
      this.toast(`已保存到 ${baseName(target)}`);
      this.refreshOutlineNow();
      this.refreshChrome();
    }
    return ok;
  }

  private async ensureUnsavedHandled(): Promise<boolean> {
    this.syncActiveToSession();
    const needsProtect = this.session.isDirty || (this.session.path === null && this.session.currentText.length > 0);
    if (!needsProtect) return true;

    const name = this.session.path ? baseName(this.session.path) : '未命名文档';
    const choice = await showChoiceDialog<'save' | 'discard' | 'cancel'>({
      title: '有未保存的更改',
      message: `文档「${name}」有尚未保存到磁盘的修改。`,
      buttons: [
        { label: '保存', value: 'save', primary: true },
        { label: '不保存', value: 'discard' },
        { label: '取消', value: 'cancel' },
      ],
      escapeValue: 'cancel',
    });

    if (choice === 'cancel') return false;
    if (choice === 'discard') {
      await this.bridge.deleteDraft(this.session.draftId).catch(() => {});
      return true;
    }
    return this.session.path ? this.saveInteractive() : this.saveAsInteractive();
  }

  async handleCloseRequest(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    try {
      const ok = await this.ensureUnsavedHandled();
      if (!ok) return;
      if (this.session.path !== null) {
        const flushed = await this.saveCoordinator.saveNow();
        if (!flushed && this.session.isDirty) return;
      }
      this.saveCoordinator.dispose();
      await this.bridge.confirmCloseWindow();
    } finally {
      this.closing = false;
    }
  }

  async handleMenuAction(action: string): Promise<void> {
    switch (action) {
      case 'new':
        await this.newDocument();
        break;
      case 'open':
        await this.openInteractive();
        break;
      case 'save':
        await this.saveInteractive();
        break;
      case 'saveAs':
        await this.saveAsInteractive();
        break;
      case 'find':
        this.findBar.open({ replace: false });
        break;
      case 'replace':
        this.findBar.openReplaceFocus();
        break;
      case 'undo':
        if (this.session.mode === 'source') this.sourceEditor?.undo();
        else this.visualEditor?.undo();
        break;
      case 'redo':
        if (this.session.mode === 'source') this.sourceEditor?.redo();
        else this.visualEditor?.redo();
        break;
      case 'bold':
        if (this.session.mode === 'visual') this.visualEditor?.toggleBold();
        break;
      case 'italic':
        if (this.session.mode === 'visual') this.visualEditor?.toggleItalic();
        break;
      case 'strike':
        if (this.session.mode === 'visual') this.visualEditor?.toggleStrikethrough();
        break;
      case 'toggleSource':
        await this.toggleMode();
        break;
      case 'toggleOutline':
        this.toggleOutline();
        break;
      case 'toggleTheme':
        this.theme.toggle();
        break;
      case 'requestClose':
        await this.handleCloseRequest();
        break;
      case 'about':
        await this.showAboutDialog();
        break;
    }
  }

  private async handleDroppedPaths(paths: string[]): Promise<void> {
    const mdPaths = paths.filter((p) => /\.(md|markdown)$/i.test(p));
    if (mdPaths.length === 0) {
      if (paths.length > 0) this.toast('仅支持拖入 Markdown 文件（.md / .markdown）');
      return;
    }
    // 单窗口单文档：一次拖入多个文件时打开第一个并提示
    if (mdPaths.length > 1) this.toast('单窗口模式：已打开第一个文件');
    await this.openFilePath(mdPaths[0]!);
  }

  toggleOutline(): void {
    this.outlineVisible = !this.outlineVisible;
    this.outlineUserPref = this.outlineVisible;
    this.saveOutlinePref();
    this.refreshChrome();
  }

  private navigateOutline(item: HeadingItem): void {
    // 点击大纲不抢编辑器焦点、不改选区
    if (this.session.mode === 'source' && this.sourceEditor) {
      this.sourceEditor.scrollToOffset(item.target);
      this.lockOutlineActive(item.id);
      this.scheduleScrollSpy();
      return;
    }
    if (this.visualEditor) {
      this.visualEditor.scrollToPos(item.target, 'auto');
      this.lockOutlineActive(item.id);
      this.scheduleScrollSpy();
    }
  }

  private lockOutlineActive(id: string): void {
    if (this.outlineLockTimer) clearTimeout(this.outlineLockTimer);
    this.outlineLockId = id;
    this.outlinePanel.setActiveId(id);
    // 底部内容不足一屏时无法把倒数标题滚到顶线，锁定期内保持点击项高亮；
    // 锁到期后不清动当前高亮，后续用户滚动会自然触发 scroll-spy 更新。
    this.outlineLockTimer = setTimeout(() => {
      this.outlineLockTimer = null;
      this.outlineLockId = null;
    }, 1000);
  }

  private clearOutlineLock(): void {
    if (this.outlineLockTimer) {
      clearTimeout(this.outlineLockTimer);
      this.outlineLockTimer = null;
    }
    this.outlineLockId = null;
  }

  private scheduleOutlineRefresh(): void {
    if (this.outlineTimer) clearTimeout(this.outlineTimer);
    if (this.deferredAuditTimer) clearTimeout(this.deferredAuditTimer);
    this.outlineTimer = setTimeout(() => {
      this.outlineTimer = null;
      this.refreshOutlineNow();
    }, 80);
  }

  refreshOutlineNow(): void {
    if (this.session.mode === 'source' && this.sourceEditor) {
      this.currentHeadings = extractHeadingsFromMarkdown(this.sourceEditor.getText());
    } else if (this.visualEditor) {
      this.currentHeadings = extractHeadingsFromProseMirror(this.visualEditor.getEditorView().state.doc);
    } else {
      this.currentHeadings = [];
    }
    this.outlinePanel.setItems(this.currentHeadings);
    this.scheduleScrollSpy();
  }

  private scheduleScrollSpy(): void {
    if (this.scrollRaf !== null) return;
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = null;
      this.updateScrollSpy();
    });
  }

  private updateScrollSpy(): void {
    if (this.outlineLockId !== null) {
      this.outlinePanel.setActiveId(this.outlineLockId);
      return;
    }
    if (this.currentHeadings.length === 0) return;
    if (this.session.mode === 'source' && this.sourceEditor) {
      const view = this.sourceEditor.view;
      const topRect = view.scrollDOM.getBoundingClientRect();
      const pos = view.posAtCoords({ x: topRect.left + 24, y: topRect.top + 12 });
      if (pos == null) return;
      let active = this.currentHeadings[0]!;
      for (const h of this.currentHeadings) {
        if (h.target <= pos) active = h;
        else break;
      }
      this.outlinePanel.setActiveId(active.id);
      return;
    }
    if (!this.visualEditor) return;
    const scroller = this.layout.editorScroll;
    const tops = this.currentHeadings.map((h) => ({
      id: h.id,
      top: this.visualEditor!.positionToDomOffset(h.target, scroller),
    }));
    const id = pickActiveHeading(tops, scroller.scrollTop, scroller.clientHeight, 80, scroller.scrollHeight - scroller.clientHeight);
    this.outlinePanel.setActiveId(id);
  }

  private showErrorBanner(message: string): void {
    this.errorBanner?.remove();
    this.errorBanner = createBanner(this.layout.bannerStack, 'error', message, [], true);
  }

  private showConflictBanner(): void {
    if (this.conflictBanner) return;
    this.conflictBanner = createBanner(
      this.layout.bannerStack,
      'warn',
      '磁盘文件已被外部程序修改，自动保存已暂停。你的修改仍保留在内存中，请选择处理方式：',
      [
        {
          label: '重新加载',
          onClick: () => void this.resolveConflictReload(),
        },
        {
          label: '另存为…',
          onClick: () => void this.saveAsInteractive(),
        },
        {
          label: '确认覆盖',
          danger: true,
          onClick: () => void this.resolveConflictOverwrite(),
        },
      ],
      false,
    );
  }

  private async resolveConflictReload(): Promise<void> {
    if (!this.session.path) return;
    // 先把当前本地修改写入恢复草稿，再重新加载磁盘版本，双重防丢
    await this.bridge
      .saveDraft({
        id: this.session.draftId,
        path: this.session.path,
        text: this.session.currentText,
        bom: this.session.bom,
        eol: this.session.eol,
        preferredEol: this.session.preferredEol,
        fingerprint: this.session.fingerprint,
      })
      .catch(() => {});
    try {
      const fresh = await this.bridge.readFile(this.session.path);
      const next = DocumentSession.fromReadResult(fresh);
      await this.applySessionDocument(next, false, this.session.mode);
      this.toast('已重新加载磁盘最新内容（覆盖前的本地修改已保留一份恢复副本）');
    } catch (err) {
      this.showErrorBanner(`重新加载失败：${errMessage(normalizeIpcError(err))}`);
    }
  }

  private async resolveConflictOverwrite(): Promise<void> {
    this.syncActiveToSession();
    const ok = await this.saveCoordinator.saveNow(true);
    if (ok) {
      this.conflictBanner?.remove();
      this.conflictBanner = null;
      this.toast('已确认覆盖并保存');
    }
  }

  async checkExternalChange(force = false): Promise<void> {
    if (!this.session.path || this.checkingExternal || this.opening) return;
    if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.checkingExternal = true;
    const watchedPath = this.session.path;
    try {
      const fp = await this.bridge.checkFingerprint(watchedPath);
      if (!fp || this.session.path !== watchedPath) return;
      const kind = classifyDiskChange(this.session.fingerprint?.sha256, fp.sha256, this.session.isDirty);
      if (kind === 'none') return;
      if (kind === 'conflict') {
        if (!this.session.conflicted) {
          this.session.markConflict(true);
          this.saveCoordinator.notifyContentChanged();
          this.showConflictBanner();
          this.refreshChrome();
        }
        return;
      }
      // external-only：本地干净，自动同步外部内容并保留滚动位置
      const fresh = await this.bridge.readFile(watchedPath);
      if (this.session.path !== watchedPath || this.session.isDirty) return;
      const prevScroll = this.session.mode === 'source' ? this.sourceEditor?.getScrollTop() ?? 0 : this.layout.editorScroll.scrollTop;
      this.session.replaceFromDisk(fresh);
      if (this.session.mode === 'source') {
        await this.enterSourceModeWithText(fresh.text, false);
        this.sourceEditor?.setScrollTop(prevScroll);
      } else {
        await this.mountVisual(fresh.text, false);
        requestAnimationFrame(() => {
          this.layout.editorScroll.scrollTop = prevScroll;
        });
      }
      this.refreshOutlineNow();
      this.refreshChrome();
      this.toast('已同步磁盘上的最新修改');
    } catch {
      // 轮询期间文件可能正被原子替换，下一次检查或保存前指纹校验再处理
    } finally {
      this.checkingExternal = false;
    }
  }

  private async handleImagePaste(data: Uint8Array, ext: string): Promise<string | null> {
    if (!this.session.path) {
      this.toast('粘贴图片前请先为文档选择保存位置');
      const saved = await this.saveAsInteractive();
      if (!saved || !this.session.path) return null;
    }
    try {
      const rel = await this.bridge.saveImage(this.session.path, data, ext);
      // 插入后确保下次图片解析基于最新文档目录
      return rel;
    } catch (err) {
      this.showErrorBanner(`图片保存失败：${errMessage(normalizeIpcError(err))}`);
      return null;
    }
  }

  private async openExternalSafe(url: string): Promise<void> {
    const safe = sanitizeHref(url);
    if (!safe || !/^(https?|mailto):/i.test(safe)) {
      this.toast('已拦截不安全的外部链接');
      return;
    }
    try {
      await this.bridge.openExternal(safe);
    } catch (err) {
      this.toast(`无法打开链接：${String(err)}`);
    }
  }

  // -------------------------------------------------------------------------
  // 查找与替换适配
  // -------------------------------------------------------------------------

  private onSearchQuery(query: string, caseSensitive: boolean): void {
    this.searchQuery = query;
    this.searchCase = caseSensitive;
    if (this.session.mode === 'source' && this.sourceEditor) {
      const s = this.sourceEditor.setSearch(query, caseSensitive);
      this.findBar.setStatus(s.activeIndex, s.total);
      return;
    }
    if (!this.visualEditor) return;
    const s = setEditorSearch(this.visualEditor.getEditorView(), query, caseSensitive);
    this.findBar.setStatus(s.activeIndex, s.total);
  }

  private onSearchStep(direction: 1 | -1): void {
    if (this.session.mode === 'source' && this.sourceEditor) {
      const s = this.sourceEditor.stepSearch(direction);
      this.findBar.setStatus(s.activeIndex, s.total);
      return;
    }
    if (!this.visualEditor) return;
    const s = jumpEditorSearch(this.visualEditor.getEditorView(), direction);
    this.findBar.setStatus(s.activeIndex, s.total);
  }

  private onReplaceCurrent(replacement: string): void {
    if (this.session.mode === 'source' && this.sourceEditor) {
      const s = this.sourceEditor.replaceCurrentSearch(replacement);
      this.session.setText(this.sourceEditor.getText());
      this.saveCoordinator.notifyContentChanged();
      this.findBar.setStatus(s.activeIndex, s.total);
      this.refreshChrome();
      return;
    }
    if (!this.visualEditor) return;
    const view = this.visualEditor.getEditorView();
    const s = replaceActiveEditorMatch(view, replacement);
    this.session.setText(this.visualEditor.getMarkdown());
    this.saveCoordinator.notifyContentChanged();
    this.findBar.setStatus(s.activeIndex, s.total);
    this.refreshChrome();
  }

  private onReplaceAll(replacement: string): void {
    if (!this.searchQuery) return;
    if (this.session.mode === 'source' && this.sourceEditor) {
      const n = this.sourceEditor.replaceAllSearch(replacement);
      this.session.setText(this.sourceEditor.getText());
      this.saveCoordinator.notifyContentChanged();
      const status = this.sourceEditor.getSearchSnapshot();
      this.findBar.setStatus(status.activeIndex, status.total);
      if (n > 0) this.toast(`已替换 ${n} 处（撤销一次即可全部恢复）`);
      this.refreshChrome();
      return;
    }
    if (!this.visualEditor) return;
    const view = this.visualEditor.getEditorView();
    const n = replaceAllEditorMatches(view, this.searchQuery, this.searchCase, replacement);
    this.session.setText(this.visualEditor.getMarkdown());
    this.saveCoordinator.notifyContentChanged();
    const s = getEditorSearchSnapshot(view.state);
    this.findBar.setStatus(s.activeIndex, s.total);
    if (n > 0) this.toast(`已替换 ${n} 处（撤销一次即可全部恢复）`);
    this.refreshChrome();
  }

  private clearSearchHighlights(): void {
    if (this.session.mode === 'source' && this.sourceEditor) {
      this.sourceEditor.clearSearch();
      return;
    }
    if (this.visualEditor) {
      clearEditorSearch(this.visualEditor.getEditorView());
    }
  }

  toast(message: string): void {
    if (!this.toastEl) {
      this.toastEl = document.createElement('div');
      this.toastEl.className = 'md-toast';
      this.toastEl.setAttribute('role', 'status');
      document.body.appendChild(this.toastEl);
    }
    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      if (this.toastEl) this.toastEl.hidden = true;
    }, 2600);
  }

  refreshChrome(): void {
    const l = this.layout;
    const s = this.session;
    const name = s.path ? baseName(s.path) : '未命名';
    l.titleText.textContent = s.readonly ? `${name}（只读）` : name;
    l.titleText.title = s.path ?? name;
    l.dirtyDot.hidden = !s.isDirty;
    l.outlineToggleBtn.setAttribute('aria-pressed', String(this.outlineVisible));
    l.sidebar.hidden = !this.outlineVisible;

    const winTitle = `${s.isDirty ? '● ' : ''}${name} - TIPO`;
    if (winTitle !== this.lastWindowTitle) {
      this.lastWindowTitle = winTitle;
      void this.bridge.setWindowTitle(winTitle).catch(() => {});
    }

    l.statusEncoding.textContent = s.bom ? 'UTF-8 BOM' : 'UTF-8';
    l.statusEol.textContent =
      s.eol === 'mixed'
        ? `混合换行→统一为${s.effectiveEol === 'crlf' ? 'CRLF' : 'LF'}`
        : s.eol === 'crlf'
          ? 'CRLF'
          : 'LF';
    l.statusMode.textContent = s.mode === 'source' ? '源码模式' : s.readonly ? '只读' : '';

    let text = '已保存';
    let saveState = 'saved';
    if (s.conflicted || this.lastSaveStatus.state === 'conflict') {
      text = '外部修改冲突';
      saveState = 'conflict';
    } else if (this.lastSaveStatus.state === 'error') {
      text = '保存失败（已保留副本）';
      saveState = 'error';
    } else if (this.lastSaveStatus.state === 'saving') {
      text = '保存中…';
      saveState = 'saving';
    } else if (s.isDirty || this.lastSaveStatus.state === 'dirty') {
      text = '未保存更改';
      saveState = 'dirty';
    }
    l.statusSave.textContent = text;
    l.statusSave.dataset.state = saveState;
    this.updateModeToggleBtn(s.mode === 'source');
    this.scheduleStatusCounts();
  }

  async destroy(): Promise<void> {
    if (this.externalCheckTimer) clearInterval(this.externalCheckTimer);
    if (this.outlineTimer) clearTimeout(this.outlineTimer);
    if (this.statusCountTimer) clearTimeout(this.statusCountTimer);
    if (this.outlineLockTimer) clearTimeout(this.outlineLockTimer);
    if (this.deferredAuditTimer) clearTimeout(this.deferredAuditTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.menuBar.destroy();
    this.saveCoordinator.dispose();
    for (const u of this.unlisteners.splice(0)) u();
    this.theme.destroy();
    setMathEditHandler(null);
    this.destroySource();
    if (this.visualEditor) {
      await this.visualEditor.destroy();
      this.visualEditor = null;
    }
    this.toastEl?.remove();
    this.container.replaceChildren();
  }
}
