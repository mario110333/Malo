import { clickAction } from './support/actions';
import { test, expect, type Page } from '@playwright/test';
import { searchTarget, type SearchTarget } from '../lib/compact-search';
import { mergeLibraryBackup, readLibraryBackup } from '../lib/library-backup';

async function highlightedText(page: Page, side?: string) {
  return page.evaluate((side) => {
    const pane = side ? document.querySelector<HTMLElement>(`[data-side="${side}"] [data-find-document], [data-side="${side}"][data-find-document]`) : document.querySelector<HTMLElement>('[data-find-document]');
    const id = pane?.dataset.findDocument;
    const range = id ? [...(CSS.highlights.get(`workspace-find-${id}-current`) ?? [])][0] as Range | undefined : undefined;
    if (!range) return undefined;
    const block = range.startContainer.parentElement?.closest('[data-source-line]');
    const before = document.createRange();
    if (block) { before.selectNodeContents(block); before.setEnd(range.startContainer, range.startOffset); }
    return { text: range.toString(), start: range.startOffset, prefix: block ? before.toString() : '', insideLink: !!range.startContainer.parentElement?.closest('a') };
  }, side);
}
const findInput = (page: Page) => page.getByRole('textbox', { name: '搜索本文内容', exact: true });
async function find(page: Page, query: string) {
  await page.keyboard.press('Control+f');
  await findInput(page).fill(query);
  await expect(page.locator('#workspace-find-count')).not.toHaveText('…');
}
async function libraryFind(page: Page, query: string) {
  if (!await findInput(page).isVisible()) await page.locator('#workspace-find-toggle').click();
  await page.locator('#workspace-find-scope').click();
  await page.locator('#workspace-find-scope-menu').getByRole('button', { name: '资料库内容', exact: true }).click();
  const dialog = page.locator('.library-content-search');
  await dialog.getByRole('textbox', { name: '搜索资料库内容' }).fill(query);
  return dialog;
}
async function chooseContext(page: Page, index: number) {
  await page.locator('#workspace-find-count').click();
  await page.locator('#workspace-find-results-menu section > button').nth(index).click();
  if (await page.locator('#workspace-find-count').getAttribute('aria-expanded') === 'true') await page.locator('#workspace-find-count').click();
}

test('unified search preserves Chinese, literal punctuation, newlines and all UTF-16 offsets', () => {
  const target: SearchTarget = { id: 'one:source', documentId: 'one', object: 'source', text: '中文\r中文\r\n中文\n[.*]' };
  const found = searchTarget(target, '中文');
  expect(found.total).toBe(3);
  expect(found.matches.map(hit => hit.line)).toEqual([1, 2, 3]);
  expect(found.matches.map(hit => hit.from)).toEqual([0, 3, 7]);
  expect(searchTarget(target, '[.*]').matches[0].line).toBe(4);
  expect(searchTarget({ ...target, text: '中文 '.repeat(1000) }, '中文').matches).toHaveLength(1000);
  expect(searchTarget({ ...target, text: ' word word ' }, ' word ')).toMatchObject({ total: 1, matches: [{ from: 0, to: 6 }] });
  expect(searchTarget({ ...target, text: '😀Ångström ångström' }, 'ångström').matches.map(hit => hit.from)).toEqual([2, 11]);
});

test('library search includes drafts, filters favorites, keeps name filtering and updates after removal', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles([
    { name: 'first.md', mimeType: 'text/markdown', buffer: Buffer.from('# First\n\n共享词 first.') },
    { name: 'second.md', mimeType: 'text/markdown', buffer: Buffer.from('# Second\n\n共享词 second.') },
  ]);
  if (!await page.locator('.doc-open[title="first.md"]').isVisible()) await page.locator('#library-trigger').click();
  await page.getByRole('textbox', { name: '搜索文档', exact: true }).fill('first');
  await expect(page.locator('.doc-open')).toHaveCount(1);
  await page.getByRole('textbox', { name: '搜索文档', exact: true }).fill('');
  await page.locator('.doc-open[title="first.md"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '收藏文档', exact: true }).click();
  let dialog = await libraryFind(page, '共享词');
  await expect(dialog.locator('.library-find-results section')).toHaveCount(2);
  await dialog.getByRole('button', { name: '仅收藏', exact: true }).click();
  await expect(dialog.locator('.library-find-results section')).toHaveCount(1);
  await expect(dialog.locator('.library-find-results h3')).toContainText('first.md');
  await dialog.getByRole('button', { name: '仅收藏', exact: true }).click();
  await expect(dialog.locator('.library-find-results section')).toHaveCount(2);
  await dialog.locator('.library-find-results section').filter({ hasText: 'second.md' }).getByRole('button').click();
  await expect(page.locator('article h1')).toHaveText('Second');
  await expect.poll(() => highlightedText(page)).toMatchObject({ text: '共享词' });
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# Second\n\n草稿关键词');
  dialog = await libraryFind(page, '草稿关键词');
  await expect(dialog.locator('.library-find-results section')).toHaveCount(1);
  await expect(dialog.locator('.library-find-results h3')).toContainText('草稿');
  await dialog.getByRole('button', { name: '返回本文', exact: true }).click();
  await clickAction(page, '删除 second.md');
  await page.getByRole('button', { name: '放弃草稿并移除', exact: true }).click();
  dialog = await libraryFind(page, '草稿关键词');
  await expect(dialog.locator('.library-find-results section')).toHaveCount(0);
  await expect(dialog.locator('.find-empty')).toHaveText('没有匹配结果');
});

test('visible library matches navigate repeated, formatted and Unicode text; filenames are explicit', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles([
    { name: 'repeat.md', mimeType: 'text/markdown', buffer: Buffer.from('# Repeated\n\nword word.\n\nword **word**.\n\nÅngström ångström.\n') },
    { name: 'target.md', mimeType: 'text/markdown', buffer: Buffer.from('# Target\n\nOther word.\n\n' + 'A long paragraph.\n\n'.repeat(150)) },
  ]);
  let dialog = await libraryFind(page, 'word');
  await expect(dialog.locator('.library-find-filters output')).toHaveText('2 篇文档 · 5 处匹配');
  await dialog.locator('.library-find-results section').filter({ hasText: 'repeat.md' }).getByRole('button').nth(1).click();
  await expect(page.locator('article h1')).toHaveText('Repeated');
  await expect.poll(() => highlightedText(page)).toMatchObject({ text: 'word', start: 5 });
  await findInput(page).fill('word word');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/2');
  await chooseContext(page, 1);
  await expect.poll(() => highlightedText(page)).toMatchObject({ text: 'word word' });
  await findInput(page).fill('ångström');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/2');
  await chooseContext(page, 1);
  await expect.poll(() => highlightedText(page)).toMatchObject({ text: 'ångström', start: 9 });
  dialog = await libraryFind(page, 'target.md');
  await expect(dialog.locator('.library-find-filters output')).toHaveText('0 篇文档 · 0 处匹配');
  await dialog.locator('#library-find-object').click();
  await page.locator('#library-find-object-menu').getByRole('menuitemradio', { name: '文件名', exact: true }).click();
  await expect(dialog.locator('.library-find-filters output')).toHaveText('1 篇文档 · 1 处匹配');
  await expect(dialog.locator('.library-find-results button')).toContainText('文件名');
  await dialog.locator('.library-find-results button').click();
  await expect(page.locator('article h1')).toHaveText('Target');
  await expect.poll(() => highlightedText(page)).toBeUndefined();
});

test('comparison search keeps the chosen occurrence isolated to its document through the global bar', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles([
    { name: 'left.md', mimeType: 'text/markdown', buffer: Buffer.from('# Left\n\nword word.\n') },
    { name: 'right.md', mimeType: 'text/markdown', buffer: Buffer.from('# Right\n\nword word.\n') },
  ]);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await page.locator('[data-side="right"] article p').click();
  await find(page, 'word');
  await expect(page.locator('.compact-find')).toHaveCount(1);
  await expect(page.locator('.compare-pane').getByRole('button', { name: '搜索本文内容', exact: true })).toHaveCount(0);
  await page.locator('#workspace-find-count').click();
  await page.locator('#workspace-find-results-menu section > button').first().click();
  await expect.poll(() => highlightedText(page, 'right')).toMatchObject({ text: 'word', start: 0 });
  await page.keyboard.press('F3');
  await expect.poll(() => highlightedText(page, 'right')).toMatchObject({ text: 'word', start: 5 });
  await page.keyboard.press('Shift+F3');
  await expect.poll(() => highlightedText(page, 'right')).toMatchObject({ text: 'word', start: 0 });
  await expect.poll(() => highlightedText(page, 'left')).toBeUndefined();
  await page.locator('#workspace-find-scope').click();
  await page.locator('#workspace-find-scope-menu').getByRole('button', { name: '左侧文档', exact: true }).click();
  await page.locator('#workspace-find-count').click();
  await page.locator('#workspace-find-results-menu section > button').first().click();
  await expect.poll(() => highlightedText(page, 'left')).toMatchObject({ text: 'word', start: 0 });
  await expect.poll(() => highlightedText(page, 'right')).toBeUndefined();
});

test('large visible-text search excludes hidden URLs and image alt text, preserving repeated offsets', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  const content = '# Large\n\n' + ('Long paragraph with stable reading content. '.repeat(4) + '\n\n').repeat(2500)
    + 'word\nword word.\n\nword [label](https://example.test/word) word.\n\n![word](image.png) word.\n';
  expect(content.length).toBeGreaterThan(400000);
  await page.locator('input[type=file]').setInputFiles({ name: 'large.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
  await expect(page.locator('article h1')).toHaveText('Large');
  await find(page, 'word');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/6');
  await chooseContext(page, 2);
  await expect.poll(() => highlightedText(page)).toMatchObject({ text: 'word', prefix: 'word\nword ' });
  await chooseContext(page, 4);
  await expect.poll(() => highlightedText(page)).toMatchObject({ text: 'word', prefix: 'word label ', insideLink: false });
  await chooseContext(page, 5);
  await expect.poll(() => highlightedText(page)).toMatchObject({ text: 'word' });
});
test('backup download restores through merge without replacing a newer draft', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles({ name: 'backup.md', mimeType: 'text/markdown', buffer: Buffer.from('# Backup\n\noriginal') });
  if (!await page.getByRole('button', {name:'更多资料库操作'}).isVisible()) await page.locator('#library-trigger').click();
  await page.getByRole('button', {name:'更多资料库操作'}).click();
  await page.getByRole('menuitem',{name:'备份与恢复…'}).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '创建备份', exact: true }).click();
  const download = await downloading;
  const path = await download.path();
  await page.getByRole('dialog', { name: '备份与恢复', exact: true }).getByRole('button', { name: '关闭', exact: true }).click();
  await clickAction(page, '源码编辑');
  await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# Backup\n\nnewer draft');
  if (!await page.getByRole('button', {name:'更多资料库操作'}).isVisible()) await page.locator('#library-trigger').click();
  await page.getByRole('button', {name:'更多资料库操作'}).click();
  await page.getByRole('menuitem',{name:'备份与恢复…'}).click();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '从备份恢复', exact: true }).click();
  await (await choosing).setFiles(path!);
  await page.getByRole('dialog', { name: '恢复备份', exact: true }).getByRole('button', { name: '继续', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Markdown 源码' })).toContainText('newer draft');
  await expect(page.locator('.doc-open')).toHaveCount(1);
  await expect(page.locator('.notice')).toHaveText('备份已合并');
});

test('backup merge preserves an existing dirty document and rejects an invalid backup', () => {
  const doc = { id: 'one', name: 'one.md', content: 'original', draft: 'unsaved', filePath: 'C:/one.md', origin: '本地导入' as const, addedAt: 1 };
  const merged = mergeLibraryBackup({ imported: [doc] }, { imported: [{ ...doc, id: 'old', content: 'older', draft: undefined }] }, () => 'new');
  expect(merged.imported).toEqual([doc]);
  expect(() => readLibraryBackup('{"format":"wrong"}')).toThrow();
});

