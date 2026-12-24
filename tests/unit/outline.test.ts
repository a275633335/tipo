// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Schema } from '@milkdown/prose/model';
import {
  buildOutlineTree,
  extractHeadingsFromMarkdown,
  extractHeadingsFromProseMirror,
  pickActiveHeading,
} from '../../src/outline/model';

describe('文档大纲模型（基于 AST / ProseMirror 树，非正则）', () => {
  it('Markdown AST 提取 H1–H6，忽略代码块与缩进代码中的伪标题，跳过注释', () => {
    const md = [
      '# 标题一',
      '',
      '```markdown',
      '# 代码块里的大标题',
      '## 也是假的',
      '```',
      '',
      '## 子标题 **粗体** 与 `代码`',
      '',
      '    # 缩进代码块伪标题',
      '',
      '###### 六级标题',
      '',
      '####### 七个井号不是标题',
      '',
    ].join('\n');

    const items = extractHeadingsFromMarkdown(md);
    expect(items.map((i) => i.level)).toEqual([1, 2, 6]);
    expect(items.map((i) => i.text)).toEqual(['标题一', '子标题 粗体 与 代码', '六级标题']);
    expect(new Set(items.map((i) => i.id)).size).toBe(3);
  });

  it('重复标题拥有互不相同的稳定 id，层级树正确表达跳级与回退', () => {
    const items = [
      { id: 'a', level: 1, text: '重复', target: 10 },
      { id: 'b', level: 3, text: '跳级 H3', target: 30 },
      { id: 'c', level: 2, text: '重复', target: 50 },
      { id: 'd', level: 2, text: '第二个 H2', target: 80 },
    ];
    expect(items[0]!.id).not.toBe(items[2]!.id);
    const tree = buildOutlineTree(items);
    expect(tree.length).toBe(1);
    expect(tree[0]!.text).toBe('重复');
    expect(tree[0]!.children.map((n) => n.text)).toEqual(['跳级 H3', '重复', '第二个 H2']);
  });

  it('文档开头直接出现 H3 时作为顶层节点呈现，后续更深节点正确嵌套', () => {
    const tree = buildOutlineTree([
      { id: '1', level: 3, text: '开头 H3', target: 0 },
      { id: '2', level: 4, text: 'H4', target: 20 },
      { id: '3', level: 1, text: 'H1', target: 40 },
    ]);
    expect(tree.map((n) => n.text)).toEqual(['开头 H3', 'H1']);
    expect(tree[0]!.children[0]!.text).toBe('H4');
  });

  it('从 ProseMirror 文档树提取：重复标题按节点位置区分定位', () => {
    const schema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        heading: {
          group: 'block',
          content: 'text*',
          attrs: { level: { default: 1 } },
          toDOM: (n) => [`h${n.attrs.level}`, 0],
          parseDOM: [{ tag: 'h1' }],
        },
        paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] },
        text: {},
      },
    });
    const doc = schema.node('doc', null, [
      schema.node('heading', { level: 2 }, schema.text('同名')),
      schema.node('paragraph', null, schema.text('段落')),
      schema.node('heading', { level: 2 }, schema.text('同名')),
    ]);
    const items = extractHeadingsFromProseMirror(doc);
    expect(items.length).toBe(2);
    expect(items[0]!.id).not.toBe(items[1]!.id);
    expect(items[1]!.target).toBeGreaterThan(items[0]!.target);
  });

  it('滚动高亮：取滚动偏移线上方最近标题；顶部空白区高亮首个标题；无标题返回 null', () => {
    const list = [
      { id: 'a', top: 100 },
      { id: 'b', top: 400 },
      { id: 'c', top: 900 },
    ];
    expect(pickActiveHeading([], 0, 800)).toBeNull();
    expect(pickActiveHeading(list, 0, 800)).toBe('a');
    expect(pickActiveHeading(list, 200, 800)).toBe('a');
    expect(pickActiveHeading(list, 330, 800)).toBe('b');
    expect(pickActiveHeading(list, 2000, 800)).toBe('c');
  });
});

describe('滚动到底部时高亮最后一个章节（底部区块归属最后标题）', () => {
  it('当 scrollTop 到达最大滚动位置（maxScroll）时返回最后一个标题 id', () => {
    const list = [
      { id: 'a', top: 44 },
      { id: 'b', top: 3142 },
      { id: 'c', top: 6225 },
    ];
    // 底部内容不足一屏：最大可滚动到 5909，此时最后标题 c 位于距顶部 316px（> bias 80）
    expect(pickActiveHeading(list, 5909, 700, 80, 5909)).toBe('c');
    // 未到最大滚动位置仍按阅读线规则
    expect(pickActiveHeading(list, 3000, 700, 80, 5909)).toBe('a');
    expect(pickActiveHeading(list, 3100, 700, 80, 5909)).toBe('b');
  });
});
