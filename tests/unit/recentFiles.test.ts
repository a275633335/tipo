import { describe, expect, it } from 'vitest';
import {
  RECENT_FILES_KEY,
  addRecentFile,
  loadRecentFiles,
  normalizeRecentFiles,
  removeRecentFile,
  saveRecentFiles,
  type RecentFileEntry,
} from '../../src/document/recentFiles';

describe('最近打开文件记录', () => {
  it('按打开时间倒序排列、同路径去重并置顶最新一次', () => {
    let list: RecentFileEntry[] = [];
    list = addRecentFile(list, '/docs/a.md', 100);
    list = addRecentFile(list, '/docs/b.md', 200);
    list = addRecentFile(list, '/docs/a.md', 300);
    expect(list).toEqual([
      { path: '/docs/a.md', openedAt: 300 },
      { path: '/docs/b.md', openedAt: 200 },
    ]);
  });

  it('限制最大条数并清理非法或重复数据', () => {
    const messy = [
      { path: '', openedAt: 500 },
      { path: '/a.md', openedAt: Number.NaN },
      { path: '/a.md', openedAt: 100 },
      { path: '/a.md', openedAt: 400 },
      null,
      { path: '/b.md', openedAt: 200 },
    ];
    expect(normalizeRecentFiles(messy)).toEqual([
      { path: '/a.md', openedAt: 400 },
      { path: '/b.md', openedAt: 200 },
    ]);
    const many = Array.from({ length: 60 }, (_, i) => ({ path: `/f/${i}.md`, openedAt: i }));
    expect(normalizeRecentFiles(many, 50)).toHaveLength(50);
    expect(normalizeRecentFiles(many, 50)[0]).toEqual({ path: '/f/59.md', openedAt: 59 });
  });

  it('删除指定记录不影响其它项', () => {
    const list: RecentFileEntry[] = [
      { path: '/a.md', openedAt: 3 },
      { path: '/b.md', openedAt: 2 },
      { path: '/c.md', openedAt: 1 },
    ];
    expect(removeRecentFile(list, '/b.md').map((e) => e.path)).toEqual(['/a.md', '/c.md']);
    expect(removeRecentFile(list, '/missing.md')).toHaveLength(3);
  });

  it('通过存储读写保持记录，损坏 JSON 返回空列表', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    const list = addRecentFile([], '/docs/中文 文件.md', 123);
    saveRecentFiles(list, storage);
    expect(loadRecentFiles(storage)).toEqual(list);
    map.set(RECENT_FILES_KEY, '{bad json');
    expect(loadRecentFiles(storage)).toEqual([]);
  });
});
