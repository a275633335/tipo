import { describe, expect, it } from 'vitest';
import { assessRoundtrip } from '../../src/document/compatibility';

describe('assessRoundtrip — AST 语义级往返安全判定', () => {
  it('格式差异（强调符、列表符、Setext 标题、末尾空行）不视为语义丢失', () => {
    const original = '*斜体* 和 **粗体**\n\n+ 项目一\n+ 项目二\n\n标题\n=====\n';
    const serialized = '_斜体_ 和 __粗体__\n\n- 项目一\n- 项目二\n\n# 标题\n';
    const report = assessRoundtrip(original, serialized);
    expect(report.safe).toBe(true);
    expect(report.reasons).toEqual([]);
  });

  it('支持 GFM 表格、任务列表、脚注、引用、代码围栏与 YAML front matter 的等价往返', () => {
    const md = [
      '---',
      'title: 测试文档',
      'tags: [a, b]',
      '---',
      '',
      '# 标题',
      '',
      '- [x] 已完成',
      '- [ ] 未完成',
      '',
      '| 列 A | 列 B |',
      '| :--- | ---: |',
      '| `a\\|b` | **粗** |',
      '',
      '> 引用 **重点**',
      '',
      '```ts meta="demo"',
      'const a = 1; // # 不是标题',
      '```',
      '',
      '脚注引用[^note]',
      '',
      '[^note]: 这是脚注内容。',
      '',
    ].join('\n');
    // 构造一个语义等价但语法规范化的序列化结果（含 fence meta 若保留）
    const serialized = md.replace(/- \[x\]/, '- [x]').replace('`a|b`', '`a\\|b`');
    const report = assessRoundtrip(md, serialized);
    expect(report.safe).toBe(true);
  });

  it('正文或节点被静默丢弃时判定为不安全，并给出中文原因', () => {
    const original = '第一段保留\n\n第二段重要内容\n';
    const serialized = '第一段保留\n';
    const report = assessRoundtrip(original, serialized);
    expect(report.safe).toBe(false);
    expect(report.reasons.length).toBeGreaterThan(0);
    expect(report.reasons.join(' ')).toContain('段落');
  });

  it('脚注引用或定义丢失时判定为不安全', () => {
    const original = '正文[^1]\n\n[^1]: 脚注说明\n';
    const lost = '正文\n';
    const report = assessRoundtrip(original, lost);
    expect(report.safe).toBe(false);
  });

  it('代码围栏 info 中的 meta 丢失时判定为不安全（如自定义代码块参数）', () => {
    const original = '```ts title="app.ts"\nconsole.log(1)\n```\n';
    const withoutMeta = '```ts\nconsole.log(1)\n```\n';
    expect(assessRoundtrip(original, withoutMeta).safe).toBe(false);
    expect(assessRoundtrip(original, withoutMeta).reasons.join(' ')).toContain('代码');
  });

  it('未知自定义指令（如 :::warning 容器）被展开丢失时判定不安全并给出节点线索', () => {
    const original = ':::warning\n注意内容\n:::\n';
    const broken = '注意内容\n';
    expect(assessRoundtrip(original, broken).safe).toBe(false);
  });

  it('链接 URL、图片 alt、表格对齐、数学内容改变均视为不安全', () => {
    expect(assessRoundtrip('[链接](https://a.com)', '[链接](https://evil.com)').safe).toBe(false);
    expect(assessRoundtrip('![图](a.png)', '![别的](a.png)').safe).toBe(false);
    expect(assessRoundtrip('| a |\n| :-: |\n', '| a |\n| --- |\n').safe).toBe(false);
    expect(assessRoundtrip('$a+b$\n', '$a-b$\n').safe).toBe(false);
  });

  it('原始 HTML 节点内容保留时视为安全，篡改时视为不安全', () => {
    const html = '前文\n\n<div class="note" data-x="1">\n原始 HTML\n</div>\n\n后文\n';
    expect(assessRoundtrip(html, html + '\n').safe).toBe(true);
    expect(assessRoundtrip(html, '前文\n\n后文\n').safe).toBe(false);
  });
});
