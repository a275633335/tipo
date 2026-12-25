export interface FindBarCallbacks {
  onQueryChange: (query: string, caseSensitive: boolean) => void;
  onStep: (direction: 1 | -1) => void;
  onReplaceCurrent: (replacement: string) => void;
  onReplaceAll: (replacement: string) => void;
  onClose: () => void;
}

export class FindBar {
  readonly root: HTMLDivElement;
  private readonly input: HTMLInputElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly countLabel: HTMLSpanElement;
  private readonly replaceRow: HTMLDivElement;
  private caseSensitive = false;
  private openState = false;
  private lastReplaceRowVisible = false;

  constructor(
    parent: HTMLElement,
    private readonly cb: FindBarCallbacks,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'md-findbar';
    this.root.hidden = true;
    this.root.setAttribute('role', 'search');
    this.root.setAttribute('aria-label', '查找与替换');

    const findRow = document.createElement('div');
    findRow.className = 'md-findbar-row';

    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'md-findbar-input';
    this.input.placeholder = '查找';
    this.input.setAttribute('aria-label', '查找内容');
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;

    this.countLabel = document.createElement('span');
    this.countLabel.className = 'md-findbar-count';
    this.countLabel.textContent = '0 / 0';
    this.countLabel.setAttribute('aria-live', 'polite');

    const icon = (d: string) =>
      `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

    const prevBtn = this.makeBtn('', '上一个匹配（Shift+Enter）', () => {
      this.cb.onStep(-1);
      this.input.focus();
    });
    prevBtn.innerHTML = icon('M3.5 10 8 5.5l4.5 4.5');
    prevBtn.classList.add('md-find-prev');

    const nextBtn = this.makeBtn('', '下一个匹配（Enter）', () => {
      this.cb.onStep(1);
      this.input.focus();
    });
    nextBtn.innerHTML = icon('M3.5 6 8 10.5 12.5 6');
    nextBtn.classList.add('md-find-next');

    const caseBtn = this.makeBtn('Aa', '区分大小写', () => {
      this.caseSensitive = !this.caseSensitive;
      caseBtn.classList.toggle('is-active', this.caseSensitive);
      caseBtn.setAttribute('aria-pressed', String(this.caseSensitive));
      this.cb.onQueryChange(this.input.value, this.caseSensitive);
    });
    caseBtn.setAttribute('aria-pressed', 'false');

    const closeBtn = this.makeBtn('', '关闭查找（Esc）', () => this.close());
    closeBtn.innerHTML = icon('M4.5 4.5l7 7M11.5 4.5l-7 7');
    closeBtn.classList.add('md-find-close');

    findRow.append(this.input, this.countLabel, caseBtn, prevBtn, nextBtn, closeBtn);

    this.replaceRow = document.createElement('div');
    this.replaceRow.className = 'md-findbar-row md-findbar-replace-row';

    this.replaceInput = document.createElement('input');
    this.replaceInput.type = 'text';
    this.replaceInput.className = 'md-findbar-input md-replace-input';
    this.replaceInput.placeholder = '替换为';
    this.replaceInput.setAttribute('aria-label', '替换为');
    this.replaceInput.autocomplete = 'off';
    this.replaceInput.spellcheck = false;

    const replaceBtn = this.makeBtn('替换', '替换当前匹配', () => {
      this.cb.onReplaceCurrent(this.replaceInput.value);
      this.input.focus();
    });
    replaceBtn.classList.add('md-replace-one');

    const replaceAllBtn = this.makeBtn('全部替换', '替换全部匹配（可撤销）', () => {
      this.cb.onReplaceAll(this.replaceInput.value);
      this.input.focus();
    });
    replaceAllBtn.classList.add('md-replace-all');

    this.replaceRow.append(this.replaceInput, replaceBtn, replaceAllBtn);

    this.input.addEventListener('input', () => {
      this.cb.onQueryChange(this.input.value, this.caseSensitive);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.cb.onStep(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.cb.onReplaceCurrent(this.replaceInput.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    this.root.append(findRow, this.replaceRow);
    parent.appendChild(this.root);
  }

  private makeBtn(text: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'md-findbar-btn';
    btn.textContent = text;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.addEventListener('click', onClick);
    return btn;
  }

  open(opts: { replace?: boolean; query?: string } = {}): void {
    const wasOpen = this.openState;
    this.openState = true;
    this.root.hidden = false;
    this.lastReplaceRowVisible = opts.replace ?? this.lastReplaceRowVisible;
    this.replaceRow.hidden = !this.lastReplaceRowVisible;

    if (opts.query !== undefined) this.input.value = opts.query;
    else if (!wasOpen && !this.input.value) this.input.value = '';

    this.cb.onQueryChange(this.input.value, this.caseSensitive);
    queueMicrotask(() => {
      const target = this.lastReplaceRowVisible && document.activeElement === this.replaceInput ? this.replaceInput : this.input;
      target.focus();
      target.select();
    });
  }

  openReplaceFocus(): void {
    this.open({ replace: true });
    queueMicrotask(() => {
      this.replaceInput.focus();
      this.replaceInput.select();
    });
  }

  close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.root.hidden = true;
    this.cb.onClose();
  }

  isOpen(): boolean {
    return this.openState;
  }

  setStatus(activeIndex: number, total: number): void {
    this.countLabel.classList.remove('is-no-result');
    if (!this.input.value) {
      this.countLabel.textContent = '0 / 0';
    } else if (total === 0 || activeIndex < 0) {
      this.countLabel.textContent = '无结果';
      this.countLabel.classList.add('is-no-result');
    } else {
      this.countLabel.textContent = `${activeIndex + 1} / ${total}`;
    }
  }
}
