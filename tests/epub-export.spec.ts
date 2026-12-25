import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { clickAction, chooseTheme } from './support/actions';
import { readLibrary } from './support/storage';
import { installNativeSourceMock, type NativeSourceMock } from './support/native-source-mock';

const evidence = path.resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-11-13-epub-output');
const moduleUrl = (file: string) => '/@fs/' + path.resolve(file).replaceAll('\\', '/');
async function importText(page: Page, name: string, content: string) {
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('[data-open-files]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });
  await expect.poll(async () => (await readLibrary(page)).imported.some(doc => doc.name === name)).toBe(true);
}
async function download(page: Page, filename: string) {
  const pending = page.waitForEvent('download'); await page.getByRole('button', { name: '导出 EPUB', exact: true }).click();
  const result = await pending; expect(result.suggestedFilename()).toMatch(/\.epub$/);
  await fs.mkdir(evidence, { recursive: true }); const file = path.join(evidence, filename); await result.saveAs(file); return fs.readFile(file);
}

test('formal chapter EPUB uses the existing range and downloads one retained package with core structure and footnotes', async ({ page }) => {
  const content = '# 第一章\n\n这是 **粗体** 和 *斜体* 😀。\n\n| 项目 | 值 |\n|---|---|\n| 单元格 | 23 |\n\n- 列表一\n- 列表二\n\n脚注引用[^n]。\n\n```js\nconsole.log("EPUB");\n```\n\n# 第二章\n\n绝不进入第一章的内容\n\n[^n]: 章节所需定义。';
  await importText(page, '章节EPUB.md', content); const before = (await readLibrary(page)).imported[0];
  await chooseTheme(page, '暗色');
  await clickAction(page,'导出');
  await page.getByLabel('导出范围', { exact: true }).selectOption('chapter');
  await page.getByLabel('选择章节', { exact: true }).selectOption('0');
  await expect(page.locator('.export-document')).toContainText('第一章');
  await page.getByLabel('导出格式', { exact: true }).selectOption('epub');
  const first = await download(page, 'chapter.epub'), key = await page.locator('[data-export-state]').getAttribute('data-export-snapshot');
  const second = await download(page, 'chapter-repeat.epub'); expect(second.equals(first)).toBe(true);
  expect(await page.locator('[data-export-state]').getAttribute('data-export-snapshot')).toBe(key);
  await page.getByLabel('导出格式', { exact: true }).selectOption('docx'); await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await page.getByLabel('导出格式', { exact: true }).selectOption('epub');
  const zip = await JSZip.loadAsync(first), body = await zip.file('EPUB/chapters/chapter-1.xhtml')!.async('string');
  expect(await zip.file('mimetype')!.async('string')).toBe('application/epub+zip');
  expect(body).toContain('<strong>粗体</strong>'); expect(body).toContain('<table>'); expect(body).toContain('<li>列表一</li>');
  expect(body).toContain('epub:type="noteref"'); expect(body).toContain('章节所需定义'); expect(body).not.toContain('绝不进入第一章');
  const opened = await page.evaluate(async ({ url, bytes }) => {
    const { openEpubPackage } = await import(/* @vite-ignore */ url) as typeof import('../lib/epub-package');
    const book = await openEpubPackage(new Blob([new Uint8Array(bytes)]));
    try { return { title: book.metadata.title, spine: book.spine.length, chapter: new TextDecoder().decode(await book.readChapter(book.spine[0].id)) }; }
    finally { book.dispose(); }
  }, { url: moduleUrl('lib/epub-package.ts'), bytes: [...first] });
  expect(opened.title).toContain('第一章'); expect(opened.spine).toBe(1); expect(opened.chapter).toBe(body);
  await page.setViewportSize({ width: 480, height: 360 });
  expect(await page.locator('.export-dialog').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const action = await page.getByRole('button', { name: '导出 EPUB', exact: true }).boundingBox(); expect(action!.y + action!.height).toBeLessThanOrEqual(360);
  await page.screenshot({ path: path.join(evidence, 'epub-narrow-ink.png') });
  const after = (await readLibrary(page)).imported.find(doc => doc.id === before.id)!; expect(after.content).toBe(before.content); expect(after.draft).toBe(before.draft);
  await fs.writeFile(path.join(evidence, 'chapter-artifact.json'), JSON.stringify({ sha256: createHash('sha256').update(first).digest('hex'), bytes: first.length, sameRepeatedDownload: true, snapshot: key, metadata: { title: opened.title, spine: opened.spine } }, null, 2));
});

test('TXT EPUB keeps literal markup and cancellation preserves its caller', async ({ page }) => {
  const content = '**literal** $x$\n![not an image](missing.png)\n<script>keep literal</script>\nhttps://literal.invalid/';
  await importText(page, '字面内容.txt', content); const before = (await readLibrary(page)).imported[0];
  // The actual browser import does not provide fileKind; exercise that legacy
  // path rather than adding metadata in the fixture and hiding the regression.
  expect(before.fileKind).toBeUndefined();
  await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('epub');
  const bytes = await download(page, 'literal.epub'), zip = await JSZip.loadAsync(bytes), body = await zip.file('EPUB/chapters/chapter-1.xhtml')!.async('string');
  expect(body).toContain('**literal** $x$'); expect(body).toContain('![not an image](missing.png)'); expect(body).toContain('&lt;script&gt;keep literal&lt;/script&gt;'); expect(body).not.toContain('<img');
  const opened = await page.evaluate(async ({ url, bytes }) => {
    const { openEpubPackage } = await import(/* @vite-ignore */ url) as typeof import('../lib/epub-package');
    const book = await openEpubPackage(new Blob([new Uint8Array(bytes)]));
    try { return { title: book.metadata.title, spine: book.spine.length, chapter: new TextDecoder().decode(await book.readChapter(book.spine[0].id)) }; }
    finally { book.dispose(); }
  }, { url: moduleUrl('lib/epub-package.ts'), bytes: [...bytes] });
  expect(opened).toEqual({ title: '字面内容', spine: 1, chapter: body });
  const formats = await page.evaluate(async ({ url }) => {
    const { generateEpub, epubExportIssues } = await import(/* @vite-ignore */ url) as typeof import('../lib/document-epub');
    const source = { id: 'format-epub', name: 'old.TXT', content: '**literal**', origin: '本地导入' as const, addedAt: 1 };
    const cases = [source, { ...source, name: 'text.md', fileKind: 'text' as const }, { ...source, name: 'markdown.txt', fileKind: 'markdown' as const }];
    const values = [];
    for (const doc of cases) { const original = JSON.stringify(doc), artifact = await generateEpub(doc); values.push({ bytes: [...new Uint8Array(await artifact.bytes.arrayBuffer())], unchanged: original === JSON.stringify(doc) }); }
    return { values, issues: epubExportIssues({ ...source, content: '![literal](missing.png)' }) };
  }, { url: moduleUrl('lib/document-epub.ts') });
  for (let index = 0; index < formats.values.length; index++) {
    const item = formats.values[index], packaged = await JSZip.loadAsync(new Uint8Array(item.bytes));
    const chapter = await packaged.file('EPUB/chapters/chapter-1.xhtml')!.async('string');
    expect(chapter).toContain(index === 2 ? '<strong>literal</strong>' : '**literal**');
    expect(item.unchanged).toBe(true);
  }
  expect(formats.issues).toEqual([]);
  const cancelled = await page.evaluate(async ({ url, content }) => {
    const { generateEpub } = await import(/* @vite-ignore */ url) as typeof import('../lib/document-epub');
    const doc = { id: 'cancelled-epub', name: 'literal.txt', fileKind: 'text' as const, content, origin: '本地导入' as const, addedAt: 1 }, before = JSON.stringify(doc), controller = new AbortController();
    try { await generateEpub(doc, { signal: controller.signal, onProgress: () => controller.abort() }); return { aborted: false, unchanged: before === JSON.stringify(doc) }; }
    catch (error) { return { aborted: error instanceof DOMException && error.name === 'AbortError', unchanged: before === JSON.stringify(doc) }; }
  }, { url: moduleUrl('lib/document-epub.ts'), content });
  expect(cancelled).toEqual({ aborted: true, unchanged: true });
  const after = (await readLibrary(page)).imported.find(doc => doc.id === before.id)!;
  expect(after.content).toBe(before.content); expect(after.draft).toBe(before.draft); expect(after.fileKind).toBe(before.fileKind);
  await fs.writeFile(path.join(evidence, 'literal-artifact.json'), JSON.stringify({ sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
    metadata: { title: opened.title, spine: opened.spine }, actualImportWithoutFileKind: true, literalContentPreserved: true, explicitMetadataPriority: true, callerAndLibraryUnchanged: true, cancellationPassed: true }, null, 2));
});

test('unsupported Markdown objects return to precise repair without flattening and a fresh EPUB retains the format', async ({ page }) => {
  const content = '# 需修复\n\n$$x^2$$\n\n[包外链接](https://epub.invalid/path)\n\n```mermaid\nflowchart LR\n A --> B\n```\n\n| 对齐 |\n|---:|\n| 内容 |';
  await importText(page, '修复EPUB.md', content); await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('epub');
  await page.getByRole('button', { name: '导出 EPUB', exact: true }).click(); await expect(page.locator('.export-result')).toContainText('不能静默省略');
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  const notice = page.locator('.export-repair-notice'); await expect(notice.getByRole('button', { name: '定位链接 · 第5行', exact: true })).toBeVisible();
  await expect(notice.getByRole('button', { name: '定位图表 · 第7行', exact: true })).toBeVisible();
  await expect(notice.getByRole('button', { name: '定位表格 · 第12行', exact: true })).toBeVisible();
  await notice.getByRole('button', { name: '定位链接 · 第5行', exact: true }).click(); await expect(page.locator('.cm-content')).toBeVisible();
  await page.locator('.cm-content').press('ControlOrMeta+A'); await page.keyboard.insertText('# 已修复\n\n可读正文。');
  await notice.getByRole('button', { name: '返回导出', exact: true }).click(); await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('epub');
  const bytes = await download(page, 'repaired.epub'), zip = await JSZip.loadAsync(bytes), body = await zip.file('EPUB/chapters/chapter-1.xhtml')!.async('string');
  expect(body).toContain('已修复'); expect(body).not.toContain('epub.invalid'); expect(body).not.toContain('x^2');
});

test('a DOCX-only native host refuses EPUB before binary upload or picker and retains the generated package', async ({ page }) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>(), operations: string[] = []; let sources: NativeSourceMock | undefined;
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
    Object.assign(window, { epubOldHostOperations: operations, chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener), removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage: (wire: string) => {
        sources ??= window.createNativeSourceMock({ emit, resolveDocument: () => null }); if (sources.handle(wire) || !wire.startsWith('output:')) return;
        const request = JSON.parse(wire.slice(7)); operations.push(request.operation);
        if (request.operation === 'capabilities') queueMicrotask(() => emit({ type: 'output-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: 'old-docx-only', ok: true,
          result: { protocol: 1, hostSessionId: 'old-docx-only', operations: ['capabilities', 'begin', 'write', 'seal', 'commit', 'status', 'cancel', 'release'], formats: ['docx'], maxChunkBytes: 262144, maxArtifactBytes: 33554432, maxTotalBytes: 67108864, maxItems: 4, maxTasks: 64 } }));
      },
    } } });
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [{ id: 'old-host-book', name: '旧主机.md', content: '# Book\n\nBasic text.', origin: '本地导入', addedAt: 1 }], activeId: 'old-host-book' }));
  });
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved'); await clickAction(page, '导出');
  await page.getByLabel('导出格式', { exact: true }).selectOption('epub'); await page.getByRole('button', { name: '导出 EPUB', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('当前桌面未提供此格式的安全保存'); const key = await page.locator('[data-export-state]').getAttribute('data-export-snapshot'); expect(key).toBeTruthy();
  expect(await page.evaluate(() => (window as Window & { epubOldHostOperations?: string[] }).epubOldHostOperations)).toEqual(['capabilities']);
  await page.getByRole('button', { name: '导出 EPUB', exact: true }).click(); await expect(page.locator('.export-result')).toContainText('当前桌面未提供');
  expect(await page.locator('[data-export-state]').getAttribute('data-export-snapshot')).toBe(key);
});
