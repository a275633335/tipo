import { EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo as cmUndo, redo as cmRedo } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { markdown } from '@codemirror/lang-markdown';
import { findAllMatches, type MatchRange } from '../editor/searchModel';

const setQueryEffect = StateEffect.define<{ query: string; caseSensitive: boolean }>();
const setActiveEffect = StateEffect.define<number>();

interface CmSearchState {
  query: string;
  caseSensitive: boolean;
  matches: MatchRange[];
  activeIndex: number;
  decorations: DecorationSet;
}

const EMPTY_DECOS = Decoration.none;

function computeDecorations(matches: MatchRange[], activeIndex: number): DecorationSet {
  if (matches.length === 0) return EMPTY_DECOS;
  const ranges = matches.map((m, i) =>
    Decoration.mark({
      class: i === activeIndex ? 'md-search-match md-search-match-active cm-search-match' : 'md-search-match cm-search-match',
    }).range(m.from, m.to),
  );
  return Decoration.set(ranges, true);
}

const cmSearchField = StateField.define<CmSearchState>({
  create() {
    return { query: '', caseSensitive: false, matches: [], activeIndex: -1, decorations: EMPTY_DECOS };
  },
  update(value, tr) {
    let { query, caseSensitive, matches, activeIndex } = value;
    let queryChanged = false;
    for (const eff of tr.effects) {
      if (eff.is(setQueryEffect)) {
        query = eff.value.query;
        caseSensitive = eff.value.caseSensitive;
        activeIndex = 0;
        queryChanged = true;
      } else if (eff.is(setActiveEffect)) {
        activeIndex = eff.value;
      }
    }
    if (!query) {
      return { query: '', caseSensitive, matches: [], activeIndex: -1, decorations: EMPTY_DECOS };
    }
    if (queryChanged || tr.docChanged) {
      matches = findAllMatches(tr.state.doc.toString(), query, caseSensitive);
    }
    if (matches.length === 0) activeIndex = -1;
    else activeIndex = Math.max(0, Math.min(activeIndex, matches.length - 1));
    return {
      query,
      caseSensitive,
      matches,
      activeIndex,
      decorations: computeDecorations(matches, activeIndex),
    };
  },
  provide(field) {
    return EditorView.decorations.from(field, (s) => s.decorations);
  },
});

function searchSnapshot(view: EditorView): { activeIndex: number; total: number } {
  const s = view.state.field(cmSearchField);
  return { activeIndex: s.activeIndex, total: s.matches.length };
}

const sourceHighlightStyle = HighlightStyle.define([
  { tag: t.heading, color: 'var(--tok-heading)', fontWeight: '600' },
  { tag: t.strong, color: 'var(--fg)', fontWeight: '700' },
  { tag: t.emphasis, color: 'var(--fg)', fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--muted-fg)' },
  { tag: t.link, color: 'var(--tok-link)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--tok-link)' },
  { tag: t.monospace, color: 'var(--tok-string)' },
  { tag: t.quote, color: 'var(--tok-quote)' },
  { tag: t.processingInstruction, color: 'var(--tok-meta)' },
  { tag: t.meta, color: 'var(--tok-meta)' },
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword], color: 'var(--tok-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--tok-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--tok-number)' },
  { tag: t.comment, color: 'var(--tok-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.className, t.typeName], color: 'var(--tok-function)' },
  { tag: t.propertyName, color: 'var(--tok-attr)' },
  { tag: [t.punctuation, t.separator], color: 'var(--tok-punct)' },
]);

const sourceTheme = EditorView.theme({
  '&': {
    fontSize: '13.5px',
    height: '100%',
    backgroundColor: 'var(--bg)',
    color: 'var(--fg)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.8',
    overflow: 'auto',
  },
  '.cm-content': {
    padding: '32px 40px 40vh 24px',
    caretColor: 'var(--fg)',
    whiteSpace: 'pre-wrap',
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg)',
    color: 'var(--muted-fg)',
    border: 'none',
    borderRight: '1px solid var(--border)',
    opacity: '0.85',
    paddingLeft: '10px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '36px',
    padding: '0 14px 0 8px',
    fontSize: '12px',
    fontFamily: 'var(--font-mono)',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 6%, transparent)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--fg)',
    fontWeight: '600',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent) !important',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--fg)',
  },
  '&.cm-focused': {
    outline: 'none',
  },
});

export interface SourceEditorOptions {
  parent: HTMLElement;
  initialText?: string;
  onChange?: (text: string) => void;
}

export class SourceEditor {
  readonly view: EditorView;
  private programmatic = false;

  constructor(options: SourceEditorOptions) {
    const state = EditorState.create({
      doc: options.initialText ?? '',
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        syntaxHighlighting(sourceHighlightStyle, { fallback: true }),
        markdown(),
        cmSearchField,
        sourceTheme,
        EditorView.lineWrapping,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !this.programmatic) {
            options.onChange?.(update.state.doc.toString());
          }
        }),
      ],
    });
    this.view = new EditorView({ state, parent: options.parent });
  }

  getText(): string {
    return this.view.state.doc.toString();
  }

  setText(text: string, opts: { addToHistory?: boolean } = {}): void {
    if (this.getText() === text) return;
    this.programmatic = true;
    try {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: text },
        annotations: opts.addToHistory === false ? Transaction.addToHistory.of(false) : [],
      });
    } finally {
      this.programmatic = false;
    }
  }

  focus(): void {
    this.view.focus();
  }

  undo(): boolean {
    return cmUndo(this.view);
  }

  redo(): boolean {
    return cmRedo(this.view);
  }

  getSelection(): { from: number; to: number } {
    const { from, to } = this.view.state.selection.main;
    return { from, to };
  }

  setSelectionRange(from: number, to: number): void {
    const len = this.view.state.doc.length;
    const a = Math.max(0, Math.min(len, from));
    const b = Math.max(0, Math.min(len, to));
    this.view.dispatch({ selection: { anchor: a, head: b } });
  }

  getScrollTop(): number {
    return this.view.scrollDOM.scrollTop;
  }

  setScrollTop(top: number): void {
    this.view.scrollDOM.scrollTop = top;
  }

  scrollToOffset(offset: number): void {
    const pos = Math.max(0, Math.min(this.view.state.doc.length, offset));
    this.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 32 }) });
  }

  setSearch(query: string, caseSensitive: boolean): { activeIndex: number; total: number } {
    this.view.dispatch({ effects: setQueryEffect.of({ query, caseSensitive }) });
    return this.jumpToCurrentAfterDispatch();
  }

  private jumpToCurrentAfterDispatch(): { activeIndex: number; total: number } {
    const s = this.view.state.field(cmSearchField);
    if (s.activeIndex >= 0 && s.matches[s.activeIndex]) {
      const m = s.matches[s.activeIndex]!;
      this.view.dispatch({
        selection: { anchor: m.from, head: m.to },
        effects: EditorView.scrollIntoView(m.from, { y: 'center', yMargin: 80 }),
      });
    }
    return searchSnapshot(this.view);
  }

  stepSearch(direction: 1 | -1): { activeIndex: number; total: number } {
    const s = this.view.state.field(cmSearchField);
    if (s.matches.length === 0) return { activeIndex: -1, total: 0 };
    const next = (s.activeIndex + direction + s.matches.length) % s.matches.length;
    this.view.dispatch({ effects: setActiveEffect.of(next) });
    return this.jumpToCurrentAfterDispatch();
  }

  replaceCurrentSearch(replacement: string): { activeIndex: number; total: number } {
    const s = this.view.state.field(cmSearchField);
    const m = s.matches[s.activeIndex];
    if (!m) return { activeIndex: -1, total: s.matches.length };
    const nextActive = Math.min(s.activeIndex, s.matches.length - 1);
    this.view.dispatch({
      changes: { from: m.from, to: m.to, insert: replacement },
      effects: [
        setQueryEffect.of({ query: s.query, caseSensitive: s.caseSensitive }),
        setActiveEffect.of(nextActive),
      ],
    });
    return this.jumpToCurrentAfterDispatch();
  }

  replaceAllSearch(replacement: string): number {
    const s = this.view.state.field(cmSearchField);
    if (!s.query || s.matches.length === 0) return 0;
    const changes = s.matches.map((m) => ({ from: m.from, to: m.to, insert: replacement }));
    this.view.dispatch({
      changes,
      effects: setQueryEffect.of({ query: s.query, caseSensitive: s.caseSensitive }),
    });
    return changes.length;
  }

  clearSearch(): void {
    this.view.dispatch({ effects: setQueryEffect.of({ query: '', caseSensitive: false }) });
  }

  getSearchSnapshot(): { activeIndex: number; total: number } {
    return searchSnapshot(this.view);
  }

  destroy(): void {
    this.view.destroy();
  }
}
