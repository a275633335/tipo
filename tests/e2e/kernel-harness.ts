import { MarkdownEditor } from '../../src/editor/editor';
import { TextSelection } from '@milkdown/prose/state';

let editor: MarkdownEditor | null = null;

async function mount(md: string): Promise<void> {
  if (editor) {
    await editor.destroy();
    editor = null;
  }
  const root = document.getElementById('editor-root')!;
  root.replaceChildren();
  editor = await MarkdownEditor.create({
    root,
    defaultMarkdown: md,
    preserveSource: true,
  });
  (window as unknown as Record<string, unknown>).__editor = editor;
}

const api = {
  mount,
  getMarkdown: () => editor!.getMarkdown(),
  isComposing: () => editor!.isComposing(),
  docText: () => editor!.getEditorView().state.doc.textContent,
  selectionInfo: () => {
    const sel = editor!.getEditorView().state.selection;
    const $from = sel.$from;
    const parentName = $from.parent.type.name;
    let cellIndex: number | null = null;
    for (let d = $from.depth; d >= 1; d--) {
      const name = $from.node(d).type.name;
      if (name === 'table_cell' || name === 'table_header') {
        const row = $from.node(d - 1);
        cellIndex = $from.index(d - 1);
        void row;
        break;
      }
    }
    return { depth: $from.depth, parentName, cellIndex };
  },
};

void TextSelection; // 占位以便确认 state 模块可正常解析
window.__harness = api;
