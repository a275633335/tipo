interface MenuEntry {
  label: string;
  action: string;
  shortcut?: string;
}

interface MenuSep {
  sep: true;
}

type MenuRow = MenuEntry | MenuSep;

interface TopMenu {
  label: string;
  items: MenuRow[];
}

export class MenuBar {
  readonly root: HTMLDivElement;
  private readonly labels: HTMLButtonElement[] = [];
  private readonly popups: HTMLDivElement[] = [];
  private openIndex: number | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly onAction: (action: string) => void,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'md-menubar';
    this.root.setAttribute('role', 'menubar');
    this.root.setAttribute('aria-label', '应用菜单');

    const ua = typeof navigator !== 'undefined' ? `${navigator.platform} ${navigator.userAgent}` : '';
    const isMac = /Mac|iPhone|iPad/.test(ua);
    const accel = (key: string, shift = false): string =>
      isMac ? `⌘${shift ? '⇧' : ''}${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`;
    const replaceShortcut = isMac ? '⌥⌘F' : 'Ctrl+H';

    const menus: TopMenu[] = [
      {
        label: '文件',
        items: [
          { label: '新建', action: 'new', shortcut: accel('N') },
          { label: '打开…', action: 'open', shortcut: accel('O') },
          { sep: true },
          { label: '保存', action: 'save', shortcut: accel('S') },
          { label: '另存为…', action: 'saveAs', shortcut: accel('S', true) },
          { sep: true },
          { label: '关闭窗口', action: 'requestClose' },
        ],
      },
      {
        label: '编辑',
        items: [
          { label: '撤销', action: 'undo', shortcut: accel('Z') },
          { label: '重做', action: 'redo', shortcut: isMac ? '⌘⇧Z' : 'Ctrl+Y' },
          { sep: true },
          { label: '粗体', action: 'bold', shortcut: accel('B') },
          { label: '斜体', action: 'italic', shortcut: accel('I') },
          { sep: true },
          { label: '查找…', action: 'find', shortcut: accel('F') },
          { label: '查找并替换…', action: 'replace', shortcut: replaceShortcut },
        ],
      },
      {
        label: '视图',
        items: [
          { label: '显示/隐藏大纲', action: 'toggleOutline', shortcut: accel('O', true) },
          { label: '切换源码模式', action: 'toggleSource', shortcut: accel('/') },
        ],
      },
      {
        label: '帮助',
        items: [{ label: '关于 TIPO', action: 'about' }],
      },
    ];

    menus.forEach((menu, i) => {
      const group = document.createElement('div');
      group.className = 'md-menu-group';

      const labelBtn = document.createElement('button');
      labelBtn.type = 'button';
      labelBtn.className = 'md-menu-label';
      labelBtn.textContent = menu.label;
      labelBtn.setAttribute('aria-haspopup', 'menu');
      labelBtn.setAttribute('aria-expanded', 'false');

      const popup = document.createElement('div');
      popup.className = 'md-menu-popup';
      popup.setAttribute('role', 'menu');
      popup.hidden = true;

      for (const row of menu.items) {
        if ('sep' in row) {
          const sep = document.createElement('div');
          sep.className = 'md-menu-sep';
          sep.setAttribute('role', 'separator');
          popup.appendChild(sep);
          continue;
        }
        const itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.className = 'md-menu-item';
        itemBtn.setAttribute('role', 'menuitem');
        itemBtn.dataset.action = row.action;

        const main = document.createElement('span');
        main.className = 'md-menu-item-main';
        const text = document.createElement('span');
        text.className = 'md-menu-item-label';
        text.textContent = row.label;
        main.appendChild(text);
        itemBtn.appendChild(main);

        if (row.shortcut) {
          const sc = document.createElement('span');
          sc.className = 'md-menu-shortcut';
          sc.textContent = row.shortcut;
          itemBtn.appendChild(sc);
        }

        itemBtn.addEventListener('mousedown', (e) => e.preventDefault());
        itemBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.close();
          this.onAction(row.action);
        });
        popup.appendChild(itemBtn);
      }

      labelBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.openIndex === i) this.close();
        else this.openMenu(i);
      });
      labelBtn.addEventListener('mouseenter', () => {
        if (this.openIndex !== null && this.openIndex !== i) this.openMenu(i);
      });
      labelBtn.addEventListener('click', (e) => e.preventDefault());

      group.append(labelBtn, popup);
      this.root.appendChild(group);
      this.labels.push(labelBtn);
      this.popups.push(popup);
    });

    this.root.addEventListener('keydown', (e) => this.onKeyDown(e));

    this.host.appendChild(this.root);
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      if (this.openIndex !== null) {
        e.preventDefault();
        e.stopPropagation();
        const idx = this.openIndex;
        this.close();
        this.labels[idx]?.focus();
      }
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const active = document.activeElement as HTMLElement | null;
    const labelIdx = this.labels.indexOf(active as HTMLButtonElement);
    const itemButtons = this.openIndex !== null
      ? Array.from(this.popups[this.openIndex]!.querySelectorAll<HTMLButtonElement>('.md-menu-item'))
      : [];
    const itemIdx = itemButtons.indexOf(active as HTMLButtonElement);
    if (labelIdx < 0 && itemIdx < 0) return;
    e.preventDefault();

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const base = labelIdx >= 0 ? labelIdx : (this.openIndex ?? 0);
      const next = (base + (e.key === 'ArrowRight' ? 1 : -1) + this.labels.length) % this.labels.length;
      const wasOpen = this.openIndex !== null;
      if (wasOpen) this.openMenu(next);
      this.labels[next]?.focus();
      return;
    }
    if (this.openIndex === null) {
      this.openMenu(Math.max(0, labelIdx));
      this.focusItem(e.key === 'ArrowDown' ? 0 : -1);
      return;
    }
    this.focusItem(itemIdx + (e.key === 'ArrowDown' ? 1 : -1));
  }

  private focusItem(idx: number): void {
    if (this.openIndex === null) return;
    const buttons = Array.from(this.popups[this.openIndex]!.querySelectorAll<HTMLButtonElement>('.md-menu-item'));
    if (buttons.length === 0) return;
    const wrapped = (idx + buttons.length) % buttons.length;
    buttons[wrapped]?.focus();
  }

  private openMenu(i: number): void {
    if (this.openIndex !== i) {
      for (let k = 0; k < this.popups.length; k++) {
        const isOpen = k === i;
        this.popups[k]!.hidden = !isOpen;
        this.labels[k]!.setAttribute('aria-expanded', String(isOpen));
      }
      this.openIndex = i;
      document.addEventListener('pointerdown', this.onDocPointerDown, true);
      document.addEventListener('keydown', this.onDocKeyDown, true);
    }
  }

  close(): void {
    if (this.openIndex === null) return;
    for (let k = 0; k < this.popups.length; k++) {
      this.popups[k]!.hidden = true;
      this.labels[k]!.setAttribute('aria-expanded', 'false');
    }
    this.openIndex = null;
    document.removeEventListener('pointerdown', this.onDocPointerDown, true);
    document.removeEventListener('keydown', this.onDocKeyDown, true);
  }

  private onDocPointerDown = (e: PointerEvent): void => {
    if (!this.root.contains(e.target as Node)) this.close();
  };

  private onDocKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    this.close();
  };

  destroy(): void {
    this.close();
    this.root.remove();
  }
}
