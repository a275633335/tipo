import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import type { RemarkPluginRaw } from '@milkdown/transformer';
import type { Node as ProseNode } from '@milkdown/prose/model';
import { $nodeSchema, $remark, $view, type $Node } from '@milkdown/utils';
import remarkMath from 'remark-math';

export const remarkMathPlugin = $remark('remarkMathForEditor', () => remarkMath as unknown as RemarkPluginRaw<Record<string, never>>, {});

export const mathInlineSchema = $nodeSchema('math_inline', () => ({
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,
  marks: '',
  attrs: {
    value: { default: '', validate: 'string' },
  },
  parseDOM: [
    {
      tag: 'span[data-math-inline]',
      getAttrs: (dom) => ({ value: (dom as HTMLElement).getAttribute('data-value') ?? dom.textContent ?? '' }),
    },
  ],
  toDOM: (node) => [
    'span',
    { 'data-math-inline': 'true', 'data-value': node.attrs.value, class: 'md-math-inline-source' },
    node.attrs.value,
  ],
  parseMarkdown: {
    match: (node) => node.type === 'inlineMath',
    runner: (state, node, type) => {
      state.addNode(type, { value: String(node.value ?? '') });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'math_inline',
    runner: (state, node) => {
      state.addNode('inlineMath', undefined, String(node.attrs.value ?? ''));
    },
  },
}));

export const mathBlockSchema = $nodeSchema('math_block', () => ({
  group: 'block',
  atom: true,
  selectable: true,
  isolating: true,
  attrs: {
    value: { default: '', validate: 'string' },
  },
  parseDOM: [
    {
      tag: 'div[data-math-block]',
      getAttrs: (dom) => ({ value: (dom as HTMLElement).getAttribute('data-value') ?? dom.textContent ?? '' }),
    },
  ],
  toDOM: (node) => [
    'div',
    { 'data-math-block': 'true', 'data-value': node.attrs.value, class: 'md-math-block-source' },
    node.attrs.value,
  ],
  parseMarkdown: {
    match: (node) => node.type === 'math',
    runner: (state, node, type) => {
      state.addNode(type, { value: String(node.value ?? '') });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'math_block',
    runner: (state, node) => {
      state.addNode('math', undefined, String(node.attrs.value ?? ''));
    },
  },
}));

interface KatexLike {
  renderToString(tex: string, options?: Record<string, unknown>): string;
}

let katexModulePromise: Promise<KatexLike> | null = null;

function loadKatex(): Promise<KatexLike> {
  if (!katexModulePromise) {
    katexModulePromise = (async () => {
      const [mod] = await Promise.all([import('katex'), import('katex/dist/katex.min.css')]);
      const record = mod as unknown as { default?: KatexLike } & KatexLike;
      return typeof record.renderToString === 'function' ? record : record.default!;
    })();
  }
  return katexModulePromise;
}

export function renderMathElement(container: HTMLElement, latex: string, displayMode: boolean): void {
  container.replaceChildren();
  const sourceCode = document.createElement('code');
  sourceCode.className = 'math-source';
  sourceCode.textContent = latex || '（空公式，双击编辑）';
  container.appendChild(sourceCode);

  void loadKatex()
    .then((katex) => {
      try {
        const html = katex.renderToString(latex || '\\;', {
          displayMode,
          throwOnError: true,
          strict: 'ignore',
          trust: false,
          output: 'html',
        });
        const rendered = document.createElement(displayMode ? 'div' : 'span');
        rendered.className = 'math-rendered';
        rendered.innerHTML = html; // KaTeX 在 trust:false 下生成的受信标签输出
        container.replaceChildren(rendered);
      } catch (err) {
        showMathError(container, latex, err);
      }
    })
    .catch((err) => {
      showMathError(container, latex, err);
    });
}

function showMathError(container: HTMLElement, latex: string, err: unknown): void {
  container.replaceChildren();
  container.classList.add('md-math-error');
  const code = document.createElement('code');
  code.className = 'math-source';
  code.textContent = latex;
  const msg = document.createElement('div');
  msg.className = 'math-error-msg';
  const detail = err instanceof Error ? err.message.split('\n')[0] : String(err);
  msg.textContent = `公式解析失败：${detail}`;
  container.append(code, msg);
}

export interface MathEditRequest {
  initialValue: string;
  block: boolean;
}

export type MathEditHandler = (req: MathEditRequest) => Promise<string | null>;

let mathEditHandler: MathEditHandler | null = null;
export function setMathEditHandler(handler: MathEditHandler | null): void {
  mathEditHandler = handler;
}

function createMathView(schema: $Node, block: boolean) {
  return $view(schema, (_ctx: Ctx) => (node: ProseNode, view, getPos) => {
    const dom = document.createElement(block ? 'div' : 'span');
    dom.className = block ? 'md-math-block' : 'md-math-inline';
    dom.contentEditable = 'false';
    dom.dataset.value = String(node.attrs.value ?? '');

    let currentLatex = String(node.attrs.value ?? '');
    renderMathElement(dom, currentLatex, block);

    dom.addEventListener('dblclick', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!mathEditHandler) return;
      const next = await mathEditHandler({ initialValue: currentLatex, block });
      if (next === null || next === currentLatex || view.isDestroyed) return;
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (pos === undefined) return;
      view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { value: next }));
    });

    return {
      dom,
      update(updated: ProseNode) {
        if (updated.type.name !== node.type.name) return false;
        const nextValue = String(updated.attrs.value ?? '');
        dom.dataset.value = nextValue;
        if (nextValue !== currentLatex) {
          currentLatex = nextValue;
          dom.classList.remove('md-math-error');
          renderMathElement(dom, currentLatex, block);
        }
        return true;
      },
      selectNode() {
        dom.classList.add('ProseMirror-selectednode');
      },
      deselectNode() {
        dom.classList.remove('ProseMirror-selectednode');
      },
      ignoreMutation() {
        return true;
      },
    };
  });
}

export const mathInlineView = createMathView(mathInlineSchema.node, false);
export const mathBlockView = createMathView(mathBlockSchema.node, true);

export const mathPlugins: MilkdownPlugin[] = (
  [
    remarkMathPlugin,
    mathInlineSchema,
    mathBlockSchema,
    mathInlineView,
    mathBlockView,
  ] as unknown[]
).flat(Infinity) as MilkdownPlugin[];

// 无头（noEditorView）模式下不注册 NodeView，仅保留 schema 与 remark 插件
export const mathSchemaPlugins: MilkdownPlugin[] = (
  [remarkMathPlugin, mathInlineSchema, mathBlockSchema] as unknown[]
).flat(Infinity) as MilkdownPlugin[];
