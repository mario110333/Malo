import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import ts from 'typescript';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-original-pdf-output-'));
after(() => { const relative = path.relative(os.tmpdir(), directory); assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative)); fs.rmSync(directory, { recursive: true, force: true }); });
for (const name of ['native-file-contract', 'native-files', 'export-snapshot', 'original-pdf-output']) {
  const source = fs.readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
    .replace(/(from\s+['"])\.\/([\w-]+)(['"])/g, '$1./$2.mjs$3');
  fs.writeFileSync(path.join(directory, name + '.mjs'), compiled);
}
const { ExportSnapshotBuilder } = await import(pathToFileURL(path.join(directory, 'export-snapshot.mjs')).href);
const { submitOriginalPdfValidation } = await import(pathToFileURL(path.join(directory, 'original-pdf-output.mjs')).href);
const { beginNativeExportClose } = await import(pathToFileURL(path.join(directory, 'native-files.mjs')).href);

async function fixture() {
  const builder = new ExportSnapshotBuilder({ doc: { id: 'original', name: '原页合成材料', content: '', origin: '本地导入', addedAt: 1,
    sourceLinks: [{ path: 'C:/original/source.pdf' }, { path: 'C:/original/old.pdf' }] }, annotations: [], marks: [], language: 'zh-CN',
    context: { taskId: 'original-task', documentId: 'original', side: 'right', scope: { kind: 'document' }, sourceContent: 'fixed-recognition', sourcePath: 'C:/original/source.pdf' },
    parameters: { kind: 'pdf', pdfLayout: 'source-pages', paper: 'A4', margin: 0, landscape: false, pageNumbers: false, headerFooter: false, ignoreMissing: false } });
  await builder.captureResource('image', 'original-page:fixed:0', new Blob(['fixed raster']));
  const snapshot = await builder.seal('<!doctype html><html><head></head><body>same original bytes</body></html>'); builder.dispose();
  return { snapshot, manifest: { schema: 1, materialId: 'original', source: { sourceId: 'source-1', byteVersion: 'a'.repeat(64), byteLength: 12 },
    pageCount: 2, appearance: 'original-page-raster-144dpi', text: 'recognized-text-only',
    pages: [{ pageIndex: 0, widthPt: 300, heightPt: 200 }, { pageIndex: 1, widthPt: 360, heightPt: 240 }] } };
}
function host(options = {}) {
  const calls = [], listeners = new Set(); let request;
  const result = () => {
    const data = options.error ? { type: 'file-result', requestId: request.requestId, ok: false, error: options.error }
      : { type: 'file-result', requestId: request.requestId, ok: true, result: { content: '', filePath: request.operation === 'preview-pdf' ? '' : 'C:/output/original.pdf' } };
    listeners.forEach(listener => listener({ data }));
  };
  return { calls, reply: result, listenerCount: () => listeners.size,
    addEventListener: (_, listener) => listeners.add(listener), removeEventListener: (_, listener) => listeners.delete(listener),
    postMessage(wire) { assert.ok(wire.startsWith('file:')); request = JSON.parse(wire.slice(5)); calls.push(request); options.accepted?.(); if (!options.hold) queueMicrotask(result); } };
}

void test('source-page probe dispatches the same sealed HTML and first rotated size, without A4 or decorations', async () => {
  const fixed = await fixture(), bridge = host(), before = fixed.snapshot.key;
  await submitOriginalPdfValidation(bridge, fixed, () => ['C:/other.md'], () => true, { isolatedValidation: true, previewOnly: true });
  await submitOriginalPdfValidation(bridge, fixed, () => ['C:/other.md'], () => true, { isolatedValidation: true });
  assert.deepEqual(bridge.calls.map(call => call.operation), ['preview-pdf', 'export-pdf']);
  for (const call of bridge.calls) {
    assert.equal(call.content, fixed.snapshot.content); assert.equal(call.pdfLayout, 'source-pages');
    assert.equal(call.sourcePageWidthPt, 300); assert.equal(call.sourcePageHeightPt, 200);
    assert.equal(call.margin, 0); assert.equal(call.landscape, false); assert.equal(call.paper, undefined);
  }
  assert.deepEqual(bridge.calls[1].occupiedPaths, ['C:/other.md', 'C:/original/source.pdf', 'C:/original/old.pdf']);
  assert.equal(fixed.snapshot.key, before); assert.equal(await fixed.snapshot.resources[0].bytes.text(), 'fixed raster'); assert.equal(bridge.listenerCount(), 0);
});

void test('the consumer gate, stale source and invalid manifest all reject before native admission', async () => {
  const fixed = await fixture(), bridge = host();
  await assert.rejects(submitOriginalPdfValidation(bridge, fixed, () => [], () => true, { isolatedValidation: false }), /validation-only/);
  await assert.rejects(submitOriginalPdfValidation(bridge, fixed, () => [], () => false, { isolatedValidation: true }), /source-stale/);
  for (const change of [{ materialId: 'another' }, { pageCount: 3 }, { pages: [{ pageIndex: 0, widthPt: NaN, heightPt: 200 }, fixed.manifest.pages[1]] }])
    await assert.rejects(submitOriginalPdfValidation(bridge, { ...fixed, manifest: { ...fixed.manifest, ...change } }, () => [], () => true, { isolatedValidation: true }), /snapshot-mismatch/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(submitOriginalPdfValidation(bridge, fixed, () => [], () => true, { isolatedValidation: true, signal: controller.signal }), /aborted/);
  assert.equal(bridge.calls.length, 0);
});

void test('accepted native work remains observed through abort and the existing close barrier', async () => {
  const fixed = await fixture(), controller = new AbortController(); let close;
  const bridge = host({ hold: true, accepted: () => { controller.abort(); close = beginNativeExportClose(bridge); } });
  const pending = submitOriginalPdfValidation(bridge, fixed, () => [], () => true, { isolatedValidation: true, signal: controller.signal });
  let flushed = false; const flushing = close.flush().then(() => { flushed = true; });
  await setImmediate(); assert.equal(flushed, false); assert.equal(bridge.listenerCount(), 1);
  bridge.reply(); await pending; await flushing; close.release();
  assert.equal(bridge.calls.length, 1); assert.equal(bridge.listenerCount(), 0);
});

void test('system cancellation and unknown outcome retain the snapshot and never auto-resend', async () => {
  const fixed = await fixture(), key = fixed.snapshot.key;
  for (const error of [{ code: 'cancelled' }, { code: 'fixture-unknown', outputOutcome: 'unknown' }]) {
    const bridge = host({ error });
    await assert.rejects(submitOriginalPdfValidation(bridge, fixed, () => [], () => true, { isolatedValidation: true }), result => result.code === error.code);
    assert.equal(bridge.calls.length, 1); assert.equal(fixed.snapshot.key, key); assert.equal(bridge.listenerCount(), 0);
  }
});
