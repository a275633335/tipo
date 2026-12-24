import { describe, expect, it } from 'vitest';
import { resolveEffectiveTheme, loadThemePreference, saveThemePreference } from '../../src/app/theme';
import { classifyDiskChange } from '../../src/document/diskChange';
import { toLocalImageUrl } from '../../src/document/urlSafety';

describe('主题偏好与本地图片 URL', () => {
  it('主题解析：system 跟随系统深浅色，light/dark 固定，非法存储回退 system', () => {
    expect(resolveEffectiveTheme('system', true)).toBe('dark');
    expect(resolveEffectiveTheme('system', false)).toBe('light');
    expect(resolveEffectiveTheme('dark', false)).toBe('dark');
    expect(resolveEffectiveTheme('light', true)).toBe('light');

    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(loadThemePreference(fakeStorage)).toBe('system');
    saveThemePreference(fakeStorage, 'dark');
    expect(loadThemePreference(fakeStorage)).toBe('dark');
    store.set('md-editor.theme', 'neon');
    expect(loadThemePreference(fakeStorage)).toBe('system');
  });

  it('toLocalImageUrl 生成各平台自定义协议地址并对中文/空格路径段编码', () => {
    expect(toLocalImageUrl('/Users/me/我的 文档/assets/pic.png', false)).toBe(
      'local-img://localhost/Users/me/%E6%88%91%E7%9A%84%20%E6%96%87%E6%A1%A3/assets/pic.png',
    );
    expect(toLocalImageUrl('C:/Users/me/docs/pic.png', true)).toBe(
      'http://local-img.localhost/C:/Users/me/docs/pic.png',
    );
  });
});

describe('外部磁盘变化分类', () => {
  it('相同哈希无变化；外部变化且本地干净可自动同步；两侧都变化进入冲突', () => {
    expect(classifyDiskChange('aaa', 'aaa', false)).toBe('none');
    expect(classifyDiskChange('aaa', 'aaa', true)).toBe('none');
    expect(classifyDiskChange('aaa', 'bbb', false)).toBe('external-only');
    expect(classifyDiskChange('aaa', 'bbb', true)).toBe('conflict');
    expect(classifyDiskChange(undefined, 'bbb', false)).toBe('external-only');
  });
});
