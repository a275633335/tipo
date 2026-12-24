import '../../src/styles/tokens.css';
import '../../src/styles/base.css';
import '../../src/styles/typography.css';

import { AppController } from '../../src/app/controller';
import type { AppBridge } from '../../src/app/bridge';
import { normalizeIpcError } from '../../src/app/bridge';
import type { DraftPayload, WriteRequest } from '../../src/document/saveCoordinator';
import type { FileErrorShape, FileFingerprint, ReadFileResult, RecoveryDraft } from '../../src/types/document';

interface StoredFile {
  rawBase64: string;
  mtimeMs: number;
}

interface HarnessState {
  files: Record<string, StoredFile>;
  drafts: Record<string, RecoveryDraft>;
  nextOpenPath: string | null;
  nextSavePath: string | null;
  failNextWrite: FileErrorShape | null;
  writeErrorPersistent: FileErrorShape | null;
  readonlyPaths: string[];
  windowClosed: boolean;
  openedUrls: string[];
  pendingOpenQueue: string[];
  imageSaveCounter: number;
}

const STATE_KEY = 'md-e2e-harness-state';
const SEED_KEY = 'md-e2e-harness-seed';

function u8ToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64ToU8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function encodeMarkdownBytes(text: string, bom = false, crlf = false): Uint8Array {
  const normalized = text.replace(/\r\n/g, '\n');
  const body = crlf ? normalized.replace(/\n/g, '\r\n') : normalized;
  const encoded = new TextEncoder().encode(body);
  if (!bom) return encoded;
  const out = new Uint8Array(encoded.length + 3);
  out.set([0xef, 0xbb, 0xbf], 0);
  out.set(encoded, 3);
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const buf = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function detectEol(bytes: Uint8Array): { eol: 'lf' | 'crlf' | 'mixed'; preferredEol: 'lf' | 'crlf' } {
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10) {
      crlf++;
      i++;
    } else if (bytes[i] === 10) {
      lf++;
    }
  }
  if (crlf === 0) return { eol: 'lf', preferredEol: 'lf' };
  if (lf === 0) return { eol: 'crlf', preferredEol: 'crlf' };
  return { eol: 'mixed', preferredEol: crlf > lf ? 'crlf' : 'lf' };
}

function initialState(): HarnessState {
  const seedRaw = sessionStorage.getItem(SEED_KEY);
  const base: HarnessState = {
    files: {},
    drafts: {},
    nextOpenPath: null,
    nextSavePath: null,
    failNextWrite: null,
    writeErrorPersistent: null,
    readonlyPaths: [],
    windowClosed: false,
    openedUrls: [],
    pendingOpenQueue: JSON.parse(sessionStorage.getItem('harness-pending-open') || '[]') as string[],
    imageSaveCounter: 0,
  };
  if (seedRaw) {
    const seeds = JSON.parse(seedRaw) as Array<{ path: string; text?: string; rawBase64?: string; bom?: boolean; crlf?: boolean }>;
    for (const s of seeds) {
      const raw = s.rawBase64 ? base64ToU8(s.rawBase64) : encodeMarkdownBytes(s.text ?? '', s.bom ?? false, s.crlf ?? false);
      base.files[s.path] = { rawBase64: u8ToBase64(raw), mtimeMs: Date.now() };
    }
  }
  return base;
}

const savedStateRaw = sessionStorage.getItem(STATE_KEY);
let state: HarnessState = savedStateRaw ? (JSON.parse(savedStateRaw) as HarnessState) : initialState();

function persist(): void {
  sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
}

async function fingerprintOf(path: string): Promise<FileFingerprint | null> {
  const entry = state.files[path];
  if (!entry) return null;
  const raw = base64ToU8(entry.rawBase64);
  return { size: raw.length, mtimeMs: entry.mtimeMs, sha256: await sha256Hex(raw) };
}

function decodeStored(path: string): ReadFileResult {
  const entry = state.files[path];
  if (!entry) throw { kind: 'notFound' } satisfies FileErrorShape;
  const raw = base64ToU8(entry.rawBase64);
  if (raw[0] === 0xff && raw[1] === 0xfe) throw { kind: 'unsupportedEncoding', message: '检测到 UTF-16 文件' } satisfies FileErrorShape;
  const bom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  const payload = bom ? raw.slice(3) : raw;
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(payload);
  } catch {
    throw { kind: 'unsupportedEncoding', message: '文件包含非 UTF-8 字节' } satisfies FileErrorShape;
  }
  const { eol, preferredEol } = detectEol(payload);
  return {
    path,
    text: decoded.replace(/\r\n/g, '\n'),
    bom,
    eol,
    preferredEol,
    readonly: state.readonlyPaths.includes(path),
    fingerprint: { size: raw.length, mtimeMs: entry.mtimeMs, sha256: '' },
  };
}

let menuHandler: ((action: string) => void) | null = null;
let openPendingHandler: (() => void) | null = null;
let dropHandler: ((paths: string[]) => void) | null = null;

const bridge: AppBridge = {
  isDesktop: false, // 让控制器在台架中启用快捷键处理以便浏览器端到端按键测试
  async readFile(path) {
    const res = decodeStored(path);
    res.fingerprint = (await fingerprintOf(path))!;
    return res;
  },
  async writeFile(req: WriteRequest) {
    if (state.failNextWrite) {
      const err = state.failNextWrite;
      state.failNextWrite = null;
      persist();
      throw err;
    }
    if (state.writeErrorPersistent) throw state.writeErrorPersistent;
    if (state.readonlyPaths.includes(req.path)) {
      throw { kind: 'permissionDenied', message: '文件权限为只读' } satisfies FileErrorShape;
    }
    if (!req.force) {
      if (req.expected) {
        const current = await fingerprintOf(req.path);
        if (!current || current.sha256 !== req.expected.sha256) {
          throw { kind: 'conflict', current } satisfies FileErrorShape;
        }
      }
    }
    const normalized = req.text.replace(/\r\n/g, '\n');
    const body = req.eol === 'crlf' ? normalized.replace(/\n/g, '\r\n') : normalized;
    const encoded = new TextEncoder().encode(body);
    const raw = req.bom ? new Uint8Array([0xef, 0xbb, 0xbf, ...encoded]) : encoded;
    state.files[req.path] = { rawBase64: u8ToBase64(raw), mtimeMs: Date.now() };
    persist();
    return {
      path: req.path,
      bytesWritten: raw.length,
      fingerprint: { size: raw.length, mtimeMs: state.files[req.path]!.mtimeMs, sha256: await sha256Hex(raw) },
    };
  },
  async checkFingerprint(path) {
    return fingerprintOf(path);
  },
  async saveDraft(draft: DraftPayload) {
    state.drafts[draft.id] = { ...draft, updatedAtMs: Date.now() };
    persist();
  },
  async listDrafts() {
    return Object.values(state.drafts).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  },
  async deleteDraft(id: string) {
    delete state.drafts[id];
    persist();
  },
  async saveImage(docPath, data, ext) {
    const dir = docPath.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
    const name = `image-${++state.imageSaveCounter}.${ext}`;
    const rel = `assets/${name}`;
    const full = `${dir}/${rel}`;
    if (state.files[full]) throw { kind: 'conflict', current: null };
    state.files[full] = { rawBase64: u8ToBase64(data), mtimeMs: Date.now() };
    persist();
    return rel;
  },
  async pickOpenPath() {
    const p = state.nextOpenPath;
    state.nextOpenPath = null;
    persist();
    return p;
  },
  async pickSavePath() {
    const p = state.nextSavePath;
    state.nextSavePath = null;
    persist();
    return p;
  },
  async openExternal(url: string) {
    state.openedUrls.push(url);
    persist();
  },
  async setWindowTitle(title: string) {
    document.title = title;
  },
  async setImageRoot() {},
  async drainPendingOpen() {
    const items = [...state.pendingOpenQueue];
    state.pendingOpenQueue = [];
    persist();
    return items;
  },
  async confirmCloseWindow() {
    state.windowClosed = true;
    persist();
  },
  async onMenuAction(handler) {
    menuHandler = handler;
    return () => {
      menuHandler = null;
    };
  },
  async onOpenFilesPending(handler) {
    openPendingHandler = handler;
    return () => {
      openPendingHandler = null;
    };
  },
  async onCloseRequested() {
    return () => {};
  },
  async onDragDropPaths(handler) {
    dropHandler = handler;
    return () => {
      dropHandler = null;
    };
  },
};
void normalizeIpcError;

declare global {
  interface Window {
    __appController?: AppController;
    __appHarness?: {
      bridge: AppBridge;
      controller: AppController;
      setNextOpenPath(path: string | null): void;
      setNextSavePath(path: string | null): void;
      failNextWrite(err: FileErrorShape): void;
      setPersistentWriteError(err: FileErrorShape | null): void;
      setReadonlyPath(path: string, readonly: boolean): void;
      externalWrite(path: string, text: string): Promise<void>;
      externalRawWrite(path: string, rawBase64: string): void;
      getRawBase64(path: string): string | null;
      getText(path: string): string | null;
      seedFile(path: string, text: string, bom?: boolean, crlf?: boolean): void;
      emitMenu(action: string): void;
      emitDrop(paths: string[]): void;
      getDrafts(): RecoveryDraft[];
      getState(): HarnessState;
    };
    __appReady?: boolean;
  }
}

const controller = new AppController(document.getElementById('app')!, { bridge });
await controller.start();
window.__appController = controller;

window.__appHarness = {
  bridge,
  controller,
  setNextOpenPath: (path) => {
    state.nextOpenPath = path;
    persist();
  },
  setNextSavePath: (path) => {
    state.nextSavePath = path;
    persist();
  },
  failNextWrite: (err) => {
    state.failNextWrite = err;
    persist();
  },
  setPersistentWriteError: (err) => {
    state.writeErrorPersistent = err;
    persist();
  },
  setReadonlyPath: (path, readonly) => {
    state.readonlyPaths = readonly ? [...new Set([...state.readonlyPaths, path])] : state.readonlyPaths.filter((p) => p !== path);
    persist();
  },
  externalWrite: async (path, text) => {
    const prev = state.files[path];
    const raw = encodeMarkdownBytes(text, false, false);
    state.files[path] = { rawBase64: u8ToBase64(raw), mtimeMs: (prev?.mtimeMs ?? 0) + 5000 };
    persist();
  },
  externalRawWrite: (path, rawBase64) => {
    state.files[path] = { rawBase64, mtimeMs: Date.now() + 10000 };
    persist();
  },
  getRawBase64: (path) => state.files[path]?.rawBase64 ?? null,
  getText: (path) => {
    const entry = state.files[path];
    if (!entry) return null;
    return new TextDecoder().decode(base64ToU8(entry.rawBase64).slice(0));
  },
  seedFile: (path, text, bom = false, crlf = false) => {
    state.files[path] = { rawBase64: u8ToBase64(encodeMarkdownBytes(text, bom, crlf)), mtimeMs: Date.now() };
    persist();
  },
  emitMenu: (action) => {
    menuHandler?.(action);
  },
  emitDrop: (paths) => {
    dropHandler?.(paths);
  },
  getDrafts: () => Object.values(state.drafts),
  getState: () => state,
};
window.__appReady = true;
void openPendingHandler;
