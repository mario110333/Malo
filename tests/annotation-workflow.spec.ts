import { test, expect, type Page } from '@playwright/test';
import { createTextAnchor } from '../lib/annotations';
import { readLibrary } from './support/storage';
import { clickAction, chooseTheme } from './support/actions';
import fs from 'node:fs/promises';
import path from 'node:path';

const baseline = !!process.env.MALO_ANNOTATION_BASELINE;
const output = path.resolve('output/2026-10-17-annotation-workflow');
const quote = 'Alpha original quotation long enough to track reliably.';
const seed = {
  imported: [
    { id: 'a', name: 'Alpha.md', content: '# Alpha\n\n' + quote, origin: '本地导入', addedAt: 1 },
    { id: 'b', name: 'Beta.md', content: '# Beta\n\nBeta original quotation long enough to track reliably.', origin: '本地导入', addedAt: 2 },
  ], activeId: 'a', panels: { left: false, right: true, context: 'annotations' }, settings: { theme: 'dark', language: 'zh-CN' },
  comparison: { left: 'a', right: 'b', focus: 'left', ratio: 50, sync: false, positions: {} },
  annotations: [
    { id: 'a-open', documentId: 'a', anchor: createTextAnchor(quote, 0, quote.length), kind: 'comment', color: 'yellow', note: 'Alpha note', createdAt: 1, replies: [{ id: 'r1', text: 'Committed response key', createdAt: 2 }] },
    { id: 'a-resolved', documentId: 'a', anchor: createTextAnchor(quote, 0, quote.length), kind: 'comment', color: 'green', note: 'Resolved note', resolved: true, createdAt: 3 },
    { id: 'a-lost', documentId: 'a', anchor: createTextAnchor('Missing quotation that is absent from the actual body.', 0, 53), kind: 'comment', color: 'blue', note: 'Unlinked note', createdAt: 4 },
    { id: 'a-highlight', documentId: 'a', anchor: createTextAnchor(quote, 0, quote.length), kind: 'highlight', color: 'pink', note: '', createdAt: 5 },
    { id: 'b-open', documentId: 'b', anchor: createTextAnchor('Beta original quotation long enough to track reliably.', 0, 53), kind: 'comment', color: 'yellow', note: 'Beta note', createdAt: 6 },
  ], marks: [{ id: 'm1', documentId: 'a', heading: 'Never-selected bookmark', scrollTop: 0, percent: 0, note: 'Bookmark body', createdAt: 1 }],
};
async function start(page: Page) {
  await page.addInitScript(data => { if (!sessionStorage.getItem('annotation-seeded')) { localStorage.setItem('luna-md-reader-v1', JSON.stringify(data)); sessionStorage.setItem('annotation-seeded', '1'); } }, seed);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('[data-annotation-id="a-open"]')).toBeVisible();
}
async function switchDoc(page: Page, name: string) {
  await page.getByRole('button', { name: '切换文档', exact: true }).click();
  if (baseline) {
    await page.getByRole('menuitem').filter({ has: page.locator('strong', { hasText: name }) }).click();
  } else {
    await page.locator('#document-library .library-search input').fill(name);
    await page.locator('#document-library .doc-card').getByText(name, { exact: true }).click();
  }
  await expect(page.getByRole('button', { name: '切换文档', exact: true })).toContainText(name);
  if (!await page.locator('.annotation-card:visible').count()) await page.getByRole('button', { name: '批注', exact: true }).click();
}

test('U03 baseline document switch observes unsubmitted input loss', async ({ page }) => {
  test.skip(!baseline, 'Only the preserved pre-change production bundle.');
  await start(page);
  await page.locator('[data-annotation-id="a-open"]').getByRole('textbox', { name: '回复批注', exact: true }).fill('Unsubmitted baseline input');
  await switchDoc(page, 'Beta.md'); await expect(page.locator('[data-annotation-id="b-open"]')).toBeVisible();
  await switchDoc(page, 'Alpha.md');
  await expect(page.locator('[data-annotation-id="a-open"]').getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('');
  await page.screenshot({ path: path.join(output, 'baseline-draft-loss.png') });
});

test('U03 drafts survive real remounts and remain isolated until submit or cancel', async ({ page }) => {
  test.skip(baseline, 'Current implementation.'); await start(page);
  const card = page.locator('[data-annotation-id="a-open"]');
  await card.getByRole('textbox', { name: '回复批注', exact: true }).fill('Alpha draft reply');
  await card.getByRole('button', { name: '编辑批注', exact: true }).click();
  await card.getByRole('textbox', { name: '编辑批注', exact: true }).fill('Alpha draft edit');
  await switchDoc(page, 'Beta.md');
  const beta = page.locator('[data-annotation-id="b-open"]');
  await expect(beta.getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('');
  await beta.getByRole('textbox', { name: '回复批注', exact: true }).fill('Beta draft reply');
  await switchDoc(page, 'Alpha.md');
  await expect(card.getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('Alpha draft reply');
  await expect(card.getByRole('textbox', { name: '编辑批注', exact: true })).toHaveValue('Alpha draft edit');
  await page.getByRole('button', { name: '筛选批注', exact: true }).click();
  await page.getByRole('searchbox', { name: '筛选本篇批注' }).fill('Resolved note');
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  await expect(card.getByRole('textbox', { name: '编辑批注', exact: true })).toHaveValue('Alpha draft edit');
  await clickAction(page, '源码编辑'); await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await card.getByRole('button', { name: '取消', exact: true }).click();
  await expect(card.locator('.comment-content')).toHaveText('Alpha note');
  await expect(card.getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('Alpha draft reply');
  let saved = await readLibrary(page);
  expect(saved.annotations!.find(a => a.id === 'a-open')!.replies).toHaveLength(1);
  const reply = card.getByRole('textbox', { name: '回复批注', exact: true });
  await reply.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  await expect(reply).toHaveValue('Alpha draft reply');
  await card.getByRole('button', { name: '提交回复', exact: true }).click();
  await expect(reply).toHaveValue(''); await expect(card.locator('.comment-reply')).toHaveCount(2);
  await expect.poll(async () => (await readLibrary(page)).annotations!.find(a => a.id === 'a-open')!.replies!.length).toBe(2);
  await reply.fill('  '); await expect(card.getByRole('button', { name: '提交回复', exact: true })).toBeDisabled();
  await card.getByRole('button', { name: '取消回复', exact: true }).click();
  await page.reload(); await expect(card).toContainText('Alpha draft reply');
  await expect(card.getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('');
  saved = await readLibrary(page); expect(saved.annotations!.find(a => a.id === 'b-open')!.replies ?? []).toHaveLength(0);
});

test('U03 current document filters selected excerpts and responsive controls', async ({ page }) => {
  test.skip(baseline, 'Current implementation.'); await start(page);
  await page.getByRole('button', { name: '筛选批注', exact: true }).click();
  const query = page.getByRole('searchbox', { name: '筛选本篇批注' }), status = page.getByRole('combobox', { name: '批注状态' });
  await query.fill('committed RESPONSE key'); await expect(page.locator('.annotation-card')).toHaveCount(1);
  await expect(page.locator('.annotation-card')).toHaveAttribute('data-annotation-id', 'a-open');
  await page.locator('.annotation-card').getByRole('textbox', { name: '回复批注', exact: true }).fill('draft-only-query');
  await query.fill('draft-only-query'); await expect(page.getByText('没有符合条件的批注', { exact: true })).toBeVisible();
  await query.fill('Beta note'); await expect(page.locator('.annotation-card')).toHaveCount(0);
  await query.fill(''); await status.selectOption('resolved'); await expect(page.locator('.annotation-card')).toHaveAttribute('data-annotation-id', 'a-resolved');
  await status.selectOption('unlinked'); await expect(page.locator('.annotation-card')).toHaveAttribute('data-annotation-id', 'a-lost');
  await status.selectOption('open'); await expect(page.locator('.annotation-card')).toHaveCount(2);
  await query.fill('Alpha note');
  await page.getByRole('button', { name: '选择摘录', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择当前结果', exact: true }).check();
  await page.getByRole('button', { name: '导出所选 (1)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出文档' });
  await expect(dialog).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出摘录', exact: true }).click();
  const download = await downloadPromise; const file = await download.path(); const text = await fs.readFile(file!, 'utf8');
  expect(text).toContain('Alpha note'); expect(text).toContain(quote); expect(text).toContain('Committed response key');
  for (const excluded of ['Resolved note', 'Unlinked note', 'Beta note', 'Bookmark body', 'draft-only-query']) expect(text).not.toContain(excluded);
  await fs.writeFile(path.join(output, 'selected-excerpts.md'), text);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await query.fill('Resolved note'); await expect(page.getByRole('button', { name: '导出所选 (0)', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  await chooseTheme(page, '素白'); await page.setViewportSize({ width: 480, height: 700 });
  await expect(query).toBeVisible(); await query.focus(); await expect(query).toBeFocused();
  await expect(page.locator('.annotation-panel')).toBeVisible();
  expect(await page.locator('.annotation-panel').evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: path.join(output, 'annotation-narrow-light.png') });
});

test('U03 comparison routes drafts and selected excerpts to the originating side', async ({ page }) => {
  test.skip(baseline, 'Current implementation.'); await start(page);
  await page.locator('[data-annotation-id="a-open"]').getByRole('textbox', { name: '回复批注', exact: true }).fill('Single Alpha input');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('.compare-pane[data-side="left"]'), right = page.locator('.compare-pane[data-side="right"]');
  await left.getByRole('button', { name: '批注', exact: true }).click();
  await right.getByRole('button', { name: '批注', exact: true }).click();
  await expect(left.locator('[data-annotation-id="a-open"]').getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('Single Alpha input');
  await right.locator('[data-annotation-id="b-open"]').getByRole('textbox', { name: '回复批注', exact: true }).fill('Comparison Beta input');
  await right.getByRole('button', { name: '选择摘录', exact: true }).click();
  await right.getByRole('checkbox', { name: '选择当前结果', exact: true }).check();
  await right.getByRole('button', { name: '导出所选 (1)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出文档' }); await expect(dialog).toContainText('Beta.md');
  const event = page.waitForEvent('download'); await dialog.getByRole('button', { name: '导出摘录', exact: true }).click();
  const download = await event;
  const text = await fs.readFile((await download.path())!, 'utf8');
  expect(text).toContain('Beta note'); expect(text).not.toContain('Alpha note'); expect(text).not.toContain('Comparison Beta input');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '单文档视图', exact: true }).click();
  await switchDoc(page, 'Beta.md'); await expect(page.locator('[data-annotation-id="b-open"]').getByRole('textbox', { name: '回复批注', exact: true })).toHaveValue('Comparison Beta input');
});
