import type { OutlineNode } from './model';

export interface VisibleOutlineRow {
  node: OutlineNode;
  path: string;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

export function flattenVisibleOutline(tree: OutlineNode[], collapsedPaths: ReadonlySet<string>): VisibleOutlineRow[] {
  const rows: VisibleOutlineRow[] = [];
  const walk = (nodes: OutlineNode[], parentPath: string, depth: number) => {
    nodes.forEach((node, index) => {
      const path = parentPath ? `${parentPath}.${index}` : String(index);
      const hasChildren = node.children.length > 0;
      const expanded = hasChildren && !collapsedPaths.has(path);
      rows.push({ node, path, depth, hasChildren, expanded });
      if (expanded) walk(node.children, path, depth + 1);
    });
  };
  walk(tree, '', 0);
  return rows;
}

export function toggleCollapsedPath(current: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(current);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}
