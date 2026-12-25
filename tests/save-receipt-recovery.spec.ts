import { test, expect } from '@playwright/test';
import { installNativeSourceMock } from './support/native-source-mock';
import { readLibrary } from './support/storage';
type Api = { writes: number; approvals: number; failBarrier: boolean; otherAllowed: () => Promise<boolean>; backup: () => Promise<{ version: number; imported: { id: string; draft?: string; pendingSave?: { targetPath: string } }[] }> };
async function start(page: import('@playwright/test').Page, mode: string) {
  await installNativeSourceMock(page);
  const query = new URLSearchParams({ mode });
  if (process.env.SAVE_RECEIPT_STORAGE_BASE) query.set('storage', process.env.SAVE_RECEIPT_STORAGE_BASE);
  await page.goto('/test-fixtures/save-receipt.html?' + query);
  await page.getByRole('button', { name: '保存到原文件 · Ctrl+S', exact: true }).click();
  await expect(page.getByTestId('error')).not.toHaveText('');
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
}
test('a lost original receipt recovers exactly one saved draft into real IndexedDB and approves close', async ({ page }) => {
  await start(page, 'success');
  expect((await readLibrary(page)).imported[0].draft).toBe('new draft');
  if (await page.locator('.save-error-detail[open]').isVisible())
    await page.locator('.save-error-detail').getByRole('button', {name:'返回编辑'}).click();
  await page.getByRole('button', { name: 'Close fixture' }).click();
  expect(await page.evaluate(() => (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.approvals)).toBe(0);
  if (await page.getByRole('button',{name:'回到编辑'}).isVisible())
    await page.getByRole('button',{name:'回到编辑'}).click();
  if (!await page.locator('.save-error-detail[open]').isVisible())
    await page.getByRole('button', { name:'查看保存问题' }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
  await expect(page.getByTestId('error')).toHaveText('');
  expect((await readLibrary(page)).imported[0]).toMatchObject({ content: 'new draft', draft: undefined, fileVersion: 'v2' });
  if (await page.locator('.save-error-detail[open]').isVisible())
    await page.locator('.save-error-detail').getByRole('button', {name:'返回编辑'}).click();
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await expect(page.getByTestId('ready')).toHaveText('true');
  expect(await page.evaluate(() => { const api = (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture; return [api.writes, api.approvals]; })).toEqual([1, 1]);
});
test('terminal unknown waits for durable quarantine, then keeps drafts and target through close and backup restore', async ({ page }) => {
  await start(page, 'unknown');
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.failBarrier = true; });
  if (await page.getByRole('button',{name:'回到编辑'}).isVisible())
    await page.getByRole('button',{name:'回到编辑'}).click();
  if (!await page.locator('.save-error-detail[open]').isVisible())
    await page.getByRole('button', { name:'查看保存问题' }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
  await expect(page.getByTestId('error')).toContainText('尚未完成恢复');
  expect((await readLibrary(page)).imported[0]).toMatchObject({ content: 'old', draft: 'new draft' });
  expect(await page.evaluate(() => (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.otherAllowed())).toBe(false);
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.failBarrier = false; });
  if (await page.getByRole('button',{name:'回到编辑'}).isVisible())
    await page.getByRole('button',{name:'回到编辑'}).click();
  if (!await page.locator('.save-error-detail[open]').isVisible())
    await page.getByRole('button', { name:'查看保存问题' }).click();
  await page.getByRole('button', { name: '查询本次保存结果', exact: true }).click();
  await expect(page.getByTestId('error')).toContainText('未决目标已保留');
  expect(await page.evaluate(() => (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.otherAllowed())).toBe(true);
  await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.writes)).toBe(1);
  const copied = await page.evaluate(() => (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.backup());
  expect(copied.version).toBe(4);
  expect(copied.imported[0]).toMatchObject({ draft: 'new draft', pendingSave: { targetPath: 'D:/one.md' } });
  if (await page.locator('.save-error-detail[open]').isVisible())
    await page.locator('.save-error-detail').getByRole('button', {name:'返回编辑'}).click();
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(page.getByTestId('ready')).toHaveText('true');
  await page.reload();
  await expect(page.getByRole('button', { name: '保存到原文件 · Ctrl+S', exact: true })).toBeVisible();
  const restored = (await readLibrary(page)).imported[0] as typeof copied.imported[number];
  expect(restored).toMatchObject({ draft: 'new draft', pendingSave: { targetPath: 'D:/one.md' } });
  await page.getByRole('button', { name: '保存到原文件 · Ctrl+S', exact: true }).click();
  await expect(page.getByTestId('error')).toContainText('原保存结果尚未处理');
  expect(await page.evaluate(() => (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.writes)).toBe(0);
});
