import { expect, test, type Page } from 'playwright/test';

async function boot(page: Page, seed: Array<{ path: string; text?: string; rawBase64?: string; bom?: boolean; crlf?: boolean }> = [], pendingOpen: string[] = []): Promise<void> {
  await page.addInitScript(
    ({ s, po }) => {
      sessionStorage.setItem('md-e2e-harness-seed', JSON.stringify(s));
      sessionStorage.setItem('harness-pending-open', JSON.stringify(po));
    },
    { s: seed, po: pendingOpen },
  );
  await page.goto('/tests/e2e/app-harness.html');
  await page.waitForFunction(() => window.__appReady === true);
}

async function openViaDialog(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => window.__appHarness!.setNextOpenPath(p), path);
  await page.locator('.ProseMirror').click(); // 确保焦点在编辑器内
  await page.evaluate(() => window.__appHarness!.emitMenu('open'));
  await expect
    .poll(async () => page.evaluate(() => window.__appHarness!.controller.getSession().path))
    .toBe(path);
}

function bytesEqualBase64(a: string | null, b: string | null): boolean {
  return a !== null && a === b;
}

test.describe('P0 文件、保存、安全与未编辑字节保护', () => {
  test('冷启动文件关联/CLI 参数自动打开真实文档，未编辑关闭逐字节不变（BOM + CRLF + Setext + 参考式链接）', async ({ page }) => {
    const path = '/用户 目录/项目 说明.md';
    const text = '标题 Setext\n==========\n\n* 项目一\n* 项目二\n\n参考[链接][r]  \n换行\n\n[r]: https://example.com "标题"\n';
    await boot(page, [{ path, text, bom: true, crlf: true }], [path]);

    await expect(page.locator('.doc-title')).toHaveText('项目 说明.md');
    await expect(page.locator('.ProseMirror h1')).toContainText('标题 Setext');
    await expect(page.locator('.status-encoding')).toHaveText('UTF-8 BOM');
    await expect(page.locator('.status-eol')).toContainText('CRLF');
    await expect(page.locator('.doc-dirty-dot')).toBeHidden();
    await expect(page.locator('.status-save-state')).toHaveText('已保存');

    const before = await page.evaluate((p) => window.__appHarness!.getRawBase64(p), path);
    await page.evaluate(() => window.__appHarness!.emitMenu('requestClose'));
    await expect.poll(() => page.evaluate(() => window.__appHarness!.getState().windowClosed)).toBe(true);
    const after = await page.evaluate((p) => window.__appHarness!.getRawBase64(p), path);
    expect(after).toBe(before);
  });

  test('真实键盘编辑与 Cmd/Ctrl+S 保存：保留 BOM 与 CRLF，修改状态正确流转', async ({ page }) => {
    const path = '/docs/crlf.md';
    await boot(page, [{ path, text: '第一段\r\n\r\n第二段\r\n', bom: true, crlf: true }]);
    await openViaDialog(page, path);

    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' 新加文字');

    await expect(page.locator('.doc-dirty-dot')).toBeVisible();
    await expect(page.locator('.status-save-state')).toHaveText('未保存更改');

    // 通过浏览器快捷键监听触发保存（非桌面台架模拟键盘路径）
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(page.locator('.status-save-state')).toHaveText('已保存', { timeout: 5000 });
    await expect(page.locator('.doc-dirty-dot')).toBeHidden();

    const raw = await page.evaluate(async (p) => {
      const b64 = window.__appHarness!.getRawBase64(p)!;
      return Array.from(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    }, path);
    expect(raw.slice(0, 3)).toEqual([0xef, 0xbb, 0xbf]);
    const body = Buffer.from(raw.slice(3)).toString('utf8');
    expect(body).toContain('新加文字');
    expect(body).toContain('\r\n');
    expect(body.replace(/\r\n/g, '')).not.toContain('\n');
  });

  test('另存为：写入新路径，原文件保持不变，当前会话切换到新文件', async ({ page }) => {
    const p1 = '/docs/原始.md';
    const p2 = '/docs/另存 副本.markdown';
    await boot(page, [{ path: p1, text: '原始内容\n' }]);
    await openViaDialog(page, p1);

    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('——已编辑');
    const originalBefore = await page.evaluate((p) => window.__appHarness!.getRawBase64(p), p1);

    await page.evaluate((target) => window.__appHarness!.setNextSavePath(target), p2);
    await page.evaluate(() => window.__appHarness!.emitMenu('saveAs'));
    await expect.poll(() => page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe(p2);

    await expect(page.locator('.doc-title')).toHaveText('另存 副本.markdown');
    expect(await page.evaluate((p) => window.__appHarness!.getRawBase64(p), p1)).toBe(originalBefore);
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), p2)).toContain('已编辑');
  });

  test('写入失败（只读/权限）：显示明确错误，保留内存文本、dirty 状态与恢复草稿，绝不标已保存', async ({ page }) => {
    const path = '/docs/readonly.md';
    await boot(page, [{ path, text: '原始内容\n' }]);
    await openViaDialog(page, path);

    await page.evaluate(() => window.__appHarness!.setPersistentWriteError({ kind: 'permissionDenied', message: '文件系统拒绝写入（只读）' }));
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('重要未落盘内容');
    await page.evaluate(() => window.__appHarness!.emitMenu('save'));

    await expect(page.locator('.md-banner-error')).toBeVisible();
    await expect(page.locator('.md-banner-error')).toContainText('保存失败');
    await expect(page.locator('.doc-dirty-dot')).toBeVisible();
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().isDirty)).toBe(true);
    expect(await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getEditorView().state.doc.textContent)).toContain('重要未落盘内容');
    const drafts = await page.evaluate(() => window.__appHarness!.getDrafts());
    expect(drafts.some((d) => d.text.includes('重要未落盘内容'))).toBe(true);
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), path)).toBe('原始内容\n');
  });

  test('外部修改冲突：保存被拦截不静默覆盖；重新加载 / 另存为 / 确认覆盖三条路径均有效', async ({ page }) => {
    const path = '/docs/conflict.md';
    await boot(page, [{ path, text: '版本 1\n' }]);
    await openViaDialog(page, path);

    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('（本地修改 A）');
    await page.evaluate(async (p) => {
      await window.__appHarness!.externalWrite(p, '外部程序版本 2');
      window.__appHarness!.controller.getSession().setText(window.__appHarness!.controller.getVisualEditor()!.getMarkdown());
      window.__appHarness!.emitMenu('save');
    }, path);

    await expect(page.locator('.md-banner-warn')).toBeVisible();
    await expect(page.locator('.md-banner-warn')).toContainText('外部程序修改');
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), path)).toContain('外部程序版本 2');

    // 路径 1：确认覆盖
    await page.locator('.md-banner-warn button', { hasText: '确认覆盖' }).click();
    await expect(page.locator('.md-banner-warn')).toHaveCount(0);
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), path)).toContain('本地修改 A');

    // 路径 2：再次冲突 → 另存为到新路径
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('（第二轮本地修改）');
    await page.evaluate(async (p) => {
      await window.__appHarness!.externalWrite(p, '外部版本 3');
      window.__appHarness!.controller.getSession().setText(window.__appHarness!.controller.getVisualEditor()!.getMarkdown());
      await window.__appHarness!.controller.saveInteractive();
    }, path);
    await expect(page.locator('.md-banner-warn')).toBeVisible();
    await page.evaluate(() => window.__appHarness!.setNextSavePath('/docs/conflict-copy.md'));
    await page.locator('.md-banner-warn button', { hasText: '另存为…' }).click();
    await expect(page.locator('.md-banner-warn')).toHaveCount(0);
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), path)).toContain('外部版本 3');
    expect(await page.evaluate(() => window.__appHarness!.getText('/docs/conflict-copy.md'))).toContain('第二轮本地修改');

    // 路径 3：回到原文件制造冲突 → 重新加载磁盘（本地内容已备份到恢复草稿）
    await page.evaluate(async (p) => {
      await window.__appHarness!.controller.openFilePath(p, true);
    }, path);
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('（将备份的本地文字）');
    await page.evaluate(async (p) => {
      await window.__appHarness!.externalWrite(p, '外部版本 4');
      window.__appHarness!.controller.getSession().setText(window.__appHarness!.controller.getVisualEditor()!.getMarkdown());
      await window.__appHarness!.controller.saveInteractive();
    }, path);
    await expect(page.locator('.md-banner-warn')).toBeVisible();
    await page.locator('.md-banner-warn button', { hasText: '重新加载' }).click();
    await expect(page.locator('.md-banner-warn')).toHaveCount(0);
    expect(await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getEditorView().state.doc.textContent)).toContain('外部版本 4');
    const drafts = await page.evaluate(() => window.__appHarness!.getDrafts());
    expect(drafts.some((d) => d.text.includes('将备份的本地文字'))).toBe(true);
  });

  test('自动保存 800ms 防抖与未命名恢复草稿、异常重开后的恢复确认', async ({ page }) => {
    const path = '/docs/auto.md';
    await boot(page, [{ path, text: '自动保存测试\n' }]);
    await openViaDialog(page, path);

    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('自动落盘');
    // 800ms 防抖之前尚未写入
    await page.waitForTimeout(300);
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), path)).not.toContain('自动落盘');
    // 之后自动写入
    await expect.poll(async () => page.evaluate((p) => window.__appHarness!.getText(p), path), { timeout: 4000 }).toContain('自动落盘');

    // 新建未命名文档并编辑 → 只写恢复草稿
    await page.evaluate(() => window.__appHarness!.emitMenu('new'));
    await expect.poll(() => page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBeNull();
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('未命名草稿内容 ABC');
    await expect.poll(async () => page.evaluate(() => window.__appHarness!.getDrafts().some((d) => d.text.includes('未命名草稿内容 ABC'))), { timeout: 4000 }).toBe(true);

    // 模拟崩溃后重开应用（同一 sessionStorage 保留虚拟磁盘与恢复草稿）
    await page.reload();
    await page.waitForFunction(() => window.__appReady === true);
    const modal = page.locator('.md-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('发现可恢复的未保存草稿');
    await modal.locator('button', { hasText: '恢复最新草稿' }).click();
    await expect(page.locator('.ProseMirror')).toContainText('未命名草稿内容 ABC');
  });

  test('不支持编码（UTF-16/非 UTF-8）拒绝打开，弹明确提示，原文与当前文档均不动', async ({ page }) => {
    const good = '/docs/good.md';
    const bad = '/docs/utf16.md';
    await boot(page, [
      { path: good, text: '当前正常文档\n' },
      { path: bad, rawBase64: btoa(String.fromCharCode(0xff, 0xfe, 65, 0, 66, 0)) },
    ]);
    await openViaDialog(page, good);
    await page.evaluate((p) => window.__appHarness!.setNextOpenPath(p), bad);
    await page.evaluate(() => window.__appHarness!.emitMenu('open'));

    const modal = page.locator('.md-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('无法打开');
    await expect(modal).toContainText('UTF-16');
    await modal.locator('button', { hasText: '知道了' }).click();
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe(good);
    expect(await page.locator('.ProseMirror').textContent()).toContain('当前正常文档');
  });

  test('未保存状态下打开另一文件：取消拦截打开；选择保存则先落盘再切换', async ({ page }) => {
    const a = '/docs/a.md';
    const b = '/docs/b.md';
    await boot(page, [
      { path: a, text: '文件 A 内容\n' },
      { path: b, text: '文件 B 内容\n' },
    ]);
    await openViaDialog(page, a);
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('未保存修改');

    // 打开 B 并取消
    await page.evaluate((p) => window.__appHarness!.setNextOpenPath(p), b);
    await page.evaluate(() => window.__appHarness!.emitMenu('open'));
    const modal = page.locator('.md-modal');
    await expect(modal).toBeVisible();
    await modal.locator('button', { hasText: '取消' }).click();
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe(a);

    // 再打开 B 并选择保存
    await page.evaluate((p) => window.__appHarness!.setNextOpenPath(p), b);
    await page.evaluate(() => window.__appHarness!.emitMenu('open'));
    await modal.locator('button', { hasText: /^保存$/ }).click();
    await expect.poll(() => page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe(b);
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), a)).toContain('未保存修改');
    expect(await page.locator('.ProseMirror').textContent()).toContain('文件 B 内容');
  });

  test('拖入 .md 文件打开；拖入非 Markdown 文件给出提示不替换当前文档', async ({ page }) => {
    await boot(page, [{ path: '/docs/drop 中文.md', text: '# 拖入成功\n\n拖入正文\n' }]);
    await page.evaluate(() => window.__appHarness!.emitDrop(['/docs/drop 中文.md']));
    await expect(page.locator('.ProseMirror h1')).toHaveText('拖入成功');
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe('/docs/drop 中文.md');

    await page.evaluate(() => window.__appHarness!.emitDrop(['/docs/evil.exe']));
    await expect(page.locator('.md-toast')).toContainText('仅支持拖入 Markdown');
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe('/docs/drop 中文.md');
  });

  test('往返安全门禁：含会丢失语法的文件默认进入源码模式并提示保护原因', async ({ page }) => {
    // Milkdown 7.27 实测支持代码围栏 meta（无损），而“粗体包裹链接”在序列化时会变为链接包裹粗体，
    // AST 嵌套顺序改变触发保守安全门禁 -> 默认源码模式保护原文；用户可显式选择仍尝试可视化编辑。
    const path = '/docs/nested-link-strong.md';
    const text = '# 嵌套结构\n\n[**加粗链接文字**](https://example.com "提示")\n';
    await boot(page, [{ path, text }]);
    await openViaDialog(page, path);

    await expect(page.locator('.source-editor-host')).toBeVisible();
    await expect(page.locator('.cm-editor')).toBeVisible();
    await expect(page.locator('.md-banner-info')).toContainText('已保护原文');
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().mode)).toBe('source');
    expect(await page.locator('.cm-content').textContent()).toContain('[**加粗链接文字**]');
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), path)).toBe(text);

    await page.locator('.md-banner-info button', { hasText: '仍尝试可视化编辑' }).click();
    await expect(page.locator('.ProseMirror')).toBeVisible();
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().mode)).toBe('visual');
  });
});

test.describe('P0 大纲、主题与视觉排版', () => {
});

test('大纲完整交互（计数、折叠、跳转不抢焦点、改名延迟、窄窗口与显隐）', async ({ page }) => {
  const filler = Array.from({ length: 60 }, (_, i) => `撑开高度的第 ${i + 1} 段文字，用于产生真实滚动。`).join('\n\n');
  const md = [
    '# 同名章节',
    '',
    filler,
    '',
    '## 子章节 A',
    '',
    '```',
    '# 代码块内不是标题',
    '```',
    '',
    filler,
    '',
    '# 同名章节',
    '',
  ].join('\n');
  await boot(page, [{ path: '/docs/nav.md', text: md }]);
  await openViaDialog(page, '/docs/nav.md');

  const items = page.locator('.outline-item');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveText('同名章节');
  await expect(items.nth(1)).toHaveText('子章节 A');
  await expect(items.nth(2)).toHaveText('同名章节');

  const ids = await page.locator('.outline-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-item-id')));
  expect(new Set(ids).size).toBe(3);

  // 先把光标放到文档开头第一个段落（大纲跳转不应移动光标）
  await page.locator('.ProseMirror h1').first().click();
  const selBefore = await page.evaluate(() => {
    const s = window.__appHarness!.controller.getVisualEditor()!.getEditorView().state.selection;
    return { from: s.from, to: s.to };
  });

  // 点击最后一个同名标题跳到底部
  await items.nth(2).click();
  await expect.poll(async () => page.evaluate(() => document.querySelector('.editor-scroll')!.scrollTop)).toBeGreaterThan(200);
  const selAfter = await page.evaluate(() => {
    const s = window.__appHarness!.controller.getVisualEditor()!.getEditorView().state.selection;
    return { from: s.from, to: s.to };
  });
  expect(selAfter).toEqual(selBefore);

  // 滚动到中间时高亮当前章节
  await page.evaluate(() => { document.querySelector('.editor-scroll')!.scrollTop = 0; });
  await expect(page.locator('.outline-row.is-active').first()).toContainText('同名章节');

  // 折叠顶层第一个标题（有子章节）→ 子章节隐藏，再展开恢复
  const firstRowCaret = page.locator('.outline-row').first().locator('.outline-caret');
  await firstRowCaret.click();
  await expect(items).toHaveCount(2);
  await page.locator('.outline-row').first().locator('.outline-caret').click();
  await expect(items).toHaveCount(3);

  // 修改标题后大纲更新（防抖 80ms，目标 200ms 内）
  const h1 = page.locator('.ProseMirror h1').first();
  await h1.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
  await page.evaluate(() => {
    const list = document.querySelector('.outline-list')!;
    (window as unknown as Record<string, unknown>).__outlineT0 = 0;
    (window as unknown as Record<string, unknown>).__outlineDone = 0;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key.toLowerCase() !== 'x') return;
      window.removeEventListener('keydown', onKey, true);
      (window as unknown as Record<string, unknown>).__outlineT0 = performance.now();
      const obs = new MutationObserver(() => {
        if (list.querySelector('.outline-item')?.textContent?.includes('X')) {
          obs.disconnect();
          (window as unknown as Record<string, unknown>).__outlineDone = performance.now();
        }
      });
      obs.observe(list, { childList: true, subtree: true, characterData: true });
    };
    window.addEventListener('keydown', onKey, true);
  });
  await page.keyboard.type('X');
  await expect.poll(() => page.evaluate(() => (window as unknown as Record<string, number>).__outlineDone)).toBeGreaterThan(0);
  const elapsed = await page.evaluate(() => {
    const w = window as unknown as Record<string, number>;
    return w.__outlineDone - w.__outlineT0;
  });
  console.log(`[大纲更新端到端 DOM 延迟实测] ${elapsed.toFixed(1)} ms`);
  await expect(items.nth(0)).toHaveText('同名章节X');
  expect(elapsed).toBeLessThan(200);

  // 窄窗口自动收起（<900px），再恢复宽窗口按用户偏好恢复
  await page.setViewportSize({ width: 780, height: 700 });
  await expect(page.locator('.outline-sidebar')).toBeHidden();
  await page.setViewportSize({ width: 1080, height: 760 });
  await expect(page.locator('.outline-sidebar')).toBeVisible();

  // 手动显隐切换
  await page.locator('.outline-toggle').click();
  await expect(page.locator('.outline-sidebar')).toBeHidden();
  await page.locator('.outline-toggle').click();
  await expect(page.locator('.outline-sidebar')).toBeVisible();
});

test('明暗主题：默认跟随系统，手动切换记忆并在重载后保留，排版令牌与规范一致', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await boot(page, [{ path: '/docs/theme.md', text: '# 排版测试\n\n正文 **加粗** 与 `代码`。\n\n| A | B |\n| - | - |\n| 1 | 2 |\n' }]);
  await openViaDialog(page, '/docs/theme.md');

  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(darkBg).toBe('rgb(30, 30, 30)');

  await page.locator('.theme-toggle').click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(lightBg).toBe('rgb(255, 255, 255)');
  expect(await page.evaluate(() => localStorage.getItem('md-editor.theme'))).toBe('light');

  const sizes = await page.evaluate(() => {
    const p = document.querySelector('.ProseMirror p')!;
    const h1 = document.querySelector('.ProseMirror h1')!;
    const csP = getComputedStyle(p);
    return {
      pSize: csP.fontSize,
      pLine: csP.lineHeight,
      h1Size: getComputedStyle(h1).fontSize,
    };
  });
  expect(sizes.pSize).toBe('16px');
  expect(Math.abs(parseFloat(sizes.pLine) - 25.6)).toBeLessThan(0.5);
  expect(sizes.h1Size).toBe('32px');

  await page.reload();
  await page.waitForFunction(() => window.__appReady === true);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
});

test.describe('P1 源码模式、查找替换、公式/图表与资源安全', () => {
  test('CodeMirror 6 延迟加载验证与源码↔可视化双向切换（保留未保存修改）', async ({ page }) => {
    await boot(page, [{ path: '/docs/src.md', text: '# 源码测试\n\n原始段落\n' }]);
    await openViaDialog(page, '/docs/src.md');

    const beforeResources = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
    expect(beforeResources.some((u) => /sourceEditor|codemirror/i.test(u))).toBe(false);
    expect(await page.locator('.cm-editor').count()).toBe(0);

    await page.locator('.mode-toggle').click();
    await expect(page.locator('.cm-editor')).toBeVisible();
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().mode)).toBe('source');

    // 在 CodeMirror 中编辑
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.keyboard.type('\n\n源码新增一行\n');
    await page.waitForTimeout(120);

    // 切回可视化：未保存的源码修改仍在且 dirty 保留
    await page.locator('.mode-toggle').click();
    await expect(page.locator('.ProseMirror')).toBeVisible();
    await expect(page.locator('.ProseMirror')).toContainText('源码新增一行');
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().isDirty)).toBe(true);

    // 源码中未保存的修改磁盘未写入
    expect(await page.evaluate(() => window.__appHarness!.getText('/docs/src.md'))).not.toContain('源码新增一行');
  });

  test('可视化查找替换：前后跳转、高亮、跨粗体匹配、全部替换一次撤销全部恢复', async ({ page }) => {
    const md = '苹果 **苹果** 香蕉\n\n苹果派\n';
    await boot(page, [{ path: '/docs/find.md', text: md }]);
    await openViaDialog(page, '/docs/find.md');

    await page.locator('.ProseMirror').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
    await expect(page.locator('.md-findbar')).toBeVisible();

    const input = page.locator('.md-findbar-input').first();
    await input.fill('苹果');
    await expect(page.locator('.md-findbar-count')).toHaveText('1 / 3');
    await expect(page.locator('.md-search-match')).toHaveCount(3);

    await input.press('Enter');
    await expect(page.locator('.md-findbar-count')).toHaveText('2 / 3');
    await input.press('Shift+Enter');
    await expect(page.locator('.md-findbar-count')).toHaveText('1 / 3');

    // 打开替换并全部替换
    await page.evaluate(() => window.__appHarness!.emitMenu('replace'));
    const replaceInput = page.locator('.md-replace-input');
    await expect(replaceInput).toBeVisible();
    await replaceInput.fill('梨');
    await page.locator('.md-replace-all').click();
    await expect(page.locator('.md-findbar-count')).toHaveText('无结果');
    expect(await page.locator('.ProseMirror').textContent()).not.toContain('苹果');
    expect(await page.locator('.ProseMirror').textContent()).toContain('梨 梨 香蕉');

    // 聚焦编辑器执行一次撤销 → 三处替换全部恢复
    await page.keyboard.press('Escape');
    await page.locator('.ProseMirror').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect.poll(async () => (await page.locator('.ProseMirror').textContent()) || '').toContain('苹果');
    expect((await page.locator('.ProseMirror').textContent())?.match(/苹果/g)?.length).toBe(3);
  });

  test('源码模式查找替换全部一次撤销恢复', async ({ page }) => {
    await boot(page, [{ path: '/docs/srcfind.md', text: 'alpha beta alpha\n' }]);
    await openViaDialog(page, '/docs/srcfind.md');
    await page.locator('.mode-toggle').click();
    await expect(page.locator('.cm-editor')).toBeVisible();

    await page.evaluate(() => window.__appHarness!.emitMenu('find'));
    const input = page.locator('.md-findbar-input').first();
    await input.fill('alpha');
    await expect(page.locator('.md-findbar-count')).toHaveText('1 / 2');
    expect(await page.locator('.cm-search-match').count()).toBe(2);

    await page.evaluate(() => window.__appHarness!.emitMenu('replace'));
    await page.locator('.md-replace-input').fill('伽马');
    await page.locator('.md-replace-all').click();
    await expect.poll(async () => page.locator('.cm-content').textContent()).not.toContain('alpha');

    await page.evaluate(() => window.__appHarness!.emitMenu('undo'));
    await expect.poll(async () => page.locator('.cm-content').textContent()).toContain('alpha beta alpha');
  });

  test('KaTeX 按需渲染：无公式文档不加载 katex；合法公式渲染；错误公式保留源码局部提示不阻断编辑', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await boot(page, [{ path: '/docs/no-math.md', text: '# 纯文本\n\n没有公式。\n' }]);
    await openViaDialog(page, '/docs/no-math.md');
    await page.waitForTimeout(300);
    const loadedKatex = await page.evaluate(() =>
      performance.getEntriesByType('resource').some((e) => /katex/i.test(e.name)),
    );
    expect(loadedKatex).toBe(false);

    await page.evaluate(() => {
      window.__appHarness!.seedFile('/docs/math.md', '行内 $E = mc^2$ 公式。\n\n坏公式 $\\unknowncommandxyz$\n\n后续段落保持可编辑。\n');
    });
    await openViaDialog(page, '/docs/math.md');

    await expect(page.locator('.md-math-inline .katex').first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.md-math-error')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.md-math-error')).toContainText('公式解析失败');
    await expect(page.locator('.md-math-error .math-source')).toContainText('unknowncommandxyz');

    await page.locator('.ProseMirror p', { hasText: '后续段落保持可编辑' }).click();
    await page.keyboard.type('OK');
    await expect(page.locator('.ProseMirror')).toContainText('OK');
    expect(errors).toEqual([]);
  });

  test('Mermaid 按需渲染、源码保留、语法错误局部展示与严格安全防注入', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const mermaidMd = [
      '```mermaid',
      'graph TD;',
      '  A[开始] --> B[结束];',
      '```',
      '',
      '```mermaid',
      'graph TD;',
      '  A["<img src=x onerror=window.__xss=99>"] --> B{判断};',
      '  click A "javascript:window.__xss=88"',
      '```',
      '',
      '```mermaid',
      'graph TD;\n  broken syntax [[[[',
      '```',
      '',
    ].join('\n');
    await boot(page, [{ path: '/docs/mermaid.md', text: mermaidMd }]);
    await openViaDialog(page, '/docs/mermaid.md');

    await expect(page.locator('.mermaid-svg-holder svg').first()).toBeVisible({ timeout: 30000 });
    await expect(page.locator('.md-code-block .md-code-content').first()).toContainText('graph TD;');

    // 注入检查：无 window.__xss 写入、SVG 内无 script 或 onerror 属性
    await expect.poll(async () => page.locator('.md-code-block').nth(1).locator('.mermaid-svg-holder svg').count(), { timeout: 20000 }).toBeGreaterThan(0);
    const injectionCheck = await page.evaluate(() => {
      const holder = document.querySelectorAll('.mermaid-svg-holder')[1] as HTMLElement;
      return {
        xss: (window as unknown as Record<string, unknown>).__xss,
        scripts: holder.querySelectorAll('script').length,
        onerrorAttrs: holder.querySelectorAll('[onerror]').length,
      };
    });
    expect(injectionCheck.xss).toBeUndefined();
    expect(injectionCheck.scripts).toBe(0);
    expect(injectionCheck.onerrorAttrs).toBe(0);

    await expect(page.locator('.md-mermaid-error').first()).toBeVisible({ timeout: 20000 });
    expect(errors).toEqual([]);
  });

  test('远程图片默认不联网、点击明确按钮后才请求；外部链接受控打开且拦截危险链接', async ({ page }) => {
    const externalRequests: string[] = [];
    await page.route('https://images.example.test/**', (route) => {
      externalRequests.push(route.request().url());
      // 1x1 透明 PNG
      return route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'),
      });
    });

    const md = [
      '![远程图](https://images.example.test/a.png)',
      '',
      '[外部网页](https://example.com/page)',
      '',
      '[危险脚本](javascript:window.__xss=1)',
      '',
    ].join('\n');
    await boot(page, [{ path: '/docs/img-sec.md', text: md }]);
    await openViaDialog(page, '/docs/img-sec.md');

    await page.waitForTimeout(500);
    expect(externalRequests).toEqual([]);
    await expect(page.locator('.md-remote-image-card')).toBeVisible();
    await expect(page.locator('.md-remote-image-btn')).toHaveText('加载远程图片');

    // 点击明确加载按钮 → 恰好发起一次远程图片请求
    await page.locator('.md-remote-image-btn').click();
    await expect.poll(() => externalRequests.length).toBe(1);

    // Cmd+点击正常外链 → bridge 外部打开，WebView 不跳转
    await page.locator('.ProseMirror a', { hasText: '外部网页' }).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
    await expect.poll(() => page.evaluate(() => window.__appHarness!.getState().openedUrls)).toContain('https://example.com/page');
    expect(page.url()).toContain('app-harness.html');

    // 危险链接：DOM href 不得为 javascript:，Cmd+点击也不会执行或交给外部 opener
    const dangerousHref = await page.locator('.ProseMirror a', { hasText: '危险脚本' }).getAttribute('href');
    expect(dangerousHref ?? '').not.toMatch(/javascript:/i);
    const xss = await page.evaluate(() => (window as unknown as Record<string, unknown>).__xss);
    expect(xss).toBeUndefined();
  });
});

test.describe('任务列表与图片粘贴', () => {
  test('任务列表渲染复选框，点击切换勾选状态并写回 Markdown，撤销可恢复', async ({ page }) => {
    const md = '- [ ] 待办事项甲\n- [x] 已完成事项乙\n';
    await boot(page, [{ path: '/docs/tasks.md', text: md }]);
    await openViaDialog(page, '/docs/tasks.md');

    const boxes = page.locator('input.milkdown-task-checkbox');
    await expect(boxes).toHaveCount(2);
    await expect(boxes.nth(0)).not.toBeChecked();
    await expect(boxes.nth(1)).toBeChecked();

    await boxes.nth(0).click();
    await expect.poll(async () => page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown())).toContain('- [x] 待办事项甲');
    await page.waitForTimeout(600); // 让历史分组区分开两次独立点击
    await boxes.nth(1).click();
    await expect.poll(async () => page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown())).toContain('- [ ] 已完成事项乙');

    await page.locator('.ProseMirror').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await expect.poll(async () => page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown())).toContain('- [x] 已完成事项乙');
  });

  test('粘贴图片保存到文档旁 assets 目录且插入相对路径节点（不覆盖已有同名文件）', async ({ page }) => {
    const path = '/docs/pics 目录/笔记.md';
    await boot(page, [{ path, text: '粘贴图片测试：\n' }]);
    await openViaDialog(page, path);
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');

    await page.evaluate(() => {
      const dt = new DataTransfer();
      // 最小合法 PNG 字节头（harness 虚拟盘按原始字节保存）
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      dt.items.add(new File([bytes], 'screenshot.png', { type: 'image/png' }));
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      document.querySelector('.ProseMirror')!.dispatchEvent(ev);
    });

    await expect.poll(async () => page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown())).toContain('](assets/image-');
    const md = await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown());
    const rel = md.match(/\]\((assets\/image-[^)]+)\)/)?.[1];
    expect(rel).toBeTruthy();
    const fullPath = '/docs/pics 目录/' + rel!;
    expect(await page.evaluate((p) => window.__appHarness!.getRawBase64(p), fullPath)).toBeTruthy();

    // 再次粘贴：文件名不同，不覆盖第一次文件
    await page.evaluate(() => {
      const dt = new DataTransfer();
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);
      dt.items.add(new File([bytes], 'screenshot.png', { type: 'image/png' }));
      document.querySelector('.ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await expect.poll(async () => {
      const m = await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown());
      return (m.match(/assets\/image-/g) || []).length;
    }).toBe(2);
    const md2 = await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown());
    const allRels = Array.from(md2.matchAll(/\]\((assets\/image-[^)]+)\)/g)).map((m) => m[1]);
    expect(allRels[0]).not.toBe(allRels[1]);
  });
});
