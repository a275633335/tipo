import { describe, expect, it } from 'vitest';
import { DocumentSession } from '../../src/document/session';
import type { ReadFileResult } from '../../src/types/document';

function sampleRead(overrides: Partial<ReadFileResult> = {}): ReadFileResult {
  return {
    path: '/tmp/a.md',
    text: '初始内容\n',
    bom: false,
    eol: 'lf',
    preferredEol: 'lf',
    readonly: false,
    fingerprint: { size: 13, mtimeMs: 100, sha256: 'a'.repeat(64) },
    ...overrides,
  };
}

describe('DocumentSession 文档会话', () => {
  it('从磁盘打开后未编辑：不 dirty，originalText 与 lastSavedText 相同', () => {
    const s = DocumentSession.fromReadResult(sampleRead());
    expect(s.path).toBe('/tmp/a.md');
    expect(s.isDirty).toBe(false);
    expect(s.isUnedited).toBe(true);
    expect(s.revision).toBe(0);
  });

  it('文本变化后 dirty 且 revision 递增；改回原文后 dirty 消除', () => {
    const s = DocumentSession.fromReadResult(sampleRead());
    s.setText('修改了\n');
    expect(s.isDirty).toBe(true);
    expect(s.revision).toBe(1);
    s.setText('修改了\n');
    expect(s.revision).toBe(1);
    s.setText('初始内容\n');
    expect(s.isDirty).toBe(false);
    expect(s.revision).toBe(2);
  });

  it('保存完成后仅更新 saved 快照；保存期间产生的新编辑不会被误标为已保存', () => {
    const s = DocumentSession.fromReadResult(sampleRead());
    s.setText('第一版修改');
    const snapRevision = s.revision;
    const snapText = s.currentText;

    // 写入进行中，用户又输入了新内容
    s.setText('第一版修改 + 新输入');

    const cleanNow = s.markSaved(
      { path: '/tmp/a.md', fingerprint: { size: 20, mtimeMs: 200, sha256: 'b'.repeat(64) } },
      { text: snapText, revision: snapRevision },
    );
    expect(cleanNow).toBe(false);
    expect(s.isDirty).toBe(true);
    expect(s.lastSavedText).toBe('第一版修改');
    expect(s.fingerprint?.sha256).toBe('b'.repeat(64));

    // 第二次写入最新快照后才变干净
    const cleanAfter2 = s.markSaved(
      { path: '/tmp/a.md', fingerprint: { size: 30, mtimeMs: 300, sha256: 'c'.repeat(64) } },
      { text: s.currentText, revision: s.revision },
    );
    expect(cleanAfter2).toBe(true);
    expect(s.isDirty).toBe(false);
  });

  it('换行与末尾换行符策略：混合换行使用 preferredEol，原文有末尾换行时写盘保留该约定', () => {
    const mixed = DocumentSession.fromReadResult(sampleRead({ eol: 'mixed', preferredEol: 'crlf', text: '第一行\n\n第二行\n' }));
    expect(mixed.effectiveEol).toBe('crlf');
    expect(mixed.endsWithNewline).toBe(true);
    // 写盘文本保留末尾换行，而内存文本不额外追加以免误判 dirty
    expect(mixed.textForDisk('第一行\n\n第二行改')).toBe('第一行\n\n第二行改\n');
    const crlf = DocumentSession.fromReadResult(sampleRead({ eol: 'crlf', preferredEol: 'crlf', text: 'a\nb' }));
    expect(crlf.effectiveEol).toBe('crlf');
    expect(crlf.endsWithNewline).toBe(false);
    expect(crlf.textForDisk('a\nb改')).toBe('a\nb改');
  });

  it('另存为更新路径与指纹；replaceFromDisk 重置修改状态并递增 revision', () => {
    const s = DocumentSession.createUntitled('未命名');
    expect(s.path).toBeNull();
    expect(s.isDirty).toBe(true);

    s.markSaved({ path: '/tmp/new.md', fingerprint: { size: 9, mtimeMs: 1, sha256: 'd'.repeat(64) } }, { text: '未命名', revision: s.revision });
    expect(s.path).toBe('/tmp/new.md');
    expect(s.isDirty).toBe(false);

    const prevRev = s.revision;
    s.replaceFromDisk(sampleRead({ path: '/tmp/new.md', text: '外部新版本' }));
    expect(s.currentText).toBe('外部新版本');
    expect(s.lastSavedText).toBe('外部新版本');
    expect(s.isDirty).toBe(false);
    expect(s.conflicted).toBe(false);
    expect(s.revision).toBe(prevRev + 1);
  });
});
