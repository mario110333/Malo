import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

const evidence = path.resolve('output/2026-11-13-structured-docx');
const moduleUrl = (name: string) => '/@fs/' + path.resolve(name).replaceAll('\\', '/');
async function setup(page: Page, options: { formula?: string; chapters?: boolean; saved?: boolean } = {}) {
  await page.route('**/__structured_docx_setup__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated structured DOCX setup</title>' }));
  await page.goto('/__structured_docx_setup__');
  const original = await page.evaluate(async ({ fixtureUrl, storageUrl, options }) => {
    const { mainLibraryFixture } = await import(/* @vite-ignore */ fixtureUrl) as typeof import('./support/main-library-fixture');
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const fixture = await mainLibraryFixture(), doc = fixture.snapshot.imported[0];
    for (const snapshot of [doc.structured!.saved!, doc.structured!.working!]) {
      const base = { provenance: 'manual' as const, sources: [], review: 'reviewed' as const };
      snapshot.content.blocks.push({ ...base, id: 'literal', kind: 'paragraph', text: '文本**不解析为Markdown**\n第二行😀' });
      snapshot.content.blocks.push({ ...base, id: 'list-1', kind: 'list-item', text: '编号一', ordered: true, depth: 0 }, { ...base, id: 'list-2', kind: 'list-item', text: '编号二', ordered: true, depth: 0 });
      const table = snapshot.content.blocks[1];
      if (table.kind === 'table') {
        const formula = table.cells[3].blocks[0]; if (formula.kind === 'formula' && options.formula) formula.latex = options.formula;
        table.cells[2].blocks.push({ ...base, id: 'nested-table', kind: 'table', rows: 1, columns: 1, cells: [{ id: 'nested-cell', row: 0, column: 0, rowSpan: 1, columnSpan: 1, blocks: [{ ...base, id: 'nested-text', kind: 'paragraph', text: '嵌套表内容' }] }] });
      }
      if (options.chapters) snapshot.content.blocks.push({ ...base, id: 'second-heading', kind: 'heading', level: 1, text: '第二章' }, { ...base, id: 'second-text', kind: 'paragraph', text: '第二章专属内容' });
    }
    if (options.saved) doc.structured!.working = null;
    const storage = new ReaderStorage(); await storage.load(); await storage.saveWithResources(fixture.snapshot, fixture.resources); storage.close();
    return doc;
  }, { fixtureUrl: moduleUrl('tests/support/main-library-fixture.ts'), storageUrl: moduleUrl('lib/reader-storage.ts'), options });
  await page.goto('/');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  return original;
}
async function openWord(page: Page) {
  await clickAction(page, '导出');
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('docx');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
}
async function downloadWord(page: Page, file: string) {
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 Word', exact: true }).click();
  const download = await downloading; await fs.mkdir(evidence, { recursive: true });
  const output = path.join(evidence, file); await download.saveAs(output);
  return fs.readFile(output);
}
test('formal structured DOCX preserves spans, nested objects, literal text, source identity and preview bytes without saving the draft', async ({ page }) => {
  const before = await setup(page);
  const archive = await page.evaluate(async ({ storageUrl, backupUrl }) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const { createCompleteLibraryBackup } = await import(/* @vite-ignore */ backupUrl) as typeof import('../lib/library-backup');
    const storage = new ReaderStorage(), state = await storage.load();
    const result = await createCompleteLibraryBackup(state!, await storage.resourcesFor(state!)); storage.close(); return result;
  }, { storageUrl: moduleUrl('lib/reader-storage.ts'), backupUrl: moduleUrl('lib/library-backup.ts') });
  await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, 'direct-entry-library.json'), archive);
  await openWord(page);
  await expect(page.locator('.export-result')).toContainText('实际DOCX已读取', { timeout: 45000 });
  await expect(page.locator('[data-structured-review-note]')).toContainText('未核对对象');
  const preview = page.locator('[data-docx-hash]'), hash = await preview.getAttribute('data-docx-hash');
  const frame = page.frameLocator('iframe[title="实际DOCX内容"]');
  await expect(frame.locator('math')).toHaveCount(1);
  await expect(frame.locator('body')).toContainText('未保存人工稿 😀');
  await expect(frame.locator('body')).toContainText('嵌套表内容');
  const parameters = await page.locator('.export-parameters').boundingBox(), actual = await page.locator('.export-word-preview-column').boundingBox();
  expect(actual!.x).toBeGreaterThan(parameters!.x + parameters!.width); expect(actual!.width).toBeGreaterThan(500);
  const bytes = await downloadWord(page, 'structured-working.docx');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash);
  const zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain('<w:gridSpan w:val="2"'); expect(xml).toContain('<w:vMerge w:val="restart"'); expect(xml).toContain('<w:vMerge w:val="continue"');
  expect(xml.match(/<w:tbl>/g)).toHaveLength(2); expect(xml.match(/<m:oMath>/g)).toHaveLength(1);
  expect(xml).toContain('<m:f>'); expect(xml).toContain('文本**不解析为Markdown**'); expect(xml).toContain('<w:br/>');
  const manifest = await page.evaluate(async custom => {
    const parsed = new DOMParser().parseFromString(custom, 'application/xml'); return JSON.parse(parsed.getElementsByTagName('vt:lpwstr')[0].textContent!);
  }, await zip.file('docProps/custom.xml')!.async('string'));
  expect(manifest.materialId).toBe('material-1'); expect(manifest.draftId).toBe('draft-1'); expect(manifest.state).toBe('working');
  expect(manifest.blocks.find((block: { blockId: string }) => block.blockId === 'formula').latex).toBe('\\frac{a}{b}+x^2');
  expect(manifest.sources[0].byteVersion).toBe(before.structured!.working!.sources[0].byteVersion);
  expect(manifest.resources[0].id).toBe('owned-image');
  const current = (await readLibrary(page)).imported.find(doc => doc.id === 'material-1')!;
  expect(current.structured).toEqual(before.structured); expect(current.recognition).toEqual(before.recognition);
  await page.screenshot({ path: path.join(evidence, 'formal-wide.png') });
  await page.getByLabel('方向', { exact: true }).selectOption('landscape');
  await expect(preview).toHaveAttribute('data-stale', 'true'); await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 480, height: 360 }); await page.getByRole('button', { name: '参数', exact: true }).click();
  expect(await page.locator('.export-dialog').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.screenshot({ path: path.join(evidence, 'formal-narrow.png') });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'material-1')!.structured).toEqual(before.structured);
  await fs.writeFile(path.join(evidence, 'artifact.json'), JSON.stringify({ hash, byteLength: bytes.length, samePreviewAndDownload: true, manifest }, null, 2));
});

test('unsupported structured formula returns to its exact block and fresh export keeps parameters and draft undo', async ({ page }) => {
  await setup(page, { formula: '\\overbrace{x+y}^{n}' }); await openWord(page);
  await expect(page.locator('.export-result')).toContainText('formula');
  await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await page.getByLabel('方向', { exact: true }).selectOption('landscape');
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await expect(page.locator('.export-repair-notice')).toContainText('已定位到结构稿对象');
  await page.getByRole('button', { name: '视图', exact: true }).click(); await page.getByRole('menuitem', { name: '编辑校订稿', exact: true }).click();
  await page.locator('.ProseMirror [data-structured-block="formula"]').click();
  await page.getByRole('button', { name: '修改当前块', exact: true }).click();
  const formula = page.getByRole('dialog', { name: '修改公式源内容', exact: true });
  await expect(formula).toBeVisible();
  await formula.locator('textarea').fill('\\frac{1}{3}'); await formula.getByRole('button', { name: '采纳修改', exact: true }).click();
  await page.locator('.export-repair-notice').getByRole('button', { name: '返回导出', exact: true }).click();
  await expect(page.getByLabel('方向', { exact: true })).toHaveValue('landscape');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('实际DOCX已读取');
  const bytes = await downloadWord(page, 'structured-repaired.docx');
  expect(await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')).toContain('<m:f>');
  await page.evaluate(async module => {
    const { runStructuredLibraryCommand } = await import(/* @vite-ignore */ module) as typeof import('../lib/structured-library-session');
    runStructuredLibraryCommand('material-1', 'undo');
  }, moduleUrl('lib/structured-library-session.ts'));
  await expect(page.locator('[data-docx-hash]')).toHaveAttribute('data-stale', 'true');
  await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '重新准备当前稿与资源', exact: true }).click();
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('formula');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  const doc = (await readLibrary(page)).imported.find(doc => doc.id === 'material-1')!;
  const table = doc.structured!.working!.content.blocks[1]; if (table.kind !== 'table') throw new Error('missing table');
  expect(table.cells[3].blocks[0]).toMatchObject({ kind: 'formula', latex: '\\overbrace{x+y}^{n}' });
});

test('structured chapter export uses stable heading identity, excludes the next chapter and refuses removed scopes', async ({ page }) => {
  await setup(page, { chapters: true, saved: true });
  await page.locator('.ProseMirror [data-structured-block="title"]').click();
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出当前章节（含下属小节）', exact: true }).click();
  await expect(page.locator('.export-document-context')).toContainText('当前章节');
  await expect(page.locator('.export-document')).not.toContainText('包含未保存修改');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('实际DOCX已读取');
  const bytes = await downloadWord(page, 'structured-chapter.docx'), zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml')!.async('string');
  expect(xml).toContain('讲义 Lecture'); expect(xml).toContain('嵌套表内容'); expect(xml).not.toContain('第二章专属内容');
  // Simulate a concurrent protected library edit while the fixed dialog is open.
  await page.evaluate(async storageUrl => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const storage = new ReaderStorage(), current = await storage.load(), target = current!.imported.find(doc => doc.id === 'material-1')!;
    target.structured!.saved!.content.blocks = target.structured!.saved!.content.blocks.filter(block => block.id !== 'title'); target.structured!.revision++;
    await storage.save(current!); storage.close();
  }, moduleUrl('lib/reader-storage.ts'));
  await page.reload(); await expect(page.locator('.ProseMirror')).toHaveCount(1);
  // A stale intent must not turn into a full-document export or use another heading at ordinal 0.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('malo-chapter-delivery', { detail: { documentId: 'material-1', scope: 'single:structured:material-1', ordinal: 0, title: '讲义 Lecture 😀', level: 1, headingId: 'title', action: 'export-current' } })));
  await expect(page.locator('.editor-error')).toContainText('章节范围已变化'); await expect(page.locator('.export-dialog')).toHaveCount(0);
});

test('owned image hash failure and cancelled generation preserve the captured structured draft', async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async ({ storageUrl, generatorUrl }) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const { generateDocx } = await import(/* @vite-ignore */ generatorUrl) as typeof import('../lib/document-docx');
    const storage = new ReaderStorage(), state = await storage.load(), doc = state!.imported[0], before = JSON.stringify(doc);
    const resources = await storage.resourcesFor({ imported: [doc] }), owned = resources.find(resource => resource.role === 'owned')!;
    const options = { paper: 'A4' as const, margin: 18, ignoreMissing: true, fontSize: 11 };
    let hashIssue: unknown, cancelled = false, late = false;
    try { await generateDocx(doc, options, undefined, { structuredResources: resources.map(resource => resource.id === owned.id ? { ...resource, bytes: new Blob(['wrong']) } : resource) }); }
    catch (error) { hashIssue = (error as { issues?: unknown }).issues; }
    const controller = new AbortController();
    try { await generateDocx(doc, options, undefined, { signal: controller.signal, structuredResources: resources, onResource: async () => { controller.abort(); late = true; } }); }
    catch (error) { cancelled = error instanceof DOMException && error.name === 'AbortError'; }
    storage.close(); return { hashIssue, cancelled, late, unchanged: before === JSON.stringify(doc) };
  }, { storageUrl: moduleUrl('lib/reader-storage.ts'), generatorUrl: moduleUrl('lib/document-docx.ts') });
  expect(result.hashIssue).toMatchObject([{ structured: { materialId: 'material-1', blockId: 'illustration' } }]);
  expect(result.cancelled).toBe(true); expect(result.late).toBe(true); expect(result.unchanged).toBe(true);
  await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, 'failure-protection.json'), JSON.stringify(result, null, 2));
});
