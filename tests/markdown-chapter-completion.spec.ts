import { test, expect, type Page } from '@playwright/test';
import { clickAction, chooseTheme } from './support/actions';
import { readLibrary } from './support/storage';
import fs from 'node:fs/promises';
import path from 'node:path';
const folder = path.resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-10-10-md-chapter-completion');
const moduleURL = (file: string) => '/@fs/' + path.resolve(file).replaceAll('\\', '/');
const sections = '# 第一章\r\n\r\n原始正文 [资料][ref] 与脚注[^note]\r\n\r\n## 子章\n\n隐藏目标第一\n\n# 第二章\n\n隐藏目标第二\n\n[ref]: https://example.test/source\n\n[^note]: 完整注释 [资料][ref]\n    第二行注释\n';
async function open(page: Page, content = sections, name = 'completion.md') {
  await page.goto('/'); await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').first().setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from(content) });
  await expect.poll(async () => (await readLibrary(page)).imported.some(doc => doc.name === name)).toBe(true);
  if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
}
async function raw(page: Page, name = 'completion.md') { const doc = (await readLibrary(page)).imported.find(doc => doc.name === name)!; return doc.draft ?? doc.content; }
async function view(page: Page, name: string) { await page.getByRole('button', { name: '视图', exact: true }).click(); await page.getByRole('menuitem', { name, exact: true }).click(); }
async function format(page: Page, name = '检查格式') { await page.getByRole('button', { name: await page.locator('.cm-content:visible').count() ? '格式' : '字符格式', exact: true }).click(); await page.getByRole('menuitem', { name, exact: true }).click(); const dialog = page.locator('.format-review-dialog'); await expect(dialog).toBeVisible(); await expect(dialog.getByText('正在检查，可关闭取消。')).toHaveCount(0); return dialog; }
async function settleUI(page: Page) { await page.locator('.action-menu-popup,.settings-window').evaluateAll(async elements => { await Promise.all(elements.flatMap(element => element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined)))); }); }

test('intent confirmation stays unchecked, previews the real renderer and repairs once without changing mixed endings', async ({ page }) => {
  const original = '#标题\r\n\r\n-列表\n\n**合法加粗**\r\n'; await open(page, original); await clickAction(page, '源码编辑');
  const dialog = await format(page), issue = dialog.locator('.format-review-item').filter({ hasText: 'MDF-02' });
  await expect(issue.getByRole('checkbox')).toBeDisabled(); await expect(dialog.getByRole('button', { name: '应用所选0处', exact: true })).toBeDisabled();
  await issue.getByRole('button', { name: '按标题补一个空格', exact: true }).click(); await expect(issue.getByRole('checkbox')).not.toBeChecked(); expect(await raw(page)).toBe(original);
  await issue.getByRole('button', { name: '查看渲染预览', exact: true }).click(); await expect(issue.locator('.format-render-preview h1')).toHaveText('标题');
  await issue.getByRole('checkbox').check(); await dialog.getByRole('button', { name: '应用所选1处', exact: true }).click(); await expect.poll(() => raw(page)).toBe('# 标题\r\n\r\n-列表\n\n**合法加粗**\r\n');
  await page.getByRole('button', { name: '撤销修复', exact: true }).click(); await expect.poll(() => raw(page)).toBe(original);
});

test('rule and style preferences survive a real reload while another document keeps its own defaults', async ({ page }) => {
  const original = '#标题\n\n普通第一行\n普通第二行\n'; await open(page, original); let dialog = await format(page);
  await expect(dialog.getByRole('checkbox', { name: '显示结构与换行建议' })).not.toBeChecked();
  await dialog.locator('.format-review-item').filter({ hasText: 'MDF-02' }).getByRole('button', { name: '本篇暂不提示此规则' }).click();
  await dialog.getByRole('checkbox', { name: '显示结构与换行建议' }).check(); await expect(dialog.getByText('结构与风格建议', { exact: true }).first()).toBeVisible();
  await dialog.getByRole('button', { name: '关闭格式检查', exact: true }).click(); await page.reload(); dialog = await format(page);
  await expect(dialog.locator('.format-review-item').filter({ hasText: 'MDF-02' })).toHaveCount(0); await expect(dialog.getByRole('checkbox', { name: '显示结构与换行建议' })).toBeChecked();
  await dialog.getByRole('button', { name: '恢复已忽略提示', exact: true }).click(); await expect(dialog.locator('.format-review-item').filter({ hasText: 'MDF-02' })).toBeVisible();
  await dialog.getByRole('button', { name: '关闭格式检查', exact: true }).click(); await open(page, original, 'separate.md'); dialog = await format(page);
  await expect(dialog.getByRole('checkbox', { name: '显示结构与换行建议' })).not.toBeChecked(); await expect(dialog.locator('.format-review-item').filter({ hasText: 'MDF-02' })).toBeVisible(); expect(await raw(page, 'completion.md')).toBe(original);
});

test('explicit Markdown insertion previews before editing and is one reversible visual operation', async ({ page }) => {
  const original = '# 插入\r\n\r\n原始段落\r\n'; await open(page, original); await clickAction(page, '全文编辑'); await page.locator('.ProseMirror').getByText('原始段落', { exact: true }).click(); await page.keyboard.press('End');
  const dialog = await format(page, '按Markdown插入'); await dialog.getByRole('textbox', { name: '请输入明确的Markdown文本' }).fill('\n\n## 新小节\n\n**明确加粗**\n');
  await expect(dialog.locator('.format-insert-preview h2')).toHaveText('新小节'); expect(await raw(page)).toBe(original);
  await dialog.getByRole('button', { name: '确认插入', exact: true }).click(); await expect(page.locator('.ProseMirror').getByRole('heading', { name: '新小节', exact: true })).toBeVisible(); await expect(page.locator('.ProseMirror strong')).toHaveText('明确加粗');
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect.poll(() => raw(page)).toBe(original);
});

test('source Markdown insertion keeps exact source and rejects stale or composing leases', async ({ page }) => {
  const original = '# 源码\r\n\r\n原始正文\r\n'; await open(page, original); await clickAction(page, '源码编辑'); const editor = page.locator('.cm-content'); await editor.click(); await page.keyboard.press('Control+End');
  const id = (await readLibrary(page)).imported.find(doc => doc.name === 'completion.md')!.id;
  const api = moduleURL('lib/editor-session.ts'); await page.evaluate(async ({ api, id }) => { const mod = await import(api); (window as Window & { frozenInsert?: unknown }).frozenInsert = mod.captureMarkdownInsertion(id); }, { api, id });
  await page.keyboard.insertText('编辑'); expect(await page.evaluate(async api => { const mod = await import(api); return mod.applyMarkdownInsertion((window as Window & { frozenInsert?: unknown }).frozenInsert, '# 错误插入'); }, api)).toBe(false);
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect.poll(() => raw(page)).toBe(original); await editor.click(); await page.keyboard.press('Control+End');
  const dialog = await format(page, '按Markdown插入'); await dialog.getByRole('textbox', { name: '请输入明确的Markdown文本' }).fill('\n## 明确追加\n\n**粗体**'); await dialog.getByRole('button', { name: '确认插入', exact: true }).click();
  // Newly inserted lines follow the existing source editor's CRLF policy.
  await expect.poll(() => raw(page)).toBe(original + '\r\n## 明确追加\r\n\r\n**粗体**');
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect.poll(() => raw(page)).toBe(original);
  await editor.dispatchEvent('compositionstart'); expect(await page.evaluate(async ({ api, id }) => (await import(api)).captureMarkdownInsertion(id), { api, id })).toBeNull(); await editor.dispatchEvent('compositionend');
});

test('reader focus restores manual state and temporary find reveals never replace durable preferences', async ({ page }) => {
  await open(page); await page.getByRole('button', { name: '收起章节 · 第二章', exact: true }).click(); await view(page, '仅展开当前章节'); await expect(page.getByRole('button', { name: '展开章节 · 第二章', exact: true })).toBeVisible(); await view(page, '恢复聚焦前的折叠状态'); await expect(page.getByRole('button', { name: '展开章节 · 第二章', exact: true })).toBeVisible();
  await view(page, '折叠全部章节'); await page.locator('#reading-progress-outline').click(); await expect(page.locator('.toc-list').getByRole('button', { name: /第一章/ }).locator('.toc-fold-state')).toBeVisible(); await page.getByRole('button', { name: '关闭目录', exact: true }).click();
  const before = await page.evaluate(() => localStorage.getItem('malo.chapter-folds.v1'));
  await page.keyboard.press('Control+f'); const find = page.getByRole('textbox', { name: '搜索本文内容', exact: true }); await find.fill('隐藏目标第一'); await expect(page.locator('#workspace-find-count')).toHaveText('1/1'); await find.press('Enter'); await expect(page.locator('article').getByText('隐藏目标第一', { exact: true })).toBeVisible();
  await find.fill('隐藏目标第二'); await expect(page.locator('#workspace-find-count')).toHaveText('1/1'); await find.press('Enter'); await expect(page.locator('article').getByText('隐藏目标第二', { exact: true })).toBeVisible(); await page.getByRole('button', { name: '关闭查找', exact: true }).click();
  await expect(page.locator('article').getByText('隐藏目标第一', { exact: true })).toBeHidden(); await expect(page.locator('article').getByText('隐藏目标第二', { exact: true })).toBeVisible(); expect(await page.evaluate(() => localStorage.getItem('malo.chapter-folds.v1'))).toBe(before);
  await page.reload(); await expect(page.getByRole('button', { name: '展开章节 · 第二章', exact: true })).toBeVisible(); expect(await raw(page)).toBe(sections);
});

test('chapter delivery carries hidden descendants and required definitions into a real HTML artifact', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { (window as Window & { copiedChapter?: string }).copiedChapter = value; } } }); });
  await open(page); await page.getByRole('button', { name: '收起章节 · 子章', exact: true }).click(); await view(page, '复制当前章节（含下属小节）');
  await expect.poll(() => page.evaluate(() => (window as Window & { copiedChapter?: string }).copiedChapter)).toContain('隐藏目标第一');
  const copy = await page.evaluate(() => (window as Window & { copiedChapter?: string }).copiedChapter!); expect(copy).toContain('[ref]: https://example.test/source'); expect(copy).toContain('[^note]: 完整注释'); expect(copy).toContain('第二行注释'); expect(copy).not.toContain('# 第二章');
  await view(page, '导出当前章节（含下属小节）'); const dialog = page.locator('.export-dialog'); await expect(dialog.getByText('当前章节（含下属小节）', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/含下属小节与2条引用定义/)).toBeVisible(); const downloading = page.waitForEvent('download'); await dialog.getByRole('button', { name: '导出 HTML', exact: true }).click();
  const download = await downloading; await fs.mkdir(folder, { recursive: true }); const file = path.join(folder, 'chapter-export.html.txt'); await download.saveAs(file); const html = await fs.readFile(file, 'utf8'); for (const value of ['隐藏目标第一', '完整注释', '第二行注释', 'https://example.test/source']) expect(html).toContain(value); expect(html).not.toContain('隐藏目标第二'); expect(await raw(page)).toBe(sections);
});

test('visual and source focus honor the current chapter without changing the document', async ({ page }) => {
  await open(page); await clickAction(page, '全文编辑'); const editor = page.locator('.ProseMirror'); await editor.getByRole('heading', { name: '子章', exact: true }).click(); await view(page, '仅展开当前章节'); await expect(editor.getByText('隐藏目标第一', { exact: true })).toBeVisible(); await expect(editor.getByText('隐藏目标第二', { exact: true })).toBeHidden(); await view(page, '恢复聚焦前的折叠状态'); await expect(editor.getByText('隐藏目标第二', { exact: true })).toBeVisible();
  await clickAction(page, '源码编辑'); await page.locator('.cm-line').filter({ hasText: '## 子章' }).click(); await view(page, '仅展开当前章节'); await expect(page.locator('.cm-content')).toContainText('隐藏目标第一'); await expect(page.locator('.cm-content')).not.toContainText('隐藏目标第二'); await view(page, '恢复聚焦前的折叠状态'); await expect(page.locator('.cm-content')).toContainText('隐藏目标第二'); expect(await raw(page)).toBe(sections);
});

test('confirmation controls and chapter notices fit the existing narrow themed shell', async ({ page }) => {
  await open(page, '#标题\n\n正文\n\n[引用](#不存在)\n'); await chooseTheme(page, '墨青'); await page.setViewportSize({ width: 480, height: 520 }); const dialog = await format(page); await expect(dialog.getByRole('button', { name: '前往源码修复', exact: true })).toBeVisible(); await expect(dialog.getByRole('button', { name: '按标题补一个空格', exact: true })).toBeVisible(); await expect(dialog.getByRole('button', { name: '关闭格式检查', exact: true })).toBeVisible();
  await settleUI(page); await fs.mkdir(folder, { recursive: true }); await page.screenshot({ path: path.join(folder, 'review-narrow-ink.png') }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('dual pane focus, chapter copy and source insertion route only to the active document', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { (window as Window & { copiedChapter?: string }).copiedChapter = value; } } }); });
  await open(page);
  const otherSource = '# 另一篇\n\n另一篇正文\n\n# 尾章\n\n另一篇尾部\n';
  await page.locator('input[data-open-files]').first().setInputFiles({ name: 'other.md', mimeType: 'text/markdown', buffer: Buffer.from(otherSource) });
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const ownSide = await page.locator('.compare-pane').filter({ has: page.getByRole('heading', { name: '第一章', exact: true }) }).getAttribute('data-side');
  const own = page.locator(`.compare-pane[data-side=${ownSide}]`), other = page.locator(`.compare-pane[data-side=${ownSide === 'left' ? 'right' : 'left'}]`);
  await own.getByRole('heading', { name: '子章', exact: true }).click(); await view(page, '仅展开当前章节');
  await expect(own.getByText('隐藏目标第二', { exact: true })).toBeHidden(); await expect(other.getByText('另一篇尾部', { exact: true })).toBeVisible();
  await view(page, '复制当前章节（含下属小节）'); await expect.poll(() => page.evaluate(() => (window as Window & { copiedChapter?: string }).copiedChapter)).toContain('隐藏目标第一');
  expect(await page.evaluate(() => (window as Window & { copiedChapter?: string }).copiedChapter)).not.toContain('另一篇正文');
  await other.getByRole('heading', { name: '另一篇', exact: true }).click(); await view(page, '仅展开当前章节');
  await expect(other.getByText('另一篇尾部', { exact: true })).toBeHidden(); await expect(own.getByText('隐藏目标第二', { exact: true })).toBeHidden();
  await view(page, '恢复聚焦前的折叠状态'); await expect(other.getByText('另一篇尾部', { exact: true })).toBeVisible();
  await clickAction(page, '源码编辑'); const cm = other.locator('.cm-content'); await cm.click(); await page.keyboard.press('Control+End');
  let dialog = await format(page, '按Markdown插入'); await dialog.getByRole('textbox', { name: '请输入明确的Markdown文本' }).fill('\n## 新增右侧\n'); await dialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(await raw(page, 'other.md')).toBe(otherSource);
  dialog = await format(page, '按Markdown插入'); await dialog.getByRole('textbox', { name: '请输入明确的Markdown文本' }).fill('\n## 新增右侧\n'); await dialog.getByRole('button', { name: '确认插入', exact: true }).click();
  await expect.poll(() => raw(page, 'other.md')).toContain('## 新增右侧'); expect(await raw(page)).toBe(sections);
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect.poll(() => raw(page, 'other.md')).toBe(otherSource);
  await settleUI(page); await page.screenshot({ path: path.join(folder, 'chapters-dual-source.png') });
});

test('locked and TXT documents expose supported insert states in reading and source modes', async ({ page }) => {
  await open(page, '# 标题\n\n正文\n'); await page.getByRole('button', { name: '锁定文档', exact: true }).click();
  await page.getByRole('button', { name: '字符格式', exact: true }).click(); await expect(page.getByRole('menuitem', { name: '按Markdown插入', exact: true })).toHaveAttribute('aria-disabled', 'true'); await page.keyboard.press('Escape');
  const dialog = await format(page); await expect(dialog.getByText('文档已锁定，仍可查看建议；解锁后重新检查才能应用。')).toBeVisible(); await dialog.getByRole('button', { name: '关闭格式检查', exact: true }).click();
  await open(page, '#字面文本\n\n** 原文 **\n', 'literal.txt');
  for (const source of [false, true]) {
    if (source) await clickAction(page, '源码编辑');
    await page.getByRole('button', { name: '字符格式', exact: true }).click(); await expect(page.getByRole('menuitem', { name: '按Markdown插入', exact: true })).toHaveAttribute('aria-disabled', 'true'); await page.keyboard.press('Escape');
    const review = await format(page); await expect(review.getByText('TXT 文档不启用 Markdown 语法检查。')).toBeVisible(); await review.getByRole('button', { name: '关闭格式检查', exact: true }).click();
  }
  expect(await raw(page, 'literal.txt')).toBe('#字面文本\n\n** 原文 **\n');
});

test('chapter extraction follows empty and Setext headings and excludes fenced fake headings', async ({ page }) => {
  await page.goto('/'); const api = moduleURL('lib/chapter-excerpt.ts');
  const source = '# 空章\r\n\r\nSetext章\r\n=======\r\n\r\n正文 [实际][r]\r\n\r\n```md\r\n# 假标题\r\n```\r\n\r\n# 最后\r\n\r\n末尾\r\n\r\n[r]: https://example.test/first\r\n[r]: https://example.test/second\r\n';
  const result = await page.evaluate(async ({ api, source }) => { const { chapterExcerpt } = await import(api); return [0, 1, 2, 3].map(ordinal => chapterExcerpt(source, ordinal)); }, { api, source });
  expect(result[0]?.value).toBe('# 空章\r\n\r\n'); expect(result[1]?.title).toBe('Setext章'); expect(result[1]?.value).toContain('# 假标题'); expect(result[1]?.value).toContain('[r]: https://example.test/first'); expect(result[1]?.value).not.toContain('https://example.test/second'); expect(result[1]?.value).not.toContain('# 最后'); expect(result[2]?.title).toBe('最后'); expect(result[3]).toBeNull();
});

test('chapter delivery uses actual source positions across YAML, HTML and preserved duplicate headings', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { (window as Window & { copiedChapter?: string }).copiedChapter = value; } } }); });
  const cases = [
    { name: 'yaml.md', source: '---\ntitle: 示例\n---\n\n# 第一章\n\n甲正文\n\n# 第二章\n\n乙正文\n', visual: false, target: '第一章', index: 0, yes: '甲正文', no: '乙正文' },
    { name: 'html.md', source: '<div>\n# 附录\n</div>\n\n# 第一章\n\n甲正文\n\n# 第二章\n\n乙正文\n', visual: false, target: '第一章', index: 0, yes: '甲正文', no: '乙正文' },
    { name: 'preserved.md', source: '# $特殊$\n\n特殊正文\n\n# 同名\n\n甲正文\n\n# 同名\n\n乙正文\n', visual: true, target: '同名', index: 1, yes: '乙正文新增', no: '甲正文' },
  ];
  for (const sample of cases) {
    await open(page, sample.source, sample.name); await clickAction(page, sample.visual ? '全文编辑' : '源码编辑');
    if (sample.visual) {
      await page.locator('.ProseMirror').getByText('乙正文', { exact: true }).click(); await page.keyboard.press('End'); await page.keyboard.insertText('新增');
      await page.locator('.ProseMirror').getByRole('heading', { name: sample.target, exact: true }).nth(sample.index).click();
    } else await page.locator('.cm-line').filter({ hasText: /^# 第一章$/ }).click();
    await view(page, '复制当前章节（含下属小节）'); await expect.poll(() => page.evaluate(() => (window as Window & { copiedChapter?: string }).copiedChapter)).toContain(sample.yes);
    expect(await page.evaluate(() => (window as Window & { copiedChapter?: string }).copiedChapter)).not.toContain(sample.no);
    await view(page, '导出当前章节（含下属小节）'); const downloadEvent = page.waitForEvent('download'); await page.locator('.export-dialog').getByRole('button', { name: '导出 HTML', exact: true }).click();
    const download = await downloadEvent, file = path.join(folder, sample.name.replace('.md', '-chapter.html.txt')); await download.saveAs(file); const html = await fs.readFile(file, 'utf8'); expect(html).toContain(sample.yes); expect(html).not.toContain(sample.no);
    expect(await raw(page, sample.name)).toBe(sample.visual ? sample.source.replace('乙正文', '乙正文新增') : sample.source); await page.keyboard.press('Escape'); await expect(page.locator('.export-dialog')).toBeHidden();
  }
});

test('long chapter focus retains all live chapters and restores manual folds within its view budget', async ({ page }) => {
  const source = '# 总章\n\n前言\n\n' + Array.from({ length: 100 }, (_, index) => `# 第${index}章\n\n正文${index}${'普通内容用于长文范围验证。'.repeat(110)}\n\n`).join('');
  await open(page, source); await expect(page.getByRole('button', { name: '收起章节 · 总章', exact: true })).toBeVisible();
  const begin = await page.evaluate(() => performance.now()); await view(page, '折叠全部章节'); await expect(page.locator('article .chapter-fold-toggle[aria-expanded=false]')).toHaveCount(101);
  await view(page, '仅展开当前章节'); await expect(page.locator('article .chapter-fold-toggle[aria-expanded=false]')).toHaveCount(100);
  await view(page, '恢复聚焦前的折叠状态'); await expect(page.locator('article .chapter-fold-toggle[aria-expanded=false]')).toHaveCount(101);
  await view(page, '全部展开'); await expect(page.locator('article .chapter-fold-toggle[aria-expanded=true]')).toHaveCount(101); expect(await raw(page)).toBe(source);
  const elapsedIncludingAutomationMs = await page.evaluate(begin => performance.now() - begin, begin);
  await fs.writeFile(path.join(folder, 'long-focus-observation.json'), JSON.stringify({ characters: source.length, chapters: 101, elapsedIncludingAutomationMs, formalBenchmark: false, includesMenusAndBrowserRoundTrips: true }, null, 2));
});
