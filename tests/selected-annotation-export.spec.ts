import { test, expect, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs/promises';
import { vitePath } from './support/vite-path';

type Fixture = typeof import('./support/selected-annotation-export-harness');
declare global {
  interface Window { selectedExportFixture: Fixture }
}

async function start(page: Page, ids?: string[], image = false) {
  await page.goto('/test-fixtures/selected-annotation-export.html');
  await page.evaluate(options => window.selectedExportFixture.mount(options), { annotationIds: ids, image });
  await expect(page.locator('.export-dialog')).toBeVisible();
}
async function state(page: Page) { return page.evaluate(() => window.selectedExportFixture.inspect()); }
async function change(page: Page, action: Parameters<Fixture['change']>[0]) { await page.evaluate(action => window.selectedExportFixture.change(action), action); }
async function record(info: TestInfo, name: string, value: unknown) { await fs.writeFile(info.outputPath(name + '.json'), JSON.stringify(value, null, 2)); }
test.afterEach(async ({ page }, info) => {
  const cleanup = await page.evaluate(async () => ({
    ...window.selectedExportFixture.dispose(),
    databaseCount: (await indexedDB.databases()).length,
  }));
  await record(info, 'cleanup', cleanup); expect(cleanup).toEqual({ listeners: 0, appMounted: false, databaseCount: 0 });
});

test('selected committed excerpts stay precise and reusable; selected edits and removals require explicit refresh', async ({ page }, info) => {
  await start(page, ['selected-b', 'selected-a']);
  const dialog = page.locator('.export-dialog'), fixed = dialog.locator('.export-document'), exportButton = dialog.getByRole('button', { name: '导出摘录', exact: true });
  await expect(dialog).toContainText('所选批注 2 · 仅含已提交内容');
  await exportButton.click(); await expect(dialog.locator('output')).toContainText('导出完成');
  const first = await state(page), firstKey = await fixed.getAttribute('data-export-snapshot'), text = first.calls[0].content as string;
  for (const expected of ['QUOTE_A', 'QUOTE_B', 'COMMITTED_NOTE_A', 'COMMITTED_REPLY_selected-a', 'COMMITTED_REPLY_selected-b', 'D:\\fixture-source\\selected.md']) expect(text).toContain(expected);
  for (const excluded of ['UNSELECTED', 'FOREIGN', 'BOOKMARK', 'UNCOMMITTED', 'DRAFT_BODY']) expect(text).not.toContain(excluded);
  expect(text.indexOf('QUOTE_B')).toBeLessThan(text.indexOf('QUOTE_A'));
  await change(page, 'unselected'); await change(page, 'clone-prop');
  await expect(fixed).toHaveAttribute('data-export-state', 'prepared'); await expect(exportButton).toBeEnabled();
  await exportButton.click(); await expect(dialog.locator('output')).toContainText('导出完成');
  expect((await state(page)).calls[1].content).toBe(text); await expect(fixed).toHaveAttribute('data-export-snapshot', firstKey!);
  await change(page, 'selected'); await expect(fixed).toHaveAttribute('data-export-state', 'stale'); await expect(exportButton).toBeDisabled();
  await dialog.getByRole('button', { name: '重新准备当前稿与资源', exact: true }).click();
  await expect(exportButton).toBeEnabled(); await exportButton.click(); await expect(dialog.locator('output')).toContainText('导出完成');
  const refreshed = await state(page); expect(refreshed.refreshes[0].annotationIds).toEqual(['selected-b', 'selected-a']);
  expect(refreshed.calls[2].content).toContain('CHANGED_SELECTED_NOTE'); expect(refreshed.calls[2].content).toContain('NEW_COMMITTED_REPLY');
  expect(await fixed.getAttribute('data-export-snapshot')).not.toBe(firstKey);
  await change(page, 'remove'); await expect(fixed).toHaveAttribute('data-export-state', 'stale'); await expect(exportButton).toBeDisabled();
  expect((await state(page)).calls).toHaveLength(3); expect((await state(page)).doc.draft).toBe(first.doc.draft);
  await record(info, 'exact-selection-and-stale', await state(page));
});

test('empty foreign missing and changed selection never broaden; builder captures selection and its identity by value', async ({ page }, info) => {
  for (const ids of [[], ['foreign'], ['missing'], ['selected-a', 'selected-a']]) {
    await start(page, ids); await expect(page.locator('.export-document')).toHaveAttribute('data-export-state', 'stale');
    await expect(page.getByRole('button', { name: '导出摘录', exact: true })).toBeDisabled(); expect((await state(page)).calls).toEqual([]);
  }
  await start(page, ['selected-a']); await change(page, 'selection-prop');
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state', 'stale');
  await expect(page.getByRole('button', { name: '导出摘录', exact: true })).toBeDisabled();
  const model = await page.evaluate(async snapshotUrl => {
    const input = window.selectedExportFixture.inspect();
    const { ExportSnapshotBuilder } = await import(/* @vite-ignore */ snapshotUrl) as typeof import('../lib/export-snapshot');
    const parameters = { kind: 'excerpts' as const, paper: 'A4' as const, margin: 18, landscape: false, pageNumbers: true, headerFooter: false, ignoreMissing: false, annotationIds: ['selected-a'] };
    const data = { doc: input.doc, annotations: input.annotations, marks: input.marks, parameters, context: { taskId: 'model', documentId: input.doc.id, side: 'single' as const, scope: { kind: 'document' as const }, sourceContent: input.doc.draft! }, language: 'zh' };
    const builder = new ExportSnapshotBuilder(data); parameters.annotationIds[0] = 'unselected'; input.annotations[0].replies![0].text = 'MUTATED';
    const a = await builder.seal('same payload'), b = await new ExportSnapshotBuilder({ ...data, parameters: { ...parameters, annotationIds: ['selected-a'] }, annotations: builder.input.annotations }).seal('same payload');
    const changed = await new ExportSnapshotBuilder({ ...data, parameters: { ...parameters, annotationIds: ['unselected'] } }).seal('same payload');
    const errors = [[], ['foreign'], ['missing'], ['selected-a', 'selected-a']].map(annotationIds => { try { new ExportSnapshotBuilder({ ...data, parameters: { ...parameters, annotationIds } }); return ''; } catch (error) { return (error as Error).message; } });
    return { ids: a.input.parameters.annotationIds, notes: a.input.annotations, marks: a.input.marks, sameKey: a.key === b.key, changedKey: a.key !== changed.key, frozen: Object.isFrozen(a.input.parameters.annotationIds), errors };
  }, vitePath('lib/export-snapshot.ts'));
  expect(model.ids).toEqual(['selected-a']); expect(model.notes).toHaveLength(1); expect(model.notes[0].replies![0].text).toBe('COMMITTED_REPLY_selected-a');
  expect(model.marks).toEqual([]); expect(model.sameKey).toBe(true); expect(model.changedKey).toBe(true); expect(model.frozen).toBe(true);
  expect(model.errors).toEqual(['export-annotation-selection-unavailable', 'export-annotation-selection-unavailable', 'export-annotation-selection-unavailable', 'invalid-export-annotation-selection']);
  await record(info, 'invalid-selection-and-builder', model);
});

test('format switches preserve only selected notes and keep the PDF options in the compact task', async ({page},info)=>{
  await page.route('https://selected-export.invalid/**', route => route.abort());
  await start(page, ['selected-a'], true);
  const dialog = page.locator('.export-dialog');
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('pdf');
  await expect(dialog.getByLabel('纸张', { exact: true })).toHaveValue('Letter'); await expect(dialog.getByLabel('页边距（毫米）', { exact: true })).toHaveValue('23.5');
  await expect(dialog.getByLabel('导出范围')).toBeDisabled();
  await dialog.getByRole('button',{name:'导出 PDF'}).click();
  await expect(dialog.locator('output')).toContainText('导出完成');
  const first=await state(page);
  expect(first.calls[0].content).toContain('QUOTE_A');
  expect(first.calls[0].content).not.toContain('DRAFT_BODY');
  expect(first.calls[0].content).not.toContain('selected-export.invalid');
  await dialog.getByLabel('导出格式').selectOption('html');
  await dialog.getByRole('button',{name:'导出 HTML'}).click();
  await expect(dialog.locator('output')).toContainText('导出完成');
  expect((await state(page)).calls[1].content).toContain('QUOTE_A');
  expect((await state(page)).calls[1].content).not.toContain('QUOTE_B');
  await dialog.getByLabel('导出格式').selectOption('pdf');
  await expect(dialog.getByLabel('页边距（毫米）')).toHaveValue('23.5');
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('excerpts'); await page.setViewportSize({ width: 480, height: 360 });
  await expect(dialog.getByText('所选批注 1 · 仅含已提交内容', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '导出摘录', exact: true })).toBeInViewport();
  const overflow = await dialog.evaluate(element => element.scrollWidth > element.clientWidth + 1); expect(overflow).toBe(false);
  await page.screenshot({ path: info.outputPath('selected-compact.png') });
  await dialog.getByRole('button', { name: '导出摘录', exact: true }).click(); await expect(dialog.locator('output')).toContainText('导出完成');
  const final=await state(page);
  expect(final.calls[2].content).toContain('QUOTE_A');expect(final.calls[2].content).not.toContain('QUOTE_B');
  expect(final.doc.draft).toBe(first.doc.draft);
  await record(info, 'format-and-scope', final); await dialog.getByRole('button', { name: '取消', exact: true }).click(); await expect(dialog).toHaveCount(0);
});
