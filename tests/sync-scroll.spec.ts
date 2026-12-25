import { clickAction } from './support/actions';
import { test, expect } from '@playwright/test';
import { renderDocument } from '../lib/markdown';
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings';
import { readLibrary } from './support/storage';

test('source sync defaults on for new and legacy settings and preserves an explicit opt-out', () => {
  expect(DEFAULT_SETTINGS.sourceSync).toBe(true);
  expect(normalizeSettings().sourceSync).toBe(true);
  expect(normalizeSettings({ theme: 'dark' }).sourceSync).toBe(true);
  expect(normalizeSettings({ sourceSync: false }).sourceSync).toBe(false);
});

test('source mapping covers headings, paragraphs, tables, code and math without changing source', () => {
  const source = '# Title\r\n\r\nParagraph\r\n\r\n| a |\r\n| - |\r\n| b |\r\n\r\n```js\r\nx\r\n```\r\n\r\n$$x$$';
  const html = renderDocument(source).html;
  for (const line of [1, 3, 5, 9, 13]) expect(html).toContain(`data-source-line="${line}"`);
  expect(html).toContain('data-source-end="11"');
  expect(html).toContain('katex');
});

test('split scrolling follows source blocks in both directions and stops when disabled', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await clickAction(page, '新建 Markdown');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  const source = Array.from({ length: 100 }, (_, i) => `## Section ${i}\n\nParagraph ${i} with **bold** text.\n`).join('\n');
  await editor.fill(source);
  await clickAction(page, '源码预览');
  await expect(page.getByRole('button', { name: '同步滚动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const scroller = page.locator('.cm-scroller');
  const reader = page.locator('.reader-scroll');
  await scroller.evaluate(element => { element.scrollTop = 1000; });
  await expect.poll(() => reader.evaluate(element => element.scrollTop)).toBeGreaterThan(1000);
  const settled = await reader.evaluate(element => element.scrollTop);
  await page.waitForTimeout(300);
  expect(Math.abs(await reader.evaluate(element => element.scrollTop) - settled)).toBeLessThan(5);
  await reader.evaluate(element => { element.scrollTop = 500; });
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeLessThan(500);
  await page.getByRole('button', { name: '同步滚动', exact: true }).click();
  await page.waitForTimeout(200);
  const before = await reader.evaluate(element => element.scrollTop);
  await scroller.evaluate(element => { element.scrollTop = 1800; });
  await page.waitForTimeout(250);
  expect(await reader.evaluate(element => element.scrollTop)).toBe(before);
  await expect.poll(async () => (await readLibrary(page)).settings?.sourceSync).toBe(false);
  await page.reload();
  await clickAction(page, '源码预览');
  await expect(page.getByRole('button', { name: '同步滚动', exact: true })).toHaveAttribute('aria-pressed', 'false');
});

test('long-document delayed layout keeps the corresponding paragraph visible', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await clickAction(page, '新建 Markdown');
  const source = Array.from({ length: 240 }, (_, i) => `## Section ${i}\n\nParagraph ${i} ${'中文 long text '.repeat(55)}\n`).join('\n');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill(source);
  await clickAction(page, '源码预览');
  await expect(page.locator('article.markdown-body h2')).toHaveCount(240);
  await expect(page.getByRole('button', { name: '同步滚动', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.cm-scroller').evaluate(element => { element.scrollTop = 3000; });
  await expect.poll(async () => page.evaluate(() => {
    const sourceView = document.querySelector('.cm-scroller')!;
    const preview = document.querySelector('.reader-scroll')!;
    const visibleIndex = (root: Element, selector: string) => {
      const top = root.getBoundingClientRect().top + 22;
      const block = [...root.querySelectorAll(selector)].find(element => {
        const rect = element.getBoundingClientRect(); return rect.top <= top && rect.bottom > top;
      });
      return Number(block?.textContent?.match(/(?:Section|Paragraph) (\d+)/)?.[1] ?? -1000);
    };
    return Math.abs(visibleIndex(sourceView, '.cm-line') - visibleIndex(preview, 'article > [data-source-line], article > .reading-chunk > [data-source-line]'));
  })).toBeLessThanOrEqual(1);
});
