import type { Node as ProseNode } from '@milkdown/prose/model';

export interface MatchRange {
  from: number;
  to: number;
}

export function findAllMatches(text: string, query: string, caseSensitive = false): MatchRange[] {
  if (!query) return [];
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const out: MatchRange[] = [];
  let index = haystack.indexOf(needle, 0);
  while (index !== -1) {
    out.push({ from: index, to: index + needle.length });
    index = haystack.indexOf(needle, index + needle.length);
  }
  return out;
}

export function findMatchesInDoc(doc: ProseNode, query: string, caseSensitive = false): MatchRange[] {
  if (!query) return [];
  const out: MatchRange[] = [];

  const collectRun = (segments: Array<{ absPos: number; text: string }>) => {
    if (segments.length === 0) return;
    let text = '';
    const boundary: number[] = [];
    for (const seg of segments) {
      for (let i = 0; i < seg.text.length; i++) {
        boundary.push(seg.absPos + i);
        text += seg.text[i];
      }
    }
    const last = segments[segments.length - 1]!;
    boundary.push(last.absPos + last.text.length);
    for (const m of findAllMatches(text, query, caseSensitive)) {
      out.push({ from: boundary[m.from]!, to: boundary[m.to]! });
    }
  };

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let run: Array<{ absPos: number; text: string }> = [];
    let childPos = pos + 1;
    node.forEach((child) => {
      if (child.isText && child.text) {
        const last = run[run.length - 1];
        if (last && last.absPos + last.text.length === childPos) {
          last.text += child.text;
        } else {
          collectRun(run);
          run = [{ absPos: childPos, text: child.text }];
        }
      } else {
        collectRun(run);
        run = [];
      }
      childPos += child.nodeSize;
    });
    collectRun(run);
    return false;
  });

  return out;
}
