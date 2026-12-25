import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-recognition-backend-'));
const lockDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
const heldLocks = new Set();
Object.defineProperty(navigator, 'locks', { configurable: true, value: {
  async request(name, _options, work) {
    if (heldLocks.has(name)) return work(null);
    heldLocks.add(name);
    try { return await work({ name }); } finally { heldLocks.delete(name); }
  },
} });
after(() => {
  const relative = path.relative(os.tmpdir(), directory);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  fs.rmSync(directory, { recursive: true, force: true });
  if (lockDescriptor) Object.defineProperty(navigator, 'locks', lockDescriptor);
  else delete navigator.locks;
});
const compiled = new Set();
function compile(name) {
  if (compiled.has(name)) return;
  compiled.add(name);
  const source = fs.readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/(from\s+['"]|import\s+['"])\.\/([\w-]+)(['"])/g, (_match, prefix, dependency, quote) => {
      compile(dependency); return prefix + './' + dependency + '.mjs' + quote;
    });
  fs.writeFileSync(path.join(directory, name + '.mjs'), output);
}
for (const name of ['original-recognition-backend', 'recognition-task-runner', 'library-recognition-store', 'local-ocr-client']) compile(name);
const { createOriginalRecognitionBackend, originalRecognitionOptionsVersion } = await import(pathToFileURL(path.join(directory, 'original-recognition-backend.mjs')));
const { runRecognitionTask, RecognitionBackendCleanupError, RecognitionBackendUnavailableError } = await import(pathToFileURL(path.join(directory, 'recognition-task-runner.mjs')));
const { createLibraryRecognitionStore } = await import(pathToFileURL(path.join(directory, 'library-recognition-store.mjs')));
const { createLocalOcrClient } = await import(pathToFileURL(path.join(directory, 'local-ocr-client.mjs')));
const { LocalOcrPreparationError } = await import(pathToFileURL(path.join(directory, 'local-ocr-package.mjs')));

function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const source = { sourceId: 'source-1', byteVersion: 'a'.repeat(64), byteLength: 1234 };
const geometry = { width: 800, height: 1000, unit: 'image-px', origin: 'top-left', rotation: 0 };
const options = { preferDigitalText: false };
async function fixture({ recognize, release, digital = false } = {}) {
  const events = [], made = [], disposed = [];
  const settings = digital ? {} : options;
  const spec = { materialId: 'material-1', source, pageCount: 3, selectedPages: [0, 1, 2], optionsVersion: await originalRecognitionOptionsVersion(settings), engines: { ocr: { id: 'tesseract-wasm', version: 'adapter-1/native-1', modelVersion: 'model-1' } } };
  if (digital) spec.engines.digitalText = { id: 'pdfjs-digital-text', version: 'fixed', modelVersion: 'fixed' };
  let value = { schema: 1, spec, options: settings, candidates: [], accepted: [] };
  const host = { read: () => value, commit: async change => { value = structuredClone(change(value)); return value; } };
  const store = createLibraryRecognitionStore(host, spec.materialId);
  await store.create('task-1', spec, 1);
  const original = {
    source, pageCount: 3,
    geometry: async () => geometry,
    renderPage: async index => { events.push('render:' + index); return { pageIndex: index, geometry, width: 800, height: 1000, imageToSource: [1, 0, 0, 1, 0, 0], blob: new Blob([String(index)]) }; },
    extractTextPage: async (pageIndex, context) => ({ schema: 1, id: context.resultId, materialId: spec.materialId, source, pageIndex, geometry, engine: spec.engines.digitalText, optionsVersion: spec.optionsVersion, method: 'digital-text', state: 'blank', rawText: '', blocks: [], diagnostics: [] }),
    diagnostics: () => [], dispose: async () => { disposed.push(true); },
  };
  const factory = () => {
    const id = made.length + 1; made.push(id); events.push('create:' + id);
    let closed = false;
    return { adapterVersion: 'adapter-1', modelVersion: 'model-1', async recognize(blob, signal) {
      assert.equal(closed, false); const index = Number(await blob.text()); events.push('recognize:' + index + ':' + id);
      await recognize?.({ index, id, signal });
      return { text: '', version: 'native-1', blocks: null };
    }, async close() { if (closed) return; closed = true; events.push('close:' + id); await release?.(id); events.push('released:' + id); } };
  };
  const backend = createOriginalRecognitionBackend(original, factory, settings);
  const request = index => ({ taskId: 'task-1', resultId: 'result-' + index, pageIndex: index, spec });
  return { spec, store, backend, request, factory, events, made, disposed, read: () => value };
}

// The real backend, runner and library task transitions run here; only the
// raster/worker and persistence host are fakes. Browser IDB evidence is separate.
test('one failed OCR page releases its client before later pages; explicit retry preserves completed results', async () => {
  const releaseGate = deferred(), entered = deferred();
  const h = await fixture({ recognize: ({ index }) => { if (index === 1) throw new Error('local-ocr-operation-timeout'); }, release: async id => { if (id === 1) { entered.resolve(); await releaseGate.promise; } } });
  const running = runRecognitionTask({ store: h.store, taskId: 'task-1', source, backend: h.backend });
  await entered.promise;
  assert.deepEqual(h.made, [1]); assert.equal(h.read().task.pages[2].state, 'pending');
  assert.ok(heldLocks.has('malo-recognition-sample-engine'));
  releaseGate.resolve();
  const partial = await running;
  assert.deepEqual(partial.pages.map(page => page.state), ['blank', 'failed', 'blank']);
  assert.equal(partial.pages[1].errorCode, 'local-ocr-operation-timeout');
  assert.ok(h.events.indexOf('released:1') < h.events.indexOf('create:2'));
  assert.deepEqual(h.made, [1, 2]); assert.equal(h.disposed.length, 1);
  const ids = partial.pages.map(page => page.resultId);
  const retry = await fixture();
  const complete = await runRecognitionTask({ store: h.store, taskId: 'task-1', source, backend: retry.backend, retryFailed: true });
  assert.equal(complete.state, 'completed');
  assert.deepEqual(complete.pages.map(page => page.attempts), [1, 2, 1]);
  assert.equal(complete.pages[0].resultId, ids[0]); assert.equal(complete.pages[2].resultId, ids[2]);
  assert.deepEqual(retry.events.filter(event => event.startsWith('recognize:')), ['recognize:1:1']);
  assert.deepEqual(h.read().accepted, []);
});

test('successful OCR pages reuse one lazy client and a digital-only run never constructs it', async () => {
  const h = await fixture(); assert.deepEqual(h.made, []);
  await runRecognitionTask({ store: h.store, taskId: 'task-1', source, backend: h.backend });
  assert.deepEqual(h.made, [1]); assert.equal(h.events.filter(event => event.startsWith('close:')).length, 1);
  const digital = await fixture({ digital: true });
  await runRecognitionTask({ store: digital.store, taskId: 'task-1', source, backend: digital.backend });
  assert.deepEqual(digital.made, []); assert.equal(digital.disposed.length, 1);
});

test('cancellation while a failed client releases cannot create a replacement or adopt a late page', async () => {
  const gate = deferred(), entered = deferred(), controller = new AbortController();
  const h = await fixture({ recognize: () => { throw new Error('local-ocr-worker-failed'); }, release: async () => { entered.resolve(); await gate.promise; } });
  const running = runRecognitionTask({ store: h.store, taskId: 'task-1', source, backend: h.backend, signal: controller.signal });
  await entered.promise; controller.abort(); gate.resolve();
  const task = await running;
  assert.equal(task.state, 'cancelled'); assert.deepEqual(task.pages.map(page => page.state), ['pending', 'pending', 'pending']);
  assert.deepEqual(h.made, [1]); assert.deepEqual(h.read().candidates, []); assert.equal(h.disposed.length, 1);
});

test('a cleanup failure stops immediately with later pages pending and refuses a replacement', async () => {
  const h = await fixture({ recognize: () => { throw new Error('local-ocr-worker-failed'); }, release: () => { throw new Error('worker-release-unknown'); } });
  await assert.rejects(runRecognitionTask({ store: h.store, taskId: 'task-1', source, backend: h.backend }), RecognitionBackendCleanupError);
  assert.deepEqual(h.made, [1]); assert.equal(h.disposed.length, 1);
  assert.deepEqual(h.read().task.pages.map(page => page.state), ['running', 'pending', 'pending']);
  assert.deepEqual(h.read().candidates, []);
});

test('shared package failures stop once and retain later pages for explicit recovery', async () => {
  for (const failure of [new Error('local-ocr-package-corrupt'), new LocalOcrPreparationError('local-ocr-operation-timeout')]) {
    const h = await fixture({ recognize: () => { throw failure; } });
    await assert.rejects(runRecognitionTask({ store: h.store, taskId: 'task-1', source, backend: h.backend }), error => error instanceof RecognitionBackendUnavailableError && error.message === failure.message);
    assert.deepEqual(h.made, [1]); assert.equal(h.disposed.length, 1);
    assert.deepEqual(h.read().task.pages.map(page => page.state), ['running', 'pending', 'pending']);
  }
});

test('an already cancelled request never creates a local client; legacy client ownership still closes once', async () => {
  const h = await fixture(), controller = new AbortController(); controller.abort();
  await assert.rejects(h.backend.processPage(h.request(0), controller.signal), { name: 'AbortError' });
  await h.backend.close(); assert.deepEqual(h.made, []); assert.equal(h.disposed.length, 1);
  const legacy = await fixture(), client = legacy.factory();
  const original = { source, pageCount: 3, dispose: async () => {} };
  const backend = createOriginalRecognitionBackend(original, client);
  await backend.close(); await backend.close();
  assert.deepEqual(legacy.events, ['create:1', 'close:1', 'released:1']);
});

test('language choices isolate cache identity while the historical default whole-page and region hashes stay identical', async () => {
  const digest = async identity => 'original-v1-' + Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(identity)))).toString('hex');
  assert.equal(await originalRecognitionOptionsVersion(), await digest([1, true, 2, 0, 16_000_000]));
  assert.equal(await originalRecognitionOptionsVersion({ language: 'eng+chi_sim' }), await originalRecognitionOptionsVersion());
  const region = { x: 10, y: 20, width: 300, height: 400 };
  assert.equal(await originalRecognitionOptionsVersion({ region }), await digest([2, false, 2, 0, 16_000_000, 10, 20, 300, 400]));
  const versions = await Promise.all(['eng', 'chi_sim', 'eng+chi_sim'].map(language => originalRecognitionOptionsVersion({ language })));
  assert.equal(new Set(versions).size, 3);
  assert.notEqual(await originalRecognitionOptionsVersion({ language: 'eng', region }), versions[0]);
  await assert.rejects(originalRecognitionOptionsVersion({ language: 'chi_tra' }), /invalid-local-ocr-language/);
});

test('a worker with a different selected language is rejected before recognition and still released', async () => {
  const settings = { ...options, language: 'eng' }, h = await fixture();
  h.spec.optionsVersion = await originalRecognitionOptionsVersion(settings);
  let calls = 0, closes = 0, disposed = 0;
  const original = { source, pageCount: 3, renderPage: async index => ({ blob: new Blob(['raster']), pageIndex: index, geometry, width: 800, height: 1000, imageToSource: [1, 0, 0, 1, 0, 0] }), dispose: async () => { disposed++; } };
  const backend = createOriginalRecognitionBackend(original, () => ({ adapterVersion: 'adapter-1', modelVersion: 'model-1', language: 'chi_sim', recognize: async () => { calls++; }, close: async () => { closes++; } }), settings);
  await assert.rejects(backend.processPage(h.request(0), new AbortController().signal), error => error instanceof RecognitionBackendUnavailableError && error.message === 'recognition-options-changed');
  await backend.close(); await h.backend.close();
  assert.equal(calls, 0); assert.equal(closes, 1); assert.equal(disposed, 1);
});

test('selected languages reach the pinned worker protocol after real local package hash verification', async () => {
  const descriptors = Object.fromEntries(['location', 'Worker', 'fetch'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const packets = []; let workers = 0, released = 0, fault;
  class FakeWorker {
    constructor() { workers++; }
    postMessage(packet) {
      packets.push(structuredClone(packet));
      if (fault === 'prepare' && packet.action === 'load') { queueMicrotask(() => this.onerror({ preventDefault() {} })); return; }
      if (fault === 'prepare-stall' && packet.action === 'load') return;
      if (fault === 'recognize' && packet.action === 'recognize') return;
      queueMicrotask(() => this.onmessage({ data: { workerId: packet.workerId, jobId: packet.jobId, action: packet.action, status: 'resolve' } }));
    }
    terminate() { released++; }
  }
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://malo-language-test.local/') });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker });
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async url => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://malo-language-test.local');
    assert.ok(parsed.pathname.startsWith('/ocr/v7-fast/'));
    return new Response(fs.readFileSync(new URL('../public' + parsed.pathname, import.meta.url)));
  } });
  try {
    for (const language of ['eng', 'chi_sim', 'eng+chi_sim']) {
      const before = packets.length, configuration = { assetBase: '/ocr/v7-fast/', language };
      const client = createLocalOcrClient(configuration);
      configuration.language = 'eng+chi_sim'; // Later UI changes cannot alter this client.
      try { await client.prepare(new AbortController().signal); assert.equal(client.language, language); }
      finally { await client.close(); }
      const expected = language.split('+');
      assert.deepEqual(packets.slice(before).find(packet => packet.action === 'loadLanguage').payload.langs, expected);
      assert.deepEqual(packets.slice(before).find(packet => packet.action === 'initialize').payload.langs, expected);
    }
    assert.throws(() => createLocalOcrClient({ assetBase: '/ocr/v7-fast/', language: 'chi_tra' }), /invalid-local-ocr-language/);
    fault = 'prepare';
    const failedSetup = createLocalOcrClient({ assetBase: '/ocr/v7-fast/' });
    try { await assert.rejects(failedSetup.prepare(new AbortController().signal), error => error instanceof LocalOcrPreparationError && error.message === 'local-ocr-worker-failed'); }
    finally { await failedSetup.close(); }
    fault = 'prepare-stall';
    const stalledSetup = createLocalOcrClient({ assetBase: '/ocr/v7-fast/', prepareTimeoutMs: 250 });
    try { await assert.rejects(stalledSetup.prepare(new AbortController().signal), error => error instanceof LocalOcrPreparationError && error.message === 'local-ocr-operation-timeout'); }
    finally { await stalledSetup.close(); }
    fault = 'recognize';
    const failedPage = createLocalOcrClient({ assetBase: '/ocr/v7-fast/', recognizeTimeoutMs: 10 });
    try {
      await failedPage.prepare(new AbortController().signal);
      await assert.rejects(failedPage.recognize(new Blob(['fixture']), new AbortController().signal), error => !(error instanceof LocalOcrPreparationError) && error.message === 'local-ocr-operation-timeout');
    } finally { await failedPage.close(); }
    assert.equal(workers, 6); assert.equal(released, 6);
  } finally {
    for (const [name, descriptor] of Object.entries(descriptors)) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; }
  }
});
