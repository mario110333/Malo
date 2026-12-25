import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chooseTheme, clickAction } from './support/actions';
import { readLibrary } from './support/storage';

// Keep downloads beside this run's traces, away from recorded acceptance artifacts.
const moduleUrl = (name: string) => '/@fs/' + path.resolve(name).replaceAll('\\', '/');
async function setup(page: Page, badFormula = false) {
  await page.route('**/__structured_export_setup__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Structured export fixture</title>' }));
  await page.goto('/__structured_export_setup__');
  const before = await page.evaluate(async ({ fixtureUrl, storageUrl, badFormula }) => {
    const { mainLibraryFixture } = await import(/* @vite-ignore */ fixtureUrl) as typeof import('./support/main-library-fixture');
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const fixture = await mainLibraryFixture(), doc = fixture.snapshot.imported[0];
    for (const snapshot of [doc.structured!.saved!, doc.structured!.working!]) {
      const base = { provenance: 'manual' as const, sources: [], review: 'reviewed' as const };
      snapshot.content.blocks.push({ ...base, id: 'literal', kind: 'paragraph', text: '**literal** <script>alert(1)</script>\n第二行😀' });
      const table = snapshot.content.blocks[1];
      if (table.kind === 'table') {
        if (badFormula && table.cells[3].blocks[0].kind === 'formula') table.cells[3].blocks[0].latex = '\\invalidMaloCommand';
        table.cells[2].blocks.push({ ...base, id: 'nested-table', kind: 'table', rows: 1, columns: 1, cells: [{ id: 'nested-cell', row: 0, column: 0, rowSpan: 1, columnSpan: 1, blocks: [{ ...base, id: 'nested-text', kind: 'paragraph', text: '嵌套表内容' }] }] });
      }
      snapshot.content.blocks.push({ ...base, id: 'next-heading', kind: 'heading', level: 1, text: '第二章' }, { ...base, id: 'next-text', kind: 'paragraph', text: '仅第二章内容' });
    }
    const storage = new ReaderStorage(); await storage.load(); await storage.saveWithResources(fixture.snapshot, fixture.resources); storage.close(); return doc;
  }, { fixtureUrl: moduleUrl('tests/support/main-library-fixture.ts'), storageUrl: moduleUrl('lib/reader-storage.ts'), badFormula });
  await page.goto('/'); await expect(page.locator('.ProseMirror')).toHaveCount(1); return before;
}
async function download(page: Page, label: string, filename: string) {
  const pending = page.waitForEvent('download'); await page.getByRole('button', { name: label, exact: true }).click();
  const result = await pending; const file = test.info().outputPath(filename); await result.saveAs(file); return fs.readFile(file, 'utf8');
}

test('original HTML dialog defaults to its supported output and never flattens an original into remembered Word', async ({ page }) => {
  await page.goto('/');
  const url = moduleUrl('tests/support/html-export-harness.tsx');
  await page.evaluate(async url => { const { mountHtmlExportHarness } = await import(/* @vite-ignore */ url) as typeof import('./support/html-export-harness'); return mountHtmlExportHarness('native'); }, url);
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('html');
  await expect(page.locator('.export-format option[value="docx"]')).toHaveJSProperty('disabled', true);
  await expect(page.locator('.export-format option[value="markdown"]')).toHaveJSProperty('disabled', true);
  await expect(page.locator('.export-format option[value="excerpts"]')).toHaveJSProperty('disabled', false);
  const prepared = await page.evaluate(async url => { const { mountHtmlExportHarness } = await import(/* @vite-ignore */ url) as typeof import('./support/html-export-harness'); return mountHtmlExportHarness('browser-remembered'); }, url);
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('html');
  await expect(page.getByRole('button', { name: '更新预览', exact: true })).toHaveCount(0);
  const output = await download(page, '导出 HTML', 'html-source-dialog.html');
  expect(output).toBe(prepared.html); expect(output).not.toContain('FLATTENED_TEXT_MUST_NOT_REPLACE_HTML');
  const { createHash } = await import('node:crypto'); expect(createHash('sha256').update(output).digest('hex')).toBe(prepared.byteVersion);
  await page.evaluate(async url => { const { mountHtmlExportHarness } = await import(/* @vite-ignore */ url) as typeof import('./support/html-export-harness'); return mountHtmlExportHarness('browser-selection'); }, url);
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('excerpts');
  await expect(page.getByRole('button', { name: '导出 HTML', exact: true })).toHaveCount(0);
  const excerpts = await download(page, '导出摘录', 'html-source-selected.md');
  expect(excerpts).toContain('HTML_QUOTE_SELECTED'); expect(excerpts).toContain('SELECTED_NOTE');
  expect(excerpts).not.toContain('HTML_QUOTE_EXCLUDED'); expect(excerpts).not.toContain('UNSELECTED_NOTE');
  expect(excerpts).not.toContain('BODY_NOT_SELECTED'); expect(excerpts).not.toContain('FLATTENED_TEXT_MUST_NOT_REPLACE_HTML');
  await fs.writeFile(test.info().outputPath('html-source-dialog-artifact.json'), JSON.stringify({ bytes: prepared.byteLength, sha256: prepared.byteVersion,
    providerFixture: true, nativeExecuted: false, nativeDefaultHtml: true, rememberedWordBlocked: true, explicitSelectionNotWidened: true, actualBrowserDownload: true }, null, 2));
});

test('original HTML output consumes fixed provider bytes and refuses stale identity, corruption or unchosen losses', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async ({ exportUrl, snapshotUrl }) => {
    const { portableHtml } = await import(/* @vite-ignore */ exportUrl) as typeof import('../lib/document-export');
    const { ExportSnapshotBuilder, exportResourceContext } = await import(/* @vite-ignore */ snapshotUrl) as typeof import('../lib/export-snapshot');
    const doc = { id: 'html-source-output', name: 'original.html', content: 'FLATTENED_TEXT_MUST_NOT_REPLACE_HTML', origin: '本地导入' as const, addedAt: 1,
      formatSource: { kind: 'html', source: { sourceId: 'original-source', resourceId: 'original-resource', byteVersion: '1'.repeat(64), byteLength: 128 }, resources: [], position: { offset: 0 } } };
    // This is an output-boundary fixture, not F's format-source validation
    // fixture. Keep it independent of newer parser schema fields in main.
    const capturedDoc = doc as unknown as Parameters<typeof portableHtml>[0];
    const before = JSON.stringify(doc), { position: _position, ...identity } = doc.formatSource;
    const expectedIdentity = JSON.stringify(identity), html = '\uFEFF<!doctype html><html><body><p id="original-anchor"><strong>F provided 原始结构</strong></p></body></html>';
    const bytes = new Blob([html], { type: 'text/html;charset=utf-8' });
    const digest = await crypto.subtle.digest('SHA-256', await bytes.arrayBuffer());
    const byteVersion = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const payload = { documentId: doc.id, expectedIdentity, bytes, byteLength: bytes.size, byteVersion, missingResources: [] as string[] };
    const options = { paper: 'A4' as const, margin: 18, landscape: false, pageNumbers: false, headerFooter: false, ignoreMissing: false };
    const partialRequests: boolean[] = [];
    const content = await portableHtml(capturedDoc, options, key => key, undefined, { prepareHtmlSource: async (_doc, prepared) => { partialRequests.push(prepared.allowMissingResources); return payload; } });
    const builder = new ExportSnapshotBuilder({ doc: capturedDoc, annotations: [], marks: [], language: 'test', parameters: { ...options, kind: 'html' },
      context: { taskId: 'html-source-task', documentId: doc.id, side: 'single', scope: { kind: 'document' }, sourceContent: doc.content, resourceContext: exportResourceContext(capturedDoc) } });
    const sealed = await builder.seal(content); builder.dispose();
    const errors: Record<string, string> = {};
    for (const [name, changed] of Object.entries({ document: { ...payload, documentId: 'other' }, identity: { ...payload, expectedIdentity: 'other' },
      length: { ...payload, byteLength: payload.byteLength + 1 }, hash: { ...payload, byteVersion: '0'.repeat(64) }, missing: { ...payload, missingResources: ['image.png'] } })) {
      try { await portableHtml(capturedDoc, options, key => key, undefined, { prepareHtmlSource: async () => changed }); errors[name] = 'accepted'; }
      catch (error) { errors[name] = error instanceof Error ? error.name + ':' + error.message : String(error); }
    }
    try { await portableHtml(capturedDoc, options, key => key); errors.unwired = 'accepted'; }
    catch (error) { errors.unwired = error instanceof Error ? error.message : String(error); }
    try { await portableHtml(capturedDoc, options, key => key, undefined, { scope: { kind: 'chapter', ordinal: 0, title: '部分章节', level: 1 },
      prepareHtmlSource: async () => payload }); errors.chapter = 'accepted'; }
    catch (error) { errors.chapter = error instanceof Error ? error.message : String(error); }
    const missing: string[] = [];
    const acceptedPartial = await portableHtml(capturedDoc, { ...options, ignoreMissing: true }, key => key, undefined, {
      prepareHtmlSource: async () => ({ ...payload, missingResources: ['image.png'] }), onMissingResource: (_kind, source) => missing.push(source),
    });
    const controller = new AbortController();
    try { await portableHtml(capturedDoc, options, key => key, undefined, { signal: controller.signal, prepareHtmlSource: async () => { controller.abort(); return payload; } }); errors.cancel = 'accepted'; }
    catch (error) { errors.cancel = error instanceof Error ? error.name : String(error); }
    const context = exportResourceContext(capturedDoc);
    const moved = { ...doc, formatSource: { ...doc.formatSource, position: { offset: 20 } } } as unknown as typeof capturedDoc;
    const changed = { ...doc, formatSource: { ...doc.formatSource, source: { ...doc.formatSource.source, byteVersion: '2'.repeat(64) } } } as unknown as typeof capturedDoc;
    return { html, content, payloadHash: byteVersion, sealedHash: sealed.byteVersion, bytes: bytes.size, sealedBytes: sealed.byteLength, errors, partialRequests, missing,
      acceptedPartialMatches: acceptedPartial === html, unchanged: JSON.stringify(doc) === before,
      positionStable: exportResourceContext(moved) === context, sourceInvalidates: exportResourceContext(changed) !== context };
  }, { exportUrl: moduleUrl('lib/document-export.ts'), snapshotUrl: moduleUrl('lib/export-snapshot.ts') });
  expect(result.content).toBe(result.html); expect(result.sealedHash).toBe(result.payloadHash); expect(result.sealedBytes).toBe(result.bytes);
  expect(result.content).not.toContain('FLATTENED_TEXT_MUST_NOT_REPLACE_HTML');
  expect(result.errors.document).toContain('export-source-stale'); expect(result.errors.identity).toContain('export-source-stale');
  expect(result.errors.length).toContain('长度或校验值不一致'); expect(result.errors.hash).toContain('长度或校验值不一致');
  expect(result.errors.missing).toContain('MissingExportResources'); expect(result.errors.unwired).toContain('尚未接入');
  expect(result.errors.chapter).toContain('仅支持整篇');
  expect(result.errors.cancel).toBe('AbortError'); expect(result.partialRequests).toEqual([true]); expect(result.missing).toEqual(['image.png']);
  expect(result.acceptedPartialMatches).toBe(true); expect(result.unchanged).toBe(true); expect(result.positionStable).toBe(true); expect(result.sourceInvalidates).toBe(true);
  await fs.writeFile(test.info().outputPath('provider-html.html'), result.content);
  await fs.writeFile(test.info().outputPath('provider-html-artifact.json'), JSON.stringify({ ...result, html: undefined, content: undefined }, null, 2));
});

test('structured Markdown requires an explicit table choice and retains literal text, resources and chapter boundaries', async ({ page }) => {
  const before = await setup(page);
  await page.locator('.ProseMirror [data-structured-block="title"]').click();
  await clickAction(page, '导出');
  await page.getByLabel('导出范围', { exact: true }).selectOption('chapter');
  await page.getByLabel('选择章节').selectOption('0');
  await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  const exportButton = page.getByRole('button', { name: '导出 Markdown', exact: true });
  await expect(exportButton).toBeDisabled();
  await page.getByRole('checkbox', { name: '本次使用内嵌HTML保留表格跨度与嵌套；部分Markdown阅读器不支持。', exact: true }).check();
  const content = await download(page, '导出 Markdown', 'chapter.md');
  expect(content).toContain('rowspan="2"'); expect(content).toContain('colspan="2"'); expect(content.match(/<table/g)).toHaveLength(2);
  expect(content).toContain('未保存人工稿 😀'); expect(content).toContain('\\*\\*literal\\*\\*'); expect(content).not.toContain('仅第二章内容');
  expect(content).toContain('data:image/png;base64,'); expect(content).toContain('\\frac{a}{b}+x^2');
  await expect(page.locator('[data-export-state]')).toHaveAttribute('data-export-state', 'prepared');
  await page.getByRole('checkbox', { name: '本次使用内嵌HTML保留表格跨度与嵌套；部分Markdown阅读器不支持。', exact: true }).uncheck();
  await expect(exportButton).toBeDisabled(); await expect(page.locator('[data-export-state]')).toHaveAttribute('data-export-state', 'new');
  expect((await readLibrary(page)).imported.find(doc => doc.id === before.id)!.structured).toEqual(before.structured);
});

test('structured HTML preserves native tables and formulas and reads offline; its content renders to browser PDF', async ({ page, browser }) => {
  const before = await setup(page); await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('html');
  const html = await download(page, '导出 HTML', 'structured.html');
  expect(html).toContain("default-src 'none'"); expect(html).toContain('data:font/woff2;base64,'); expect(html).not.toContain('<script>alert');
  const offline = await browser.newContext({ offline: true });
  try {
    const output = await offline.newPage(); await output.goto(pathToFileURL(test.info().outputPath('structured.html')).href); await output.evaluate(() => document.fonts.ready);
    await expect(output.locator('table')).toHaveCount(2); await expect(output.locator('td[rowspan="2"]')).toHaveCount(1);
    await expect(output.locator('.katex')).toBeVisible(); await expect(output.locator('img')).toBeVisible();
    await expect(output.locator('[data-malo-block="literal"]')).toHaveText('**literal** <script>alert(1)</script>第二行😀', { useInnerText: false });
    expect(await output.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await output.pdf({ path: test.info().outputPath('browser-structured.pdf'), printBackground: true, preferCSSPageSize: true });
  } finally { await offline.close(); }
  expect((await readLibrary(page)).imported.find(doc => doc.id === before.id)!.structured).toEqual(before.structured);
});

test('format failure locates its exact structured block, repair preserves format and generates fresh content', async ({ page }) => {
  await setup(page, true); await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('html');
  await page.getByRole('button', { name: '导出 HTML', exact: true }).click(); await expect(page.locator('.export-result')).toContainText('invalidMaloCommand');
  await page.getByRole('button', { name: '返回修复', exact: true }).click(); await expect(page.locator('.export-repair-notice')).toContainText('已定位到结构稿对象');
  await page.getByRole('button', { name: '视图', exact: true }).click(); await page.getByRole('menuitem', { name: '编辑校订稿', exact: true }).click();
  await page.locator('.ProseMirror [data-structured-block="formula"]').click(); await page.getByRole('button', { name: '修改当前块', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '修改公式源内容', exact: true }); await dialog.locator('textarea').fill('\\frac{1}{3}'); await dialog.getByRole('button', { name: '采纳修改', exact: true }).click();
  await page.locator('.export-repair-notice').getByRole('button', { name: '返回导出', exact: true }).click(); await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('html');
  const html = await download(page, '导出 HTML', 'repaired.html'); expect(html).toContain('\\frac{1}{3}'); expect(html).not.toContain('invalidMaloCommand');
});

test('structured resource hash failure, missing image and cancelled preparation never mutate the captured draft', async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async ({ storageUrl, generatorUrl }) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const { structuredExportBody } = await import(/* @vite-ignore */ generatorUrl) as typeof import('../lib/structured-export');
    const storage = new ReaderStorage(), state = await storage.load(), doc = state!.imported[0], before = JSON.stringify(doc);
    const resources = await storage.resourcesFor({ imported: [doc] }); let hashBlock = '', missingBlock = '', cancelled = false;
    try { await structuredExportBody(doc, 'markdown', resources.map(resource => resource.role === 'owned' ? { ...resource, bytes: new Blob(['wrong']) } : resource), {}, true); }
    catch (error) { hashBlock = (error as { issue: { structured: { blockId: string } } }).issue.structured.blockId; }
    try { await structuredExportBody(doc, 'markdown', [], {}, true); }
    catch (error) { missingBlock = (error as { issue: { structured: { blockId: string } } }).issue.structured.blockId; }
    const controller = new AbortController();
    try { await structuredExportBody(doc, 'markdown', resources, { signal: controller.signal, onResource: async () => { controller.abort(); } }, true); }
    catch (error) { cancelled = error instanceof DOMException && error.name === 'AbortError'; }
    storage.close(); return { hashBlock, missingBlock, cancelled, unchanged: before === JSON.stringify(doc) };
  }, { storageUrl: moduleUrl('lib/reader-storage.ts'), generatorUrl: moduleUrl('lib/structured-export.ts') });
  expect(result).toEqual({ hashBlock: 'illustration', missingBlock: 'illustration', cancelled: true, unchanged: true });
});

test('format and compatibility controls retain existing four-theme controls and narrow fixed actions', async ({ page }) => {
  await setup(page);
  for (const theme of ['素白', '曜黑', '纸杏', '墨青']) {
    await chooseTheme(page, theme); await clickAction(page, '导出');
    await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
    await page.setViewportSize({ width: 480, height: 360 });
    const checkbox = page.getByRole('checkbox', { name: '本次使用内嵌HTML保留表格跨度与嵌套；部分Markdown阅读器不支持。', exact: true });
    await checkbox.check(); await checkbox.focus(); await expect(checkbox).toBeFocused();
    const dialog = page.locator('.export-dialog'); expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const button = page.getByRole('button', { name: '导出 Markdown', exact: true }); await expect(button).toBeEnabled();
    const bounds = await button.boundingBox(); expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(360);
    await page.screenshot({ path: test.info().outputPath(`narrow-${theme}.png`) });
    await page.getByRole('button', { name: '取消', exact: true }).click(); await page.setViewportSize({ width: 1440, height: 1000 });
  }
});

test('one format control includes purpose guidance and keeps narrow selection and actions reachable', async ({ page }) => {
  await setup(page); await clickAction(page, '导出'); await page.setViewportSize({ width: 480, height: 360 });
  await expect(page.locator('.export-format select')).toHaveCount(1);
  const format = page.getByLabel('导出格式', { exact: true }); await format.selectOption('markdown');
  await expect(format.locator('option:checked')).toHaveText('Markdown · 文本整理');
  const checkbox = page.getByRole('checkbox', { name: '本次使用内嵌HTML保留表格跨度与嵌套；部分Markdown阅读器不支持。', exact: true });
  await checkbox.check(); const action = page.getByRole('button', { name: '导出 Markdown', exact: true }); await expect(action).toBeEnabled();
  const bounds = await action.boundingBox(); expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(360);
  expect(await page.locator('.export-dialog').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('single-format-narrow.png') });
});
