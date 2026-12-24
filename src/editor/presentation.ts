import { createSlice, type Ctx, type MilkdownPlugin } from '@milkdown/ctx';
import { editorViewCtx, prosePluginsCtx } from '@milkdown/core';
import type { Node as ProseNode } from '@milkdown/prose/model';
import { Plugin, PluginKey } from '@milkdown/prose/state';
import { Decoration, DecorationSet, type NodeViewConstructor, type ViewMutationRecord } from '@milkdown/prose/view';
import { codeBlockSchema, imageSchema } from '@milkdown/preset-commonmark';
import { $prose, $view } from '@milkdown/utils';
import { isDataImageSrc, isRemoteImageSrc, sanitizeHref, sanitizeImageSrc } from '../document/urlSafety';

export interface PresentationHooks {
  openExternalUrl: (url: string) => void;
  resolveImageUrl: (src: string) => string | null;
  onNotify: (message: string) => void;
  isDark: () => boolean;
}

export const presentationHooksCtx = createSlice<PresentationHooks>(
  {
    openExternalUrl: () => {},
    resolveImageUrl: () => null,
    onNotify: () => {},
    isDark: () => false,
  },
  'presentationHooks',
);

export function createPresentationPlugin(hooks: PresentationHooks): MilkdownPlugin {
  return (ctx: Ctx) => {
    ctx.inject(presentationHooksCtx, hooks);
    return async () => () => {};
  };
}

// ---------------------------------------------------------------------------
// 代码块 NodeView：语言标识、复制、Mermaid 按需预览（保留源码在 contentDOM）
// ---------------------------------------------------------------------------

interface MermaidLike {
  initialize(config: Record<string, unknown>): void;
  render(id: string, text: string): Promise<{ svg: string }>;
}

let mermaidPromise: Promise<MermaidLike> | null = null;
let mermaidSeq = 0;

function loadMermaid(): Promise<MermaidLike> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => {
      const record = mod as unknown as { default?: MermaidLike } & MermaidLike;
      return typeof record.render === 'function' ? record : record.default!;
    });
  }
  return mermaidPromise;
}

export const codeBlockViewPlugin = $view(codeBlockSchema.node, (ctx) => {
  const hooks = ctx.get(presentationHooksCtx);

  const factory: NodeViewConstructor = (initialNode, view) => {
    let currentNode = initialNode;

    const dom = document.createElement('div');
    dom.className = 'md-code-block';

    const header = document.createElement('div');
    header.className = 'md-code-header';
    header.contentEditable = 'false';

    const langLabel = document.createElement('span');
    langLabel.className = 'md-code-lang';

    const actions = document.createElement('span');
    actions.className = 'md-code-actions';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'md-code-btn md-code-toggle-source';
    toggleBtn.hidden = true;
    toggleBtn.textContent = '收起源码';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'md-code-btn md-code-copy';
    copyBtn.textContent = '复制';

    actions.append(toggleBtn, copyBtn);
    header.append(langLabel, actions);

    const mermaidBox = document.createElement('div');
    mermaidBox.className = 'md-mermaid-preview';
    mermaidBox.contentEditable = 'false';
    mermaidBox.hidden = true;

    const pre = document.createElement('pre');
    pre.className = 'md-code-pre';
    const contentDOM = document.createElement('code');
    contentDOM.className = 'md-code-content';
    pre.appendChild(contentDOM);

    dom.append(header, mermaidBox, pre);

    let sourceCollapsed = false;
    let mermaidTimer: ReturnType<typeof setTimeout> | null = null;
    let renderGeneration = 0;
    let lastRenderedCode = '';

    const renderMermaidNow = () => {
      mermaidTimer = null;
      if (view.isDestroyed) return;
      const code = currentNode.textContent;
      if (!code.trim()) {
        mermaidBox.hidden = true;
        mermaidBox.replaceChildren();
        lastRenderedCode = '';
        return;
      }
      if (code === lastRenderedCode && mermaidBox.querySelector('svg, .md-mermaid-error')) return;
      lastRenderedCode = code;
      const generation = ++renderGeneration;

      void loadMermaid()
        .then(async (mermaid) => {
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            suppressErrorRendering: true,
            theme: hooks.isDark() ? 'dark' : 'default',
            fontFamily: 'inherit',
          });
          // 提供屏外测量容器，防止 Mermaid 测量文本时向正文插入临时节点
          const scratch = document.createElement('div');
          scratch.setAttribute('aria-hidden', 'true');
          scratch.style.cssText = 'position:fixed;left:-99999px;top:0;width:800px;height:10px;overflow:hidden;pointer-events:none;';
          document.body.appendChild(scratch);
          try {
            const id = `md-mermaid-${++mermaidSeq}`;
            const { svg } = await mermaid.render(id, code);
            if (view.isDestroyed || generation !== renderGeneration) return;
            const holder = document.createElement('div');
            holder.className = 'mermaid-svg-holder';
            holder.innerHTML = svg; // Mermaid securityLevel: 'strict' 已消毒 SVG
            mermaidBox.replaceChildren(holder);
            mermaidBox.hidden = false;
          } catch (err) {
            if (view.isDestroyed || generation !== renderGeneration) return;
            showMermaidError(mermaidBox, code, err);
          } finally {
            scratch.remove();
          }
        })
        .catch((err) => {
          if (view.isDestroyed || generation !== renderGeneration) return;
          showMermaidError(mermaidBox, code, err);
        });
    };

    const scheduleMermaid = () => {
      if (mermaidTimer) clearTimeout(mermaidTimer);
      mermaidTimer = setTimeout(renderMermaidNow, 350);
    };

    const syncAppearance = (blockNode: ProseNode) => {
      const lang = String(blockNode.attrs.language ?? '').trim();
      langLabel.textContent = lang || 'text';
      const isMermaid = lang.toLowerCase() === 'mermaid';
      toggleBtn.hidden = !isMermaid;
      if (isMermaid) {
        pre.hidden = sourceCollapsed;
        toggleBtn.textContent = sourceCollapsed ? '展开源码' : '收起源码';
        mermaidBox.hidden = false;
        scheduleMermaid();
      } else {
        if (mermaidTimer) {
          clearTimeout(mermaidTimer);
          mermaidTimer = null;
        }
        renderGeneration++;
        lastRenderedCode = '';
        mermaidBox.hidden = true;
        mermaidBox.replaceChildren();
        pre.hidden = false;
        sourceCollapsed = false;
      }
    };

    const onHeaderMouseDown = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };

    copyBtn.addEventListener('mousedown', onHeaderMouseDown);
    toggleBtn.addEventListener('mousedown', onHeaderMouseDown);

    copyBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const text = currentNode.textContent;
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(
          () => hooks.onNotify('代码已复制'),
          () => hooks.onNotify('复制失败，请使用系统复制快捷键'),
        );
      } else {
        hooks.onNotify('当前环境不支持直接复制，请使用系统复制快捷键');
      }
    });

    toggleBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      sourceCollapsed = !sourceCollapsed;
      pre.hidden = sourceCollapsed;
      toggleBtn.textContent = sourceCollapsed ? '展开源码' : '收起源码';
    });

    const onThemeChange = () => {
      if (!mermaidBox.hidden) {
        lastRenderedCode = '';
        renderMermaidNow();
      }
    };
    window.addEventListener('md-theme-change', onThemeChange);

    syncAppearance(initialNode);

    return {
      dom,
      contentDOM,
      update(updated: ProseNode) {
        if (updated.type.name !== 'code_block') return false;
        currentNode = updated;
        syncAppearance(updated);
        return true;
      },
      selectNode() {
        dom.classList.add('ProseMirror-selectednode');
      },
      deselectNode() {
        dom.classList.remove('ProseMirror-selectednode');
      },
      stopEvent(event: Event) {
        return header.contains(event.target as globalThis.Node) || mermaidBox.contains(event.target as globalThis.Node);
      },
      ignoreMutation(mutation: ViewMutationRecord) {
        if (mutation.type === 'selection') return true;
        return !contentDOM.contains(mutation.target);
      },
      destroy() {
        if (mermaidTimer) clearTimeout(mermaidTimer);
        renderGeneration++;
        window.removeEventListener('md-theme-change', onThemeChange);
      },
    };
  };

  return factory;
});

function showMermaidError(box: HTMLElement, code: string, err: unknown): void {
  box.replaceChildren();
  box.classList.add('has-error');
  const card = document.createElement('div');
  card.className = 'md-mermaid-error';
  const title = document.createElement('div');
  title.className = 'mermaid-error-title';
  title.textContent = 'Mermaid 图表语法有误，已保留源码';
  const detail = document.createElement('pre');
  detail.className = 'mermaid-error-detail';
  detail.textContent = err instanceof Error ? err.message.split('\n').slice(0, 4).join('\n') : String(err);
  card.append(title, detail);
  box.appendChild(card);
  box.hidden = false;
  void code;
}

// ---------------------------------------------------------------------------
// 图片 NodeView：远程图片默认不请求（点击明确加载）；本地图片走受控解析函数
// ---------------------------------------------------------------------------

export const imageViewPlugin = $view(imageSchema.node, (ctx) => {
  const hooks = ctx.get(presentationHooksCtx);

  return (_initialNode, _view, getPos) => {
    let currentNode = _initialNode;
    let remoteAllowed = false;
    let errored = false;

    const dom = document.createElement('span');
    dom.className = 'md-image-node';

    const showPlaceholder = (text: string, withLoadButton: boolean, onLoad?: () => void) => {
      dom.replaceChildren();
      const card = document.createElement('span');
      card.className = 'md-remote-image-card';
      const label = document.createElement('span');
      label.className = 'md-remote-image-text';
      label.textContent = text;
      card.appendChild(label);
      if (withLoadButton && onLoad) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'md-remote-image-btn';
        btn.textContent = '加载远程图片';
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onLoad();
        });
        card.appendChild(btn);
      }
      dom.appendChild(card);
    };

    const render = () => {
      const src = String(currentNode.attrs.src ?? '');
      const alt = String(currentNode.attrs.alt ?? '');
      const title = currentNode.attrs.title ? String(currentNode.attrs.title) : undefined;

      if (isRemoteImageSrc(src) && !remoteAllowed) {
        showPlaceholder(`远程图片未加载：${src.slice(0, 80)}`, true, () => {
          remoteAllowed = true;
          errored = false;
          render();
        });
        return;
      }

      if (errored) {
        showPlaceholder(`图片加载失败：${src.slice(0, 80)}`, false);
        return;
      }

      let actualSrc: string | null = null;
      if (isRemoteImageSrc(src) && remoteAllowed) {
        actualSrc = src.startsWith('//') ? `https:${src}` : src;
      } else {
        const safe = sanitizeImageSrc(src);
        if (safe && (isDataImageSrc(safe) || safe.startsWith('blob:') || safe.startsWith('local-img:'))) {
          actualSrc = safe;
        } else if (safe) {
          actualSrc = hooks.resolveImageUrl(safe);
        }
      }

      if (!actualSrc) {
        showPlaceholder(`本地图片：${src || alt || '（无路径）'}（保存文档后显示相对路径图片）`, false);
        return;
      }

      dom.replaceChildren();
      const img = document.createElement('img');
      img.className = 'md-inline-image';
      img.src = actualSrc;
      img.alt = alt;
      if (title) img.title = title;
      img.draggable = false;
      img.addEventListener('error', () => {
        if (currentNode.attrs.src !== src) return;
        errored = true;
        render();
      });
      dom.appendChild(img);
    };

    render();

    return {
      dom,
      update(updated: ProseNode) {
        if (updated.type.name !== 'image') return false;
        const srcChanged = updated.attrs.src !== currentNode.attrs.src;
        currentNode = updated;
        if (srcChanged) {
          remoteAllowed = false;
          errored = false;
        }
        render();
        return true;
      },
      selectNode() {
        dom.classList.add('ProseMirror-selectednode');
      },
      deselectNode() {
        dom.classList.remove('ProseMirror-selectednode');
      },
      stopEvent(event: Event) {
        return event.target instanceof HTMLButtonElement;
      },
      ignoreMutation() {
        return true;
      },
      getPos,
    };
  };
});

// ---------------------------------------------------------------------------
// 链接安全点击与异步语法高亮装饰插件
// ---------------------------------------------------------------------------

export const safeLinkPlugin = $prose((ctx) => {
  const hooks = ctx.get(presentationHooksCtx);

  const openHref = (rawHref: string | null) => {
    const safe = sanitizeHref(rawHref);
    if (!safe) {
      hooks.onNotify('已拦截不安全的链接地址');
      return;
    }
    if (safe.startsWith('#')) {
      hooks.onNotify(`页内锚点：${safe}`);
      return;
    }
    hooks.openExternalUrl(safe);
  };

  return new Plugin({
    key: new PluginKey('MD_SAFE_LINK'),
    props: {
      handleDOMEvents: {
        click(view, event) {
          const target = event.target as globalThis.Element | null;
          const anchor = target?.closest?.('a');
          if (!anchor || !view.dom.contains(anchor)) return false;
          event.preventDefault(); // 永远阻止 WebView 自身跳转
          if (event.metaKey || event.ctrlKey) {
            openHref(anchor.getAttribute('href'));
            return true;
          }
          return false; // 保留正常光标定位以便编辑链接文字
        },
        keydown(view, event) {
          const target = event.target as HTMLElement | null;
          if (event.key === 'Enter' && target?.tagName === 'A' && view.dom.contains(target)) {
            event.preventDefault();
            openHref(target.getAttribute('href'));
            return true;
          }
          return false;
        },
      },
    },
  });
});

interface RefractorLike {
  listLanguages(): string[];
  highlight(code: string, language: string): { children: Array<{ type: string; value?: string; properties?: { className?: string[] }; children?: unknown[] }> };
}

const highlightKey = new PluginKey<DecorationSet>('MD_CODE_HIGHLIGHT');

interface FlatToken {
  text: string;
  classes: string[];
}

function flattenTokens(nodes: unknown[], inherited: string[] = []): FlatToken[] {
  const out: FlatToken[] = [];
  for (const raw of nodes) {
    const node = raw as {
      type: string;
      value?: string;
      properties?: { className?: string[] };
      children?: unknown[];
    };
    if (node.type === 'text') {
      out.push({ text: node.value ?? '', classes: inherited });
    } else if (Array.isArray(node.children)) {
      out.push(...flattenTokens(node.children, [...inherited, ...(node.properties?.className ?? [])]));
    }
  }
  return out;
}

function blockDecorations(refractor: RefractorLike, node: ProseNode, pos: number): Decoration[] {
  const lang = String(node.attrs.language ?? '').trim().toLowerCase();
  if (!lang || lang === 'mermaid' || lang === 'text' || lang === 'plain') return [];
  if (!refractor.listLanguages().includes(lang)) return [];
  let tokens: FlatToken[];
  try {
    tokens = flattenTokens(refractor.highlight(node.textContent, lang).children);
  } catch {
    return [];
  }
  const decos: Decoration[] = [];
  let from = pos + 1;
  for (const token of tokens) {
    const to = from + token.text.length;
    if (token.classes.length > 0 && to > from) {
      decos.push(Decoration.inline(from, to, { class: token.classes.join(' ') }));
    }
    from = to;
  }
  return decos;
}

function allCodeDecorations(refractor: RefractorLike | null, doc: ProseNode): DecorationSet {
  if (!refractor) return DecorationSet.empty;
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'code_block') {
      decos.push(...blockDecorations(refractor, node, pos));
      return false;
    }
    return true;
  });
  return DecorationSet.create(doc, decos);
}

export const codeHighlightPlugin = $prose((_ctx: Ctx) => {
  let refractor: RefractorLike | null = null;
  let activeView: import('@milkdown/prose/view').EditorView | null = null;

  const plugin = new Plugin<DecorationSet>({
    key: highlightKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, old, _oldState, newState) {
        if (!refractor) return DecorationSet.empty;
        if (tr.getMeta(highlightKey)) {
          return allCodeDecorations(refractor, newState.doc);
        }
        if (!tr.docChanged) return old;
        // 仅重算受影响的代码块，避免大文档全量重高亮
        const mapped = old.map(tr.mapping, tr.doc);
        const fromDiff = _oldState.doc.content.findDiffStart(newState.doc.content);
        if (fromDiff == null) return mapped;
        const $from = newState.doc.resolve(Math.min(fromDiff, newState.doc.content.size));
        for (let depth = $from.depth; depth >= 0; depth--) {
          if ($from.node(depth).type.name === 'code_block') {
            const node = $from.node(depth);
            const pos = depth === 0 ? 0 : $from.before(depth);
            return mapped
              .remove(mapped.find(pos, pos + node.nodeSize))
              .add(tr.doc, blockDecorations(refractor, node, pos));
          }
        }
        return mapped;
      },
    },
    props: {
      decorations(state) {
        return highlightKey.getState(state) ?? DecorationSet.empty;
      },
    },
    view(view) {
      activeView = view;
      void import('refractor')
        .then((mod) => {
          if (activeView !== view || view.isDestroyed) return;
          refractor = (mod as unknown as { refractor: RefractorLike }).refractor;
          if (!activeView.isDestroyed) {
            activeView.dispatch(activeView.state.tr.setMeta(highlightKey, true));
          }
        })
        .catch((err) => console.warn('[highlight] 代码高亮模块加载失败', err));
      return {
        destroy() {
          if (activeView === view) activeView = null;
        },
      };
    },
  });

  void prosePluginsCtx;
  return plugin;
});
