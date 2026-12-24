import { expect, test } from 'playwright/test';

declare global {
  interface Window {
    __mdLastSafetyAuditMs?: number;
  }
}

test.describe('大文档分级安全门禁：首开不被全量 AST 审计阻塞，后台审计保护原文', () => {
  test('大型常规文档（>200K 字符）快速进入可视化编辑，后台审计通过后保持可视化且不标 dirty', async ({ page }) => {
    const blocks: string[] = ['# 大型常规基准文档', ''];
    let len = 0;
    let i = 0;
    while (len < 260_000) {
      const b = `第 ${++i} 段：常规中英文混排正文段落，包含 **粗体** 与 \`code\`，用于构造超过阈值的大文档。`;
      blocks.push(b, '');
      len += b.length + 2;
      if (i % 20 === 0) {
        blocks.push(`## 第 ${i / 20} 节`, '');
      }
    }
    const md = blocks.join('\n');
    await page.addInitScript(
      ({ content }) => {
        sessionStorage.setItem('md-e2e-harness-seed', JSON.stringify([{ path: '/docs/large-safe.md', text: content }]));
        sessionStorage.setItem('harness-pending-open', JSON.stringify(['/docs/large-safe.md']));
      },
      { content: md },
    );
    await page.goto('/tests/e2e/app-harness.html');
    await page.waitForFunction(() => window.__appReady === true);

    // 冷启动打开超过 200K 阈值且完全安全的文档，应进入可视化并保持 clean
    await expect.poll(() => page.evaluate(() => window.__appHarness!.controller.getSession().path), { timeout: 15000 }).toBe('/docs/large-safe.md');
    await expect.poll(() => page.evaluate(() => typeof window.__mdLastSafetyAuditMs === 'number'), { timeout: 15000 }).toBe(true);
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().mode)).toBe('visual');
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().isDirty)).toBe(false);
    await expect(page.locator('.md-banner-info')).toHaveCount(0);
  });

  test('大型含保守风险结构的文档在后台审计后被保护至源码模式，原文字节内容与 dirty 状态不变', async ({ page }) => {
    const filler = '填充普通段落文字，用于扩大文档体积超过阈值，确保后台异步审计分支被触发。\n\n'.repeat(9000);
    const risky = '[**加粗链接文字**](https://example.com "提示")\n';
    const md = `# 大文档安全保护\n\n${filler}\n\n${risky}`;
    expect(md.length).toBeGreaterThan(200_000);

    await page.addInitScript(
      ({ content }) => {
        sessionStorage.setItem('md-e2e-harness-seed', JSON.stringify([{ path: '/docs/large-risky.md', text: content }]));
        sessionStorage.setItem('harness-pending-open', JSON.stringify(['/docs/large-risky.md']));
      },
      { content: md },
    );
    await page.goto('/tests/e2e/app-harness.html');
    await page.waitForFunction(() => window.__appReady === true);

    await expect.poll(() => page.evaluate(() => window.__appHarness!.controller.getSession().mode), { timeout: 20000 }).toBe('source');
    await expect.poll(() => page.evaluate(() => typeof window.__mdLastSafetyAuditMs === 'number'), { timeout: 15000 }).toBe(true);
    await expect(page.locator('.cm-editor')).toBeVisible();
    expect(await page.evaluate(() => window.__appHarness!.controller.getSession().isDirty)).toBe(false);
    expect(await page.evaluate(() => window.__appHarness!.controller.getSourceEditor()!.getText())).toBe(md);
    await expect(page.locator('.md-banner-info')).toContainText('已保护原文');
  });
});
