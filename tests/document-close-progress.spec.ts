import { test, expect, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

type Fixture = {
  pending: { id: string } | null;
  finish: (success: boolean) => void;
  changeSaved: (mode: 'metadata' | 'draft') => void;
  blockClose: () => void;
  writes: string[];
  approvals: number;
  barriers: number;
  failBarrier: boolean;
  changeBeforeApproval: boolean;
};
async function pending(page: Page, id: string) { await expect.poll(() => page.evaluate(() => (window as unknown as { closeFixture: Fixture }).closeFixture.pending?.id)).toBe(id); }
async function finish(page: Page, success: boolean) { await page.evaluate(success => (window as unknown as { closeFixture: Fixture }).closeFixture.finish(success), success); }

test('close progress fixes the original batch and retries only the unsaved remainder after failure and cancellation', async ({ page }) => {
  await page.goto('/test-fixtures/document-close.html');
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.getByRole('button', { name: '全部保存并关闭', exact: true }).click();
  await pending(page, 'one');
  await expect(page.locator('.close-save-progress')).toContainText('1/3 · one.md');
  await finish(page, true);
  await pending(page, 'two');
  await expect(page.locator('.close-save-progress')).toContainText('2/3 · two.md');
  await finish(page, false);
  await expect(page.getByRole('button', { name: '继续保存并关闭' })).toBeEnabled();
  expect((await readLibrary(page)).imported.map(doc => doc.draft)).toEqual([undefined, 'Draft two', 'Draft three']);
  await page.getByRole('button', { name: '继续保存并关闭' }).click();
  await pending(page, 'two');
  await finish(page, false);
  await page.getByRole('button', { name: '继续保存并关闭' }).click();
  await pending(page, 'two');
  await finish(page, true);
  await pending(page, 'three');
  await expect(page.locator('.close-save-progress')).toContainText('3/3 · three.md');
  await finish(page, true);
  await expect(page.getByTestId('ready')).toHaveText('true');
  const receipt = await page.evaluate(() => { const { writes, approvals } = (window as unknown as { closeFixture: Fixture }).closeFixture; return { writes, approvals }; });
  expect(receipt).toEqual({ writes: ['one', 'two', 'two', 'two', 'three'], approvals: 1 });
  expect((await readLibrary(page)).imported.map(doc => doc.content)).toEqual(['Draft one', 'Draft two', 'Draft three']);
});

test('storage barrier failure keeps the dialog and drafts, and a safe choice can be retried at a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await page.goto('/test-fixtures/document-close.html?theme=ink');
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.evaluate(() => { (window as unknown as { closeFixture: Fixture }).closeFixture.failBarrier = true; });
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('草稿保存失败');
  expect((await readLibrary(page)).imported.map(doc => doc.draft)).toEqual(['Draft one', 'Draft two', 'Draft three']);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.unsaved-dialog')).not.toBeVisible();
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.evaluate(() => { (window as unknown as { closeFixture: Fixture }).closeFixture.failBarrier = false; });
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(page.getByTestId('ready')).toHaveText('true');
  expect((await readLibrary(page)).imported.map(doc => doc.draft)).toEqual(['Draft one', 'Draft two', 'Draft three']);
});

test('retrying the final close barrier never writes any already saved document again', async ({ page }) => {
  await page.goto('/test-fixtures/document-close.html');
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.getByRole('button', { name: '全部保存并关闭', exact: true }).click();
  for (const id of ['one', 'two', 'three']) {
    await pending(page, id);
    if (id === 'three') await page.evaluate(() => { (window as unknown as { closeFixture: Fixture }).closeFixture.failBarrier = true; });
    await finish(page, true);
  }
  await expect(page.getByRole('alert')).toContainText('草稿保存失败');
  await expect(page.locator('.close-save-progress')).toContainText('已保存 3/3');
  await page.evaluate(() => { (window as unknown as { closeFixture: Fixture }).closeFixture.failBarrier = false; });
  await page.getByRole('button', { name: '继续保存并关闭' }).click();
  await expect(page.getByTestId('ready')).toHaveText('true');
  expect(await page.evaluate(() => (window as unknown as { closeFixture: Fixture }).closeFixture.writes)).toEqual(['one', 'two', 'three']);
});

test('discard closes only after the discarded snapshot is durably stored', async ({ page }) => {
  await page.goto('/test-fixtures/document-close.html');
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByTestId('ready')).toHaveText('true');
  expect((await readLibrary(page)).imported.map(doc => [doc.content, doc.draft])).toEqual([
    ['Saved one', undefined], ['Saved two', undefined], ['Saved three', undefined],
  ]);
});

for (const when of ['while the prompt is open', 'after the storage barrier']) test(`discard never consumes a newer draft that arrived ${when}`, async ({ page }) => {
  await page.goto('/test-fixtures/document-close.html');
  await page.getByRole('button', { name: 'Close fixture' }).click();
  const dialog = page.locator('.unsaved-dialog');
  await expect(dialog).toBeVisible();
  await page.evaluate(when => {
    const app = (window as unknown as { closeFixture: Fixture }).closeFixture;
    if (when === 'after the storage barrier') app.changeBeforeApproval = true;
    else app.changeSaved('draft');
  }, when);
  await dialog.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('草稿已变化');
  expect(await page.evaluate(() => (window as unknown as { closeFixture: Fixture }).closeFixture.approvals)).toBe(0);
  if (when === 'after the storage barrier') {
    expect((await readLibrary(page)).imported[0].draft).toBe('Newer draft after first save');
  }
  await dialog.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(page.getByTestId('ready')).toHaveText('true');
  expect((await readLibrary(page)).imported.map(doc => doc.draft)).toEqual(['Newer draft after first save', 'Draft two', 'Draft three']);
});

test('native refusal after partial save and discard restores only the unsaved remainder', async ({ page }) => {
  await page.goto('/test-fixtures/document-close.html');
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.getByRole('button', { name: '全部保存并关闭', exact: true }).click();
  await pending(page, 'one'); await finish(page, true);
  await pending(page, 'two'); await finish(page, false);
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByTestId('ready')).toHaveText('true');
  await page.evaluate(() => (window as unknown as { closeFixture: Fixture }).closeFixture.blockClose());
  await expect(page.getByTestId('ready')).toHaveText('false');
  const reopened = (await readLibrary(page)).imported;
  expect(reopened.map(doc => [doc.content, doc.draft])).toEqual([
    ['Draft one', undefined], ['Saved two', 'Draft two'], ['Saved three', 'Draft three'],
  ]);
  expect(await page.evaluate(() => (window as unknown as { closeFixture: Fixture }).closeFixture.writes)).toEqual(['one', 'two']);
});

for (const mode of ['metadata', 'draft'] as const) test(`a later ${mode} change to an already saved document is preserved`, async ({ page }) => {
  await page.goto('/test-fixtures/document-close.html');
  await page.getByRole('button', { name: 'Close fixture' }).click();
  await page.getByRole('button', { name: '全部保存并关闭', exact: true }).click();
  await pending(page, 'one'); await finish(page, true);
  await pending(page, 'two');
  await page.evaluate(mode => (window as unknown as { closeFixture: Fixture }).closeFixture.changeSaved(mode), mode);
  await finish(page, true);
  await pending(page, 'three'); await finish(page, true);
  if (mode === 'draft') {
    await expect(page.getByRole('alert')).toContainText('保存后仍有新修改');
    await expect(page.getByTestId('ready')).toHaveText('false');
    await page.getByRole('button', { name: '继续保存并关闭' }).click();
    await pending(page, 'one'); await finish(page, true);
  }
  await expect(page.getByTestId('ready')).toHaveText('true');
  const saved = (await readLibrary(page)).imported.find(doc => doc.id === 'one')!;
  if (mode === 'metadata') expect(saved).toMatchObject({ displayName: 'Newer metadata', fileVersion: 'metadata-v3', association: { generation: 'newer-generation' } });
  else expect(saved.content).toBe('Newer draft after first save');
  expect(await page.evaluate(() => (window as unknown as { closeFixture: Fixture }).closeFixture.writes)).toEqual(mode === 'metadata' ? ['one', 'two', 'three'] : ['one', 'two', 'three', 'one']);
});
