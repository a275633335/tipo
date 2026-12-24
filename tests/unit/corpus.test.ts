import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHeadlessEngine, type HeadlessEngine } from '../../src/editor/headless';
import { assessRoundtrip } from '../../src/document/compatibility';

const corpusDir = join(process.cwd(), 'tests/corpus');
const files = readdirSync(corpusDir).filter((f) => f.endsWith('.md')).sort();

describe('真实磁盘语料往返验证（tests/corpus）', () => {
  const engines: HeadlessEngine[] = [];
  afterEach(async () => {
    while (engines.length) await engines.pop()!.destroy();
  });

  it('语料覆盖全部预期类别（8 份文件）', () => {
    expect(files.length).toBe(8);
  });

  for (const file of files) {
    it(`${file}：开启 preserveSource 时未编辑序列化逐字节保留原文`, async () => {
      const raw = readFileSync(join(corpusDir, file));
      const bom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
      const payload = bom ? raw.subarray(3) : raw;
      const originalLf = payload.toString('utf8').replace(/\r\n/g, '\n');

      const engine = await createHeadlessEngine(originalLf, { preserveSource: true });
      engines.push(engine);
      expect(engine.getMarkdown()).toBe(originalLf);
    });
  }

  for (const file of files.filter((f) => f !== '07-conservative-nesting.md')) {
    it(`${file}：标准序列化器往返也保持 AST 语义等价`, async () => {
      const raw = readFileSync(join(corpusDir, file));
      const payload = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? raw.subarray(3) : raw;
      const originalLf = payload.toString('utf8').replace(/\r\n/g, '\n');

      const engine = await createHeadlessEngine(originalLf, { preserveSource: false });
      engines.push(engine);
      const out = engine.getMarkdown();
      const report = assessRoundtrip(originalLf, out);
      expect(report.reasons).toEqual([]);
      expect(report.safe).toBe(true);
    });
  }

  it('07-conservative-nesting.md：标准序列化会改变嵌套顺序，AST 门禁如实检出并保守拦截', async () => {
    const md = readFileSync(join(corpusDir, '07-conservative-nesting.md'), 'utf8');
    const engine = await createHeadlessEngine(md, { preserveSource: false });
    engines.push(engine);
    const out = engine.getMarkdown();
    const report = assessRoundtrip(md, out);
    expect(report.safe).toBe(false);
    expect(report.reasons.length).toBeGreaterThan(0);
  });
});
