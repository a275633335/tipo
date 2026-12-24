import type {
  ConcreteEol,
  EditorMode,
  EolKind,
  FileFingerprint,
  ReadFileResult,
  WriteFileResult,
} from '../types/document';

function generateDraftId(): string {
  const rand = new Uint8Array(8);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(rand);
  } else {
    for (let i = 0; i < rand.length; i++) rand[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
  return `draft-${hex}`;
}

export class DocumentSession {
  path: string | null = null;
  originalText = '';
  lastSavedText = '';
  currentText = '';
  bom = false;
  eol: EolKind = 'lf';
  preferredEol: ConcreteEol = 'lf';
  endsWithNewline = false;
  fingerprint: FileFingerprint | null = null;
  mode: EditorMode = 'visual';
  readonly = false;
  conflicted = false;
  revision = 0;
  savedRevision = 0;
  draftId: string;

  private constructor(initialText: string) {
    this.originalText = initialText;
    this.lastSavedText = '';
    this.currentText = initialText;
    this.draftId = generateDraftId();
    this.revision = 0;
  }

  static createUntitled(initialText = ''): DocumentSession {
    return new DocumentSession(initialText);
  }

  static fromReadResult(result: ReadFileResult): DocumentSession {
    const session = new DocumentSession(result.text);
    session.applyReadResult(result);
    return session;
  }

  private applyReadResult(result: ReadFileResult): void {
    this.path = result.path;
    this.originalText = result.text;
    this.lastSavedText = result.text;
    this.currentText = result.text;
    this.bom = result.bom;
    this.eol = result.eol;
    this.preferredEol = result.preferredEol;
    this.endsWithNewline = result.text.endsWith('\n');
    this.fingerprint = result.fingerprint;
    this.readonly = result.readonly;
    this.conflicted = false;
    this.savedRevision = this.revision;
  }

  get isDirty(): boolean {
    return this.currentText !== this.lastSavedText;
  }

  get isUnedited(): boolean {
    return this.currentText === this.originalText;
  }

  get effectiveEol(): ConcreteEol {
    return this.eol === 'mixed' ? this.preferredEol : this.eol;
  }

  /**
   * 写盘文本（LF）：仅保留原文件的末尾换行约定，不改变会话内存文本，避免污染 isDirty 比较。
   */
  textForDisk(text: string): string {
    const lf = text.replace(/\r\n/g, '\n');
    if (this.endsWithNewline && lf.length > 0 && !lf.endsWith('\n')) return `${lf}\n`;
    return lf;
  }

  setText(text: string): void {
    if (this.currentText === text) return;
    this.currentText = text;
    this.revision += 1;
  }

  setMode(mode: EditorMode): void {
    this.mode = mode;
  }

  markSaved(
    saved: Pick<WriteFileResult, 'path' | 'fingerprint'>,
    snapshot: { text: string; revision: number },
  ): boolean {
    this.path = saved.path;
    this.fingerprint = saved.fingerprint;
    this.lastSavedText = snapshot.text;
    this.savedRevision = snapshot.revision;
    this.conflicted = false;
    return this.revision === snapshot.revision && this.currentText === snapshot.text;
  }

  markConflict(conflicted = true): void {
    this.conflicted = conflicted;
  }

  replaceFromDisk(result: ReadFileResult): void {
    this.applyReadResult(result);
    this.revision += 1;
    this.savedRevision = this.revision;
  }
}
