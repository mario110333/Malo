import { test, expect } from '@playwright/test';
import { THEMES } from '../lib/themes';

for (const [locale, compare, exporting, close] of [
  ['zh-CN', '双文档对照', '导出', '关闭'],
  ['en', 'Compare documents', 'Export', 'Close'],
  ['zh-TW', '雙文檔對照', '匯出', '關閉'],
]) {
  test(`release views fit narrow windows in ${locale} across all themes`, async ({ browser }) => {
    for (const theme of THEMES) {
      const context = await browser.newContext({ viewport: { width: 800, height: 700 }, baseURL: 'http://127.0.0.1:5178' });
      const page = await context.newPage();
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem('luna-md-reader-v1', JSON.stringify({
          imported: [{ id: 'one', name: 'one.md', content: '# 中文标题\n\nA quotation for review.\n\n|项目|说明|\n|---|---|\n|Markdown|保留原文|', origin: '本地导入', addedAt: 1 },
            { id: 'two', name: 'two.md', content: '# Second\n\n另一篇文档。', origin: '本地导入', addedAt: 2 }],
          activeId: 'one', settings: { locale, theme }, positions: {}, marks: [],
        }));
      }, { locale, theme });
      // Each theme uses a fresh database so this checks migration and the
      // initial layout, without relying on private React state.
      await page.goto('/');
      await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
      // At this width the open context sidebar is an intentional overlay.
      await page.locator('.top-actions button[aria-expanded=true]').click();
      await page.getByRole('button', { name: compare, exact: true }).click();
      await expect(page.locator('.compare-pane')).toHaveCount(2);
      expect(await page.locator('.comparison-columns').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThan(3);
      await page.getByRole('button', { name: locale === 'en' ? 'File' : locale === 'zh-TW' ? '檔案' : '文件', exact: true }).click();
      await page.getByRole('button', { name: exporting, exact: true }).click();
      const dialog = page.locator('.export-dialog');
      await expect(dialog).toBeVisible();
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(801);
      expect(box.y + box.height).toBeLessThanOrEqual(701);
      await expect(dialog.getByRole('button', { name: close, exact: true })).toBeInViewport();
      await page.screenshot({ path: `work/release-${locale}-${theme}.png` });
      await context.close();
    }
  });
}
