import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import ts from 'typescript';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-native-contract-'));
after(() => {
  const relative = path.relative(os.tmpdir(), root);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe temporary test path');
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(fs.existsSync(root), false, 'temporary transpiled modules released');
});
for (const name of ['native-file-contract', 'native-files']) {
  const source = fs.readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace("'./native-file-contract'", "'./native-file-contract.mjs'");
  fs.writeFileSync(path.join(root, `${name}.mjs`), compiled);
}
const { requestNativeFile, saveNativeFile, NativeFileError, beginNativeExportClose } = await import(pathToFileURL(path.join(root, 'native-files.mjs')));
const { isNativeFileResult } = await import(pathToFileURL(path.join(root, 'native-file-contract.mjs')));
const document = { name: 'a.md', content: '', filePath: 'C:/a.md', assetRoot: 'C:/', fileVersion: 'loaded-version', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown' };
const acknowledgements = ['cancel-scan', 'unwatch-folder', 'restore-folder', 'show-file', 'show-folder', 'copy-path'];
const outputs = ['export-html', 'export-pdf', 'export-excerpts', 'export-markdown'];
const documents = ['read', 'save', 'save-as'];
const results = {
  ...Object.fromEntries(acknowledgements.map(operation => [operation, { content: '' }])),
  ...Object.fromEntries(outputs.map(operation => [operation, { content: '', filePath: 'C:/out' }])),
  ...Object.fromEntries(documents.map(operation => [operation, document])),
  'pick-folder': { content: '', root: 'C:/folder' },
  'scan-folder': { root: 'C:/folder', documents: [{ name: 'a.md', filePath: 'C:/folder/a.md' }], skipped: [], hidden: 0, complete: true },
  'disconnect-folder': { content: '', restoreToken: 'session-token' },
  stat: { filePath: 'C:/a.md', exists: true, fileVersion: 'loaded-version' },
  'insert-image': { relativePath: 'assets/a.png', filePath: 'C:/assets/a.png' },
  'read-image': { content: '', dataUrl: 'data:image/png;base64,YQ==' },
  'preview-pdf': { content: '', filePath: '' },
};
test('local link results preserve category and observed outcome; retired text link protocol is rejected', () => {
  const info = { path: 'D:\\books\\data.zip', fragment: '', ignoredQuery: false, kind: 'file', association: 'other', parentExists: true, textReadable: false };
  for (const outcome of ['info', 'internal', 'handed-off', 'chooser-returned', 'copied', 'picked']) assert.equal(isNativeFileResult('link-target', { content: '', outcome, info }), true);
  assert.equal(isNativeFileResult('link-target', { content: '', outcome: 'cancelled' }), true);
  for (const broken of [{ ...info, kind: 'program' }, { ...info, parentExists: 'yes' }, { ...info, path: 'D:\\bad\nfile' }]) assert.equal(isNativeFileResult('link-target', { content: '', outcome: 'info', info: broken }), false);
  assert.equal(isNativeFileResult('link-target', { content: '', outcome: 'opened' }), false);
  assert.equal(isNativeFileResult('open-link', document), false);
});
for (const [operation, result] of Object.entries(results)) {
  test(`${operation}: accepts native shape and rejects missing required fields`, () => {
    assert.equal(isNativeFileResult(operation, result), true);
    for (const field of Object.keys(result)) {
      const missing = { ...result }; delete missing[field];
      assert.equal(isNativeFileResult(operation, missing), false, `${operation}.${field}`);
    }
    assert.equal(isNativeFileResult(operation, null), false);
  });
}
test('scan entries, missing-file stat, image format and document enums are checked', () => {
  assert.equal(isNativeFileResult('scan-folder', { ...results['scan-folder'], documents: [{ name: 'a.md' }] }), false);
  assert.equal(isNativeFileResult('scan-folder', { ...results['scan-folder'], skipped: [1] }), false);
  assert.equal(isNativeFileResult('scan-folder', { ...results['scan-folder'], hidden: -1 }), false);
  assert.equal(isNativeFileResult('stat', { filePath: 'C:/gone.md', exists: false, fileVersion: null }), true);
  assert.equal(isNativeFileResult('stat', { filePath: 'C:/gone.md', exists: false, fileVersion: 'stale' }), false);
  assert.equal(isNativeFileResult('read-image', { content: '', dataUrl: 'https://example.org/image.png' }), false);
  assert.equal(isNativeFileResult('read', { ...document, encoding: 'unknown' }), false);
});
function bridge() {
  const listeners = new Set(); const sent = [];
  return { listeners, sent,
    postMessage(message) { sent.push(JSON.parse(message.slice(5))); },
    addEventListener(name, listener) { listeners.add(listener); },
    removeEventListener(name, listener) { listeners.delete(listener); },
    emit(payload) { for (const listener of listeners) listener({ data: payload }); },
  };
}

test('obsolete file:relink rejects a document-shaped success instead of bypassing the source picker contract', async () => {
  assert.equal(isNativeFileResult('relink', document), false);
  const native = bridge();
  const pending = requestNativeFile(native, { operation: 'relink' }); // Deliberately untyped old caller.
  native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: true, result: document });
  await assert.rejects(pending, error => error.code === 'invalid-result');
  assert.equal(native.sent.length, 1); assert.equal(native.listeners.size, 0);
});

test('export close seals reentrant dispatch, preserves close-save permission and waits for observed results', async () => {
  const native = bridge(); let gate;
  native.postMessage = message => { native.sent.push(JSON.parse(message.slice(5))); if (!gate) gate = beginNativeExportClose(native); };
  const pending = requestNativeFile(native, { operation: 'export-markdown', content: 'human draft' });
  let drained = false; const draining = gate.flush().then(() => { drained = true; });
  await assert.rejects(requestNativeFile(native, { operation: 'export-pdf', content: '' }), error => error.code === 'document-close-in-progress');
  const save = requestNativeFile(native, { operation: 'save', path: 'a.md', content: 'human draft', expectedVersion: 'v1' });
  await Promise.resolve(); assert.equal(drained, false); assert.equal(native.sent.length, 2);
  native.emit({ type: 'file-result', requestId: native.sent[1].requestId, ok: true, result: document }); await save;
  native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: true, result: results['export-markdown'] });
  await pending; await draining; assert.equal(drained, true); assert.equal(native.listeners.size, 0);
  gate.release();
});

test('export close retains failures, accepts picker cancellation, and stale leases cannot reopen admission', async () => {
  for (const code of ['cancelled', 'export-conflict']) {
    const native = bridge(), pending = requestNativeFile(native, { operation: 'export-pdf', content: '' });
    const rejected = assert.rejects(pending, error => error.code === code);
    const old = beginNativeExportClose(native), current = beginNativeExportClose(native); old.release();
    await assert.rejects(requestNativeFile(native, { operation: 'preview-pdf', content: '' }), error => error.code === 'document-close-in-progress');
    const draining = current.flush();
    native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: false, error: { code, outputOutcome: 'unknown', recoveryPath: 'C:/copy.pdf' } });
    await rejected;
    if (code === 'cancelled') await draining; else await assert.rejects(draining, error => error.code === code && error.recoveryPath === 'C:/copy.pdf');
    current.release();
    const next = requestNativeFile(native, { operation: 'export-pdf', content: '' });
    native.emit({ type: 'file-result', requestId: native.sent.at(-1).requestId, ok: true, result: results['export-pdf'] }); await next;
    assert.equal(native.sent.length, 2); assert.equal(native.listeners.size, 0);
  }
});
test('export error retains truthful outcome and recovery paths without resending a write', async () => {
  for (const outcome of ['not-committed', 'committed-with-recovery', 'committed-unverified', 'unknown']) {
    const native = bridge();
    const pending = requestNativeFile(native, { operation: 'export-markdown', content: 'fixed content' });
    native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: false,
      error: { code: 'export-conflict', recoveryPath: 'C:/copy.tmp', outputPath: 'C:/target.md', outputOutcome: outcome } });
    await assert.rejects(pending, error => error instanceof NativeFileError && error.outputOutcome === outcome && error.outputPath === 'C:/target.md' && error.recoveryPath === 'C:/copy.tmp');
    assert.equal(native.sent.length, 1);
    assert.equal(native.listeners.size, 0);
  }
});
test('transport rejects malformed success, ignores foreign IDs and removes listeners', async () => {
  const native = bridge();
  const pending = requestNativeFile(native, { operation: 'pick-folder' });
  native.emit({ type: 'file-result', requestId: 'other', ok: true, result: results['pick-folder'] });
  assert.equal(native.listeners.size, 1);
  native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: true, result: { content: '' } });
  await assert.rejects(pending, error => error instanceof NativeFileError && error.code === 'invalid-result');
  assert.equal(native.listeners.size, 0);
  assert.equal(native.sent.length, 1); // A malformed write/read result is never silently retried.
});

test('an ordinary save retains its original identity through a malformed reply and never repeats it on a late result', async () => {
  const native = bridge(), requestId = 'original-save-request';
  const pending = saveNativeFile(native, { operation: 'save', path: 'C:/a.md', content: 'fixed draft', expectedVersion: 'v1' }, requestId);
  assert.equal(native.sent[0].requestId, requestId);
  native.emit({ type: 'file-result', requestId, ok: true, result: { content: 'malformed' } });
  await assert.rejects(pending, error => error.code === 'invalid-result' && error.requestId === requestId);
  native.emit({ type: 'file-result', requestId, ok: true, result: document });
  assert.equal(native.sent.length, 1); assert.equal(native.listeners.size, 0);
});

test('an exception after posting a save preserves an unknown outcome and the exact request identity', async () => {
  const native = bridge();
  native.postMessage = wire => { native.sent.push(JSON.parse(wire.slice(5))); throw new Error('delivery may already have happened'); };
  await assert.rejects(saveNativeFile(native, { operation: 'save', path: 'C:/a.md', content: 'fixed draft', expectedVersion: 'v1' }, 'save-delivery-uncertain'),
    error => error.code === 'bridge-delivery-unconfirmed' && error.outputOutcome === 'unknown' && error.requestId === 'save-delivery-uncertain');
  assert.equal(native.sent.length, 1); assert.equal(native.listeners.size, 0);
});
test('abort cancels background read, consumes late replies and leaves neighbors active', async () => {
  const native = bridge(); const controller = new AbortController();
  const first = requestNativeFile(native, { operation: 'read', path: 'a.md', background: true }, controller.signal);
  const neighbor = requestNativeFile(native, { operation: 'stat', path: 'b.md' });
  controller.abort();
  await assert.rejects(first, error => error.code === 'cancelled');
  assert.equal(native.sent[2].operation, 'cancel-request');
  assert.equal(native.sent[2].targetRequestId, native.sent[0].requestId);
  native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: true, result: document });
  assert.equal(native.listeners.size, 1);
  native.emit({ type: 'file-result', requestId: native.sent[1].requestId, ok: true, result: results.stat });
  assert.deepEqual(await neighbor, results.stat);
  assert.equal(native.listeners.size, 0);
});
test('save waits for user cancellation without read timeout or retry', async () => {
  const native = bridge(); const timers = []; const original = globalThis.setTimeout;
  globalThis.setTimeout = (...args) => { timers.push(args); return original(...args); };
  let pending;
  try { pending = requestNativeFile(native, { operation: 'save', path: 'a.md', content: '', expectedVersion: 'v1' }); }
  finally { globalThis.setTimeout = original; }
  assert.equal(timers.length, 0);
  native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: false, error: { code: 'cancelled' } });
  await assert.rejects(pending, error => error.code === 'cancelled');
  assert.equal(native.sent.length, 1); assert.equal(native.listeners.size, 0);
});

function recovery(ownerId) {
  return {
    operation: 'save-restart-status',
    source: { ownerId, hostSessionId: 'host', frontendEpoch: 'now', allowRootChange: false },
    previousSave: { ownerId, originalRequestId: 'save-' + ownerId, hostSessionId: 'old-host', frontendEpoch: 'before' },
    submittedDigest: 'a'.repeat(64),
  };
}

test('native enum values must be strings, including nested link information', () => {
  const info = { path: 'D:/books/reference.pdf', fragment: '', ignoredQuery: false,
    kind: 'file', association: 'other', parentExists: true, textReadable: false };
  for (const [operation, field, value, result] of [
    ['save-restart-status', 'status', 'active', {}],
    ['open-docx-original', 'outcome', 'cancelled', { content: '' }],
    ['link-target', 'outcome', 'info', { content: '', info }],
  ]) {
    assert.equal(isNativeFileResult(operation, { ...result, [field]: value }), true);
    for (const invalid of [[value], { toString: null }])
      assert.equal(isNativeFileResult(operation, { ...result, [field]: invalid }), false);
  }
  for (const field of ['kind', 'association'])
    for (const invalid of [[info[field]], { toString: null }])
      assert.equal(isNativeFileResult('link-target', { content: '', outcome: 'info', info: { ...info, [field]: invalid } }), false);
});

test('malformed restart status settles as invalid and releases only that lookup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge();
  const failed = requestNativeFile(native, recovery('one'));
  const other = requestNativeFile(native, recovery('two'));
  const [first, second] = native.sent;
  native.emit({ type: 'file-result', requestId: first.requestId, ok: true, result: { status: { toString: null } } });
  await assert.rejects(failed, error => error instanceof NativeFileError &&
    error.code === 'invalid-result' && error.requestId === first.requestId);
  assert.equal(native.listeners.size, 1);
  native.emit({ type: 'file-result', requestId: first.requestId, ok: true, result: { status: 'not-committed' } });
  native.emit({ type: 'file-result', requestId: second.requestId, ok: true, result: { status: 'active' } });
  assert.deepEqual(await other, { status: 'active' });
  assert.equal(native.listeners.size, 0);
  assert.deepEqual(native.sent.map(item => item.operation), ['save-restart-status', 'save-restart-status']);
});

test('lost restart lookup releases its listener without acknowledging, writing or consuming a later lookup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge();
  const first = requestNativeFile(native, recovery('one'));
  const failed = assert.rejects(first, error => error instanceof NativeFileError &&
    error.code === 'save-receipt-unavailable' && error.requestId === native.sent[0].requestId && !error.outputOutcome);
  t.mock.timers.tick(9999);
  assert.equal(native.listeners.size, 1);
  t.mock.timers.tick(1);
  assert.equal(native.listeners.size, 0);
  await failed;
  assert.equal(native.sent.length, 1);
  const retry = requestNativeFile(native, recovery('one'));
  const [old, current] = native.sent;
  assert.notEqual(old.requestId, current.requestId);
  assert.deepEqual(old.previousSave, current.previousSave);
  native.emit({ type: 'file-result', requestId: old.requestId, ok: true, result: { status: 'not-committed' } });
  assert.equal(native.listeners.size, 1);
  native.emit({ type: 'file-result', requestId: current.requestId, ok: true, result: { status: 'active' } });
  assert.deepEqual(await retry, { status: 'active' });
  assert.equal(native.listeners.size, 0);
  assert.deepEqual(native.sent.map(request => [request.operation, request.acknowledge]),
    [['save-restart-status', undefined], ['save-restart-status', undefined]]);
});

test('losing a restart acknowledgement does not strand recovery or abandon another pending source ticket', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge();
  const ack = requestNativeFile(native, { ...recovery('first'), acknowledge: true });
  const query = requestNativeFile(native, recovery('second'));
  const [ackRequest, queryRequest] = native.sent;
  const failed = assert.rejects(ack, error => error instanceof NativeFileError &&
    error.code === 'save-receipt-unavailable' && error.requestId === ackRequest.requestId && !error.outputOutcome);
  t.mock.timers.tick(3000);
  assert.equal(native.listeners.size, 1);
  await failed;
  native.emit({ type: 'file-result', requestId: ackRequest.requestId, ok: true, result: { status: 'acknowledged' } });
  const saved = { ...document, sourceToken: 'ticket', sourceEpoch: 'now', sourceOwner: 'native-open-ticket', sourceHostSessionId: 'host' };
  native.emit({ type: 'file-result', requestId: queryRequest.requestId, ok: true, result: { status: 'saved', saved } });
  assert.deepEqual(await query, { status: 'saved', saved });
  assert.equal(native.listeners.size, 0);
  assert.equal(native.sent.length, 2);
});

test('a failed probe or a cancel arriving after the write starts cannot settle the save', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge(), updates = [], probes = [];
  const pending = saveNativeFile(native, { operation: 'save-as', source: {}, content: '' }, 'draft', {
    async inspect(operation) {
      probes.push(operation);
      if (probes.length === 1) throw new Error('receipt unavailable');
      if (probes.length === 2) return { state: 'in-flight', selection: 'checking' };
      return { state: 'in-flight' }; // Safely past the last cancellable step.
    },
    update(status) { updates.push(status); },
  });
  t.mock.timers.tick(2000); await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).stage, 'waiting');
  assert.equal(updates.at(-1).cancel, undefined);
  t.mock.timers.tick(4000); await new Promise(resolve => setImmediate(resolve));
  const cancel = updates.at(-1).cancel;
  cancel(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(updates.map(item => item.stage), ['waiting', 'checking', 'cancelling', 'waiting']);
  assert.equal(updates.at(-1).cancel, undefined);
  assert.equal(native.listeners.size, 1);
  native.emit({ type: 'file-result', requestId: 'draft', ok: true, result: document });
  assert.deepEqual(await pending, document);
  cancel(); t.mock.timers.tick(10000);
  assert.deepEqual(probes, ['save-status', 'save-status', 'cancel-save-selection']);
  assert.equal(native.sent.length, 1); assert.equal(native.listeners.size, 0);
});

test('a terminal receipt with changed encoded content requires verification, without another write', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge();
  const pending = saveNativeFile(native, { operation: 'save', source: {}, content: 'text' }, 'draft', {
    async inspect() { return { state: 'terminal', ok: true, result: document,
      submittedContentDigest: 'a'.repeat(64), savedContentDigest: 'b'.repeat(64) }; },
    update() { assert.fail('terminal receipt cannot become progress'); },
  });
  t.mock.timers.tick(2000);
  await assert.rejects(pending, error => error.code === 'save-result-unconfirmed' &&
    error.outputOutcome === 'committed-unverified' && error.requestId === 'draft' && error.outputPath === document.filePath);
  assert.equal(native.sent.length, 1); assert.equal(native.listeners.size, 0);
});

test('an untyped caller cannot abandon an in-flight save with a read signal', async () => {
  const native = bridge(); const controller = new AbortController();
  const pending = requestNativeFile(native, { operation: 'save', path: 'a.md', content: '', expectedVersion: 'v1' }, controller.signal);
  controller.abort();
  assert.equal(native.listeners.size, 1);
  assert.equal(native.sent.length, 1);
  native.emit({ type: 'file-result', requestId: native.sent[0].requestId, ok: true, result: document });
  assert.deepEqual(await pending, document);
  assert.equal(native.listeners.size, 0);
});
