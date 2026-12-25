import { test, expect, type Locator, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { THEMES } from '../lib/themes';

async function measure(view: Locator) {
  return view.evaluate(el => {
    const paper = el.querySelector<HTMLElement>('.markdown-body')!;
    const scroller = getComputedStyle(el), body = getComputedStyle(paper);
    return {
      pane: el.clientWidth, paper: paper.getBoundingClientRect().width,
      inset: parseFloat(body.paddingLeft), gutter: parseFloat(scroller.paddingLeft),
      font: body.fontSize, max: body.maxWidth,
      overflow: el.scrollWidth - el.clientWidth,
    };
  });
}
async function open(page: Page, theme: string) {
  await page.addInitScript(theme => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      settings: { theme }, activeId: 'A', imported: ['A', 'B'].map(id => ({
        id, name: `${id}.md`, content: `# ${id}\n\n` + '正文应当充分使用窄面板，同时保留清楚的边界。Responsive reading text.\n\n'.repeat(25),
        origin: '本地导入', addedAt: 1,
      })),
    }));
  }, theme);
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('A');
  await page.getByRole('button', { name: '收起左侧文档库', exact: true }).click();
  const right = page.getByRole('button', { name: '收起右侧栏', exact: true });
  if (await right.isVisible()) await right.click();
}

for (const theme of THEMES) test(`paper whitespace follows each pane in ${theme}`, async ({ page }) => {
  await open(page, theme);
  const single = page.locator('.document-panels .reader-scroll:visible');
  const wide = await measure(single);
  await page.setViewportSize({ width: 480, height: 480 });
  await expect.poll(async () => (await measure(single)).inset).toBeLessThan(wide.inset);
  const narrow = await measure(single);
  expect(narrow.font).toBe(wide.font);
  expect(narrow.max).toBe(wide.max);
  expect(narrow.inset + narrow.gutter).toBeLessThan(28);
  expect(narrow.overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `work/resize-cleanup/single-${theme}.png` });
  await page.setViewportSize({ width: 1200, height: 800 });
  await clickAction(page, '双文档对照');
  const divider = page.getByRole('separator', { name: '调整双文档宽度' });
  await divider.focus(); for (let step = 0; step < 15; step++) await page.keyboard.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', '20');
  const left = page.locator('[data-side=left] .compare-scroll'), right = page.locator('[data-side=right] .compare-scroll');
  const [small, large] = await Promise.all([measure(left), measure(right)]);
  expect(small.inset).toBeLessThan(large.inset);
  expect(small.inset + small.gutter).toBeLessThan(24);
  expect(small.overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `work/resize-cleanup/compare-${theme}.png` });
  await page.locator('[data-side=left]').getByRole('button', { name: '编辑左侧文档' }).click();
  await expect(left.locator('.ProseMirror')).toBeVisible();
  expect((await measure(left)).inset).toBe(small.inset);
});

test('source preview uses the preview width and live resizing retains a readable layout', async ({ page }) => {
  await open(page, 'light');
  await clickAction(page, '源码编辑'); await clickAction(page, '源码预览');
  const preview = page.locator('.document-panels .reader-scroll:visible');
  const before = await measure(preview);
  const divider = page.getByRole('separator', { name: '调整源码与预览宽度' });
  await divider.focus(); for (let step = 0; step < 15; step++) await page.keyboard.press('ArrowRight');
  await expect(divider).toHaveAttribute('aria-valuenow', '80');
  await expect.poll(async () => (await measure(preview)).inset).toBeLessThan(before.inset);
  expect((await measure(preview)).inset).toBeLessThanOrEqual(12);
  expect((await measure(preview)).overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: 'work/resize-cleanup/source-preview.png' });
});
