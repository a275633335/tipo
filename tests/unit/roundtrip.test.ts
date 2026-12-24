import { afterEach, describe, expect, it } from 'vitest';
import { createHeadlessEngine } from '../../src/editor/headless';

describe('Milkdown 无头内核：往返序列化与源码保留', () => {
  const engines: Array<{ destroy: () => Promise<void> }> = [];
  afterEach(async () => {
    while (engines.length) await engines.pop()!.destroy();
  });

  it('纯 CommonMark + GFM 语义往返不丢失节点', async () => {
    const md = [
      '# 一级标题',
      '',
      '段落 **粗体** *斜体* ~~删除~~ `code` [链接](https://example.com)。',
      '',
      '- 无序一',
      '  - 嵌套',
      '- [x] 任务完成',
      '- [ ] 任务未完成',
      '',
      '1. 有序一',
      '2. 有序二',
      '',
      '> 引用内容',
      '> 第二行',
      '',
      '---',
      '',
      '| 名称 | 值 |',
      '| :--- | ---: |',
      '| a | 1 |',
      '',
      '```js',
      'console.log("# 注释不是标题");',
      '```',
      '',
    ].join('\n');

    const engine = await createHeadlessEngine(md, { preserveSource: false });
    engines.push(engine);
    const out = engine.getMarkdown();
    const { assessRoundtrip } = await import('../../src/document/compatibility');
    const report = assessRoundtrip(md, out);
    expect(report.reasons).toEqual([]);
    expect(report.safe).toBe(true);
  });

  it('YAML front matter 往返不丢失且保留围栏格式', async () => {
    const md = '---\ntitle: 示例\ndraft: false\n---\n\n# 正文标题\n\n内容\n';
    const engine = await createHeadlessEngine(md, { preserveSource: false });
    engines.push(engine);
    const out = engine.getMarkdown();
    expect(out.startsWith('---\n')).toBe(true);
    expect(out).toContain('title: 示例');
    expect(out).toContain('draft: false');
  });

  it('行内公式与块级公式经 remark-math 往返保留源码', async () => {
    const md = '爱因斯坦公式 $E = mc^2$ 很著名。\n\n$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$\n';
    const engine = await createHeadlessEngine(md, { preserveSource: false });
    engines.push(engine);
    const out = engine.getMarkdown();
    expect(out).toContain('$E = mc^2$');
    expect(out.replace(/\s+/g, ' ')).toContain('\\int_0^1 x^2 dx = \\frac{1}{3}');
    const { assessRoundtrip } = await import('../../src/document/compatibility');
    expect(assessRoundtrip(md, out).safe).toBe(true);
  });

  it('开启 preserveSource 时，未编辑文档序列化返回逐字节原文', async () => {
    const quirky = [
      'Setext 标题',
      '==========',
      '',
      '* 使用星号列表',
      '* 第二项',
      '',
      '~~~python',
      '# 代码里的井号',
      '~~~',
      '',
      '参考式[链接][ref] 与硬换行  ',
      '下一行',
      '',
      '[ref]: https://example.com "标题"',
      '',
      '',
    ].join('\n');
    const engine = await createHeadlessEngine(quirky, { preserveSource: true });
    engines.push(engine);
    expect(engine.getMarkdown()).toBe(quirky);
  });

  it('脚注与 Mermaid 代码块源码完整保留', async () => {
    const md = '流程图如下：\n\n```mermaid\ngraph TD;\n  A[开始] --> B{判断};\n```\n\n见脚注[^a]。\n\n[^a]: 说明。\n';
    const engine = await createHeadlessEngine(md, { preserveSource: false });
    engines.push(engine);
    const out = engine.getMarkdown();
    expect(out).toContain('graph TD;');
    expect(out).toContain('A[开始] --> B{判断};');
    const { assessRoundtrip } = await import('../../src/document/compatibility');
    expect(assessRoundtrip(md, out).safe).toBe(true);
  });
});
