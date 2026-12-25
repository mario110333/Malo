import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { EditorState, TextSelection } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import { splitBlock } from 'prosemirror-commands';
import { structuredSample } from './support/structured-draft-fixture';
import { structuredToVisual, visualToStructured, captureStructuredEdit, structuredEditTransaction, checkedStructuredState } from '../lib/structured-visual';
import { chaptersFromBlocks, chapterScope, setChapterFolds, reconcileChapterFolds, chapterFolds } from '../lib/chapter-fold-state';
import { structuredChapterSnapshot, restoreProofreadingPosition } from '../lib/structured-proofreading';
import type { StructuredBlock } from '../lib/document-intelligence';
import { createOriginalSourceFixtures } from './support/original-source-fixtures.mjs';
import type { mountStructuredProofreading, mountOriginalRace } from './support/structured-proofreading-harness';

declare global { interface Window {
  structuredHarness: Awaited<ReturnType<typeof mountStructuredProofreading>>;
  originalRace: ReturnType<typeof mountOriginalRace>;
  structuredResourceStats: { urls: number; created: number; revoked: number; bitmaps: number; closed: number; workers: number; terminated: number };
  lateOriginalResolved: boolean;
} }
const output = resolve('output/2026-10-10-structured-proofreading');
const moduleUrl = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const harnessModule = moduleUrl('tests/support/structured-proofreading-harness.tsx');
const pageErrors = new WeakMap<import('@playwright/test').Page, { count: number; samples: string[] }>();
test.beforeAll(async () => { await mkdir(output, { recursive: true }); });

function allReviewed(blocks: StructuredBlock[]) { for (const block of blocks) { block.review = 'reviewed'; if (block.kind === 'table') block.cells.forEach(cell => allReviewed(cell.blocks)); } }
function oracle() {
  const snapshot = structuredSample('a'.repeat(64), 123);
  const table = snapshot.content.blocks[1]; if (table.kind !== 'table') throw new Error('table');
  table.columns = 4; table.cells.push({ id: 'empty-cell', row: 0, column: 3, rowSpan: 2, columnSpan: 1, blocks: [] });
  allReviewed(snapshot.content.blocks); return snapshot;
}
test('editable structure preserves merged and empty cells; edits and source changes invalidate the right reviews and undo once', async () => {
  const snapshot = oracle();
  const { sources, provenance, review } = snapshot.content.blocks[0];
  [0, 1, 1, 0].forEach((depth, index) => snapshot.content.blocks.push({
    id:`ordered-${index}`, kind:'list-item', text:`项目${index}`, sources:structuredClone(sources), provenance, review, ordered:true, depth,
  }));
  const doc = structuredToVisual(snapshot.content);
  expect([3,4,5,6].map(index => doc.child(index).attrs.number)).toEqual([1,1,2,2]);
  expect(visualToStructured(doc)).toEqual(snapshot.content);
  let state = EditorState.create({ doc, plugins: [history()] });
  const target = captureStructuredEdit(state, 'formula')!;
  const tr = structuredEditTransaction(state, target, { kind: 'formula', value: '\\frac{9}{b}+x^2' })!;
  state = checkedStructuredState(state, tr).state;
  const changed = visualToStructured(state.doc), table = changed.blocks[1];
  if (table.kind !== 'table') throw new Error('table');
  expect(table.review).toBe('needs-review'); expect(table.cells[3].blocks[0].review).toBe('needs-review');
  expect(table.cells[2].blocks[0].review).toBe('reviewed'); expect(table.cells[4].blocks).toEqual([]);
  expect(table.cells.map(cell => [cell.id, cell.rowSpan, cell.columnSpan])).toEqual((snapshot.content.blocks[1] as typeof table).cells.map(cell => [cell.id, cell.rowSpan, cell.columnSpan]));
  expect(undo(state, transaction => { state = checkedStructuredState(state, transaction).state; })).toBe(true);
  expect(visualToStructured(state.doc)).toEqual(snapshot.content);
  const formula = captureStructuredEdit(state, 'formula')!, node = state.doc.nodeAt(formula.pos)!;
  const altered = structuredClone(node.attrs.meta); altered.sources[0].byteVersion = 'b'.repeat(64);
  state = checkedStructuredState(state, state.tr.setNodeMarkup(formula.pos, undefined, { ...node.attrs, meta: altered })).state;
  const version = visualToStructured(state.doc).blocks[1]; if (version.kind !== 'table') throw new Error('table');
  expect(version.review).toBe('needs-review'); expect(version.cells[3].blocks[0].review).toBe('needs-review');
  undo(state, transaction => { state = checkedStructuredState(state, transaction).state; });
  expect(visualToStructured(state.doc)).toEqual(snapshot.content);
});

test('unsupported identity duplication is rejected before state installation and stale approvals cannot cross revisions', async () => {
  const snapshot = oracle(); let state = EditorState.create({ doc: structuredToVisual(snapshot.content), plugins: [history()] });
  const target = captureStructuredEdit(state, 'cell-a-text')!;
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, target.pos + 2)));
  const before = state;
  expect(() => splitBlock(state, tr => { state = checkedStructuredState(state, tr).state; })).toThrow('duplicate-structured-block');
  expect(state).toBe(before); expect(visualToStructured(state.doc)).toEqual(snapshot.content);
  expect(structuredEditTransaction(state, target, { kind: 'text', value: '不得采纳' })).toBeNull();
});

test('structured heading IDs survive rename and reorder while recreated headings and other scopes stay expanded', async () => {
  const blocks = [
    { level: 1, title: '同名', text: '同名', identity: 'heading-a' }, { text: '甲' },
    { level: 1, title: '同名', text: '同名', identity: 'heading-b' }, { text: '乙' },
  ];
  const chapters = chaptersFromBlocks(blocks), scope = chapterScope('contract-material', 'proofread:structured');
  setChapterFolds(scope, new Set([chapters[0].key]));
  const reordered = chaptersFromBlocks([blocks[2], blocks[3], { ...blocks[0], title: '改名' }, blocks[1]]);
  expect(reconcileChapterFolds(scope, reordered, true)).toEqual(new Set([reordered[1].key]));
  expect(chapterFolds(chapterScope('contract-material', 'compare:structured'))).toEqual(new Set());
  const recreated = chaptersFromBlocks([{ ...blocks[0], identity: 'fresh-heading' }, blocks[1]]);
  expect(reconcileChapterFolds(scope, recreated, true)).toEqual(new Set());
  const snapshot = oracle();
  expect(structuredChapterSnapshot(snapshot, 'missing-heading')).toBeNull();
  expect(structuredChapterSnapshot(snapshot, snapshot.content.blocks[0].id)).toEqual(snapshot);
  expect(restoreProofreadingPosition({ materialId: 'different', sourceId:'source-1', byteVersion:'a'.repeat(64), byteLength:123, pageIndex:0, blockId:'formula' }, snapshot.content, [])).toBeNull();
});

test.beforeEach(async ({ page }) => {
  const errors = { count: 0, samples: [] as string[] }; pageErrors.set(page, errors);
  page.on('pageerror', error => { errors.count++; if (errors.samples.length < 5) errors.samples.push(error.message); });
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.addInitScript(() => {
    const stats = window.structuredResourceStats = { urls: 0, created: 0, revoked: 0, bitmaps: 0, closed: 0, workers: 0, terminated: 0 };
    const created = new Set<string>(), make = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = make(blob); created.add(url); stats.created++; stats.urls++; return url; };
    URL.revokeObjectURL = url => { if (created.delete(url)) { stats.revoked++; stats.urls--; } revoke(url); };
    const bitmap = window.createImageBitmap.bind(window);
    window.createImageBitmap = (async (...args: Parameters<typeof createImageBitmap>) => {
      const value = await bitmap(...args), close = value.close.bind(value); stats.bitmaps++; let done = false;
      value.close = () => { if (!done) { done = true; stats.closed++; } close(); }; return value;
    }) as typeof createImageBitmap;
    const worker = window.Worker;
    window.Worker = class extends worker { constructor(url: string | URL, options?: WorkerOptions) { super(url, options); stats.workers++; } terminate() { stats.terminated++; super.terminate(); } };
  });
  await page.goto('/');
});
test.afterEach(async ({ page }, info) => {
  const errors = pageErrors.get(page);
  await info.attach('page-errors', { body: JSON.stringify(errors), contentType:'application/json' });
  expect(errors?.count, errors?.samples.join('\n')).toBe(0);
});
async function mount(page: import('@playwright/test').Page, name: string) {
  await page.evaluate(async ({ harnessModule, name }) => { const module = await import(/* @vite-ignore */ harnessModule); window.structuredHarness = await module.mountStructuredProofreading(name); }, { harnessModule, name });
  await expect(page.getByRole('textbox', { name: '结构化校订稿' })).toBeVisible();
  await expect(page.locator('.original-page-image img')).toBeVisible();
}
async function mode(page: import('@playwright/test').Page, name: string) {
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
}

test('real structure UI approves and undoes edits, survives read/edit/proofread switching and retains a failed save', async ({ page }) => {
  await mount(page, 'malo-structured-sample-proof-ui');
  await page.locator('[data-structured-block="cell-a-text"]').click();
  await page.getByRole('button', { name: '标为已核', exact: true }).click();
  expect((await page.evaluate(() => window.structuredHarness.content())).blocks[1].review).toBe('unreviewed');
  await page.getByRole('button', { name: '修改当前块', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('校订合并格 😀');
  await page.getByRole('button', { name: '采纳修改' }).click();
  await expect(page.locator('[data-structured-block="cell-a-text"]')).toHaveText('校订合并格 😀');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('[data-structured-block="cell-a-text"]')).toHaveText('纵向合并');
  const afterUndo = await page.evaluate(() => window.structuredHarness.content());
  const table = afterUndo.blocks[1]; if (table.kind !== 'table') throw new Error('table');
  expect(table.cells[0].blocks[0].review).toBe('reviewed');
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await mode(page, '阅读校订稿'); await expect(page.getByRole('textbox', { name: '结构化校订稿' })).toHaveAttribute('contenteditable', 'false');
  await mode(page, '编辑校订稿'); await mode(page, '原件与稿校对');
  for (let index = 0; index < 2; index++) {
    await mode(page, '阅读校订稿'); await mode(page, '编辑校订稿'); await mode(page, '原件与稿校对');
    expect(await page.locator('.ProseMirror').count()).toBe(1);
  }
  await expect(page.locator('[data-structured-block="cell-a-text"]')).toHaveText('校订合并格 😀');
  expect(await page.locator('.ProseMirror').count()).toBe(1);
  await page.evaluate(() => window.structuredHarness.failNextSave());
  await page.getByRole('button', { name: '保存校订稿', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存失败', exact: true })).toBeVisible();
  const failed = await page.evaluate(() => window.structuredHarness.read());
  expect(failed?.saved?.content).not.toEqual(await page.evaluate(() => window.structuredHarness.content()));
  await expect(page.locator('[data-structured-block="cell-a-text"]')).toHaveText('校订合并格 😀');
  await page.getByRole('button', { name: '保存失败', exact: true }).click();
  await expect(page.getByRole('button', { name: '校订稿已保存', exact: true })).toBeVisible();
  const saved = await page.evaluate(() => window.structuredHarness.read());
  expect(saved?.saved?.content).toEqual(await page.evaluate(() => window.structuredHarness.content()));
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.screenshot({ path: resolve(output, 'proofread-wide-white.png') });
  await page.evaluate(() => window.structuredHarness.unmount());
  expect(await page.evaluate(() => window.structuredResourceStats.urls)).toBe(0);
});

test('structured recovery and portable backup retain formula, empty cell, original bytes and a working version', async ({ page }) => {
  const name = 'malo-structured-sample-proof-recovery'; await mount(page, name);
  await page.locator('[data-structured-block="formula"]').click();
  await page.getByRole('button', { name: '修改当前块', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('\\frac{8}{b}+x^2');
  await page.getByRole('button', { name: '采纳修改' }).click();
  const retained = await page.evaluate(() => window.structuredHarness.retain());
  const before = await page.evaluate(() => window.structuredHarness.backup());
  await writeFile(resolve(output, 'structured-backup.json'), JSON.stringify(before, null, 2));
  await page.evaluate(() => window.structuredHarness.unmount()); await page.reload(); await mount(page, name);
  expect(await page.evaluate(() => window.structuredHarness.read())).toEqual(retained);
  expect(await page.evaluate(() => window.structuredHarness.content())).toEqual(retained.working!.content);
  const restored = await page.evaluate(async ({ before, storeUrl, name }) => {
    const module = await import(/* @vite-ignore */ storeUrl) as typeof import('../lib/structured-draft-store');
    const store = await module.openStructuredDraftStore(name + '-restored'); await store.restoreBackup(before);
    const result = { record: await store.get('draft-1'), backup: await store.exportBackup() }; store.close(); return result;
  }, { before, storeUrl: moduleUrl('lib/structured-draft-store.ts'), name });
  expect(restored.record).toEqual(retained); expect(restored.backup).toEqual(before);
  await page.evaluate(() => window.structuredHarness.unmount());
});

test('saving a captured structured snapshot never labels later typing as saved', async ({ page }) => {
  await mount(page, 'malo-structured-sample-save-capture');
  const cell = page.locator('[data-structured-block="cell-a-text"]');
  await cell.click(); await page.keyboard.press('End'); await page.keyboard.insertText('第一次');
  const captured = await page.evaluate(() => window.structuredHarness.content());
  await page.evaluate(() => window.structuredHarness.holdNextSave());
  await page.getByRole('button', { name:'保存校订稿', exact:true }).click();
  await expect(page.getByRole('button', { name:'保存中…', exact:true })).toBeVisible();
  await cell.click(); await page.keyboard.press('End'); await page.keyboard.insertText('后来输入');
  const later = await page.evaluate(() => window.structuredHarness.content());
  await page.evaluate(() => window.structuredHarness.releaseSave());
  await expect(page.getByRole('button', { name:'保存校订稿', exact:true })).toBeVisible();
  expect((await page.evaluate(() => window.structuredHarness.read()))?.saved?.content).toEqual(captured);
  expect(await page.evaluate(() => window.structuredHarness.content())).toEqual(later);
  await page.getByRole('button', { name:'保存校订稿', exact:true }).click();
  await expect(page.getByRole('button', { name:'校订稿已保存', exact:true })).toBeVisible();
  expect((await page.evaluate(() => window.structuredHarness.read()))?.saved?.content).toEqual(later);
  await page.evaluate(() => window.structuredHarness.unmount());
});

test('typing and plain paste preserve cell identity, Enter splits only the current cell and formula composition waits for approval', async ({ page }) => {
  await mount(page, 'malo-structured-sample-input-formula');
  const cell = page.locator('[data-structured-block="cell-a-text"]');
  await cell.click();
  await page.getByRole('button', { name:'标为已核', exact:true }).click();
  const before = await page.evaluate(() => window.structuredHarness.content());
  const originalURL = await page.locator('.original-page-image img').getAttribute('src');
  const created = await page.evaluate(() => window.structuredResourceStats.created);
  await cell.click(); await page.keyboard.press('End'); await page.keyboard.insertText('校订');
  await expect(cell).toHaveText('纵向合并校订');
  const typed = await page.evaluate(() => window.structuredHarness.content());
  const table = typed.blocks[1]; if (table.kind !== 'table') throw new Error('table');
  expect(table.cells[0].blocks[0]).toMatchObject({ id:'cell-a-text', review:'needs-review', sources:(before.blocks[1] as typeof table).cells[0].blocks[0].sources });
  await page.keyboard.press('Enter');
  const split = (await page.evaluate(() => window.structuredHarness.content())).blocks[1];
  if (split.kind !== 'table') throw new Error('table');
  expect(split.cells[0].blocks).toHaveLength(table.cells[0].blocks.length + 1);
  expect(split.cells[0].blocks[1]).toMatchObject({ kind: 'paragraph', text: '', sources: table.cells[0].blocks[0].sources });
  expect(split.cells.slice(1)).toEqual(table.cells.slice(1));
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => window.structuredHarness.content())).toEqual(typed);
  await cell.evaluate(element => {
    const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', '**原样**\n下一行');
    clipboardData.setData('text/html', '<table><tr><td>不读 HTML</td></tr></table>');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles:true, cancelable:true }));
  });
  await expect(cell).toHaveText('纵向合并校订**原样**\n下一行');
  await page.getByRole('button', { name:'撤销', exact:true }).click();
  expect(await page.evaluate(() => window.structuredHarness.content())).toEqual(typed);
  expect(await page.locator('.original-page-image img').getAttribute('src')).toBe(originalURL);
  expect(await page.evaluate(() => window.structuredResourceStats.created)).toBe(created);
  await page.locator('[data-structured-block="formula"]').click();
  await page.getByRole('button', { name:'修改当前块', exact:true }).click();
  const input = page.getByRole('dialog').getByRole('textbox');
  await input.dispatchEvent('compositionstart'); await input.fill('\\frac{');
  await expect(page.getByRole('button', { name:'采纳修改' })).toBeDisabled();
  await expect(page.getByLabel('公式预览')).toHaveText('请完成输入后再采纳。');
  await input.dispatchEvent('compositionend');
  await expect(page.getByLabel('公式预览')).toHaveText('公式暂不能预览，源内容已保留。');
  await page.screenshot({ path:resolve(output, 'formula-edit-invalid-source.png') });
  await page.getByRole('button', { name:'采纳修改' }).click();
  const changed = await page.evaluate(() => window.structuredHarness.content());
  const changedTable = changed.blocks[1]; if (changedTable.kind !== 'table') throw new Error('table');
  expect(changedTable.cells[3].blocks[0]).toMatchObject({ kind:'formula', latex:'\\frac{', review:'needs-review' });
  await page.getByRole('button', { name:'撤销', exact:true }).click();
  expect(await page.evaluate(() => window.structuredHarness.content())).toEqual(typed);
  await page.evaluate(() => window.structuredHarness.unmount());
  expect(await page.evaluate(() => window.structuredResourceStats.urls)).toBe(0);
});

test('stable chapter identity delivers full structured sections, narrow tabs retain one editor and lock blocks pending approvals', async ({ page }) => {
  await mount(page, 'malo-structured-sample-proof-fold');
  await page.locator('[data-structured-block="second-heading"]').click();
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '收起所有章节', exact: true }).click();
  await expect(page.locator('[data-structured-block="table"]')).toHaveAttribute('data-chapter-hidden', 'true');
  await page.getByRole('button', { name: '待核列表', exact: true }).click();
  await page.locator('.structured-review-list').getByRole('button', { name: '纵向合并', exact: true }).click();
  await expect(page.locator('[data-structured-block="table"]')).not.toHaveAttribute('data-chapter-hidden', 'true');
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出当前章节', exact: true }).click();
  const delivered = await page.evaluate(() => window.structuredHarness.deliveries[0]);
  expect(delivered.content.blocks.some(block => block.id === 'table')).toBe(true);
  expect(delivered.content.blocks.some(block => block.id === 'second-heading')).toBe(false);
  expect(delivered.resourceIds).toEqual(['original-image', 'owned-image']);
  await writeFile(resolve(output, 'chapter-snapshot.json'), JSON.stringify(delivered, null, 2));
  await page.setViewportSize({ width: 480, height: 520 });
  await page.evaluate(() => { document.documentElement.className = 'theme-ink'; });
  await expect(page.getByRole('button', { name: '校订稿', exact: true })).toBeVisible();
  await page.locator('.structured-narrow-tabs').getByRole('button', { name: '原件', exact: true }).click();
  await expect(page.locator('.original-page-image img')).toBeVisible();
  await page.getByRole('button', { name: '校订稿', exact: true }).click();
  expect(await page.locator('.ProseMirror').count()).toBe(1);
  await page.getByRole('button', { name: '修改当前块', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('锁定后不得采纳');
  await page.evaluate(() => window.structuredHarness.setLocked(true));
  await page.getByRole('button', { name: '采纳修改' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('[data-structured-block="cell-a-text"]')).toHaveText('纵向合并');
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).last().click();
  await page.screenshot({ path: resolve(output, 'proofread-narrow-ink.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => window.structuredHarness.unmount());
});

test('actual PDF crop, userUnit and rotation align source polygons at fractional scale and reject mismatches', async ({ page }) => {
  const fixtures = await createOriginalSourceFixtures(resolve(output, 'fixtures'));
  const result = await page.evaluate(async ({ bytes, originalUrl, adapterUrl }) => {
    const original = await import(/* @vite-ignore */ originalUrl) as typeof import('../lib/original-source');
    const adapter = await import(/* @vite-ignore */ adapterUrl) as typeof import('../lib/structured-proofreading');
    const source = await original.openOriginalSource(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), { sourceId: 'pdf-1', name: 'crop.pdf' });
    const geometry = await source.geometry(0), raster = await source.renderPage(0, { scale: .73, rotation: 90 });
    const location = { ...source.source, pageIndex: 0, geometry, polygon: [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }] };
    await adapter.checkProofreadingLocation(source, location);
    const polygon = adapter.proofreadingPolygon(source.source, raster, location)!;
    const [a,b,c,d,e,f] = raster.imageToSource;
    const roundtrip = polygon.map(point => ({ x: a*point.x+c*point.y+e, y: b*point.x+d*point.y+f }));
    const errors: string[] = [];
    for (const bad of [{ ...location, byteVersion: '0'.repeat(64) }, { ...location, geometry: { ...geometry, rotation: 0 as const } }, { ...location, pageIndex: 99 }]) {
      try { await adapter.checkProofreadingLocation(source, bad); } catch (error) { errors.push((error as Error).message); }
    }
    const pageOnly = adapter.proofreadingPolygon(source.source, raster, { ...location, polygon: undefined });
    await source.dispose(); return { geometry, width:raster.width,height:raster.height, polygon, roundtrip, errors, pageOnly, stats:window.structuredResourceStats };
  }, { bytes: fixtures['cropped-rotated-three-pages.pdf'].bytes, originalUrl: moduleUrl('lib/original-source.ts'), adapterUrl: moduleUrl('lib/structured-proofreading.ts') });
  expect(result.geometry).toMatchObject({ width:520,height:360,rotation:90,unit:'pdf-pt',origin:'bottom-left' });
  result.roundtrip.forEach((point,index) => { expect(point.x).toBeCloseTo([20,40,40,20][index]); expect(point.y).toBeCloseTo([20,20,40,40][index]); });
  expect(result.errors).toEqual(['proofreading-source-version-mismatch','proofreading-page-geometry-mismatch','proofreading-page-out-of-range']);
  expect(result.pageOnly).toBeNull(); expect(result.stats.workers).toBe(result.stats.terminated);
  await writeFile(resolve(output, 'pdf-location.json'), JSON.stringify(result,null,2));
});

test('late original A cannot replace same-sized B or its polygon and every owned URL is released', async ({ page }) => {
  await page.evaluate(async ({ harnessModule, originalUrl }) => {
    const module = await import(/* @vite-ignore */ harnessModule), original = await import(/* @vite-ignore */ originalUrl) as typeof import('../lib/original-source');
    const make = async (color: string, id: string) => {
      const canvas = document.createElement('canvas'); canvas.width=200;canvas.height=200;const ctx=canvas.getContext('2d')!;ctx.fillStyle=color;ctx.fillRect(0,0,200,200);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob=>resolve(blob!),'image/png'));
      return original.openOriginalSource(blob,{sourceId:id,name:id+'.png'});
    };
    const first=await make('#ff0000','A'),second=await make('#0000ff','B');
    window.lateOriginalResolved=false;
    const slow = { ...first, async renderPage(index: number, options: Parameters<typeof first.renderPage>[1] = {}) {
      const { signal: _signal, ...uncancelled }=options;
      const raster=await first.renderPage(index,uncancelled);await new Promise(resolve=>setTimeout(resolve,300));window.lateOriginalResolved=true;return raster;
    } };
    const location={...second.source,pageIndex:0,geometry:await second.geometry(0),polygon:[{x:10,y:10},{x:40,y:10},{x:40,y:40},{x:10,y:40}]};
    const race=module.mountOriginalRace(slow,second,location);
    window.originalRace={...race,unmount:()=>{race.unmount();void first.dispose();void second.dispose();}};
    await new Promise(resolve=>setTimeout(resolve,40));race.switchToSecond();
  }, { harnessModule, originalUrl: moduleUrl('lib/original-source.ts') });
  await expect(page.locator('.original-location-overlay polygon')).toBeVisible();
  await expect.poll(()=>page.locator('.original-page-image img').evaluate(async (image: HTMLImageElement)=>{
    await image.decode();const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;const ctx=canvas.getContext('2d')!;ctx.drawImage(image,0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];
  })).toEqual([0,0,255,255]);
  await page.waitForFunction(() => window.lateOriginalResolved);
  const pixel = await page.locator('.original-page-image img').evaluate(async (image: HTMLImageElement)=>{
    await image.decode();const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;const ctx=canvas.getContext('2d')!;ctx.drawImage(image,0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];
  });
  expect(pixel).toEqual([0,0,255,255]);
  await page.evaluate(()=>window.originalRace.unmount());
  await expect.poll(()=>page.evaluate(()=>window.structuredResourceStats.urls)).toBe(0);
  await expect.poll(()=>page.evaluate(()=>window.structuredResourceStats.bitmaps===window.structuredResourceStats.closed)).toBe(true);
  await writeFile(resolve(output,'original-race-cleanup.json'),JSON.stringify(await page.evaluate(()=>window.structuredResourceStats),null,2));
});
