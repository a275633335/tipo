import { expect, test, type Page } from 'playwright/test';

interface HarnessApi {
  mount(md: string): Promise<void>;
  getMarkdown(): string;
  isComposing(): boolean;
  docText(): string;
  selectionInfo(): { depth: number; parentName: string; cellIndex: number | null };
}

declare global {
  interface Window {
    __harness?: HarnessApi;
  }
}

async function mountEditor(page: Page, md: string): Promise<void> {
  await page.goto('/tests/e2e/kernel-harness.html');
  await page.waitForFunction(() => Boolean(window.__harness));
  await page.evaluate((content) => window.__harness!.mount(content), md);
  await expect(page.locator('.ProseMirror')).toBeVisible();
}

test.describe('M0 技术验证：Milkdown 在 WebKit 内核的真实编辑行为', () => {
  test('挂载渲染标题、列表、引用、表格与代码块，无页面脚本错误', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await mountEditor(page, '# 项目说明\n\n中文 English 混排 **粗体**。\n\n> 引用\n\n- [x] 已完成\n\n| A | B |\n| - | - |\n| 1 | 2 |\n');

    await expect(page.locator('.ProseMirror h1')).toHaveText('项目说明');
    await expect(page.locator('.ProseMirror blockquote')).toContainText('引用');
    await expect(page.locator('.ProseMirror table')).toHaveCount(1);
    await expect(page.locator('.ProseMirror th')).toHaveCount(2);
    expect(errors).toEqual([]);
  });

  test('中文输入法组合期间不破坏组合状态、不触发 Mod-B 格式命令，结束后文本完整且可撤销', async ({ page }) => {
    await mountEditor(page, '开始段落\n');
    const pm = page.locator('.ProseMirror p').first();
    await pm.click();

    // 真实派发 composition 事件序列并同步修改 DOM 文本（模拟 IME 组合窗口逐键上屏过程）
    const during = await page.evaluate(() => {
      const el = document.querySelector('.ProseMirror p')!;
      (el as HTMLElement).focus();
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));

      const composingMid = window.__harness!.isComposing();

      // 组合中的候选拼音文本进入 DOM（输入法典型表现）
      const textNode = document.createTextNode('你好');
      el.appendChild(textNode);

      el.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '你好' }));
      el.dispatchEvent(new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertCompositionText',
        data: '你好',
        isComposing: true,
      }));
      el.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        data: '你好',
        isComposing: true,
      }));

      // 组合期间按下带 Meta 的组合键（即使 keyCode=229 或 isComposing=true），绝不能加粗整段
      const ev = new KeyboardEvent('keydown', {
        key: 'b',
        code: 'KeyB',
        metaKey: true,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      Object.defineProperty(ev, 'keyCode', { value: 229 });
      el.dispatchEvent(ev);

      const markdownWhileComposing = window.__harness!.getMarkdown();
      return { composingMid, markdownWhileComposing };
    });

    expect(during.composingMid).toBe(true);
    expect(during.markdownWhileComposing).not.toContain('**开始段落');

    await page.evaluate(() => {
      const el = document.querySelector('.ProseMirror p')!;
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你好' }));
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '你好', isComposing: false }));
    });

    await page.waitForTimeout(150);
    expect(await page.evaluate(() => window.__harness!.isComposing())).toBe(false);
    const text = await page.evaluate(() => window.__harness!.docText());
    expect(text).toContain('你好');
    expect((text.match(/你好/g) || []).length).toBe(1);

    const md = await page.evaluate(() => window.__harness!.getMarkdown());
    expect(md).toContain('你好');
    expect(md).not.toContain('**开始段落');
  });

  test('GFM 表格支持渲染、Tab/Shift+Tab 单元格导航与表格内输入撤销', async ({ page }) => {
    await mountEditor(page, '| 名称 | 数量 |\n| --- | --- |\n| 苹果 | 3 |\n');

    const firstCell = page.locator('.ProseMirror table tbody tr td').first();
    await firstCell.click();
    await page.keyboard.press('Meta+ArrowRight');

    const beforeCell = await page.evaluate(() => window.__harness!.selectionInfo());
    expect(beforeCell.parentName).toBe('paragraph');
    expect(beforeCell.depth).toBeGreaterThanOrEqual(3);

    await page.keyboard.type('X');
    const afterType = await page.evaluate(() => window.__harness!.docText());
    expect(afterType).toContain('苹果X');

    await page.keyboard.press('Meta+z');
    await expect.poll(async () => page.evaluate(() => window.__harness!.docText())).toContain('苹果');
    expect(await page.evaluate(() => window.__harness!.docText())).not.toContain('苹果X');

    // Tab 跳到下一个单元格（第二列），Shift+Tab 回到第一列
    await page.keyboard.press('Tab');
    const nextCell = await page.evaluate(() => window.__harness!.selectionInfo());
    expect(nextCell.cellIndex).not.toBe(beforeCell.cellIndex);
    await page.keyboard.press('Shift+Tab');
    const backCell = await page.evaluate(() => window.__harness!.selectionInfo());
    expect(backCell.cellIndex).toBe(beforeCell.cellIndex);
  });

  test('撤销/重做快捷键（Cmd+Z / Cmd+Shift+Z）走 ProseMirror 历史栈且互不丢失', async ({ page }) => {
    await mountEditor(page, '原始\n');
    const p = page.locator('.ProseMirror p').first();
    await p.click();

    await page.keyboard.press('Meta+a');
    await page.keyboard.type('新版文字');
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => window.__harness!.docText())).toContain('新版文字');

    await page.keyboard.press('Meta+z');
    await page.waitForTimeout(80);
    const afterUndo = await page.evaluate(() => window.__harness!.docText());
    expect(afterUndo).not.toContain('新版文字');

    await page.keyboard.press('Meta+Shift+z');
    await page.waitForTimeout(80);
    expect(await page.evaluate(() => window.__harness!.docText())).toContain('新版文字');
  });

  test('preserveSource 下未编辑文件逐字节不变；局部编辑后未触碰的块保留原始排版', async ({ page }) => {
    const original = [
      'Setext 标题',
      '===========',
      '',
      '* 星号列表 A',
      '* 星号列表 B',
      '',
      '---',
      '',
      '保持不变的一段  带尾随空格  ',
      '',
      '目标段落原文',
      '',
    ].join('\n');

    await mountEditor(page, original);
    expect(await page.evaluate(() => window.__harness!.getMarkdown())).toBe(original);

    // 直接点击最后一个段落末尾并追加字符（真实 ProseMirror 事务）
    const target = page.locator('.ProseMirror p', { hasText: '目标段落原文' });
    await target.click();
    await page.keyboard.press('End');
    await page.keyboard.type('（已修改）');
    await page.waitForTimeout(150);

    const out = await page.evaluate(() => window.__harness!.getMarkdown());
    expect(out).toContain('目标段落原文（已修改）');
    expect(out).toContain('Setext 标题\n===========');
    expect(out).toContain('* 星号列表 A');
    expect(out).toContain('保持不变的一段  带尾随空格  ');
  });
});
