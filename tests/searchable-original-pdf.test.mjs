import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-searchable-pdf-'));
after(() => { const relative = path.relative(os.tmpdir(), directory); assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative)); fs.rmSync(directory, { recursive: true, force: true }); });
const compiled = new Set();
function compile(name) {
  if (compiled.has(name)) return; compiled.add(name);
  const output = ts.transpileModule(fs.readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/(from\s+['"]|import\s+['"])\.\/([\w-]+)(['"])/g, (_match, prefix, dependency, quote) => { compile(dependency); return prefix + './' + dependency + '.mjs' + quote; });
  fs.writeFileSync(path.join(directory, name + '.mjs'), output);
}
compile('searchable-original-pdf');
const { planSearchablePdfPage, prepareSearchableOriginalPdf } = await import(pathToFileURL(path.join(directory, 'searchable-original-pdf.mjs')));
const source = { sourceId: 'source', byteVersion: 'a'.repeat(64), byteLength: 1234 };
const geometry = { width: 600, height: 800, unit: 'pdf-pt', origin: 'bottom-left', rotation: 0 };
const materialId = 'material';
function page(index = 0, digital = false) {
  const text = '冻结原文 😀 <script>不执行</script>';
  const box = digital ? [{ x: 30, y: 730 }, { x: 230, y: 730 }, { x: 230, y: 750 }, { x: 30, y: 750 }] : [{ x: 30, y: 750 }, { x: 230, y: 750 }, { x: 230, y: 730 }, { x: 30, y: 730 }];
  return { schema: 1, id: 'result-' + index, materialId, source: structuredClone(source), pageIndex: index, geometry: { ...geometry },
    engine: { id: digital ? 'pdfjs-digital-text' : 'tesseract-wasm', version: 'fixture', modelVersion: 'fixture' },
    optionsVersion: 'fixed-options', method: digital ? 'digital-text' : 'ocr', state: 'complete', rawText: text,
    blocks: [{ id: 'line', kind: 'text', confidence: null, range: { start: 0, length: text.length, unit: 'utf16' }, location: { ...source, pageIndex: index, geometry: { ...geometry }, polygon: box } }], diagnostics: [] };
}
const input = (results = [page()]) => ({ name: '原页<script>.pdf', materialId, source, pageCount: 2, original: new Blob([new Uint8Array(source.byteLength)]), results });
const plan = result => planSearchablePdfPage({ materialId, source, pageIndex: result.pageIndex, geometry: result.geometry, result });
function originalFixture(extra = {}) {
  const rendered = [], captures = []; let disposed = 0;
  const sourceFactory = async () => ({ source, pageCount: 2, geometry: async index => index === 1 ? { ...geometry, width: 400, height: 300, rotation: 90 } : geometry,
    renderPage: async (index, options) => { rendered.push({ index, options }); await extra.render?.(index);
      const geo = index === 1 ? { ...geometry, width: 400, height: 300, rotation: 90 } : geometry;
      return { pageIndex: index, geometry: geo, width: index ? 600 : 1200, height: index ? 800 : 1600, blob: new Blob(['frozen-image-' + index], { type: 'image/png' }) }; },
    dispose: async () => { disposed++; },
  });
  return { sourceFactory, rendered, captures, get disposed() { return disposed; }, onResource: async (identity, blob) => captures.push({ identity, text: await blob.text() }) };
}

test('OCR and digital adapter vertex orders place exact UTF-16 text on the same original box', () => {
  const ocr = plan(page()), digital = plan(page(0, true));
  assert.deepEqual(ocr.runs, digital.runs);
  assert.deepEqual(ocr.runs[0].matrix, [1, 0, 0, 1, 30, 50]);
  assert.equal(ocr.runs[0].width, 200); assert.equal(ocr.runs[0].height, 20);
  assert.equal(ocr.runs[0].text, page().rawText); assert.equal(ocr.summary.emittedUtf16, page().rawText.length);
  assert.equal(ocr.summary.coverage, 'complete'); assert.equal(ocr.summary.optionsVersion, 'fixed-options');
});

test('original page rotation preserves physical dimensions and rotates the text basis without changing aspect ratio', () => {
  const result = page(); result.geometry.rotation = 90; result.blocks[0].location.geometry.rotation = 90;
  const rotated = plan(result);
  assert.deepEqual([rotated.summary.widthPt, rotated.summary.heightPt], [800, 600]);
  assert.deepEqual(rotated.runs[0].matrix, [0, 1, -1, 0, 750, 30]);
  const image = page(); image.geometry = { ...geometry, unit: 'image-px', origin: 'top-left' }; image.blocks[0].location.geometry = image.geometry;
  const pixels = plan(image); assert.deepEqual([pixels.summary.widthPt, pixels.summary.heightPt], [450, 600]);
});

test('partial regions, absent boxes, unsupported adapters and raw-text gaps are explicit omissions', () => {
  const partial = page(); partial.region = { x: 0, y: 700, width: 300, height: 100 };
  assert.equal(plan(partial).summary.coverage, 'partial'); assert.equal(plan(partial).summary.omissions[0].code, 'partial-page-region');
  const unlocated = page(); delete unlocated.blocks[0].location.polygon;
  assert.equal(plan(unlocated).runs.length, 0); assert.equal(plan(unlocated).summary.omissions[0].code, 'block-without-precise-box');
  const unknown = page(); unknown.engine.id = 'new-adapter-with-no-text-direction';
  assert.equal(plan(unknown).summary.omissions[0].code, 'text-direction-unavailable');
  const gap = page(); gap.rawText += ' 未定位尾文';
  assert.deepEqual(plan(gap).summary.omissions, [{ code: 'text-without-location', utf16: ' 未定位尾文'.length }]);
  const missing = planSearchablePdfPage({ materialId, source, pageIndex: 1, geometry });
  assert.equal(missing.summary.coverage, 'missing'); assert.deepEqual(missing.runs, []);
});

test('overlapping ranges and a different original version cannot produce a text layer', async () => {
  const overlap = page(); overlap.blocks.push({ ...structuredClone(overlap.blocks[0]), id: 'overlap' });
  assert.throws(() => plan(overlap), /searchable-pdf-overlapping-text/);
  const stale = page(); stale.source.byteVersion = 'b'.repeat(64); stale.blocks[0].location.byteVersion = stale.source.byteVersion;
  await assert.rejects(prepareSearchableOriginalPdf(input([stale])), /searchable-pdf-source-mismatch/);
  await assert.rejects(prepareSearchableOriginalPdf(input([page(), page()])), /searchable-pdf-result-ambiguous/);
});

test('preparation keeps all original pages, freezes candidates, captures exact images and disposes its private source', async () => {
  const candidate = page(), before = structuredClone(candidate);
  const h = originalFixture({ render: index => { if (index === 0) candidate.rawText = 'later live edit'; } });
  const output = await prepareSearchableOriginalPdf(input([candidate]), h);
  assert.equal(h.disposed, 1); assert.deepEqual(h.rendered.map(item => item.index), [0, 1]);
  assert.deepEqual(h.captures.map(item => item.text), ['frozen-image-0', 'frozen-image-1']);
  assert.deepEqual(output.manifest.pages.map(item => item.coverage), ['complete', 'missing']);
  assert.deepEqual(output.manifest.pages.map(item => [item.widthPt, item.heightPt]), [[600, 800], [300, 400]]);
  assert.ok(output.html.includes('size:600pt 800pt') && output.html.includes('size:300pt 400pt'));
  assert.ok(output.html.includes('&lt;script&gt;不执行&lt;/script&gt;')); assert.equal(output.html.includes('<script>'), false);
  assert.equal(output.html.includes('later live edit'), false); assert.equal(output.manifest.pages[0].emittedUtf16, before.rawText.length);
  assert.equal(output.manifest.appearance, 'original-page-raster-144dpi');
});

test('cancellation and resource-capture failures release the private source without producing a successful output', async () => {
  const abort = new AbortController(), cancelled = originalFixture({ render: () => abort.abort() });
  await assert.rejects(prepareSearchableOriginalPdf(input(), { ...cancelled, signal: abort.signal }), { name: 'AbortError' });
  assert.equal(cancelled.disposed, 1); assert.deepEqual(cancelled.captures, []); assert.equal(cancelled.rendered.length, 1);
  const failed = originalFixture();
  await assert.rejects(prepareSearchableOriginalPdf(input(), { ...failed, onResource: () => { throw new Error('snapshot-capture-failed'); } }), /snapshot-capture-failed/);
  assert.equal(failed.disposed, 1); assert.equal(failed.rendered.length, 1);
});

test('a raster-only result is rejected, and a mismatched source or page raster never masquerades as searchable', async () => {
  const h = originalFixture(); await assert.rejects(prepareSearchableOriginalPdf(input([]), h), /searchable-pdf-no-positioned-text/); assert.equal(h.disposed, 1);
  let disposed = 0;
  await assert.rejects(prepareSearchableOriginalPdf(input(), { sourceFactory: async () => ({ source: { ...source, byteVersion: 'b'.repeat(64) }, pageCount: 2, dispose: async () => { disposed++; } }) }), /searchable-pdf-source-mismatch/);
  assert.equal(disposed, 1);
  const bad = originalFixture();
  await assert.rejects(prepareSearchableOriginalPdf(input(), { sourceFactory: async (...args) => {
    const original = await bad.sourceFactory(...args), render = original.renderPage;
    return { ...original, renderPage: async (...parameters) => ({ ...await render(...parameters), width: 100, height: 100 }) };
  } }), /searchable-pdf-raster-mismatch/);
  assert.equal(bad.disposed, 1);
});
