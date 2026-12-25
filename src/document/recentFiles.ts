export interface RecentFileEntry {
  path: string;
  openedAt: number;
}

type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'setItem'>;

export const RECENT_FILES_KEY = 'md-editor.recentFiles';
export const RECENT_FILES_LIMIT = 50;

export function normalizeRecentFiles(raw: unknown, limit = RECENT_FILES_LIMIT): RecentFileEntry[] {
  if (!Array.isArray(raw)) return [];
  const byPath = new Map<string, RecentFileEntry>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const path = (item as Record<string, unknown>).path;
    const openedAt = (item as Record<string, unknown>).openedAt;
    if (typeof path !== 'string' || path.trim() === '') continue;
    if (typeof openedAt !== 'number' || !Number.isFinite(openedAt)) continue;
    const prev = byPath.get(path);
    if (!prev || openedAt >= prev.openedAt) byPath.set(path, { path, openedAt });
  }
  return Array.from(byPath.values())
    .sort((a, b) => b.openedAt - a.openedAt)
    .slice(0, limit);
}

export function addRecentFile(list: RecentFileEntry[], path: string, openedAt: number, limit = RECENT_FILES_LIMIT): RecentFileEntry[] {
  if (!path || !Number.isFinite(openedAt)) return normalizeRecentFiles(list, limit);
  return normalizeRecentFiles([{ path, openedAt }, ...list.filter((e) => e.path !== path)], limit);
}

export function removeRecentFile(list: RecentFileEntry[], path: string): RecentFileEntry[] {
  return list.filter((e) => e.path !== path);
}

export function loadRecentFiles(storage?: StorageReader): RecentFileEntry[] {
  try {
    const st = storage ?? localStorage;
    const raw = st.getItem(RECENT_FILES_KEY);
    if (!raw) return [];
    return normalizeRecentFiles(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveRecentFiles(list: RecentFileEntry[], storage?: StorageWriter): void {
  try {
    (storage ?? localStorage).setItem(RECENT_FILES_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota or disabled storage
  }
}
