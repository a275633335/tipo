import { describe, expect, it } from 'vitest';
import { buildOutlineTree, type HeadingItem } from '../../src/outline/model';
import { flattenVisibleOutline, toggleCollapsedPath } from '../../src/outline/treeState';

describe('大纲树折叠展开状态（按树路径稳定跟踪，重命名不丢失折叠）', () => {
  const items: HeadingItem[] = [
    { id: 'p10', level: 1, text: '第一章', target: 10 },
    { id: 'p20', level: 2, text: '第一节', target: 20 },
    { id: 'p30', level: 2, text: '第二节', target: 30 },
    { id: 'p40', level: 1, text: '第二章', target: 40 },
  ];

  it('默认全部展开；折叠顶层隐藏其全部子项而保留后续根节点', () => {
    const tree = buildOutlineTree(items);
    const all = flattenVisibleOutline(tree, new Set());
    expect(all.map((r) => r.node.text)).toEqual(['第一章', '第一节', '第二节', '第二章']);
    expect(all.map((r) => r.path)).toEqual(['0', '0.0', '0.1', '1']);
    expect(all[0]!.hasChildren).toBe(true);
    expect(all[1]!.hasChildren).toBe(false);

    const collapsed = new Set(['0']);
    const visible = flattenVisibleOutline(tree, collapsed);
    expect(visible.map((r) => r.node.text)).toEqual(['第一章', '第二章']);
    expect(visible[0]!.expanded).toBe(false);
  });

  it('toggleCollapsedPath 幂等切换且不修改原 Set', () => {
    const s = new Set(['0']);
    const next = toggleCollapsedPath(s, '0');
    expect(next.size).toBe(0);
    expect(s.has('0')).toBe(true);
    expect(toggleCollapsedPath(next, '0.1').has('0.1')).toBe(true);
  });

  it('标题文字修改（pos 变化）时按树路径仍保持折叠状态', () => {
    const modified = items.map((it) =>
      it.id === 'p20' ? { ...it, text: '第一节（改名）', id: 'p99', target: 99 } : it,
    );
    const visible = flattenVisibleOutline(buildOutlineTree(modified), new Set(['0']));
    expect(visible.map((r) => r.node.text)).toEqual(['第一章', '第二章']);
  });
});
