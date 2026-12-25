import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-output-contract-'));
after(() => {
  const relative = path.relative(os.tmpdir(), temporary);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe test cleanup');
  fs.rmSync(temporary, { recursive: true, force: true });
});
for (const name of ['native-output-contract', 'native-output']) {
  const source = fs.readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replaceAll("'./native-output-contract'", "'./native-output-contract.mjs'");
  fs.writeFileSync(path.join(temporary, name + '.mjs'), compiled);
}
const { NativeOutputSession, beginNativeOutputClose } = await import(pathToFileURL(path.join(temporary, 'native-output.mjs')));
const { OUTPUT_LIMITS, OUTPUT_OPERATIONS, isOutputRequest } = await import(pathToFileURL(path.join(temporary, 'native-output-contract.mjs')));
const capabilities = { protocol: 1, hostSessionId: 'host-one', operations: [...OUTPUT_OPERATIONS], formats: ['docx'], ...OUTPUT_LIMITS };
const context = { taskId: 'task-one', epoch: 0, snapshotKey: 'snapshot-one', documentId: 'human-document', side: 'left', format: 'docx', byteLength: 32, byteVersion: 'a'.repeat(64) };
const intent = { artifactId: 'artifact-one', snapshotKey: 'snapshot-one', commitKey: 'save-one', suggestedName: 'human.docx', sourcePaths: ['D:/human.md'], occupiedPaths: ['D:/other.md'] };
const terminal = { commitKey: 'save-one', artifactId: 'artifact-one', snapshotKey: 'snapshot-one', byteLength: 32, byteVersion: 'a'.repeat(64), phase: 'terminal', outcome: 'committed', outputPath: 'D:/out.docx' };
function bridge(autoCapabilities = true) {
  const listeners = new Set(), sent = [];
  const native = { listeners, sent,
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    postMessage(wire) {
      assert.ok(wire.startsWith('output:'));
      const request = JSON.parse(wire.slice(7)); sent.push(request);
      if (autoCapabilities && request.operation === 'capabilities') native.reply(request, capabilities);
    },
    emit(value) { for (const listener of listeners) listener({ data: value }); },
    reply(request, result, extra = {}) { native.emit({ type: 'output-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: 'host-one', ok: true, result, error: null, ...extra }); },
  };
  return native;
}
async function begin(session, native) {
  const pending = session.request('begin', { context });
  native.reply(native.sent.at(-1), { uploadToken: 'upload-one', nextOffset: 0, context: Object.fromEntries(Object.entries(context).reverse()) });
  return pending;
}

test('old or incompatible host cannot silently accept binary output; capability wait is bounded', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = bridge(false);
  const pending = NativeOutputSession.connect(old);
  t.mock.timers.tick(3001);
  await assert.rejects(pending, error => error.code === 'output-unavailable');
  assert.equal(old.listeners.size, 0); assert.equal(old.sent.length, 1);
  const incompatible = bridge(false);
  const checking = NativeOutputSession.connect(incompatible);
  incompatible.reply(incompatible.sent[0], { ...capabilities, formats: ['pdf'] });
  await assert.rejects(checking, error => error.code === 'output-unavailable');
  assert.equal(incompatible.listeners.size, 0);
});

test('binary chunks are bounded and canonical; accepted mutations retain observation despite caller abort or long waiting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge(), session = await NativeOutputSession.connect(native);
  await begin(session, native);
  assert.equal(isOutputRequest('write', { uploadToken: 'u', offset: 0, base64: 'AB==' }), false);
  assert.equal(isOutputRequest('write', { uploadToken: 'u', offset: 0, base64: 'AAB=' }), false);
  assert.equal(isOutputRequest('write', { uploadToken: 'u', offset: 0, base64: Buffer.alloc(OUTPUT_LIMITS.maxChunkBytes + 1).toString('base64') }), false);
  const abort = new AbortController();
  const pending = session.request('write', { uploadToken: 'upload-one', offset: 0, base64: Buffer.from([0, 255, 128, 10]).toString('base64') }, abort.signal);
  let settled = false; void pending.then(() => { settled = true; });
  abort.abort(); t.mock.timers.tick(60000); await Promise.resolve();
  assert.equal(settled, false);
  native.reply(native.sent.at(-1), { uploadToken: 'upload-one', nextOffset: 4 });
  assert.equal((await pending).nextOffset, 4);
  const sealing = session.request('seal', { uploadToken: 'upload-one' });
  native.reply(native.sent.at(-1), { artifactId: 'artifact-one', context: { ...context, documentId: 'other-document' }, format: 'docx', byteLength: context.byteLength, byteVersion: context.byteVersion });
  await assert.rejects(sealing, error => error.code === 'output-context-mismatch');
  session.dispose(); assert.equal(native.listeners.size, 0);
});

test('same save intent coalesces, fixed arguments survive caller edits, and authoritative status reconciles a lost commit acknowledgement', async () => {
  const native = bridge(), session = await NativeOutputSession.connect(native);
  const mutable = structuredClone(intent);
  const first = session.request('commit', mutable);
  mutable.sourcePaths.push('D:/later.md');
  const second = session.request('commit', Object.fromEntries(Object.entries(intent).reverse()));
  assert.equal(first, second);
  assert.equal(native.sent.filter(request => request.operation === 'commit').length, 1);
  assert.deepEqual(native.sent.at(-1).sourcePaths, intent.sourcePaths);
  assert.throws(() => session.dispose(), error => error.code === 'output-pending');
  const querying = session.request('status', { commitKey: 'save-one' });
  native.reply(native.sent.at(-1), terminal);
  assert.deepEqual(await querying, terminal);
  assert.deepEqual(await first, terminal); assert.deepEqual(await second, terminal);
  await session.flush(); session.dispose(); assert.equal(native.listeners.size, 0);
});

test('in-progress or unconfirmed commits block flush and dispose; changed intent cannot reuse a key', async () => {
  const native = bridge(), session = await NativeOutputSession.connect(native);
  const saving = session.request('commit', intent);
  native.reply(native.sent.at(-1), { ...terminal, phase: 'selecting', outcome: null, outputPath: null });
  await saving;
  await assert.rejects(session.flush(), error => error.code === 'output-unconfirmed-commit');
  assert.throws(() => session.dispose(), error => error.code === 'output-unconfirmed-commit');
  const sent = native.sent.length;
  await assert.rejects(session.request('commit', { ...intent, suggestedName: 'different.docx' }), error => error.code === 'output-commit-key-conflict');
  assert.equal(native.sent.length, sent);
  const query = session.request('status', { commitKey: 'save-one' }); native.reply(native.sent.at(-1), terminal); await query;
  await session.flush(); session.dispose();
});

test('malformed or wrong-session write replies preserve unknown intent and never cause automatic re-dispatch', async () => {
  const native = bridge(), session = await NativeOutputSession.connect(native);
  const saving = session.request('commit', intent);
  native.reply(native.sent.at(-1), terminal, { unexpected: 'reject this envelope' });
  await assert.rejects(saving, error => error.outcome === 'unknown');
  await assert.rejects(session.request('commit', intent), error => error.outcome === 'unknown');
  assert.equal(native.sent.filter(request => request.operation === 'commit').length, 1);
  await assert.rejects(session.flush(), error => error.outcome === 'unknown');
  const foreign = session.request('status', { commitKey: 'save-one' });
  native.reply(native.sent.at(-1), terminal, { hostSessionId: 'different-host' });
  await assert.rejects(foreign, error => error.code === 'output-session-or-result-mismatch');
  const checked = session.request('status', { commitKey: 'save-one' }); native.reply(native.sent.at(-1), terminal); await checked;
  await session.flush(); session.dispose();
});

test('stale close leases cannot resume newer admission pauses and read cancellation leaves writes observed', async () => {
  const native = bridge(), session = await NativeOutputSession.connect(native);
  const old = session.pauseAdmission(), current = session.pauseAdmission(); old();
  await assert.rejects(session.request('begin', { context }), error => error.code === 'output-closing');
  current(); await begin(session, native);
  const abort = new AbortController();
  const query = session.request('status', { commitKey: 'unused' }, abort.signal);
  abort.abort(); await assert.rejects(query, error => error.code === 'cancelled');
  session.dispose(); assert.equal(native.listeners.size, 0);
});

test('global output close owns existing sessions and rejects a capability connection that finishes after sealing', async () => {
  const late = bridge(false), connecting = NativeOutputSession.connect(late);
  const gate = beginNativeOutputClose(late);
  late.reply(late.sent[0], capabilities);
  await assert.rejects(connecting, error => error.code === 'output-closing');
  await gate.flush(); assert.equal(late.listeners.size, 0);
  await assert.rejects(NativeOutputSession.connect(late), error => error.code === 'output-closing');
  gate.release();
  const reopened = NativeOutputSession.connect(late); late.reply(late.sent.at(-1), capabilities);
  const session = await reopened;
  const pending = session.request('commit', intent);
  const old = beginNativeOutputClose(late), current = beginNativeOutputClose(late); old.release();
  await assert.rejects(session.request('begin', { context }), error => error.code === 'output-closing');
  let drained = false; const draining = current.flush().then(() => { drained = true; });
  await Promise.resolve(); assert.equal(drained, false);
  late.reply(late.sent.find(request => request.operation === 'commit'), { ...terminal, cleanupCode: null });
  await pending; await draining; assert.equal(drained, true);
  current.release(); await begin(session, late); session.dispose();
  assert.equal(late.listeners.size, 0);
});
