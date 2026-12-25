import { test, expect } from '@playwright/test';
import { createImageQuickTaskController, type ImageQuickTaskHandoff } from '../lib/image-quick-task';
import type { OriginalSource } from '../lib/original-source';
import type { RecognitionBackend } from '../lib/recognition-task-runner';
import { taskPage, taskSpec } from './support/recognition-task-fixture';
import { createDocumentIntakeController } from '../lib/document-intake';
import type { ReaderSnapshot, ReaderStorage } from '../lib/reader-storage';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const file = () => new File([new Uint8Array([1, 2, 3])], 'sample.png', { type: 'image/png' });
const engines = taskSpec().engines;
function fixture(backend?: (source: OriginalSource) => RecognitionBackend) {
  let released = 0, calls = 0, closes = 0;
  const geometry = { width: 800, height: 1000, unit: 'image-px' as const, origin: 'top-left' as const, rotation: 0 as const };
  const controller = createImageQuickTaskController({ engines,
    async sourceFactory(blob, options) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const byteVersion = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
      return { source: { sourceId: options!.sourceId, byteVersion, byteLength: bytes.length }, kind: 'image', mediaType: 'image/png', name: 'sample.png', pageCount: 1,
        async geometry() { if (released) throw new Error('disposed'); return geometry; },
        async renderPage() { throw new Error('no-raster-in-pure-test'); }, async extractTextPage() { return null; }, diagnostics() { return []; }, async dispose() { released++; } };
    },
    backend(source) { return backend?.(source) ?? { async processPage(request) { calls++; return taskPage(request); }, async close() { closes++; await source.dispose(); } }; },
  });
  return { controller, get released() { return released; }, get calls() { return calls; }, get closes() { return closes; } };
}

test('recognition remains temporary; an explicit durable handoff retains exact original bytes and provenance', async () => {
  const h = fixture(), original = file();
  // Any accidental persistence in the temporary path fails this test.
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get() { throw new Error('unexpected-indexeddb'); } });
  try {
    await h.controller.open(original); await h.controller.run({});
    const ready = h.controller.getSnapshot();
    expect(ready.phase).toBe('result'); expect(ready.result!.rawText).toBe('第 1 页 😀');
    expect(h.calls).toBe(1); expect(h.closes).toBe(1); expect(h.released).toBe(0);
    const payloads: ImageQuickTaskHandoff[] = [];
    await h.controller.continueToLibrary(async payload => { payloads.push(payload); expect(h.released).toBe(0); });
    const saved = payloads[0];
    expect(saved.name).toBe(original.name);
    expect(saved.snapshot.content.materialId).toBe(ready.materialId);
    expect(saved.snapshot.content.blocks[0].sources[0].sourceId).toBe(ready.source!.source.sourceId);
    expect(saved.snapshot.sources).toEqual([{ ...ready.source!.source, resourceId: saved.resources[0].id }]);
    expect(saved.snapshot.resourceIds).toEqual([saved.resources[0].id]);
    expect(new Uint8Array(await saved.resources[0].bytes.arrayBuffer())).toEqual(new Uint8Array(await original.arrayBuffer()));
    expect(saved.recognition.accepted).toEqual([ready.result]);
    expect(h.released).toBe(1); expect(h.controller.getSnapshot()).toMatchObject({ phase: 'closed', continued: true, source: null });
  } finally { delete (globalThis as { indexedDB?: IDBFactory }).indexedDB; await h.controller.close(); }
});

test('only new simplified Chinese images default to native resolution; handoff retains the effective settings', async () => {
  for (const selected of [{ language: 'chi_sim' }, { language: 'chi_sim', scale: 2 }, { language: 'eng' }, {}] as const) {
    const { controller } = fixture();
    try {
      await controller.open(file());
      await controller.run(selected);
      expect(controller.getSnapshot().resultOptions).toEqual(selected);
      await controller.continueToLibrary(async payload => {
        expect(payload.recognition.options).toEqual('language' in selected && selected.language === 'chi_sim'
          ? { scale: 1, ...selected } : selected);
      });
    } finally { await controller.close(); }
  }
});

test('cancel waits for cleanup, keeps the last completed result and rejects late results and overlapping workers', async () => {
  const started = deferred(), cleanupStarted = deferred(), cleanup = deferred();
  let run = 0;
  const h = fixture(source => {
    const number = ++run;
    let late: (() => void) | undefined;
    return { async processPage(request) {
      if (number === 1) return taskPage(request);
      started.resolve(); return new Promise(resolve => { late = () => resolve({ ...taskPage(request), rawText: '迟到结果', blocks: [] }); });
    }, async close() { if (number > 1) { cleanupStarted.resolve(); await cleanup.promise; late?.(); } await source.dispose(); } };
  });
  await h.controller.open(file()); await h.controller.run({});
  const previous = h.controller.getSnapshot().result;
  const operation = h.controller.run({ rotation: 90 }).catch(() => {});
  await started.promise;
  const cancelling = h.controller.cancel(); await cleanupStarted.promise;
  expect(h.controller.getSnapshot().phase).toBe('stopping');
  await expect(h.controller.run({})).rejects.toThrow('image-short-task-busy');
  expect(await navigator.locks.request('malo-recognition-sample-engine', { ifAvailable: true }, lock => lock === null)).toBe(true);
  expect(h.released).toBe(0);
  cleanup.resolve(); await cancelling; await operation;
  expect(h.controller.getSnapshot()).toMatchObject({ phase: 'cancelled', result: previous });
  await h.controller.close(); expect(h.released).toBe(1);
});

test('failed continuation keeps the image and result; retry is identity-stable and release follows durable acknowledgement', async () => {
  const h = fixture(); await h.controller.open(file()); await h.controller.run({});
  const before = h.controller.getSnapshot(), first = deferred(), entered = deferred();
  let original: ImageQuickTaskHandoff | undefined;
  const saving = h.controller.continueToLibrary(async payload => { original = payload; entered.resolve(); await first.promise; }).catch(() => {});
  await entered.promise;
  const closing = h.controller.close().catch(() => {});
  first.reject(new Error('durable-storage-failed')); await saving; await closing;
  expect(h.controller.getSnapshot().result).toBe(before.result); expect(h.controller.getSnapshot().source).toBe(before.source); expect(h.released).toBe(0);
  const acknowledgement = deferred(), retryEntered = deferred();
  const retry = h.controller.continueToLibrary(async payload => { expect(payload).toEqual(original); retryEntered.resolve(); await acknowledgement.promise; });
  await retryEntered.promise;
  expect(h.released).toBe(0); await expect(h.controller.open(file())).rejects.toThrow('image-short-task-busy');
  acknowledgement.resolve(); await retry;
  expect(h.released).toBe(1); expect(h.controller.getSnapshot().continued).toBe(true);
});

test('unknown backend cleanup blocks another run until explicit close retries ownership release', async () => {
  let closes = 0;
  const h = fixture(source => ({ async processPage(request) { return taskPage(request); }, async close() { if (++closes === 1) throw new Error('cleanup-unknown'); await source.dispose(); } }));
  await h.controller.open(file());
  await expect(h.controller.run({})).rejects.toThrow('recognition-backend-cleanup-failed');
  expect(h.controller.getSnapshot()).toMatchObject({ blocked: true, phase: 'error', result: null });
  await expect(h.controller.run({})).rejects.toThrow('image-short-task-busy');
  expect(h.released).toBe(0); await h.controller.close();
  expect(closes).toBe(2); expect(h.released).toBe(1); expect(h.controller.getSnapshot().blocked).toBe(false);
});

test('invalid new input preserves the old completed preview; a reentrant close owns work before observers run', async () => {
  const h = fixture(); await h.controller.open(file()); await h.controller.run({});
  const before = h.controller.getSnapshot();
  await expect(h.controller.open(new File(['pdf'], 'scan.pdf'))).rejects.toThrow('image-short-source-unsupported');
  expect(h.controller.getSnapshot().source).toBe(before.source); expect(h.controller.getSnapshot().result).toBe(before.result); expect(h.released).toBe(0);
  let closing: Promise<void> | undefined;
  const stop = h.controller.subscribe(() => { if (h.controller.getSnapshot().phase === 'running') closing = h.controller.close(); });
  await h.controller.run({}).catch(() => {}); await closing; stop();
  expect(h.calls).toBe(1); expect(h.released).toBe(1); expect(h.controller.getSnapshot().phase).toBe('closed');
});

test('durable image handoff acknowledges the same identity once and preserves later manual work on retry', async () => {
  const h = fixture(); await h.controller.open(file()); await h.controller.run({});
  let payload!: ImageQuickTaskHandoff;
  await h.controller.continueToLibrary(async handoff => { payload = handoff; });
  let snapshot: ReaderSnapshot = { imported: [] }, writes = 0;
  const storage = { async checkOriginalIntakeCapacity() {}, async saveWithResources(next: ReaderSnapshot) { writes++; snapshot = structuredClone(next); } } as unknown as ReaderStorage;
  const intake = createDocumentIntakeController({ storage, read: () => snapshot, onPersisting() {}, publish() {} }, { assetBase: '/ocr/v7-fast/' });
  const doc = await intake.acceptImageQuickTask(payload);
  const working = structuredClone(doc.structured!.saved!);
  if (working.content.blocks[0].kind !== 'paragraph') throw new Error('missing-test-paragraph');
  working.content.blocks[0].text += ' HUMAN';
  snapshot = { ...snapshot, imported: [{ ...doc, structured: { ...doc.structured!, working } }] };
  const retried = await intake.acceptImageQuickTask(payload);
  expect(writes).toBe(1); expect(retried.structured!.working).toEqual(working);
  const invalid = structuredClone(payload); invalid.recognition.spec.source.byteLength++;
  expect(() => intake.acceptImageQuickTask(invalid)).toThrow(); expect(writes).toBe(1);
});
