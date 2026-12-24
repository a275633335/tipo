export interface LayoutRefs {
  shell: HTMLDivElement;
  topbar: HTMLElement;
  titleText: HTMLSpanElement;
  dirtyDot: HTMLSpanElement;
  outlineToggleBtn: HTMLButtonElement;
  modeToggleBtn: HTMLButtonElement;
  themeToggleBtn: HTMLButtonElement;
  bannerStack: HTMLDivElement;
  findbarHost: HTMLDivElement;
  workspace: HTMLDivElement;
  sidebar: HTMLElement;
  outlineList: HTMLDivElement;
  editorScroll: HTMLElement;
  visualHost: HTMLDivElement;
  sourceHost: HTMLDivElement;
  statusFormat: HTMLSpanElement;
  statusEncoding: HTMLSpanElement;
  statusEol: HTMLSpanElement;
  statusMode: HTMLSpanElement;
  statusSave: HTMLSpanElement;
}

function iconSvg(pathMarkup: string): string {
  return `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pathMarkup}</svg>`;
}

const OUTLINE_ICON = iconSvg('<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M7.5 4v12"/><path d="M10.5 8h4M10.5 11.5h4"/>');
const SUN_ICON = iconSvg('<circle cx="10" cy="10" r="3.2"/><path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M15.3 4.7L14 6M6 14l-1.3 1.3"/>');
const MOON_ICON = iconSvg('<path d="M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8Z"/>');

export function buildLayout(container: HTMLElement): LayoutRefs {
  container.innerHTML = `
    <div class="app-shell mode-visual" data-theme-surface>
      <header class="topbar">
        <div class="topbar-left">
          <button type="button" class="topbar-icon-btn outline-toggle" title="显示/隐藏大纲 (Cmd/Ctrl+Shift+O)" aria-label="显示或隐藏大纲" aria-pressed="true">${OUTLINE_ICON}</button>
        </div>
        <div class="topbar-title-wrap">
          <span class="doc-title">未命名</span><span class="doc-dirty-dot" title="有未保存更改" aria-label="未保存" hidden></span>
        </div>
        <div class="topbar-right">
          <button type="button" class="topbar-text-btn mode-toggle" title="切换源码模式 (Cmd/Ctrl+/)">源码</button>
          <button type="button" class="topbar-icon-btn theme-toggle" title="切换明暗主题" aria-label="切换明暗主题">${SUN_ICON}</button>
        </div>
      </header>
      <div class="banner-stack" aria-live="polite"></div>
      <div class="findbar-host"></div>
      <div class="workspace">
        <aside class="outline-sidebar" aria-label="文档大纲">
          <div class="outline-header">大纲</div>
          <div class="outline-list"></div>
        </aside>
        <main class="editor-scroll" tabindex="-1" aria-label="正文滚动区域">
          <div class="editor-inner">
            <div class="visual-editor-host"></div>
            <div class="source-editor-host" hidden></div>
          </div>
        </main>
      </div>
      <footer class="statusbar">
        <div class="status-left">
          <span class="status-format">Markdown</span><span class="status-sep">·</span><span class="status-encoding">UTF-8</span><span class="status-eol"></span><span class="status-mode"></span>
        </div>
        <div class="status-right"><span class="status-save-state">已保存</span></div>
      </footer>
    </div>
  `;

  const q = <T extends HTMLElement>(selector: string): T => {
    const el = container.querySelector<T>(selector);
    if (!el) throw new Error(`布局元素缺失：${selector}`);
    return el;
  };

  return {
    shell: q('.app-shell'),
    topbar: q('.topbar'),
    titleText: q('.doc-title'),
    dirtyDot: q('.doc-dirty-dot'),
    outlineToggleBtn: q('.outline-toggle'),
    modeToggleBtn: q('.mode-toggle'),
    themeToggleBtn: q('.theme-toggle'),
    bannerStack: q('.banner-stack'),
    findbarHost: q('.findbar-host'),
    workspace: q('.workspace'),
    sidebar: q('.outline-sidebar'),
    outlineList: q('.outline-list'),
    editorScroll: q('.editor-scroll'),
    visualHost: q('.visual-editor-host'),
    sourceHost: q('.source-editor-host'),
    statusFormat: q('.status-format'),
    statusEncoding: q('.status-encoding'),
    statusEol: q('.status-eol'),
    statusMode: q('.status-mode'),
    statusSave: q('.status-save-state'),
  };
}

export function setThemeButtonIcon(btn: HTMLButtonElement, effectiveTheme: 'light' | 'dark'): void {
  btn.innerHTML = effectiveTheme === 'dark' ? SUN_ICON : MOON_ICON;
  btn.title = effectiveTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题';
}

export interface BannerHandle {
  el: HTMLDivElement;
  remove: () => void;
}

export function createBanner(
  stack: HTMLElement,
  kind: 'info' | 'warn' | 'error',
  message: string,
  actions: Array<{ label: string; primary?: boolean; danger?: boolean; onClick: () => void }>,
  dismissible = true,
): BannerHandle {
  const el = document.createElement('div');
  el.className = `md-banner md-banner-${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');

  const text = document.createElement('div');
  text.className = 'md-banner-text';
  text.textContent = message;
  el.appendChild(text);

  const actionsWrap = document.createElement('div');
  actionsWrap.className = 'md-banner-actions';
  const handle: BannerHandle = {
    el,
    remove: () => el.remove(),
  };
  for (const action of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `md-banner-btn${action.primary ? ' is-primary' : ''}${action.danger ? ' is-danger' : ''}`;
    btn.textContent = action.label;
    btn.addEventListener('click', () => action.onClick());
    actionsWrap.appendChild(btn);
  }
  if (dismissible) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'md-banner-dismiss';
    close.textContent = '×';
    close.title = '关闭提示';
    close.setAttribute('aria-label', '关闭提示');
    close.addEventListener('click', () => handle.remove());
    actionsWrap.appendChild(close);
  }
  el.appendChild(actionsWrap);
  stack.appendChild(el);
  return handle;
}
