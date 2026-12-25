import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import { clickAction, chooseTheme } from './support/actions';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';
import { readLibrary } from './support/storage';

const evidence = process.env.MALO_TEST_EVIDENCE ?? 'output/2026-10-07-export-repair';
const imageUrl = 'https://example.test/repair.svg';
const broken = `# Repair\n\nOLD BODY\n\n![Repair image](${imageUrl})`;
const fixed = `# Repair\n\nFRESH BODY 😀\n\n![Repair image](${imageUrl})`;

async function seed(page: Page, comparison = false, native = false, source = broken) {
  if (native) await installNativeSourceMock(page);
  await page.addInitScript(({ broken, comparison, native }) => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported: [
        { id: 'a', name: 'one.md', content: comparison ? '# One\n\nREFERENCE' : broken, origin: '本地导入', addedAt: 1 },
        { id: 'b', name: 'repair.md', content: broken, origin: '本地导入', addedAt: 2 },
        { id: 'c', name: 'third.md', content: '# Third\n\nANOTHER REFERENCE', origin: '本地导入', addedAt: 3 },
      ], activeId: 'a', settings: { theme: 'light', followSystemTheme: false },
    }));
    if (!native) return;
    const listeners = new Set<(event: MessageEvent) => void>();
    const calls: Record<string, unknown>[] = [];
    let sources: NativeSourceMock | undefined;
    Object.assign(window, {
      __repairCalls: calls,
      __repairEmit: (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent)),
      chrome: { webview: {
        addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
        postMessage: (message: string) => {
          sources ??= window.createNativeSourceMock({ emit: data => listeners.forEach(listener => listener({ data } as MessageEvent)), resolveDocument: () => null });
          window.__nativeSourceMock = sources;
          if (sources.handle(message) || !message.startsWith('file:')) return;
          const request = JSON.parse(message.slice(5));
          calls.push(request);
          if (request.operation === 'preview-pdf' || request.operation.startsWith('export-'))
            queueMicrotask(() => listeners.forEach(listener => listener({ data: {
              type: 'file-result', requestId: request.requestId, ok: true,
              result: { content: '', filePath: request.operation === 'preview-pdf' ? '' : 'D:\\copy.pdf' }, error: null,
            } } as MessageEvent)));
        },
      } },
    });
  }, { broken: source, comparison, native });
  await page.goto('/');
  await expect(page.locator('article h1').first()).toContainText(comparison ? 'One' : source.match(/^# (.*)/)?.[1] ?? 'Repair');
}

async function parameters(page: Page) {
  const dialog = page.locator('.export-dialog');
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('pdf');
  await dialog.getByLabel('纸张', { exact: true }).selectOption('Letter');
  await dialog.getByLabel('方向', { exact: true }).selectOption('landscape');
  await dialog.getByLabel('页边距（毫米）', { exact: true }).fill('27');
  await dialog.getByLabel('显示页码', { exact: true }).uncheck();
  await dialog.getByText('更多选项', { exact: true }).click();
  await dialog.getByLabel('显示文件名与应用页脚', { exact: true }).check();
}

async function assertParameters(page: Page) {
  const dialog = page.locator('.export-dialog');
  await expect(dialog.getByLabel('纸张', { exact: true })).toHaveValue('Letter');
  await expect(dialog.getByLabel('方向', { exact: true })).toHaveValue('landscape');
  await expect(dialog.getByLabel('页边距（毫米）', { exact: true })).toHaveValue('27');
  await expect(dialog.getByLabel('显示页码', { exact: true })).not.toBeChecked();
  await expect(dialog.getByLabel('显示文件名与应用页脚', { exact: true })).toBeChecked();
}

async function editSource(page: Page, text: string) {
  await clickAction(page, '源码编辑');
  const editor = page.locator('.cm-content:visible');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(text);
}

test('repair retains options but regenerates fresh draft and resources; end clears options', async ({ page }) => {
  let available = false;
  await page.route(imageUrl, route => available ? route.fulfill({
    contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' },
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><text>Fresh image</text></svg>',
  }) : route.abort());
  await seed(page);
  await clickAction(page, '导出');
  await parameters(page);
  await page.getByLabel('导出格式', { exact: true }).selectOption('html');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await expect(page.locator('.missing-resources')).toContainText(imageUrl);
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await expect(page.locator('.export-dialog')).toHaveCount(0);
  await expect(page.locator('.export-repair-notice')).toContainText('one.md');
  await fs.mkdir(evidence, { recursive: true });
  await page.screenshot({ path: evidence + "/repair-light.png" });
  await editSource(page, fixed);
  available = true;
  await page.getByRole('button', { name: '返回导出', exact: true }).click();
  const dialog = page.locator('.export-dialog');
  await expect(dialog.getByLabel('导出格式', { exact: true })).toHaveValue('html');
  await expect(dialog).toContainText('包含未保存修改');
  await expect(dialog).toContainText('按当前稿件重新生成');
  await expect(dialog.locator('.missing-resources,.export-result,.export-destination')).toHaveCount(0);
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('pdf');
  await assertParameters(page);
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('html');
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出 HTML', exact: true }).click();
  const download = await downloading;
  // A watched .html artifact makes Vite reload the app and discard the dialog.
  const artifact = evidence + "/fresh-export.html.txt";
  await download.saveAs(artifact);
  const html = await fs.readFile(artifact, 'utf8');
  expect(html).toContain('FRESH BODY 😀');
  expect(html).not.toContain('OLD BODY');
  expect(html).toContain('data:image/svg+xml;base64,');
  await expect(dialog.locator('.export-result')).toContainText('草稿保持原状');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe(fixed);
  await page.keyboard.press('Escape');
  await clickAction(page, '导出');
  await expect(dialog).not.toContainText('导出参数已恢复');
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('pdf');
  await expect(dialog.getByLabel('纸张', { exact: true })).toHaveValue('A4');
});

test('dual right source repair preserves target, options, narrow return and reference document', async ({ page }) => {
  let available = false;
  await page.route(imageUrl, route => available ? route.fulfill({
    contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
  }) : route.abort());
  await seed(page, true, true);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  await page.locator('[data-side=right] .compare-scroll').click({ position: { x: 5, y: 5 } });
  await clickAction(page, '导出');
  await expect(page.locator('.export-document-name')).toContainText('右侧 · repair.md');
  await parameters(page);
  await page.getByRole('button', { name: '分页预览', exact: true }).click();
  await expect(page.locator('.missing-resources')).toBeVisible();
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await expect(page.locator('.export-repair-notice')).toContainText('右侧 · repair.md');
  await chooseTheme(page, '墨青');
  await page.setViewportSize({ width: 640, height: 640 });
  await expect(page.getByRole('button', { name: '返回导出', exact: true })).toBeInViewport();
  await page.screenshot({ path: evidence + "/repair-ink-narrow.png" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await editSource(page, fixed);
  await clickAction(page, '全文编辑');
  await expect(page.locator('[data-side=right] .ProseMirror')).toBeVisible();
  await page.locator('[data-side=left] .compare-scroll').click({ position: { x: 5, y: 5 } });
  await page.getByRole('combobox', { name: '左侧文档', exact: true }).selectOption('c');
  await expect(page.locator('[data-side=left] article h1')).toHaveAttribute('aria-label', 'Third');
  await expect(page.locator('.export-repair-notice')).toContainText('右侧 · repair.md');
  available = true;
  await page.getByRole('button', { name: '返回导出', exact: true }).click();
  await assertParameters(page);
  await expect(page.locator('.export-document-name')).toContainText('右侧 · repair.md');
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(page.getByRole('button', { name: '导出 PDF', exact: true })).toBeInViewport();
  await page.screenshot({ path: evidence + "/resumed-ink-narrow.png" });
  await page.getByRole('button', { name: '分页预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('分页预览已关闭');
  const calls = await page.evaluate(() => (window as unknown as { __repairCalls: Record<string, unknown>[] }).__repairCalls);
  const preview = calls.find(call => call.operation === 'preview-pdf')!;
  expect(preview.name).toBe('repair.md');
  expect(preview.paper).toBe('Letter');
  expect(preview.margin).toBe(27);
  expect(preview.landscape).toBe(true);
  expect(preview.content).toContain('FRESH BODY 😀');
  expect(preview.content).not.toContain('OLD BODY');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBeUndefined();
});

test('switching documents or ending the repair discards temporary parameters', async ({ page }) => {
  await page.route(imageUrl, route => route.abort());
  await seed(page);
  await clickAction(page, '导出');
  await parameters(page);
  await page.getByLabel('导出格式', { exact: true }).selectOption('html');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await page.getByRole('button', { name: '结束导出', exact: true }).click();
  await expect(page.locator('.export-repair-notice')).toHaveCount(0);
  await clickAction(page, '导出');
  await expect(page.locator('.export-dialog')).not.toContainText('导出参数已恢复');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles({ name: 'other.md', mimeType: 'text/markdown', buffer: Buffer.from('# Other') });
  await expect(page.locator('.export-repair-notice')).toHaveCount(0);
  await clickAction(page, '导出');
  await expect(page.locator('.export-dialog')).not.toContainText('导出参数已恢复');
  await expect(page.locator('.export-document-name')).toContainText('other.md');
  await page.keyboard.press('Escape');
  await page.locator('#library-trigger').click();
  await page.locator('.doc-open').filter({ hasText: 'one.md' }).click();
  await clickAction(page, '导出');
  await expect(page.locator('.export-dialog')).not.toContainText('导出参数已恢复');
});

test('repair returns to the fixed export document after an incoming document changes the active target', async ({ page }) => {
  await page.route(imageUrl, route => route.abort());
  await seed(page, false, true);
  await clickAction(page, '导出');
  await parameters(page);
  await page.getByLabel('导出格式', { exact: true }).selectOption('html');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await expect(page.locator('.missing-resources')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __repairEmit: (data: unknown) => void }).__repairEmit(window.__nativeSourceMock!.openDocument({
    name: 'incoming.md', filePath: 'D:\\incoming.md', content: '# Incoming', fileVersion: 'v1', assetRoot: 'D:/', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown',
  })));
  await expect(page.locator('article h1')).toContainText('Incoming');
  await expect(page.locator('.export-document-name')).toContainText('one.md');
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('# Repair');
  await expect(page.locator('.export-repair-notice')).toContainText('one.md');
  await page.getByRole('button', { name: '返回导出', exact: true }).click();
  await expect(page.locator('.export-document-name')).toContainText('one.md');
  await page.getByLabel('导出格式', { exact: true }).selectOption('pdf');
  await assertParameters(page);
});


test('missing images retain distinct original positions and repair opens only the chosen source location', async ({ page }) => {
  await page.route(imageUrl, route => route.abort());
  const source = '# Locations\n\n![one][asset]\n\n![two][asset]\n\n![empty]()\n\n[asset]: ' + imageUrl + '\n';
  await seed(page, false, false, source);
  await clickAction(page, '导出'); await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  const notice = page.locator('.export-repair-notice');
  await expect(notice.getByRole('button', { name: '定位图片 · 第3行', exact: true })).toBeVisible();
  await expect(notice.getByRole('button', { name: '定位图片 · 第5行', exact: true })).toBeVisible();
  await expect(notice.getByRole('button', { name: '定位图片 · 第7行', exact: true })).toBeVisible();
  await expect(notice.getByRole('button', { name: '定位引用定义 · 第9行', exact: true })).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveCount(0);
  await notice.getByRole('button', { name: '定位图片 · 第5行', exact: true }).click();
  await expect(page.locator('.cm-activeLine')).toHaveText('![two][asset]');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBeUndefined();
});

async function chapterExport(page: Page) {
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出当前章节（含下属小节）', exact: true }).click();
  await expect(page.locator('.export-dialog')).toBeVisible();
}
const chapterSource = '# Before\n\nEXCLUDED BEFORE\n\n# Chapter\n\nOLD CHAPTER\n\n![pic][asset]\n\n# After\n\nEXCLUDED AFTER\n\n[asset]: ' + imageUrl + '\n';
test('chapter repair recaptures changed body and external definitions with original range and unsaved state', async ({ page }) => {
  let available = false;
  await page.route(imageUrl, route => available ? route.fulfill({ contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><path d="M0 0h4v4z"/></svg>' }) : route.abort());
  await seed(page, false, false, chapterSource);
  await page.getByRole('heading', { name: 'Chapter', exact: true }).click();
  await chapterExport(page); await parameters(page); await page.getByLabel('导出格式', { exact: true }).selectOption('html');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click(); await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await expect(page.locator('.export-repair-notice').getByRole('button', { name: '定位引用定义 · 第15行', exact: true })).toBeVisible();
  await editSource(page, chapterSource.replace('OLD CHAPTER', 'FRESH CHAPTER'));
  available = true;
  await page.getByRole('button', { name: '返回导出', exact: true }).click();
  const dialog = page.locator('.export-dialog'); await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('当前章节（含下属小节）'); await expect(dialog).toContainText('包含未保存修改');
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('pdf'); await assertParameters(page);
  await dialog.getByLabel('导出格式', { exact: true }).selectOption('html');
  const downloading = page.waitForEvent('download'); await dialog.getByRole('button', { name: '导出 HTML', exact: true }).click();
  const artifact = evidence + '/repaired-chapter.html.txt'; await (await downloading).saveAs(artifact);
  const html = await fs.readFile(artifact, 'utf8'); expect(html).toContain('FRESH CHAPTER'); expect(html).toContain('data:image/svg+xml;base64,');
  for (const text of ['OLD CHAPTER', 'EXCLUDED BEFORE', 'EXCLUDED AFTER']) expect(html).not.toContain(text);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.content).toBe(chapterSource);
});


test('changed chapter structure blocks resume and explicit reselection preserves export parameters', async ({ page }) => {
  await page.route(imageUrl, route => route.abort()); await seed(page, false, false, chapterSource);
  await page.getByRole('heading', { name: 'Chapter', exact: true }).click(); await chapterExport(page); await parameters(page);
  await page.getByLabel('导出格式', { exact: true }).selectOption('html'); await page.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  const changed = chapterSource.replace('# Chapter', '# Renamed'); await editSource(page, changed);
  await page.getByRole('button', { name: '返回导出', exact: true }).click();
  await expect(page.locator('.export-dialog')).toHaveCount(0);
  await expect(page.locator('.export-repair-notice')).toContainText('章节范围已变化，请重新选择章节导出。');
  await page.locator('.cm-line').filter({ hasText: '# Renamed' }).click(); await chapterExport(page);
  await expect(page.locator('.export-document-name')).toContainText('Renamed');
  await page.getByLabel('导出格式', { exact: true }).selectOption('pdf'); await assertParameters(page);
  await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  const downloading = page.waitForEvent('download'); await page.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  const artifact = evidence + '/reselected-chapter.md'; await (await downloading).saveAs(artifact); const markdown = await fs.readFile(artifact, 'utf8');
  expect(markdown).toContain('# Renamed'); expect(markdown).toContain('[asset]: ' + imageUrl);
  expect(markdown).not.toContain('EXCLUDED BEFORE'); expect(markdown).not.toContain('EXCLUDED AFTER');
});

test('repair rechecks changed positions before navigation and keeps the narrow return controls reachable', async ({ page }) => {
  await page.route(imageUrl, route => route.abort()); await seed(page);
  await clickAction(page, '导出'); await page.getByRole('button', { name: '导出 HTML', exact: true }).click(); await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await expect(page.locator('.cm-activeLine')).toContainText('![Repair image]');
  await editSource(page, '# Added\n\n' + broken);
  const notice = page.locator('.export-repair-notice');
  await notice.getByRole('button', { name: '定位图片 · 第5行', exact: true }).click();
  await expect(notice).toContainText('问题位置已重新核对');
  await notice.getByRole('button', { name: '定位图片 · 第7行', exact: true }).click();
  await expect(page.locator('.cm-activeLine')).toContainText('![Repair image]');
  await chooseTheme(page, '墨青'); await page.setViewportSize({ width: 480, height: 360 });
  for (const name of ['结束导出', '返回导出']) await expect(notice.getByRole('button', { name, exact: true })).toBeInViewport();
  await page.screenshot({ path: evidence + '/repair-locations-narrow.png' });
  await notice.getByRole('button', { name: '结束导出', exact: true }).click(); await expect(notice).toHaveCount(0);
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'a')?.draft).toBe('# Added\n\n' + broken);
});


test('chapter insertion reorder and duplicate paths never silently broaden a retained task', async ({ page }) => {
  await page.route(imageUrl, route => route.abort()); await seed(page, false, false, chapterSource);
  await page.getByRole('heading', { name: 'Chapter', exact: true }).click(); await chapterExport(page);
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click(); await page.getByRole('button', { name: '返回修复', exact: true }).click();
  for (const source of [chapterSource.replace('OLD CHAPTER', '## Added child\n\nOLD CHAPTER'), chapterSource.replace('# Before', '# After').replace('# After\n\nEXCLUDED AFTER', '# Before\n\nEXCLUDED AFTER'), chapterSource.replace('# Before', '# Chapter')]) {
    await editSource(page, source); await page.getByRole('button', { name: '返回导出', exact: true }).click();
    await expect(page.locator('.export-dialog')).toHaveCount(0); await expect(page.locator('.export-repair-notice')).toContainText('章节范围已变化，请重新选择章节导出。');
  }
  await page.getByRole('button', { name: '结束导出', exact: true }).click();
});
