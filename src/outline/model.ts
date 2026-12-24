import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import { toString as mdastToString } from 'mdast-util-to-string';
import type { Node } from '@milkdown/prose/model';

export interface HeadingItem {
  id: string;
  level: number;
  text: string;
  /** 可视化模式下为 ProseMirror 节点位置；源码模式下为字符偏移 */
  target: number;
}

export interface OutlineNode extends HeadingItem {
  children: OutlineNode[];
}

export function extractHeadingsFromMarkdown(markdown: string): HeadingItem[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  const items: HeadingItem[] = [];
  visit(tree, 'heading', (node) => {
    const n = node as unknown as {
      depth: number;
      position?: { start: { offset?: number } };
      children?: unknown[];
    };
    if (n.depth < 1 || n.depth > 6) return;
    const offset = n.position?.start.offset ?? 0;
    const text = (n.children ? mdastToString(node as never) : '').trim();
    items.push({
      id: `h-off-${offset}-${items.length}`,
      level: n.depth,
      text: text || '（空标题）',
      target: offset,
    });
  });
  return items;
}

export function extractHeadingsFromProseMirror(doc: Node): HeadingItem[] {
  const items: HeadingItem[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') return true;
    const level = Number(node.attrs.level ?? 1);
    if (level < 1 || level > 6) return false;
    items.push({
      id: `h-pos-${pos}`,
      level,
      text: node.textContent.trim() || '（空标题）',
      target: pos,
    });
    return false;
  });
  return items;
}

export function buildOutlineTree(items: HeadingItem[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const item of items) {
    const node: OutlineNode = { ...item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.level >= item.level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1]!.children.push(node);
    }
    stack.push(node);
  }
  return roots;
}

export function pickActiveHeading(
  items: Array<{ id: string; top: number }>,
  scrollTop: number,
  viewportHeight: number,
  bias = 80,
  maxScrollTop?: number,
): string | null {
  if (items.length === 0) return null;
  if (maxScrollTop !== undefined && maxScrollTop > 0 && scrollTop >= maxScrollTop - 2) {
    return items[items.length - 1]!.id;
  }
  const threshold = scrollTop + bias;
  let active = items[0]!.id;
  for (const item of items) {
    if (item.top <= threshold) active = item.id;
    else break;
  }
  void viewportHeight;
  return active;
}
