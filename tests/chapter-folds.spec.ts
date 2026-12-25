import { test, expect, type Page } from '@playwright/test';
import { chaptersFromBlocks } from '../lib/chapter-fold-state';
import { renderDocument } from '../lib/markdown';
import { createTextAnchor } from '../lib/annotations';
import { readLibrary } from './support/storage';
import { clickAction, chooseTheme } from './support/actions';
import fs from 'node:fs/promises';
import path from 'node:path';
const folder = path.resolve(process.env.MALO_CHAPTER_ARTIFACT_DIR ?? 'output/2026-10-10-incremental-chapters');
const source = '# 总章\r\n\r\n前言正文\r\n\r\n## 子章\n\n隐藏检索唯一词\n\n### 孙章\n\n孙章正文\n\n## 子章\n\n重复标题的另一段\n\nSetext章\n=======\n\nSetext正文\n\n```md\n# 伪标题\n```\n\n# 空章\n\n# 末章\n\n最后正文\n';
async function open(page: Page, content = source, name = 'chapters.md') {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from(content) });
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  await expect(page.getByRole('button', { name: '收起章节 · 总章', exact: true })).toBeVisible();
}
async function value(page: Page, name = 'chapters.md') {
  const doc = (await readLibrary(page)).imported.find(item => item.name === name)!;
  return doc.draft ?? doc.content;
}
async function command(page: Page, label: string) {
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
}
async function settledUI(page: Page) {
  await page.locator('.action-menu-popup,.settings-window').evaluateAll(async elements => {
    await Promise.all(elements.flatMap(element => element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
  });
}
test('chapter boundaries follow real rendered headings and keep nested or ambiguous identities safe', async () => {
  const result = renderDocument(source, undefined, false, true);
  expect(result.toc.map(item => item.title)).toEqual(['总章', '子章', '孙章', '子章', 'Setext章', '空章', '末章']);
  expect(result.toc.filter(item => item.title === '子章').map(item => item.id)).toEqual(['子章', '子章-2']);
  expect(result.html).not.toMatch(/<div class="reading-chunk">[^]*?<h[1-6]/);
  const chapters = chaptersFromBlocks([{ title: '父', level: 1, text: '父' }, { title: '子', level: 2, text: '子' }, { text: '正文' }, { title: '空', level: 1, text: '空' }, { title: '末', level: 1, text: '末' }, { text: '末尾' }]);
  expect(chapters.map(item => [item.index, item.end, item.hasBody])).toEqual([[0, 3, true], [1, 3, true], [3, 4, false], [4, 6, true]]);
  const repeated = chaptersFromBlocks([{ title: '重复', level: 1, text: '重复' }, { text: '同一正文' }, { title: '重复', level: 1, text: '重复' }, { text: '同一正文' }]);
  expect(repeated.every(item => !item.persist)).toBe(true);
});
test('reader nesting, reload, hidden find and full HTML export preserve the entire document', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: '收起章节 · 孙章', exact: true }).click();
  await page.getByRole('button', { name: '收起章节 · 子章', exact: true }).first().click();
  await page.getByRole('button', { name: '收起章节 · 总章', exact: true }).click();
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await expect(page.locator('article.markdown-body').getByText('隐藏检索唯一词', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: '展开章节 · 总章', exact: true }).click();
  await expect(page.getByRole('button', { name: '展开章节 · 子章', exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '展开章节 · 子章', exact: true }).first().click();
  await expect(page.getByRole('button', { name: '展开章节 · 孙章', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /章节 · 空章/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /章节 · 伪标题/ })).toHaveCount(0);
  await command(page, '折叠全部章节');
  expect(await value(page)).toBe(source);
  await page.reload();
  await expect(page.getByRole('button', { name: '展开章节 · 总章', exact: true })).toBeVisible();
  await page.keyboard.press('Control+f');
  const input = page.getByRole('textbox', { name: '搜索本文内容', exact: true });
  await input.fill('隐藏检索唯一词');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await input.press('Enter');
  await expect(page.locator('article.markdown-body').getByText('隐藏检索唯一词', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '展开章节 · 末章', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  await clickAction(page, '导出');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  const download = await downloading; await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, 'complete-export.html'); await download.saveAs(file);
  const html = await fs.readFile(file, 'utf8');
  for (const text of ['隐藏检索唯一词', '孙章正文', '重复标题的另一段', '最后正文']) expect(html).toContain(text);
  expect(html).not.toContain('chapter-hidden'); expect(html).not.toContain('正文已折叠');
  expect(await value(page)).toBe(source);
});
test('direct editing protects caret and composition, folds without dirtying, and keeps one undo', async ({ page }) => {
  await open(page);
  await clickAction(page, '全文编辑');
  const editor = page.locator('.ProseMirror'); await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: '收起章节 · 总章', exact: true }).click();
  await expect(editor.getByText('隐藏检索唯一词', { exact: true })).toBeHidden();
  expect(await value(page)).toBe(source);
  await editor.getByRole('button', { name: '展开章节 · 总章', exact: true }).click();
  const body = editor.getByText('隐藏检索唯一词', { exact: true });
  await body.click();
  await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('隐藏检索唯一词');
  await editor.getByRole('button', { name: '收起章节 · 子章', exact: true }).first().click();
  const feedback = page.getByText('选区包含本章正文，请先收起选区。', { exact: true });
  await expect(feedback).toBeVisible(); await expect(body).toBeVisible();
  await expect(feedback).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await editor.getByRole('button', { name: '收起章节 · 子章', exact: true }).first().click();
  await expect(body).toBeHidden();
  expect(await value(page)).toBe(source);
  await editor.getByRole('button', { name: '展开章节 · 子章', exact: true }).first().click();
  // Finish Playwright's scroll before composing. Scrolling while the notice
  // is visible deliberately dismisses it.
  const lastChapter = editor.getByRole('button', { name: '收起章节 · 末章', exact: true });
  await lastChapter.scrollIntoViewIfNeeded();
  await expect(lastChapter).toBeInViewport({ ratio: 1 });
  await editor.dispatchEvent('compositionstart');
  await lastChapter.click();
  await expect(page.getByText('输入法正在输入，请完成输入后再收起章节。', { exact: true })).toBeVisible();
  await editor.dispatchEvent('compositionend');
  await editor.getByText('最后正文', { exact: true }).click();
  await page.keyboard.press('End'); await page.keyboard.insertText('新增');
  await expect.poll(() => value(page)).toContain('最后正文新增');
  await command(page, '折叠全部章节');
  await expect(editor.getByText('最后正文新增', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(() => value(page)).toBe(source);
  await command(page, '全部展开');
  await expect(editor.getByText('孙章正文', { exact: true })).toBeVisible();
  await settledUI(page); await fs.mkdir(folder, { recursive: true }); await page.screenshot({ path: path.join(folder, 'visual-white.png') });
  await chooseTheme(page, '墨青'); await page.setViewportSize({ width: 480, height: 520 });
  await editor.getByRole('button', { name: '收起章节 · 子章', exact: true }).first().click();
  await settledUI(page); await page.screenshot({ path: path.join(folder, 'visual-ink-narrow.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('source gutter protects an active range and folds after deselection without changing the text', async ({ page }) => {
  const sample = '# 总章\n\n保留选区测试\n\n# 后章\n\n另一段';
  await open(page, sample); await clickAction(page, '源码编辑');
  const line = page.locator('.cm-content .cm-line').filter({ hasText: '保留选区测试' });
  const gutter = page.locator('.cm-foldGutter [title="Fold line"]:visible').first();
  await line.click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('保留选区测试');
  await gutter.click();
  await expect(page.locator('.cm-foldPlaceholder')).toHaveCount(0);
  const notice = page.getByText('选区包含本章正文，请先收起选区。', { exact: true });
  await expect(notice).toBeVisible();
  await line.click(); await expect(notice).toBeHidden();
  await gutter.click(); await expect(page.locator('.cm-foldPlaceholder')).toHaveCount(1);
  expect(await value(page)).toBe(sample);
});

test('outline, annotation and stored source-line bookmark jumps reveal only necessary chapters', async ({ page }) => {
  const content = '# 导航\n\n前言\n\n## 子章\n\n目标引用唯一内容\n\n# 末章\n\n末尾\n';
  const text = '导航\n前言\n子章\n目标引用唯一内容\n末章\n末尾';
  const anchor = createTextAnchor(text, text.indexOf('目标引用'), text.indexOf('目标引用') + '目标引用唯一内容'.length);
  await page.addInitScript(({ content, anchor }) => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: [{ id: 'fold-nav', name: 'navigation.md', content, origin: '本地导入', addedAt: 1 }], activeId: 'fold-nav',
    annotations: [{ id: 'a', documentId: 'fold-nav', anchor, color: 'yellow', note: '导航检查', kind: 'comment', createdAt: 1 }],
    marks: [{ id: 'm', documentId: 'fold-nav', heading: '目标书签', scrollTop: 0, percent: 50, sourceLine: 7, note: '', createdAt: 1 }],
  })), { content, anchor });
  await page.goto('/');
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  const target = page.locator('article.markdown-body').getByText('目标引用唯一内容', { exact: true });
  await command(page, '折叠全部章节');
  await page.locator('#reading-progress-outline').click();
  await page.locator('.toc-list').getByTitle('子章', { exact: true }).click();
  // Reaching the chapter title opens ancestors; its own body may remain folded.
  await expect(page.getByRole('button', { name: '展开章节 · 子章', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await command(page, '折叠全部章节');
  await page.getByRole('button', { name: '批注', exact: true }).click();
  await page.locator('.annotation-quote').click();
  await expect(target).toBeVisible();
  await expect(page.getByRole('button', { name: '展开章节 · 末章', exact: true })).toBeVisible();
  await page.keyboard.press('Escape'); await command(page, '折叠全部章节');
  await page.getByRole('button', { name: '书签', exact: true }).click();
  await page.locator('.bookmark-card').getByRole('button', { name: '目标书签', exact: false }).click();
  await expect(target).toBeVisible();
  expect(await value(page, 'navigation.md')).toBe(content);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '收起章节 · 导航', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(target).toBeHidden();
  await page.keyboard.press('Space');
  await expect(target).toBeVisible();
});
test('dual panes and source commands keep their own chapters and full raw text', async ({ page }) => {
  await open(page);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'other.md', mimeType: 'text/markdown', buffer: Buffer.from('# 另一篇\n\n另一篇正文\n\n## 节\n\n另一篇尾部\n') });
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const ownSide = await page.locator('.compare-pane').filter({ has: page.getByRole('button', { name: '收起章节 · 总章', exact: true }) }).getAttribute('data-side');
  const otherSide = ownSide === 'left' ? 'right' : 'left';
  const own = page.locator(`.compare-pane[data-side=${ownSide}]`), other = page.locator(`.compare-pane[data-side=${otherSide}]`);
  await own.getByRole('button', { name: '收起章节 · 总章', exact: true }).click();
  await expect(other.getByText('另一篇正文', { exact: true })).toBeVisible();
  await other.getByRole('button', { name: '收起章节 · 另一篇', exact: true }).click();
  await command(page, '全部展开');
  await expect(other.getByText('另一篇正文', { exact: true })).toBeVisible();
  await expect(page.locator('.compare-pane').getByText('隐藏检索唯一词', { exact: true })).toBeHidden();
  await other.getByRole('heading', { name: '另一篇', exact: true }).click();
  await clickAction(page, '源码编辑');
  await expect(other.locator('.cm-content')).toBeVisible();
  await command(page, '折叠全部章节');
  await expect(other.locator('.cm-foldPlaceholder')).not.toHaveCount(0);
  expect(await value(page, 'other.md')).toBe('# 另一篇\n\n另一篇正文\n\n## 节\n\n另一篇尾部\n');
  await command(page, '全部展开');
  await expect(other.locator('.cm-foldPlaceholder')).toHaveCount(0);
  expect(await value(page)).toBe(source);
});
test('long chapter commands do not truncate the live fold set at the persisted view budget', async ({ page }) => {
  const text = '# 总章\n\n前言\n\n' + Array.from({ length: 100 }, (_, index) => `# 第${index}章\n\n正文${index}${'普通内容用于长文范围验证。'.repeat(110)}\n\n`).join('');
  await open(page, text);
  const start = await page.evaluate(() => performance.now());
  await command(page, '折叠全部章节');
  await expect(page.locator('article .chapter-fold-toggle[aria-expanded=false]')).toHaveCount(101);
  await command(page, '全部展开');
  await expect(page.locator('article .chapter-fold-toggle[aria-expanded=true]')).toHaveCount(101);
  expect(await value(page)).toBe(text);
  const elapsed = await page.evaluate(begin => performance.now() - begin, start);
  await fs.mkdir(folder, { recursive: true }); await fs.writeFile(path.join(folder, 'fold-command-observation.json'), JSON.stringify({ characters: text.length, chapters: 101, elapsedIncludingAutomationMs: elapsed, formalBenchmark: false }));
});

test('changed heading identities expand safely and locked documents still allow view folding', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: '收起章节 · 总章', exact: true }).click();
  await clickAction(page, '源码编辑');
  const sourceEditor = page.locator('.cm-content'); await sourceEditor.click();
  await page.keyboard.press('Control+Home'); await page.keyboard.press('Shift+End'); await page.keyboard.insertText('# 更名总章');
  await clickAction(page, '返回阅读');
  await expect(page.getByRole('button', { name: '收起章节 · 更名总章', exact: true })).toBeVisible();
  await expect(page.locator('.ProseMirror').getByText('隐藏检索唯一词', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '锁定文档', exact: true }).click();
  const expected = source.replace('# 总章', '# 更名总章');
  await page.getByRole('button', { name: '收起章节 · 更名总章', exact: true }).click();
  await expect(page.locator('.ProseMirror').getByText('隐藏检索唯一词', { exact: true })).toBeHidden();
  expect(await value(page)).toBe(expected);
  await page.getByRole('button', { name: '展开章节 · 更名总章', exact: true }).click();
  await expect(page.locator('.ProseMirror').getByText('隐藏检索唯一词', { exact: true })).toBeVisible();
  expect(await value(page)).toBe(expected);
});
