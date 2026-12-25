import { test, expect } from '@playwright/test';
import { readLibrary } from './support/storage';
import { validateSnapshot } from '../lib/reader-storage';
import { DEFAULT_COMPARISON } from '../lib/comparison';

test('split limits accept both endpoints and still reject invalid saved ratios', () => {
  for (const ratio of [20, 24, 25, 50, 75, 76, 80]) expect(() => validateSnapshot({ imported: [], comparison: { ...DEFAULT_COMPARISON, ratio } })).not.toThrow();
  for (const ratio of [19, 81, NaN, Infinity]) expect(() => validateSnapshot({ imported: [], comparison: { ...DEFAULT_COMPARISON, ratio } })).toThrow('invalid-comparison');
});

test('dragging either comparison endpoint saves the draft and restores after reload', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(['One', 'Two'].map(name => ({ name: name + '.md', mimeType: 'text/markdown', buffer: Buffer.from('# ' + name + '\n\nOriginal text.\n') })));
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await page.getByRole('button', { name: '编辑左侧文档', exact: true }).click();
  const editor = page.locator('[data-side=left] .ProseMirror');
  await editor.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' Keep this draft.');
  const divider = page.getByRole('separator', { name: '调整双文档宽度' });
  for (const ratio of [20, 80]) {
    const box = (await divider.boundingBox())!, area = (await page.locator('.comparison-columns').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(ratio === 20 ? area.x + 1 : area.x + area.width - 1, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(divider).toHaveAttribute('aria-valuenow', String(ratio));
    await expect.poll(async () => (await readLibrary(page)).comparison?.ratio).toBe(ratio);
    expect((await readLibrary(page)).imported.find(doc => doc.name === 'One.md')?.draft).toContain('Keep this draft.');
    await expect(page.locator('.storage-error')).toHaveCount(0);
  }
  await divider.focus();
  await divider.press('ArrowRight');
  await expect(divider).toHaveAttribute('aria-valuenow', '80');
  await page.reload();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await expect(divider).toHaveAttribute('aria-valuenow', '80');
  await expect(page.locator('[data-side=left] article:visible')).toContainText('Keep this draft.');
  await divider.press('Home');
  await expect.poll(async () => (await readLibrary(page)).comparison?.ratio).toBe(50);
});

test('settings focus and restored focus do not show hints, while hover does', async ({ page }) => {
  await page.goto('/');
  const settings = page.getByRole('button', { name: '阅读设置', exact: true });
  await settings.click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  const close = page.getByRole('button', { name: '关闭设置', exact: true });
  await expect(close).toBeFocused();
  await close.hover();
  await expect(page.getByRole('tooltip')).toHaveText('关闭设置');
  await close.click();
  await page.mouse.move(5, 5);
  await expect(settings).toBeFocused();
  await page.waitForTimeout(500);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await settings.hover();
  await expect(page.getByRole('tooltip')).toHaveText('阅读设置');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.mouse.move(5, 5);
  await settings.press('Enter');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});
