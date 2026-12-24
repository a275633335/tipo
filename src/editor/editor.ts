import { Editor, defaultValueCtx, editorStateCtx, editorViewCtx, preserveSourceCtx, prosePluginsCtx, remarkStringifyOptionsCtx, rootAttrsCtx, rootCtx, serializerCtx } from '@milkdown/core';
import type { Ctx } from '@milkdown/ctx';
import { editorViewOptionsCtx } from '@milkdown/core';
import type { EditorView } from '@milkdown/prose/view';
import type { Node as ProseNode } from '@milkdown/prose/model';
import { TextSelection } from '@milkdown/prose/state';
import { undo as historyUndo, redo as historyRedo } from '@milkdown/prose/history';
import { listener, listenerConfigCtx, listenerCtx } from '@milkdown/plugin-listener';
import { clipboard } from '@milkdown/plugin-clipboard';
import { toggleEmphasisCommand, toggleStrongCommand } from '@milkdown/preset-commonmark';
import { toggleStrikethroughCommand, taskCheckboxPlugin } from '@milkdown/preset-gfm';
import { callCommand, getMarkdown, setMarkdown } from '@milkdown/utils';
import { createMilkdownBasePlugins } from './markdownCore';
import {
  codeBlockViewPlugin,
  codeHighlightPlugin,
  createPresentationPlugin,
  imageViewPlugin,
  safeLinkPlugin,
} from './presentation';
import { createSearchPlugin } from './searchPlugin';
import { createImagePastePlugin, type ImagePasteHandler } from './imagePaste';

export interface MarkdownEditorOptions {
  root: HTMLElement;
  defaultMarkdown: string;
  preserveSource?: boolean;
  listenerDebounceMs?: number;
  onMarkdownUpdated?: (markdown: string) => void;
  onDocUpdated?: (doc: ProseNode) => void;
  onSelectionUpdated?: () => void;
  onFocusChanged?: (focused: boolean) => void;
  openExternalUrl?: (url: string) => void;
  resolveImageUrl?: (src: string) => string | null;
  onNotify?: (message: string) => void;
  isDark?: () => boolean;
  onPasteImage?: ImagePasteHandler;
  onImagePasteError?: (err: unknown) => void;
}

export class MarkdownEditor {
  private constructor(
    private readonly editor: Editor,
    private readonly root: HTMLElement,
  ) {}

  static async create(options: MarkdownEditorOptions): Promise<MarkdownEditor> {
    options.root.replaceChildren();

    const editor = Editor.make()
      .config((ctx: Ctx) => {
        ctx.set(rootCtx, options.root);
        ctx.set(rootAttrsCtx, { class: 'md-root' });
        ctx.set(defaultValueCtx, options.defaultMarkdown);
        ctx.set(preserveSourceCtx, options.preserveSource ?? true);
        ctx.update(remarkStringifyOptionsCtx, (prev) => ({
          ...prev,
          bullet: '-' as const,
          emphasis: '*' as const,
          strong: '*' as const,
          fence: '`' as const,
          rule: '-' as const,
        }));
        ctx.update(listenerConfigCtx, () => ({ debounce: options.listenerDebounceMs ?? 80 }));
        ctx.update(editorViewOptionsCtx, (prev) => ({
          ...prev,
          attributes: {
            ...(prev.attributes ?? {}),
            class: 'md-prosemirror',
            spellcheck: 'true',
            'aria-label': 'Markdown 正文编辑区',
          },
        }));
        ctx.update(prosePluginsCtx, (prev) => [
          ...prev,
          createSearchPlugin(),
        ]);
        ctx.get(listenerCtx)
          .markdownUpdated((_ctx, markdown) => {
            options.onMarkdownUpdated?.(markdown);
          })
          .updated((_ctx, doc) => {
            options.onDocUpdated?.(doc);
          })
          .selectionUpdated(() => {
            options.onSelectionUpdated?.();
          })
          .focus(() => options.onFocusChanged?.(true))
          .blur(() => options.onFocusChanged?.(false));
      })
      .use(createMilkdownBasePlugins(true))
      .use(listener)
      .use(clipboard)
      .use(taskCheckboxPlugin)
      .use([
        createPresentationPlugin({
          openExternalUrl: options.openExternalUrl ?? (() => {}),
          resolveImageUrl: options.resolveImageUrl ?? (() => null),
          onNotify: options.onNotify ?? (() => {}),
          isDark: options.isDark ?? (() => false),
        }),
        codeBlockViewPlugin,
        imageViewPlugin,
        safeLinkPlugin,
        codeHighlightPlugin,
        ...(options.onPasteImage
          ? [createImagePastePlugin(options.onPasteImage, options.onImagePasteError)]
          : []),
      ]);

    await editor.create();
    return new MarkdownEditor(editor, options.root);
  }

  getEditorView(): EditorView {
    return this.editor.action((ctx) => ctx.get(editorViewCtx));
  }

  getMarkdown(): string {
    return this.editor.action(getMarkdown());
  }

  /**
   * 不使用 preserveSource 原文回填的标准序列化结果：用于检测“一旦编辑某块就会丢失的结构”（如代码围栏 meta）。
   */
  serializeCanonical(): string {
    return this.editor.action((ctx) => {
      const state = ctx.get(editorStateCtx);
      return ctx.get(serializerCtx)(state.doc);
    });
  }

  flushListener(): void {
    this.editor.action((ctx) => ctx.get(listenerCtx).flush());
  }

  setMarkdown(markdown: string, options: { addToHistory?: boolean } = {}): boolean {
    return this.editor.action(setMarkdown(markdown, { addToHistory: options.addToHistory ?? false, origin: 'external' }));
  }

  isComposing(): boolean {
    return Boolean(this.getEditorView().composing);
  }

  focus(): void {
    if (!this.isDestroyed()) this.getEditorView().focus();
  }

  isDestroyed(): boolean {
    const dom = this.root.querySelector('.ProseMirror');
    return !dom;
  }

  undo(): boolean {
    const view = this.getEditorView();
    return historyUndo(view.state, (tr) => view.dispatch(tr));
  }

  redo(): boolean {
    const view = this.getEditorView();
    return historyRedo(view.state, (tr) => view.dispatch(tr));
  }

  toggleBold(): boolean {
    return this.editor.action(callCommand(toggleStrongCommand.key));
  }

  toggleItalic(): boolean {
    return this.editor.action(callCommand(toggleEmphasisCommand.key));
  }

  toggleStrikethrough(): boolean {
    return this.editor.action(callCommand(toggleStrikethroughCommand.key));
  }

  /** 滚动到标题所在 DOM，不修改编辑器选区、不抢焦点 */
  scrollToPos(pos: number, behavior: ScrollBehavior = 'smooth'): void {
    const view = this.getEditorView();
    if (pos < 0 || pos > view.state.doc.content.size) return;
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (dom && typeof dom.scrollIntoView === 'function') {
      dom.scrollIntoView({ behavior, block: 'start' });
      dom.classList.add('outline-flash');
      setTimeout(() => dom.classList.remove('outline-flash'), 900);
      return;
    }
    const safe = Math.min(Math.max(pos, 0), view.state.doc.content.size);
    const sel = TextSelection.near(view.state.doc.resolve(safe), 1);
    view.dispatch(view.state.tr.setSelection(sel).scrollIntoView());
  }

  /** 根据 PM 位置计算标题相对滚动容器顶部的像素偏移（用于滚动高亮） */
  positionToDomOffset(pos: number, scrollContainer: HTMLElement): number {
    const view = this.getEditorView();
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (dom && typeof dom.getBoundingClientRect === 'function') {
      const rect = dom.getBoundingClientRect();
      const containerRect = scrollContainer.getBoundingClientRect();
      return rect.top - containerRect.top + scrollContainer.scrollTop;
    }
    return 0;
  }

  async destroy(): Promise<void> {
    await this.editor.destroy();
    this.root.replaceChildren();
  }
}
