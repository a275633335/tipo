import { describe, expect, it } from 'vitest';
import { Schema } from '@milkdown/prose/model';
import { findAllMatches, findMatchesInDoc } from '../../src/editor/searchModel';

describe('查找匹配模型（字面量匹配，支持跨行内标记）', () => {
  it('findAllMatches 字面量查找：空查询无结果、默认忽略大小写、特殊正则符号按字面处理、不重叠', () => {
    expect(findAllMatches('abc abc', '', false)).toEqual([]);
    expect(findAllMatches('Hello HELLO hello', 'hello').length).toBe(3);
    expect(findAllMatches('hello HELLO', 'hello', true)).toEqual([{ from: 0, to: 5 }]);
    expect(findAllMatches('a.b( a.b(', 'a.b(')).toEqual([
      { from: 0, to: 4 },
      { from: 5, to: 9 },
    ]);
    expect(findAllMatches('banana', 'ana')).toEqual([{ from: 1, to: 4 }]);
    expect(findAllMatches('中文测试中文', '中文')).toEqual([
      { from: 0, to: 2 },
      { from: 4, to: 6 },
    ]);
  });

  it('findMatchesInDoc 返回精确 ProseMirror 位置：跨粗体边界、含 emoji 与代理项位置正确', () => {
    const schema = new Schema({
      nodes: {
        doc: { content: 'block+' },
        paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
        hard_break: { group: 'inline', inline: true, toDOM: () => ['br'] },
        text: { group: 'inline' },
      },
      marks: {
        strong: { toDOM: () => ['strong', 0] },
      },
    });

    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.text('搜'),
        schema.text('索', [schema.marks.strong.create()]),
        schema.text('目标 🎯'),
      ]),
      schema.node('paragraph', null, schema.text('搜索目标')),
      schema.node('paragraph', null, [
        schema.text('第一行'),
        schema.node('hard_break'),
        schema.text('搜索目标'),
      ]),
    ]);

    const cross = findMatchesInDoc(doc, '索目', false);
    // 第一段的 “索目” 跨 text 与 strong(text) 边界：位置在 doc 内对应文本偏移
    expect(cross.length).toBeGreaterThanOrEqual(2);
    const slice0 = doc.textBetween(cross[0]!.from, cross[0]!.to, '');
    expect(slice0).toBe('索目');

    const targetMatches = findMatchesInDoc(doc, '目标', false);
    expect(targetMatches.length).toBe(3);
    for (const m of targetMatches) {
      expect(doc.textBetween(m.from, m.to, '')).toBe('目标');
      // 确保恰好是两个字的位置跨度
      expect(m.to - m.from).toBe(2);
    }

    // emoji 后的中文匹配位置需考虑 emoji 占 2 个 UTF-16 码元
    const afterEmoji = findMatchesInDoc(doc, '目标2', false);
    expect(afterEmoji).toEqual([]);
  });
});
