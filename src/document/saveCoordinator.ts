import type { DocumentSession } from './session';
import type {
  ConcreteEol,
  FileErrorShape,
  FileFingerprint,
  RecoveryDraft,
  WriteFileResult,
} from '../types/document';

export interface WriteRequest {
  path: string;
  text: string;
  bom: boolean;
  eol: ConcreteEol;
  preferredEol: ConcreteEol;
  expected: FileFingerprint | null;
  force: boolean;
}

export type DraftPayload = Omit<RecoveryDraft, 'updatedAtMs'>;

export interface SaveIO {
  writeFile(req: WriteRequest): Promise<WriteFileResult>;
  saveDraft(draft: DraftPayload): Promise<void>;
  deleteDraft(id: string): Promise<void>;
}

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

export interface SaveStatus {
  state: SaveState;
  message?: string;
}

export interface SaveCoordinatorOptions {
  io: SaveIO;
  autosaveDelayMs?: number;
  onStatusChange?: (status: SaveStatus) => void;
  onWriteError?: (err: FileErrorShape) => void;
  onConflict?: () => void;
}

interface QueuedJob {
  force: boolean;
  targetPath: string | null;
}

function normalizeError(err: unknown): FileErrorShape {
  if (err && typeof err === 'object' && 'kind' in err) {
    return err as FileErrorShape;
  }
  const message = err instanceof Error ? err.message : String(err);
  return { kind: 'io', message };
}

export class SaveCoordinator {
  private readonly io: SaveIO;
  private readonly delay: number;
  private readonly options: SaveCoordinatorOptions;
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private pending: QueuedJob | null = null;
  private running: Promise<void> | null = null;
  private waiters: Array<(ok: boolean) => void> = [];
  private disposed = false;

  constructor(
    private readonly session: DocumentSession,
    options: SaveCoordinatorOptions,
  ) {
    this.options = options;
    this.io = options.io;
    this.delay = options.autosaveDelayMs ?? 800;
  }

  private emit(status: SaveStatus): void {
    this.options.onStatusChange?.(status);
  }

  private clearTimer(): void {
    if (this.autoTimer !== null) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
  }

  notifyContentChanged(): void {
    if (this.disposed) return;
    this.clearTimer();
    if (this.session.path !== null && !this.session.isDirty && !this.session.conflicted) {
      this.emit({ state: 'saved' });
      return;
    }
    this.emit({ state: 'dirty' });
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      this.onAutoTimer();
    }, this.delay);
  }

  private onAutoTimer(): void {
    if (this.disposed) return;
    if (this.session.path === null || this.session.conflicted) {
      void this.saveDraftSafe();
      return;
    }
    if (!this.session.isDirty) return;
    this.enqueue(false, null);
  }

  saveNow(force = false): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (!force) {
      if (this.session.path === null) return Promise.resolve(false);
      if (this.session.conflicted) return Promise.resolve(false);
      if (!this.session.isDirty && !this.running && !this.pending) {
        return Promise.resolve(true);
      }
    }
    return new Promise<boolean>((resolve) => {
      this.waiters.push(resolve);
      this.enqueue(force, null);
    });
  }

  saveAs(newPath: string): Promise<boolean> {
    if (this.disposed || !newPath) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      this.waiters.push(resolve);
      this.enqueue(false, newPath);
    });
  }

  private enqueue(force: boolean, targetPath: string | null): void {
    this.clearTimer();
    if (this.pending) {
      this.pending.force = this.pending.force || force;
      if (targetPath) this.pending.targetPath = targetPath;
    } else {
      this.pending = { force, targetPath };
    }
    this.kick();
  }

  private kick(): void {
    if (this.running || !this.pending || this.disposed) return;
    this.running = this.drain().finally(() => {
      this.running = null;
      if (this.pending && !this.disposed) {
        this.kick();
      }
    });
  }

  private async drain(): Promise<void> {
    while (this.pending && !this.disposed) {
      const job = this.pending;
      this.pending = null;

      if (this.session.conflicted && !job.force && job.targetPath === null) {
        break;
      }

      const targetPath = job.targetPath ?? this.session.path;
      if (!targetPath) break;

      const snapshotText = this.session.currentText;
      const snapshotRevision = this.session.revision;
      const writingNewPath = job.targetPath !== null && job.targetPath !== this.session.path;
      const expected = writingNewPath ? null : this.session.fingerprint;
      const effectiveForce = job.force || writingNewPath;

      this.emit({ state: 'saving' });
      try {
        const result = await this.io.writeFile({
          path: targetPath,
          text: this.session.textForDisk(snapshotText),
          bom: this.session.bom,
          eol: this.session.effectiveEol,
          preferredEol: this.session.preferredEol,
          expected,
          force: effectiveForce,
        });
        const cleanNow = this.session.markSaved(result, {
          text: snapshotText,
          revision: snapshotRevision,
        });
        if (cleanNow) {
          await this.deleteDraftSafe();
          this.emit({ state: 'saved' });
        } else {
          await this.saveDraftSafe();
          this.emit({ state: 'dirty' });
          // 若冲突或外部阻塞已解决但仍有新输入，继续循环处理 pending（若无 pending 且为自动保存场景，安排下一次自动保存）
          if (!this.pending && !job.targetPath && !this.disposed) {
            this.scheduleFollowupAutosave();
          }
        }
      } catch (rawErr) {
        const err = normalizeError(rawErr);
        await this.saveDraftSafe();
        if (err.kind === 'conflict') {
          this.session.markConflict(true);
          this.pending = null;
          this.emit({ state: 'conflict', message: '磁盘文件已被外部修改' });
          this.options.onConflict?.();
        } else {
          this.emit({ state: 'error', message: errMessage(err) });
          this.options.onWriteError?.(err);
        }
        break;
      }
    }

    if (!this.pending) {
      const ok = !this.session.conflicted && this.session.path !== null && !this.session.isDirty;
      const list = this.waiters.splice(0);
      for (const resolve of list) resolve(ok);
    }
  }

  private scheduleFollowupAutosave(): void {
    if (this.disposed || this.session.conflicted || !this.session.isDirty || this.session.path === null) return;
    this.clearTimer();
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      this.onAutoTimer();
    }, this.delay);
  }

  private async saveDraftSafe(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.io.saveDraft({
        id: this.session.draftId,
        path: this.session.path,
        text: this.session.currentText,
        bom: this.session.bom,
        eol: this.session.eol,
        preferredEol: this.session.preferredEol,
        fingerprint: this.session.fingerprint,
      });
    } catch (err) {
      console.warn('[save] 写入恢复草稿失败：', err);
    }
  }

  private async deleteDraftSafe(): Promise<void> {
    try {
      await this.io.deleteDraft(this.session.draftId);
    } catch (err) {
      console.warn('[save] 清理恢复草稿失败：', err);
    }
  }

  async flushPendingDraft(): Promise<void> {
    if (this.session.path === null && this.session.isDirty) {
      await this.saveDraftSafe();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    const list = this.waiters.splice(0);
    for (const resolve of list) resolve(false);
  }
}

export function errMessage(err: FileErrorShape): string {
  switch (err.kind) {
    case 'notFound':
      return '文件不存在或已被移动';
    case 'permissionDenied':
      return `没有写入权限（${err.message}）`;
    case 'conflict':
      return '磁盘上的文件已被外部修改';
    case 'unsupportedEncoding':
      return `文件编码不受支持：${err.message}`;
    case 'invalidArgument':
      return `参数无效：${err.message}`;
    case 'io':
      return `磁盘写入失败：${err.message}`;
  }
}
