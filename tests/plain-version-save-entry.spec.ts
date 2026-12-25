import { test, expect, type Page } from '@playwright/test';
import type { ReaderDocument } from '../lib/documents';
import { applyPlainSaveHistoryEvent, interruptedHistoryEvent, recoverPlainVersionCopy } from '../lib/plain-version-history';
import type { ReaderSnapshot } from '../lib/reader-storage';
import { installNativeSourceMock } from './support/native-source-mock';
type Api = { mode: string; calls: number; writes: number; acknowledgements: number; adoptions: number; phases: string[];
  failHistory: string | null; historyError: string; failRestore: boolean; beforeWritePreimage: string | null; readDisk: () => Promise<ReaderSnapshot> };
async function start(page: Page, mode: string) {
  page.on('pageerror', error => { throw error; });
  await installNativeSourceMock(page); await page.goto('/test-fixtures/save-receipt.html?history=1&mode=' + mode);
  await expect(page.getByRole('button', { name: 'Open target history', exact: true })).toBeVisible();
}
const read = (page: Page) => page.evaluate(() => (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.readDisk());
const actor = (page: Page) => page.evaluate(() => { const api = (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture;
  return { calls: api.calls, writes: api.writes, acknowledgements: api.acknowledgements, adoptions: api.adoptions, phases: api.phases, preimage: api.beforeWritePreimage, error: api.historyError }; });
const save = async (page: Page) => {
  const error = page.getByRole('button',{name:'查看保存问题',exact:true});
  if (await error.isVisible()) await error.click();
  await page.getByRole('button', { name: /^(保存到原文件 · Ctrl\+S|重试保存)$/ }).click();
};
async function query(page: Page) {
  const button = page.getByRole('button', { name: '查询本次保存结果', exact: true });
  if (!await button.isVisible()) await page.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await button.click();
}

test('interrupted detached Save As keeps the old image root separate from the draft and new file', async () => {
  const doc: ReaderDocument = {
    id: 'copy', name: '副本.md', content: '![原图](plot.png)', draft: '修改稿', addedAt: 1, origin: '本地导入', sourceKind: 'imported',
    portableSource: { schema: 1, documentId: 'original', filePath: 'D:/原稿/正文.md' },
    association: { schema: 1, generation: 'g1', draftSource: {
      id: 'draft', generation: 'g0', filePath: 'D:/草稿/草稿.md', assetRoot: 'D:/草稿/', unknown: [],
    } },
  };
  const identity = { ownerId: doc.id, originalRequestId: 'save', hostSessionId: 'host', frontendEpoch: 'epoch' };
  const prepared = await applyPlainSaveHistoryEvent(doc, {
    phase: 'prepare', original: { target: doc, identity, submittedDigest: 'a'.repeat(64) },
  });
  const original = interruptedHistoryEvent(structuredClone(prepared))!;
  expect(original.target.filePath).toBeUndefined();
  expect(original.target.assetRoot).toBe('D:/原稿/');
  const saved = { ...prepared, filePath: 'D:/新稿/交付.md', assetRoot: 'D:/新稿/', content: doc.draft!, draft: '后续修改' };
  const committed = await applyPlainSaveHistoryEvent(saved, { phase: 'commit', original, document: saved });
  const { copy, source } = recoverPlainVersionCopy(committed, 'save', 'restored', 4);
  expect(source.draft).toBe('后续修改');
  expect(copy.filePath).toBeUndefined();
  expect(copy.portableSource).toEqual({ ...doc.portableSource, assetRoot: 'D:/原稿/' });
  const changed = { ...committed, portableSource: { ...doc.portableSource!, filePath: 'D:/别处/正文.md' } };
  const detached = recoverPlainVersionCopy(changed, 'save', 'independent', 5).copy;
  expect(detached.portableSource?.assetRoot).toBe('D:/原稿/');
  expect(detached.portableSource?.filePath).toBeUndefined();
});

test('ordinary save protects its preimage before I/O; the history component restores a separate durable copy and returns to the frozen target', async ({ page }, testInfo) => {
  await start(page, 'normal'); await save(page);
  await expect.poll(async () => JSON.stringify({ count: (await read(page)).imported[0].plainHistory?.entries.length, actor: await actor(page) })).toContain('"count":1');
  const before = await read(page);
  expect(before.imported[0]).toMatchObject({ content: 'new draft', draft: 'late manual draft', fileVersion: 'v2' });
  expect(await actor(page)).toMatchObject({ calls: 1, writes: 1, acknowledgements: 1, adoptions: 1, phases: ['prepare', 'commit'], preimage: 'old' });
  await page.getByRole('button', { name: 'Open target history', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '文稿历史', exact: true });
  await expect(dialog).toContainText('one.md · 左侧资料');
  await expect(dialog.getByLabel('旧正式版本', { exact: true })).toContainText('old');
  await expect(dialog.getByLabel('当前工作稿', { exact: true })).toContainText('late manual draft');
  await page.screenshot({ path: testInfo.outputPath('plain-history-wide.png') });
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.failRestore = true; });
  await dialog.getByRole('button', { name: '恢复为新副本', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('当前稿和原件仍保留');
  expect((await read(page)).imported).toEqual(before.imported);
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.failRestore = false; });
  await page.setViewportSize({ width: 480, height: 360 });
  const restore = dialog.getByRole('button', { name: '恢复为新副本', exact: true });
  await expect(restore).toBeVisible(); await page.screenshot({ path: testInfo.outputPath('plain-history-narrow.png') });
  await restore.click(); await expect(dialog).toContainText('恢复副本已保存到资料库。');
  const after = await read(page), copy = after.imported[2];
  expect(after.activeId).toBe('doc-two'); expect(after.imported.slice(0, 2)).toEqual(before.imported);
  expect(copy.content).toBe('old'); expect(copy.filePath).toBeUndefined(); expect(copy.fileVersion).toBeUndefined(); expect(copy.plainHistory).toBeUndefined();
  await dialog.getByRole('button', { name: '返回当前稿', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open target history', exact: true })).toBeFocused();
  await page.reload(); await expect(page.getByRole('button', { name: 'Open target history', exact: true })).toBeVisible();
  expect((await read(page)).imported).toEqual(after.imported);
});

test('pre-write history failure makes no write; lost receipt and failed durable history resume one original request without another adoption', async ({ page }) => {
  await start(page, 'lost');
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.failHistory = 'prepare'; });
  await save(page); await expect(page.getByTestId('error')).not.toHaveText('');
  expect((await actor(page)).calls).toBe(0); expect((await read(page)).imported[0].plainHistory).toBeUndefined();
  await save(page); await expect.poll(async () => (await actor(page)).writes).toBe(1);
  expect((await read(page)).imported[0].plainHistory!.entries).toHaveLength(0);
  expect((await read(page)).imported[0].plainHistory!.pending!.content).toBe('old');
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.failHistory = 'commit'; });
  await query(page); await expect(page.getByTestId('error')).toContainText('尚未完成恢复');
  expect((await read(page)).imported[0]).toMatchObject({ content: 'new draft', draft: 'late manual draft' });
  expect(await actor(page)).toMatchObject({ writes: 1, acknowledgements: 0, adoptions: 1 });
  await query(page);
  await expect.poll(async () => (await read(page)).imported[0].plainHistory?.entries.length).toBe(1);
  await expect(page.getByTestId('error')).toHaveText('');
  const current = (await read(page)).imported[0];
  expect(current.plainHistory!.pending).toBeUndefined(); expect(current.plainHistory!.entries.map(version => version.content)).toEqual(['old']);
  expect(current.draft).toBe('late manual draft'); expect(await actor(page)).toMatchObject({ calls: 1, writes: 1, acknowledgements: 1, adoptions: 1 });
});

test('a committed save with failed history can restore the preimage as a copy before confirming its original receipt', async ({ page }) => {
  await start(page, 'normal');
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.failHistory = 'commit'; });
  await save(page);
  await expect(page.getByTestId('error')).toContainText('文件已写入，旧版本历史尚未确认');
  expect(await actor(page)).toMatchObject({ writes: 1, acknowledgements: 0, adoptions: 1 });
  const before = await read(page);
  expect(before.imported[0].plainHistory!.entries).toHaveLength(0);
  await page.getByRole('button', { name: 'Open target history', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '文稿历史' });
  await dialog.getByRole('button', { name: '保留保存前版本为副本' }).click();
  await expect(dialog).toContainText('恢复副本已保存到资料库。');
  await dialog.getByRole('button', { name: '返回当前稿' }).click();
  const copied = await read(page);
  expect(copied.imported.slice(0, 2)).toEqual(before.imported);
  expect(copied.imported[2].content).toBe('old');
  await query(page); await expect.poll(async () => (await read(page)).imported[0].plainHistory?.entries.length).toBe(1);
  await expect(page.getByTestId('error')).toHaveText('');
  expect(await actor(page)).toMatchObject({ calls: 1, writes: 1, acknowledgements: 1, adoptions: 1 });
  const confirmed = await read(page);
  expect(confirmed.imported[0]).toMatchObject({content:'new draft', draft:'late manual draft'});
  expect(confirmed.imported[0].plainHistory!.pending).toBeUndefined();
  expect(confirmed.imported.slice(1)).toEqual(copied.imported.slice(1));
});

test('trusted cancellation creates no success history; terminal unknown keeps the candidate and native debt when copied', async ({ page }) => {
  await start(page, 'cancel'); await save(page);
  await expect.poll(async () => (await actor(page)).phases.join(',')).toBe('prepare,not-committed');
  expect((await read(page)).imported[0].plainHistory).toMatchObject({ schema: 1, entries: [] });
  expect((await read(page)).imported[0].plainHistory!.pending).toBeUndefined(); expect((await actor(page)).writes).toBe(0);
  await page.evaluate(() => { (window as unknown as { saveReceiptFixture: Api }).saveReceiptFixture.mode = 'unknown'; });
  await save(page); await expect(page.getByTestId('error')).not.toHaveText(''); await query(page);
  await expect(page.getByTestId('error')).toContainText('目标结果仍需核对');
  const before = await read(page); expect(before.imported[0].plainHistory!.entries).toHaveLength(0);
  expect(before.imported[0].plainHistory!.pending!.content).toBe('old'); expect(before.imported[0].pendingSave?.outcome).toBe('unknown');
  await page.getByRole('button', { name: 'Open target history', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '文稿历史', exact: true });
  await expect(dialog).toContainText('不计为成功历史');
  await dialog.getByRole('button', { name: '保留保存前版本为副本', exact: true }).click();
  await expect(dialog).toContainText('恢复副本已保存到资料库。');
  const after = await read(page);
  expect(after.imported[0].pendingSave).toEqual(before.imported[0].pendingSave); expect(after.imported[0].draft).toBe(before.imported[0].draft);
  expect(after.imported[0].plainHistory!.entries).toHaveLength(0); expect(after.imported[2].name).toContain('未确认保存前副本');
  expect(after.imported[2].content).toBe('old'); expect(after.activeId).toBe('doc-two');
  await dialog.getByRole('button', { name: '返回当前稿', exact: true }).click();
  await expect(page.getByRole('button', { name: /^(保存到原文件 · Ctrl\+S|重试保存)$/ })).toHaveCount(0);
  expect((await actor(page)).calls).toBe(2);
});
