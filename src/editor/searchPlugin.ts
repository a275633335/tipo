import { Plugin, PluginKey, TextSelection } from '@milkdown/prose/state';
import type { EditorState } from '@milkdown/prose/state';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/prose/view';
import { findMatchesInDoc, type MatchRange } from './searchModel';

interface SearchPluginState {
  query: string;
  caseSensitive: boolean;
  matches: MatchRange[];
  activeIndex: number;
  decorations: DecorationSet;
}

type SearchMeta =
  | { type: 'setQuery'; query: string; caseSensitive: boolean; activeIndex?: number }
  | { type: 'setActive'; activeIndex: number }
  | { type: 'clear' };

export const searchPluginKey = new PluginKey<SearchPluginState>('MD_SEARCH_REPLACE');

function buildDecorations(doc: EditorState['doc'], matches: MatchRange[], activeIndex: number): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const decos = matches.map((m, i) =>
    Decoration.inline(m.from, m.to, {
      class: i === activeIndex ? 'md-search-match md-search-match-active' : 'md-search-match',
    }),
  );
  return DecorationSet.create(doc, decos);
}

function makeState(doc: EditorState['doc'], query: string, caseSensitive: boolean, activeIndex: number): SearchPluginState {
  const matches = findMatchesInDoc(doc, query, caseSensitive);
  const normalized = matches.length === 0 ? -1 : Math.max(0, Math.min(activeIndex < 0 ? 0 : activeIndex, matches.length - 1));
  return {
    query,
    caseSensitive,
    matches,
    activeIndex: normalized,
    decorations: buildDecorations(doc, matches, normalized),
  };
}

export function createSearchPlugin(): Plugin<SearchPluginState> {
  return new Plugin<SearchPluginState>({
    key: searchPluginKey,
    state: {
      init: () => makeState({} as EditorState['doc'], '', false, -1),
      apply(tr, prev, _oldState, newState) {
        const meta = tr.getMeta(searchPluginKey) as SearchMeta | undefined;
        if (meta) {
          if (meta.type === 'clear') return makeState(newState.doc, '', false, -1);
          if (meta.type === 'setQuery') {
            const keep = meta.activeIndex !== undefined ? meta.activeIndex : prev.query === meta.query && prev.caseSensitive === meta.caseSensitive ? prev.activeIndex : 0;
            return makeState(newState.doc, meta.query, meta.caseSensitive, keep);
          }
          if (meta.type === 'setActive') {
            return makeState(newState.doc, prev.query, prev.caseSensitive, meta.activeIndex);
          }
        }
        if (tr.docChanged && prev.query) {
          const mappedAnchor = prev.activeIndex >= 0 && prev.matches[prev.activeIndex]
            ? tr.mapping.map(prev.matches[prev.activeIndex]!.from, -1)
            : 0;
          const next = makeState(newState.doc, prev.query, prev.caseSensitive, 0);
          const idx = next.matches.findIndex((m) => m.from >= mappedAnchor);
          const active = idx === -1 ? next.matches.length - 1 : idx;
          const resolved = makeState(newState.doc, prev.query, prev.caseSensitive, active);
          return resolved;
        }
        return prev;
      },
    },
    props: {
      decorations(state) {
        return searchPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
      },
    },
  });
}

function readState(state: EditorState): SearchPluginState {
  return searchPluginKey.getState(state) ?? {
    query: '',
    caseSensitive: false,
    matches: [],
    activeIndex: -1,
    decorations: DecorationSet.empty,
  };
}

export interface SearchSnapshot {
  activeIndex: number; // 0-based；-1 表示无匹配
  total: number;
}

export function setEditorSearch(view: EditorView, query: string, caseSensitive = false, activeIndex?: number): SearchSnapshot {
  view.dispatch(view.state.tr.setMeta(searchPluginKey, { type: 'setQuery', query, caseSensitive, activeIndex }));
  return getEditorSearchSnapshot(view.state);
}

export function getEditorSearchSnapshot(state: EditorState): SearchSnapshot {
  const s = readState(state);
  return { activeIndex: s.activeIndex, total: s.matches.length };
}

export function jumpEditorSearch(view: EditorView, direction: 1 | -1): SearchSnapshot {
  const s = readState(view.state);
  if (s.matches.length === 0) return { activeIndex: -1, total: 0 };
  const next = (s.activeIndex + direction + s.matches.length) % s.matches.length;
  const m = s.matches[next]!;
  const tr = view.state.tr
    .setMeta(searchPluginKey, { type: 'setActive', activeIndex: next })
    .setSelection(TextSelection.create(view.state.doc, m.from, m.to))
    .scrollIntoView();
  view.dispatch(tr);
  return { activeIndex: next, total: s.matches.length };
}

export function jumpEditorSearchTo(view: EditorView, index: number): SearchSnapshot {
  const s = readState(view.state);
  if (s.matches.length === 0 || index < 0 || index >= s.matches.length) return getEditorSearchSnapshot(view.state);
  const m = s.matches[index]!;
  view.dispatch(
    view.state.tr
      .setMeta(searchPluginKey, { type: 'setActive', activeIndex: index })
      .setSelection(TextSelection.create(view.state.doc, m.from, m.to))
      .scrollIntoView(),
  );
  return { activeIndex: index, total: s.matches.length };
}

export function replaceActiveEditorMatch(view: EditorView, replacement: string): SearchSnapshot {
  const s = readState(view.state);
  const m = s.matches[s.activeIndex];
  if (!m || !s.query) return { activeIndex: s.activeIndex, total: s.matches.length };
  let tr = view.state.tr;
  tr = replacement
    ? tr.replaceWith(m.from, m.to, view.state.schema.text(replacement))
    : tr.delete(m.from, m.to);
  tr.setMeta(searchPluginKey, { type: 'setQuery', query: s.query, caseSensitive: s.caseSensitive, activeIndex: s.activeIndex });
  view.dispatch(tr);
  return getEditorSearchSnapshot(view.state);
}

export function replaceAllEditorMatches(view: EditorView, query: string, caseSensitive: boolean, replacement: string): number {
  const matches = findMatchesInDoc(view.state.doc, query, caseSensitive);
  if (!query || matches.length === 0) return 0;
  let tr = view.state.tr;
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i]!;
    tr = replacement
      ? tr.replaceWith(m.from, m.to, view.state.schema.text(replacement))
      : tr.delete(m.from, m.to);
  }
  tr.setMeta(searchPluginKey, { type: 'setQuery', query, caseSensitive, activeIndex: 0 });
  view.dispatch(tr);
  return matches.length;
}

export function clearEditorSearch(view: EditorView): void {
  if (view.isDestroyed) return;
  view.dispatch(view.state.tr.setMeta(searchPluginKey, { type: 'clear' }));
}
