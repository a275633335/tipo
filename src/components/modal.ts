export interface ChoiceButton<T extends string> {
  label: string;
  value: T;
  primary?: boolean;
  danger?: boolean;
}

export interface ChoiceDialogOptions<T extends string> {
  title: string;
  message?: string;
  buttons: ChoiceButton<T>[];
  escapeValue: T;
}

let modalIdCounter = 0;

interface ModalHandle {
  close: () => void;
}

function buildModalShell(titleText: string): {
  backdrop: HTMLDivElement;
  dialog: HTMLDivElement;
  footer: HTMLDivElement;
  cleanup: (onKey?: (e: KeyboardEvent) => void) => void;
  onKey: (fn: (e: KeyboardEvent) => void) => void;
} {
  const id = `md-modal-title-${++modalIdCounter}`;
  const backdrop = document.createElement('div');
  backdrop.className = 'md-modal-backdrop';
  const dialog = document.createElement('div');
  dialog.className = 'md-modal';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', id);

  const title = document.createElement('h2');
  title.className = 'md-modal-title';
  title.id = id;
  title.textContent = titleText;

  const footer = document.createElement('div');
  footer.className = 'md-modal-footer';
  dialog.appendChild(title);
  dialog.appendChild(footer);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);

  let keyHandler: ((e: KeyboardEvent) => void) | null = null;
  const keyListener = (e: KeyboardEvent) => keyHandler?.(e);
  document.addEventListener('keydown', keyListener, true);

  return {
    backdrop,
    dialog,
    footer,
    onKey(fn) {
      keyHandler = fn;
    },
    cleanup() {
      document.removeEventListener('keydown', keyListener, true);
      backdrop.remove();
    },
  };
}

function trapTab(e: KeyboardEvent, dialog: HTMLElement): void {
  if (e.key !== 'Tab') return;
  const focusables = Array.from(
    dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"]'),
  );
  if (focusables.length === 0) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  if (e.shiftKey && (active === first || !dialog.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

export function showChoiceDialog<T extends string>(options: ChoiceDialogOptions<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const shell = buildModalShell(options.title);
    let settled = false;

    if (options.message) {
      const p = document.createElement('p');
      p.className = 'md-modal-message';
      p.textContent = options.message;
      shell.dialog.insertBefore(p, shell.footer);
    }

    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      shell.cleanup();
      previousFocus?.focus?.();
      resolve(value);
    };

    shell.onKey((e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(options.escapeValue);
        return;
      }
      trapTab(e, shell.dialog);
    });

    for (const spec of options.buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `md-modal-btn${spec.primary ? ' md-modal-btn-primary' : ''}${spec.danger ? ' md-modal-btn-danger' : ''}`;
      btn.textContent = spec.label;
      btn.addEventListener('click', () => finish(spec.value));
      shell.footer.appendChild(btn);
      if (spec.primary) queueMicrotask(() => btn.focus());
    }

    const focusTarget = shell.footer.querySelector<HTMLButtonElement>('.md-modal-btn-primary') ?? shell.footer.querySelector('button');
    focusTarget?.focus();
  });
}

export interface PromptDialogOptions {
  title: string;
  message?: string;
  label?: string;
  initialValue?: string;
  placeholder?: string;
  multiline?: boolean;
  confirmLabel?: string;
}

export function showPromptDialog(options: PromptDialogOptions): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const shell = buildModalShell(options.title);
    let settled = false;

    if (options.message) {
      const p = document.createElement('p');
      p.className = 'md-modal-message';
      p.textContent = options.message;
      shell.dialog.insertBefore(p, shell.footer);
    }

    const wrap = document.createElement('label');
    wrap.className = 'md-modal-field';
    if (options.label) {
      const span = document.createElement('span');
      span.className = 'md-modal-field-label';
      span.textContent = options.label;
      wrap.appendChild(span);
    }

    const input = document.createElement(options.multiline ? 'textarea' : 'input') as HTMLInputElement | HTMLTextAreaElement;
    input.className = options.multiline ? 'md-modal-input md-modal-textarea' : 'md-modal-input';
    input.value = options.initialValue ?? '';
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.multiline) (input as HTMLTextAreaElement).rows = 6;
    wrap.appendChild(input);
    shell.dialog.insertBefore(wrap, shell.footer);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'md-modal-btn';
    cancelBtn.textContent = '取消';

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'md-modal-btn md-modal-btn-primary';
    okBtn.textContent = options.confirmLabel ?? '确定';

    shell.footer.append(cancelBtn, okBtn);

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      shell.cleanup();
      previousFocus?.focus?.();
      resolve(value);
    };

    shell.onKey((e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
        return;
      }
      trapTab(e, shell.dialog);
    });

    input.addEventListener('keydown', (ev) => {
      const e = ev as KeyboardEvent;
      if (e.key === 'Enter' && (!options.multiline || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        finish(input.value);
      }
    });
    okBtn.addEventListener('click', () => finish(input.value));
    cancelBtn.addEventListener('click', () => finish(null));

    queueMicrotask(() => {
      input.focus();
      input.select?.();
    });
  });
}
