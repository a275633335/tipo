import type {
  FileErrorShape,
  FileFingerprint,
  ReadFileResult,
  RecoveryDraft,
  WriteFileResult,
} from '../types/document';
import type { DraftPayload, WriteRequest } from '../document/saveCoordinator';

export interface AppBridge {
  readonly isDesktop: boolean;
  readFile(path: string): Promise<ReadFileResult>;
  writeFile(req: WriteRequest): Promise<WriteFileResult>;
  checkFingerprint(path: string): Promise<FileFingerprint | null>;
  saveDraft(draft: DraftPayload): Promise<void>;
  listDrafts(): Promise<RecoveryDraft[]>;
  deleteDraft(id: string): Promise<void>;
  saveImage(docPath: string, data: Uint8Array, ext: string): Promise<string>;

  pickOpenPath(): Promise<string | null>;
  pickSavePath(defaultName?: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;

  setWindowTitle(title: string): Promise<void>;
  setImageRoot(path: string | null): Promise<void>;
  drainPendingOpen(): Promise<string[]>;
  confirmCloseWindow(): Promise<void>;

  onMenuAction(handler: (action: string) => void): Promise<() => void>;
  onOpenFilesPending(handler: () => void): Promise<() => void>;
  onCloseRequested(handler: () => void): Promise<() => void>;
  onDragDropPaths(handler: (paths: string[]) => void): Promise<() => void>;
}

export function normalizeIpcError(err: unknown): FileErrorShape {
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj.kind === 'string') return err as FileErrorShape;
    if (typeof obj.message === 'string') return { kind: 'io', message: obj.message };
  }
  if (typeof err === 'string') return { kind: 'io', message: err };
  if (err instanceof Error) return { kind: 'io', message: err.message };
  return { kind: 'io', message: String(err) };
}

export function baseName(p: string): string {
  const norm = p.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function dirName(p: string): string {
  const norm = p.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx <= 0) return norm.startsWith('/') ? '/' : '';
  return norm.slice(0, idx);
}
