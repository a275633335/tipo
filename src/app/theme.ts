import type { ThemeMode } from '../types/document';

export const THEME_STORAGE_KEY = 'md-editor.theme';

export type ResolvedTheme = 'light' | 'dark';
export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function resolveEffectiveTheme(preference: ThemeMode, systemDark: boolean): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

export function loadThemePreference(storage: StorageLike): ThemeMode {
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // 存储不可用时忽略
  }
  return 'system';
}

export function saveThemePreference(storage: StorageLike, preference: ThemeMode): void {
  try {
    storage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // 忽略写入失败
  }
}

export class ThemeController {
  private preference: ThemeMode;
  private media: MediaQueryList | null = null;
  private listeners = new Set<(theme: ResolvedTheme) => void>();

  constructor(private readonly root: HTMLElement = document.documentElement, storage?: StorageLike) {
    const st = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    this.preference = st ? loadThemePreference(st) : 'system';
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.media = window.matchMedia('(prefers-color-scheme: dark)');
      this.media.addEventListener?.('change', this.onMediaChange);
    }
    this.apply();
  }

  private onMediaChange = (): void => {
    if (this.preference === 'system') this.apply();
  };

  private get storage(): StorageLike | undefined {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : undefined;
    } catch {
      return undefined;
    }
  }

  getPreference(): ThemeMode {
    return this.preference;
  }

  getEffectiveTheme(): ResolvedTheme {
    return resolveEffectiveTheme(this.preference, Boolean(this.media?.matches));
  }

  setPreference(pref: ThemeMode): void {
    this.preference = pref;
    const st = this.storage;
    if (st) saveThemePreference(st, pref);
    this.apply();
  }

  toggle(): ResolvedTheme {
    const next: ThemeMode = this.getEffectiveTheme() === 'dark' ? 'light' : 'dark';
    this.setPreference(next);
    return next;
  }

  onChange(fn: (theme: ResolvedTheme) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private apply(): void {
    const effective = this.getEffectiveTheme();
    this.root.dataset.theme = effective;
    this.root.dataset.themePreference = this.preference;
    for (const fn of this.listeners) fn(effective);
  }

  destroy(): void {
    this.media?.removeEventListener?.('change', this.onMediaChange);
    this.listeners.clear();
  }
}
