import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveCoordinator, type SaveIO, type WriteRequest } from '../../src/document/saveCoordinator';
import { DocumentSession } from '../../src/document/session';
import type { FileErrorShape, RecoveryDraft, WriteFileResult } from '../../src/types/document';

interface FakeWriteCall {
  req: WriteRequest;
  resolve: (res: WriteFileResult) => void;
  reject: (err: FileErrorShape) => void;
}

function setup(initialText = '初始\n', path: string | null = '/tmp/test.md') {
  const session = DocumentSession.createUntitled(initialText);
  if (path) {
    session.replaceFromDisk({
      path,
      text: initialText,
      bom: false,
      eol: 'lf',
      preferredEol: 'lf',
      readonly: false,
      fingerprint: { size: initialText.length, mtimeMs: 1, sha256: '0'.repeat(64) },
    });
  }
  const writes: FakeWriteCall[] = [];
  const drafts: RecoveryDraft[] = [];
  const deletedDrafts: string[] = [];
  const errors: FileErrorShape[] = [];
  const statuses: string[] = [];
  let conflictCount = 0;

  const io: SaveIO = {
    writeFile: (req) =>
      new Promise<WriteFileResult>((resolve, reject) => {
        writes.push({ req, resolve, reject });
      }),
    saveDraft: async (draft) => {
      drafts.push({ ...draft, updatedAtMs: drafts.length + 1 } as RecoveryDraft);
    },
    deleteDraft: async (id) => {
      deletedDrafts.push(id);
    },
  };

  const coordinator = new SaveCoordinator(session, {
    io,
    autosaveDelayMs: 800,
    onStatusChange: (s) => statuses.push(s.state),
    onWriteError: (err) => errors.push(err),
    onConflict: () => {
      conflictCount += 1;
    },
  });

  const respondOk = (call: FakeWriteCall) => {
    const bytes = new TextEncoder().encode(call.req.text).length;
    call.resolve({
      path: call.req.path,
      bytesWritten: bytes,
      fingerprint: { size: bytes, mtimeMs: 1000 + writes.indexOf(call), sha256: '1'.repeat(64) },
    });
  };

  return { session, coordinator, writes, drafts, deletedDrafts, errors, statuses, respondOk, getConflictCount: () => conflictCount };
}

describe('SaveCoordinator 保存协调器', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('未编辑文件调用 saveNow 或经过自动保存计时都不会触发写盘', async () => {
    const h = setup('从未修改\n');
    expect(await h.coordinator.saveNow()).toBe(true);
    expect(h.writes.length).toBe(0);
    h.coordinator.notifyContentChanged();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.writes.length).toBe(0);
    expect(h.drafts.length).toBe(0);
  });

  it('有路径且修改的文档在停止编辑 800ms 后自动保存；连续输入会重置计时', async () => {
    const h = setup();
    h.session.setText('第一次修改');
    h.coordinator.notifyContentChanged();
    await vi.advanceTimersByTimeAsync(500);
    h.session.setText('第一次修改第二次');
    h.coordinator.notifyContentChanged();
    await vi.advanceTimersByTimeAsync(799);
    expect(h.writes.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.writes.length).toBe(1);
    expect(h.writes[0]!.req.text).toBe('第一次修改第二次\n'); // 保留原文件末尾换行约定
    h.respondOk(h.writes[0]!);
    await vi.runAllTimersAsync();
    expect(h.session.isDirty).toBe(false);
  });

  it('保存请求串行化：慢写入未结束时新保存不并发，且旧快照完成不会把新编辑误标为已保存', async () => {
    const h = setup();
    h.session.setText('版本 A');
    const p1 = h.coordinator.saveNow();
    expect(h.writes.length, '前一次未结束不得并发写盘').toBe(1);

    h.session.setText('版本 A+B');
    const p2 = h.coordinator.saveNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.writes.length).toBe(1);

    // 第一次（旧快照）落盘完成
    h.respondOk(h.writes[0]!);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.session.isDirty, '新输入尚未写入，必须保持未保存状态').toBe(true);

    // 队列自动跟进最新快照写入
    expect(h.writes.length).toBe(2);
    expect(h.writes[1]!.req.text).toBe('版本 A+B\n');
    h.respondOk(h.writes[1]!);

    expect(await p1).toBe(true);
    expect(await p2).toBe(true);
    expect(h.session.isDirty).toBe(false);
  });

  it('外部修改冲突：进入 conflict 状态、暂停自动保存、保留 dirty，显式覆盖后恢复', async () => {
    const h = setup();
    h.session.setText('本地修改');
    const p = h.coordinator.saveNow();
    h.writes[0]!.reject({ kind: 'conflict', current: { size: 99, mtimeMs: 999, sha256: 'f'.repeat(64) } });
    expect(await p).toBe(false);
    expect(h.getConflictCount()).toBe(1);
    expect(h.session.isDirty).toBe(true);
    expect(h.session.conflicted).toBe(true);

    // 冲突未解决时自动保存不得继续覆盖或循环重试
    h.session.setText('本地修改（又编辑）');
    h.coordinator.notifyContentChanged();
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.writes.length).toBe(1);
    // 但恢复副本仍写入，防止内容丢失
    expect(h.drafts.length).toBeGreaterThan(0);

    // 用户确认覆盖
    const forcePromise = h.coordinator.saveNow(true);
    expect(h.writes.length).toBe(2);
    expect(h.writes[1]!.req.force).toBe(true);
    h.respondOk(h.writes[1]!);
    expect(await forcePromise).toBe(true);
    expect(h.session.conflicted).toBe(false);
    expect(h.session.isDirty).toBe(false);
  });

  it('写入失败：保持 dirty、回调错误、写入恢复草稿，且不在无新编辑时无限自动重试', async () => {
    const h = setup();
    h.session.setText('重要内容');
    h.coordinator.notifyContentChanged();
    await vi.advanceTimersByTimeAsync(800);
    expect(h.writes.length).toBe(1);
    h.writes[0]!.reject({ kind: 'permissionDenied', message: '文件只读' });
    await vi.runOnlyPendingTimersAsync();

    expect(h.errors.length, '失败后不得无退避死循环重试').toBe(1);
    expect(h.session.isDirty).toBe(true);
    expect(h.drafts.some((d) => d.text === '重要内容')).toBe(true);

    await vi.advanceTimersByTimeAsync(10000);
    expect(h.writes.length).toBe(1);
  });

  it('未命名文档只写恢复草稿不调用正式写盘；saveAs 写新路径并清除恢复草稿', async () => {
    const h = setup('草稿文字', null);
    expect(h.session.draftId).toBeTruthy();
    const draftId = h.session.draftId;
    h.coordinator.notifyContentChanged();
    await vi.advanceTimersByTimeAsync(800);
    expect(h.writes.length).toBe(0);
    expect(h.drafts.some((d) => d.text === '草稿文字')).toBe(true);

    const p = h.coordinator.saveAs('/tmp/中文 新文件.md');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.writes.length).toBe(1);
    expect(h.writes[0]!.req.path).toBe('/tmp/中文 新文件.md');
    h.respondOk(h.writes[0]!);
    expect(await p).toBe(true);
    expect(h.session.path).toBe('/tmp/中文 新文件.md');
    expect(h.session.isDirty).toBe(false);
    expect(h.deletedDrafts).toContain(draftId);
  });

  it('换行与 BOM 按会话参数传递（混合换行使用 preferredEol）', async () => {
    const h = setup();
    h.session.replaceFromDisk({
      path: '/tmp/c.md',
      text: 'a\nb',
      bom: true,
      eol: 'mixed',
      preferredEol: 'crlf',
      readonly: false,
      fingerprint: { size: 6, mtimeMs: 1, sha256: '2'.repeat(64) },
    });
    h.session.setText('a\nb\nc');
    const p = h.coordinator.saveNow();
    expect(h.writes[0]!.req.bom).toBe(true);
    expect(h.writes[0]!.req.eol).toBe('crlf');
    h.respondOk(h.writes[0]!);
    expect(await p).toBe(true);
  });
});
