import { buildOutlineTree, type HeadingItem } from './model';
import { flattenVisibleOutline, toggleCollapsedPath } from './treeState';

export interface OutlinePanelCallbacks {
  onNavigate: (item: HeadingItem) => void;
}

export class OutlinePanel {
  private items: HeadingItem[] = [];
  private collapsed = new Set<string>();
  private activeId: string | null = null;

  constructor(
    private readonly listRoot: HTMLElement,
    private readonly cb: OutlinePanelCallbacks,
  ) {
    this.listRoot.setAttribute('role', 'tree');
    this.listRoot.setAttribute('aria-label', '标题列表');
  }

  setItems(items: HeadingItem[]): void {
    this.items = items;
    this.render();
  }

  setActiveId(id: string | null): void {
    if (this.activeId === id) return;
    this.activeId = id;
    const rows = this.listRoot.querySelectorAll<HTMLElement>('[data-item-id]');
    rows.forEach((el) => {
      const isActive = el.dataset.itemId === id;
      el.classList.toggle('is-active', isActive);
      if (isActive) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    });
    const activeEl = Array.from(rows).find((el) => el.dataset.itemId === id) ?? null;
    if (activeEl) this.scrollActiveIntoSidebarView(activeEl);
  }

  reset(): void {
    this.items = [];
    this.collapsed = new Set<string>();
    this.activeId = null;
    this.render();
  }

  private scrollActiveIntoSidebarView(el: HTMLElement): void {
    // 仅在大纲条目超出侧栏可视区域时滚动侧栏自身，避免滚动正文
    const parent = this.listRoot;
    const itemTop = el.offsetTop;
    const itemBottom = itemTop + el.offsetHeight;
    if (itemTop < parent.scrollTop + 8) {
      parent.scrollTop = Math.max(0, itemTop - 16);
    } else if (itemBottom > parent.scrollTop + parent.clientHeight - 8 && parent.clientHeight > 0) {
      parent.scrollTop = itemBottom - parent.clientHeight + 16;
    }
  }

  getCollapsed(): ReadonlySet<string> {
    return this.collapsed;
  }

  private render(): void {
    const prevScroll = this.listRoot.scrollTop;
    this.listRoot.replaceChildren();

    if (this.items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'outline-empty';
      const title = document.createElement('span');
      title.className = 'outline-empty-title';
      title.textContent = '暂无标题';
      const hint = document.createElement('span');
      hint.className = 'outline-empty-hint';
      hint.textContent = '文档中的 Markdown 标题会自动显示在这里';
      empty.append(title, hint);
      this.listRoot.appendChild(empty);
      return;
    }

    const tree = buildOutlineTree(this.items);
    const rows = flattenVisibleOutline(tree, this.collapsed);

    for (const row of rows) {
      const wrap = document.createElement('div');
      wrap.className = `outline-row${row.node.id === this.activeId ? ' is-active' : ''}`;
      wrap.dataset.itemId = row.node.id;
      wrap.dataset.level = String(row.node.level);
      wrap.style.setProperty('--outline-depth', String(Math.min(row.depth, 8)));
      wrap.setAttribute('role', 'treeitem');
      wrap.setAttribute('aria-level', String(row.depth + 1));
      if (row.node.id === this.activeId) wrap.setAttribute('aria-current', 'true');
      if (row.hasChildren) wrap.setAttribute('aria-expanded', String(row.expanded));

      if (row.hasChildren) {
        const caret = document.createElement('button');
        caret.type = 'button';
        caret.className = 'outline-caret';
        caret.tabIndex = -1;
        caret.innerHTML = '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5"/></svg>';
        caret.setAttribute('aria-label', row.expanded ? '折叠子标题' : '展开子标题');
        caret.addEventListener('mousedown', (e) => e.preventDefault());
        caret.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.collapsed = toggleCollapsedPath(this.collapsed, row.path);
          this.render();
        });
        wrap.appendChild(caret);
      } else {
        const spacer = document.createElement('span');
        spacer.className = 'outline-caret-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        wrap.appendChild(spacer);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'outline-item';
      btn.textContent = row.node.text;
      btn.title = row.node.text;
      btn.addEventListener('mousedown', (e) => {
        // 不抢占编辑器焦点，不移动光标
        e.preventDefault();
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        this.cb.onNavigate(row.node);
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const itemsEls = Array.from(this.listRoot.querySelectorAll<HTMLButtonElement>('.outline-item'));
          const idx = itemsEls.indexOf(btn);
          const next = itemsEls[idx + (e.key === 'ArrowDown' ? 1 : -1)];
          next?.focus();
        }
      });

      wrap.appendChild(btn);
      this.listRoot.appendChild(wrap);
    }

    this.listRoot.scrollTop = prevScroll;
  }
}
