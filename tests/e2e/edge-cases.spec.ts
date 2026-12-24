import { expect, test, type Page } from 'playwright/test';

async function bootWithSeed(page: Page, path: string, text: string, extra: { bom?: boolean; crlf?: boolean } = {}): Promise<void> {
  await page.addInitScript(
    ({ p, t, ex }) => {
      sessionStorage.setItem('md-e2e-harness-seed', JSON.stringify([{ path: p, text: t, bom: ex.bom ?? false, crlf: ex.crlf ?? false }]));
      sessionStorage.setItem('harness-pending-open', JSON.stringify([p]));
    },
    { p: path, t: text, ex: extra },
  );
  await page.goto('/tests/e2e/app-harness.html');
  await page.waitForFunction(() => window.__appReady === true);
  await expect.poll(() => page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe(path);
}

async function resetBlankDoc(page: Page): Promise<void> {
  await page.evaluate(() => {
    const app = window.__appHarness!.controller;
    app.getVisualEditor()!.setMarkdown('', { addToHistory: false });
    app.getSession().replaceFromDisk({
      path: '/docs/input-rules.md',
      text: '',
      bom: false,
      eol: 'lf',
      preferredEol: 'lf',
      readonly: false,
      fingerprint: { size: 0, mtimeMs: 1, sha256: '0'.repeat(64) },
    });
    app.getVisualEditor()!.focus();
  });
}

test.describe('规范第 8 节补充验收：输入规则、选区、剪贴板、XSS、宽内容、IME 与快速保存', () => {
  test('输入常用 Markdown 语法自动转换为对应节点（标题、引用、列表、代码围栏、粗体）', async ({ page }) => {
    await bootWithSeed(page, '/docs/ir.md', '初始\n');

    await resetBlankDoc(page);
    await page.keyboard.type('# ');
    await page.keyboard.type('自动标题');
    await expect(page.locator('.ProseMirror h1')).toHaveText('自动标题');
    expect(await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown())).toContain('# 自动标题');

    await resetBlankDoc(page);
    await page.keyboard.type('> ');
    await page.keyboard.type('自动引用');
    await expect(page.locator('.ProseMirror blockquote')).toContainText('自动引用');

    await resetBlankDoc(page);
    await page.keyboard.type('- ');
    await page.keyboard.type('列表项');
    await expect(page.locator('.ProseMirror li')).toContainText('列表项');

    await resetBlankDoc(page);
    await page.keyboard.type('```ts');
    await page.keyboard.press('Enter');
    await expect(page.locator('.md-code-block')).toHaveCount(1);
    await expect(page.locator('.md-code-lang')).toHaveText('ts');
    await page.keyboard.type('const x = 1;');
    const codeMd = await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.getMarkdown());
    expect(codeMd).toContain('```ts');
    expect(codeMd).toContain('const x = 1;');

    await resetBlankDoc(page);
    await page.keyboard.type('普通 **粗体文字** 结束');
    await expect(page.locator('.ProseMirror strong')).toHaveText('粗体文字');
  });

  test('跨段落选区加粗与一次撤销；粘贴 HTML/纯文本保留格式且不执行脚本', async ({ page }) => {
    await bootWithSeed(page, '/docs/selection.md', '第一段文字\n\n第二段文字\n');
    await page.locator('.ProseMirror p').first().click({ position: { x: 1, y: 8 } });
    for (let i = 0; i < 30; i++) await page.keyboard.press('Shift+ArrowRight');

    const selInfo = await page.evaluate(() => {
      const view = window.__appHarness!.controller.getVisualEditor()!.getEditorView();
      return { from: view.state.selection.from, to: view.state.selection.to };
    });
    expect(selInfo.from).toBeLessThanOrEqual(2);
    expect(selInfo.to).toBeGreaterThanOrEqual(12);

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b');
    await expect(page.locator('.ProseMirror p').first().locator('strong')).toHaveText('第一段文字');
    await expect(page.locator('.ProseMirror p').nth(1).locator('strong')).toHaveText('第二段文字');

    await page.locator('.ProseMirror p').last().click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__pasteXss = 0;
      const dt = new DataTransfer();
      dt.setData('text/html', '<p>粘贴<strong>加粗</strong>内容</p><script>window.__pasteXss=1</script>');
      dt.setData('text/plain', '粘贴加粗内容');
      document.querySelector('.ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('.ProseMirror')).toContainText('加粗');
    expect(await page.evaluate(() => (window as unknown as Record<string, number>).__pasteXss || 0)).toBe(0);
    expect(await page.locator('.ProseMirror script').count()).toBe(0);
  });

  test('恶意原始 HTML（script / img onerror / iframe）可视化模式下零脚本执行且源码完整保留', async ({ page }) => {
    const md = [
      '# 安全测试',
      '',
      '<script>window.__htmlXss = (window.__htmlXss || 0) + 1;</script>',
      '',
      '<img src="x" onerror="window.__htmlImgXss = 1" alt="恶意图">',
      '',
      '<iframe srcdoc="<script>window.__frameXss=1</script>"></iframe>',
      '',
      '正常段落 [javascript 链接](javascript:window.__jsLinkXss=1)',
      '',
    ].join('\n');
    await bootWithSeed(page, '/docs/xss.md', md);

    await expect(page.locator('.ProseMirror h1')).toHaveText('安全测试');
    await page.waitForTimeout(500);

    const check = await page.evaluate(() => ({
      w: window as unknown as Record<string, unknown>,
      scriptTags: document.querySelectorAll('.ProseMirror script').length,
      iframeTags: document.querySelectorAll('.ProseMirror iframe').length,
      onerrorEls: document.querySelectorAll('.ProseMirror [onerror]').length,
      md: window.__appHarness!.controller.getVisualEditor()!.getMarkdown(),
    }));
    expect(check.scriptTags).toBe(0);
    expect(check.iframeTags).toBe(0);
    expect(check.onerrorEls).toBe(0);
    const flags = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return [w.__htmlXss, w.__htmlImgXss, w.__frameXss, w.__jsLinkXss];
    });
    expect(flags).toEqual([undefined, undefined, undefined, undefined]);
    // 源码字符串保留但从不作为 HTML 执行
    expect(check.md).toContain('<script>');
    expect(check.md).toContain('onerror');
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().isDirty)).toBe(false);
  });

  test('长代码行与超宽表格在各自容器内横向滚动，不撑破正文宽度', async ({ page }) => {
    const longLine = 'const value = "' + '超长代码字符 abcdefghijklmnopqrstuvwxyz '.repeat(20) + '";';
    const wideTable = [
      '| ' + Array.from({ length: 14 }, (_, i) => `宽列标题${i + 1}`).join(' | ') + ' |',
      '| ' + Array.from({ length: 14 }, () => '---').join(' | ') + ' |',
      '| ' + Array.from({ length: 14 }, (_, i) => `单元格内容 ${i + 1} 额外的文字`).join(' | ') + ' |',
    ].join('\n');
    await bootWithSeed(page, '/docs/wide.md', `# 宽内容\n\n\`\`\`ts\n${longLine}\n\`\`\`\n\n${wideTable}\n`);
    await openReady(page);

    await expect(page.locator('.md-code-block')).toBeVisible();
    await expect(page.locator('.ProseMirror table')).toBeVisible();

    const geom = await page.evaluate(() => {
      const scroller = document.querySelector('.editor-scroll') as HTMLElement;
      const scRect = scroller.getBoundingClientRect();
      const pre = document.querySelector('.md-code-pre') as HTMLElement;
      const wrap = document.querySelector('.ProseMirror table') as HTMLElement;
      return {
        scrollerWidth: scRect.width,
        preFitsInScroller: pre.getBoundingClientRect().right <= scRect.right + 1 && pre.getBoundingClientRect().left >= scRect.left - 1,
        tableWrapperFitsInScroller: wrap.getBoundingClientRect().right <= scRect.right + 1 && wrap.getBoundingClientRect().left >= scRect.left - 1,
        preHasHorizontalScroll: pre.scrollWidth > pre.clientWidth,
        tableHasHorizontalScroll: wrap.scrollWidth > wrap.clientWidth,
        bodyNoHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth,
      };
    });
    expect(geom.preFitsInScroller).toBe(true);
    expect(geom.tableWrapperFitsInScroller).toBe(true);
    expect(geom.preHasHorizontalScroll).toBe(true);
    expect(geom.tableHasHorizontalScroll).toBe(true);
    expect(geom.bodyNoHorizontalOverflow).toBe(true);
  });

  test('输入法组合期间禁止切换模式破坏组合状态与选区', async ({ page }) => {
    await bootWithSeed(page, '/docs/ime-switch.md', '组合中切换保护测试\n');
    await page.locator('.ProseMirror p').first().click();

    await page.evaluate(() => {
      const el = document.querySelector('.ProseMirror p') as HTMLElement;
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    });
    expect(await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.isComposing())).toBe(true);

    const switched = await page.evaluate(() => window.__appHarness!.controller.toggleMode());
    expect(switched).toBe(false);
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().mode)).toBe('visual');
    expect(await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.isComposing())).toBe(true);

    await page.evaluate(() => {
      const el = document.querySelector('.ProseMirror p') as HTMLElement;
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    });
    expect(await page.evaluate(() => window.__appHarness!.controller.getVisualEditor()!.isComposing())).toBe(false);
  });

  test('只读文件标记显示在标题栏，写入被拒绝且保留 dirty；恢复草稿“丢弃”分支清空草稿', async ({ page }) => {
    const ro = '/docs/read-only.md';
    await page.addInitScript(
      (p) => {
        sessionStorage.setItem('md-e2e-harness-seed', JSON.stringify([{ path: p, text: '只读文件内容\n' }]));
        sessionStorage.setItem('harness-pending-open', JSON.stringify([p]));
      },
      ro,
    );
    await page.goto('/tests/e2e/app-harness.html');
    await page.waitForFunction(() => window.__appReady === true);
    await expect.poll(() => page.evaluate(() => window.__appHarness!.controller.getSession().path)).toBe(ro);
    await page.evaluate((p) => window.__appHarness!.setReadonlyPath(p, true), ro);
    await page.evaluate(async (p) => {
      const fresh = await window.__appHarness!.bridge.readFile(p);
      const app = window.__appHarness!.controller;
      app.getSession().replaceFromDisk(fresh);
      await app.getVisualEditor()!.setMarkdown(fresh.text, { addToHistory: false });
      app.refreshChrome();
    }, ro);
    await expect(page.locator('.doc-title')).toContainText('只读');

    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.type('试图修改只读文件');
    await page.evaluate(() => window.__appHarness!.emitMenu('save'));
    await expect(page.locator('.md-banner-error')).toBeVisible();
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().isDirty)).toBe(true);
    expect(await page.evaluate((p) => window.__appHarness!.getText(p), ro)).toBe('只读文件内容\n');

    // 丢弃草稿分支：写入一个恢复草稿后重载并选择丢弃
    await page.evaluate(async () => {
      await window.__appHarness!.bridge.saveDraft({
        id: 'draft-e2e-discard-test',
        path: '/docs/other.md',
        text: '这份草稿应被用户丢弃',
        bom: false,
        eol: 'lf',
        preferredEol: 'lf',
        fingerprint: null,
      });
    });
    await page.reload();
    await page.waitForFunction(() => window.__appReady === true);
    const modal = page.locator('.md-modal');
    await expect(modal).toBeVisible();
    await modal.locator('button', { hasText: '丢弃这些草稿' }).click();
    await expect.poll(() => page.evaluate(() => window.__appHarness!.getDrafts().length)).toBe(0);
    await expect(page.locator('.ProseMirror')).not.toContainText('这份草稿应被用户丢弃');
  });

  test('快速连续触发多次保存时串行执行且最终磁盘为最新快照', async ({ page }) => {
    const path = '/docs/rapid-save.md';
    await bootWithSeed(page, path, '初始内容\n');
    await page.evaluate(() => {
      window.__appHarness!.setPersistentWriteError(null);
    });

    const result = await page.evaluate(async () => {
      const app = window.__appHarness!.controller;
      const view = app.getVisualEditor()!.getEditorView();
      const promises: Array<Promise<boolean>> = [];
      for (let i = 1; i <= 6; i++) {
        const pos = Math.max(1, view.state.doc.content.size - 1);
        view.dispatch(view.state.tr.insertText(`批次${i}`, pos));
        app.getSession().setText(app.getVisualEditor()!.getMarkdown());
        promises.push(app.saveInteractive());
      }
      const results = await Promise.all(promises);
      return {
        allTrue: results.every(Boolean),
        isDirty: app.getSession().isDirty,
        expectedDisk: app.getSession().textForDisk(app.getVisualEditor()!.getMarkdown()),
        actualDisk: null as string | null,
      };
    });
    const actual = await page.evaluate((p) => window.__appHarness!.getText(p), path);
    expect(result.allTrue).toBe(true);
    expect(result.isDirty).toBe(false);
    expect(actual).toBe(result.expectedDisk);
    expect(actual).toContain('批次6');
  });

  test('大纲跳级 H1→H3→H2 层级正确且滚到底部高亮最后章节', async ({ page }) => {
    const filler = Array.from({ length: 70 }, (_, i) => `跳级大纲测试填充段落 ${i}，用于产生足够的纵向滚动高度。`).join('\n\n');
    const md = `# 根章节\n\n${filler}\n\n### 跳级 H3\n\n${filler}\n\n## 回退 H2\n\n末尾内容\n`;
    await bootWithSeed(page, '/docs/skip-level.md', md);
    await openReady(page);

    const items = page.locator('.outline-item');
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toHaveText('根章节');
    await expect(items.nth(1)).toHaveText('跳级 H3');
    await expect(items.nth(2)).toHaveText('回退 H2');
    const depths = await page.locator('.outline-row').evaluateAll((els) => els.map((e) => getComputedStyle(e).getPropertyValue('--outline-depth').trim()));
    expect(depths[0]).toBe('0');
    expect(depths[1]).toBe('1');
    expect(depths[2]).toBe('1');

    // 滚动到文档底部（底部末尾内容不足一屏时，最后标题也应成为当前章节）
    await page.evaluate(() => {
      const sc = document.querySelector('.editor-scroll') as HTMLElement;
      sc.scrollTop = sc.scrollHeight;
    });
    await expect.poll(async () => page.locator('.outline-row.is-active').first().textContent()).toContain('回退 H2');
  });
});

async function openReady(page: Page): Promise<void> {
  await expect(page.locator('.ProseMirror')).toBeVisible();
}
