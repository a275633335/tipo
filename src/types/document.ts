export type EolKind = 'lf' | 'crlf' | 'mixed';
export type ConcreteEol = 'lf' | 'crlf';
export type EditorMode = 'visual' | 'source';
export type ThemeMode = 'system' | 'light' | 'dark';

export interface FileFingerprint {
  size: number;
  mtimeMs: number;
  sha256: string;
}

export interface ReadFileResult {
  path: string;
  text: string;
  bom: boolean;
  eol: EolKind;
  preferredEol: ConcreteEol;
  readonly: boolean;
  fingerprint: FileFingerprint;
}

export interface WriteFileResult {
  path: string;
  fingerprint: FileFingerprint;
  bytesWritten: number;
}

export type FileErrorShape =
  | { kind: 'notFound' }
  | { kind: 'permissionDenied'; message: string }
  | { kind: 'conflict'; current: FileFingerprint | null }
  | { kind: 'unsupportedEncoding'; message: string }
  | { kind: 'invalidArgument'; message: string }
  | { kind: 'io'; message: string };

export interface RecoveryDraft {
  id: string;
  path: string | null;
  text: string;
  bom: boolean;
  eol: string;
  preferredEol: ConcreteEol;
  fingerprint: FileFingerprint | null;
  updatedAtMs: number;
}
