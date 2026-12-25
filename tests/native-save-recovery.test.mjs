import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-save-recovery-'));
after(() => { const relative = path.relative(os.tmpdir(), root); if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe temporary path'); fs.rmSync(root, { recursive: true, force: true }); });
const compiledModules = new Set();
function compile(name) {
  if (compiledModules.has(name)) return;
  compiledModules.add(name);
  const compiled = ts.transpileModule(fs.readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/from '(\.\/([\w-]+))'/g,(_match,relative,dependency)=>{compile(dependency);return `from '${relative}.mjs'`;});
  fs.writeFileSync(path.join(root, name + '.mjs'), compiled);
}
compile('native-save-recovery');
const { recoverOriginalSave, saveContentDigest } = await import(pathToFileURL(path.join(root, 'native-save-recovery.mjs')));
const { restoreNativeSources, markNativeSourceWriteUnconfirmed, nativeSourceWriteContext, beginNativeSourceClose } = await import(pathToFileURL(path.join(root, 'native-sources.mjs')));
const { NativeFileError } = await import(pathToFileURL(path.join(root, 'native-files.mjs')));
const { isNativeFileResult } = await import(pathToFileURL(path.join(root, 'native-file-contract.mjs')));

async function fixture() {
  const listeners = new Set();
  const state = { protocol: 1, hostSessionId: 'host', frontendEpoch: 'bootstrap', acceptedSequence: 0, revision: 0, restored: false, manifestComplete: false, catalogComplete: false, replacementReady: false, ownerCount: 0, pathCount: 0, unknownCount: 0, pendingCount: 0, adoptedCount: 0, gaps: ['unverified-native-io'] };
  const actor = { sent: [], receipt: null, read: null, durable: [], commits: 0, heldAck: null, holdAck: false, heldStatus: null, holdStatus: false };
  const bridge = {
    addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f),
    emit: data => listeners.forEach(f => f({ data })),
    postMessage: wire => {
      const source = wire.startsWith('source:'); const request = JSON.parse(wire.slice(source ? 7 : 5));
      actor.sent.push({ channel: source ? 'source' : 'file', ...request });
      queueMicrotask(() => {
        if (source) {
          if (request.operation === 'begin-restore') { state.frontendEpoch = request.frontendEpoch; state.restored = false; state.acceptedSequence = 0; }
          if (request.operation === 'sync') { state.restored = true; state.acceptedSequence = request.sequence; }
          bridge.emit({ type: 'source-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: 'host', ok: true, error: null, result: { ...state } });
          return;
        }
        let result;
        if (request.operation === 'save-status') {
          result = actor.receipt;
          if (actor.holdStatus) { actor.heldStatus = () => bridge.emit({ type: 'file-result', requestId: request.requestId, ok: true, result, error: null }); return; }
        }
        else if (request.operation === 'save-ack') {
          result = { content: '', acknowledged: true };
          if (actor.holdAck) { actor.heldAck = () => bridge.emit({ type: 'file-result', requestId: request.requestId, ok: true, result, error: null }); return; }
        } else if (request.operation === 'read') result = actor.read;
        else throw new Error('Recovery attempted a file write: ' + request.operation);
        bridge.emit({ type: 'file-result', requestId: request.requestId, ok: true, result, error: null });
      });
    },
  };
  await restoreNativeSources(bridge, { owners: [], complete: true });
  const identity = { originalRequestId: 'original-1', hostSessionId: 'host', frontendEpoch: state.frontendEpoch, ownerId: 'doc-one' };
  const target = { id: 'doc-one', name: 'one.md', origin: '本地导入', addedAt: 1, content: 'old', draft: 'new', filePath: 'D:/one.md', fileVersion: 'v1', assetRoot: 'D:/' };
  const original = { identity, target, text: 'new', submittedDigest: await saveContentDigest('new') };
  const ticket = { token: 'token-1', epoch: identity.frontendEpoch, path: 'D:/one.md', ownerId: 'native-reservation', documentOwner: identity.ownerId };
  const metadata = { name: 'one.md', filePath: 'D:/one.md', assetRoot: 'D:/', fileVersion: 'v2', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown', recoveryPath: null,
    sourceToken: ticket.token, sourceEpoch: ticket.epoch, sourceOwner: ticket.ownerId, sourceHostSessionId: identity.hostSessionId };
  const receipt = { ...identity, state: 'terminal', submittedContentDigest: original.submittedDigest, savedContentDigest: original.submittedDigest, ok: true, result: metadata, source: ticket, code: null, errorTruncated: false, error: null, recoveryPath: null, outputPath: null, outputOutcome: null };
  actor.receipt = receipt;
  markNativeSourceWriteUnconfirmed(bridge, identity);
  const handlers = { current: () => target, commit: async (_target, saved) => { actor.commits++; actor.durable.push({ ...saved }); return { ...target, ...saved, draft: undefined }; }, protectDrafts: async () => { actor.durable.push('draft-protected'); }, keepUnknown: async (_target, pending) => { actor.durable.push(pending); } };
  return { actor, bridge, original, receipt, handlers };
}
const noWrites = actor => assert.equal(actor.sent.some(frame => frame.channel === 'file' && ['save', 'save-as'].includes(frame.operation)), false);

void test('history failure retains the original receipt; durable retry resumes without adopting or writing twice and acknowledges last', async () => {
  const f=await fixture();let attempts=0,resumes=0;
  const handlers={...f.handlers,resume:async(_target,saved)=>{resumes++;return {...f.original.target,...saved,draft:'later manual draft'};},history:async event=>{
    assert.equal(event.phase,'commit');assert.equal(event.original,f.original);assert.equal(event.document.content,'new');
    assert.equal(f.actor.sent.some(frame=>frame.operation==='save-ack'),false);
    if(++attempts===1)throw new Error('history-io');
    return {...event.document,plainHistory:{schema:1,entries:[]}};
  }};
  await assert.rejects(recoverOriginalSave(f.bridge,f.original,handlers),error=>error.code==='save-history-unconfirmed'&&error.outputOutcome==='committed-unverified'&&error.cause.message==='history-io');
  assert.equal(f.original.sourceAdopted,true);assert.equal(f.actor.commits,1);
  assert.equal(f.actor.sent.some(frame=>frame.operation==='save-ack'),false);
  const result=await recoverOriginalSave(f.bridge,f.original,handlers);
  assert.equal(result.state,'saved');assert.equal(result.document.draft,'later manual draft');assert.equal(resumes,1);assert.equal(f.actor.commits,1);
  assert.equal(f.actor.sent.filter(frame=>frame.operation==='save-ack').length,1);noWrites(f.actor);
});
void test('only a trusted non-commit clears the history candidate before acknowledgement; unknown or in-flight never confirms history',async()=>{
  const f=await fixture();let calls=0;
  f.actor.receipt={...f.receipt,ok:false,result:null,source:null,savedContentDigest:null,code:'cancelled',outputOutcome:'not-committed'};
  await recoverOriginalSave(f.bridge,f.original,{...f.handlers,history:async event=>{
    calls++;assert.equal(event.phase,'not-committed');assert.equal(f.actor.sent.some(frame=>frame.operation==='save-ack'),false);
  }});
  assert.equal(calls,1);noWrites(f.actor);
  const unknown=await fixture();unknown.actor.receipt={...unknown.receipt,state:'in-flight',ok:null,result:null,source:null,savedContentDigest:null};
  await recoverOriginalSave(unknown.bridge,unknown.original,{...unknown.handlers,history:async()=>{throw new Error('unexpected-history');}});
  unknown.actor.receipt={...unknown.receipt,ok:false,result:null,savedContentDigest:null,code:'io-error',outputPath:'D:/unknown.md',outputOutcome:'unknown'};
  await recoverOriginalSave(unknown.bridge,unknown.original,{...unknown.handlers,history:async()=>{throw new Error('unexpected-history');}});noWrites(unknown.actor);
});

void test('a terminal success recovers the original content and permits close without another write', async () => {
  const f = await fixture();
  await assert.rejects(nativeSourceWriteContext(f.bridge, 'other', false), e => e.code === 'source-unconfirmed');
  const result = await recoverOriginalSave(f.bridge, f.original, f.handlers);
  assert.equal(result.state, 'saved'); assert.equal(result.document.content, 'new'); assert.equal(f.actor.commits, 1);
  assert.deepEqual(f.actor.sent.filter(frame => frame.channel === 'file').map(frame => frame.operation), ['save-status', 'save-ack']);
  await beginNativeSourceClose(f.bridge).flush(); noWrites(f.actor);
});

void test('in-flight and absent receipts retain the guard until a later exact terminal receipt', async () => {
  const f = await fixture();
  f.actor.receipt = { ...f.receipt, state: 'in-flight', ok: null, result: null, source: null, savedContentDigest: null };
  assert.equal((await recoverOriginalSave(f.bridge, f.original, f.handlers)).state, 'in-flight');
  f.actor.receipt = { ...f.actor.receipt, state: 'unknown', submittedContentDigest: null };
  assert.equal((await recoverOriginalSave(f.bridge, f.original, f.handlers)).state, 'unknown');
  assert.equal(f.actor.commits, 0); assert.equal(f.actor.sent.some(frame => frame.operation === 'save-ack'), false);
  await assert.rejects(nativeSourceWriteContext(f.bridge, 'other', false), e => e.code === 'source-unconfirmed');
  f.actor.receipt = f.receipt;
  assert.equal((await recoverOriginalSave(f.bridge, f.original, f.handlers)).state, 'saved'); noWrites(f.actor);
});

void test('foreign identity or submitted digest cannot clear a writer or invoke preservation', async () => {
  for (const patch of [{ originalRequestId: 'other' }, { hostSessionId: 'old-host' }, { frontendEpoch: 'old-epoch', result: null, source: null, ok: false, code: 'io-error', savedContentDigest: null }, { ownerId: 'other' }, { submittedContentDigest: 'a'.repeat(64) }]) {
    const f = await fixture(); f.actor.receipt = { ...f.receipt, ...patch };
    await assert.rejects(recoverOriginalSave(f.bridge, f.original, f.handlers));
    assert.equal(f.actor.durable.length, 0);
    await assert.rejects(nativeSourceWriteContext(f.bridge, 'other', false), e => e.code === 'source-unconfirmed'); noWrites(f.actor);
  }
});

void test('a terminal non-commit preserves the draft before acknowledgement and permits an explicit later save', async () => {
  const f = await fixture();
  f.actor.receipt = { ...f.receipt, ok: false, result: null, source: null, savedContentDigest: null, code: 'cancelled', outputOutcome: 'not-committed' };
  let barrierFinished = false;
  const result = await recoverOriginalSave(f.bridge, f.original, { ...f.handlers, protectDrafts: async () => {
    assert.equal(f.actor.sent.some(frame => frame.operation === 'save-ack'), false);
    barrierFinished = true;
  } });
  assert.equal(result.state, 'not-committed'); assert.equal(barrierFinished, true); assert.equal(f.actor.commits, 0);
  assert.equal(f.actor.sent.filter(frame => frame.operation === 'save-ack').length, 1);
  await nativeSourceWriteContext(f.bridge, 'doc-one', false); await beginNativeSourceClose(f.bridge).flush(); noWrites(f.actor);
});

void test('a terminal unknown outcome requires a durable target quarantine and preserves independent writers', async () => {
  const f = await fixture();
  const other = { ...f.original.identity, originalRequestId: 'independent', ownerId: 'other' };
  markNativeSourceWriteUnconfirmed(f.bridge, other);
  f.actor.receipt = { ...f.receipt, ok: false, result: null, savedContentDigest: null, code: 'io-error', error: 'uncertain', outputPath: 'D:/uncertain.md', outputOutcome: 'unknown' };
  const result = await recoverOriginalSave(f.bridge, f.original, f.handlers);
  assert.equal(result.state, 'retained-unknown');
  assert.deepEqual(f.actor.durable[0], { requestId: 'original-1', hostSessionId: 'host', frontendEpoch: f.original.identity.frontendEpoch, ownerId: 'doc-one', targetPath: 'D:/uncertain.md', submittedDigest: f.original.submittedDigest, outcome: 'unknown' });
  await assert.rejects(nativeSourceWriteContext(f.bridge, 'third', false), e => e.code === 'source-unconfirmed');
  const lease = beginNativeSourceClose(f.bridge); await assert.rejects(lease.flush(), e => e.code === 'source-unconfirmed'); lease.release(); noWrites(f.actor);
});

void test('a failed draft barrier never clears the guard; only a pre-adoption failure may be retried', async () => {
  const f = await fixture(); f.actor.receipt = { ...f.receipt, ok: false, result: null, savedContentDigest: null, code: 'io-error', outputPath: 'D:/uncertain.md', outputOutcome: 'unknown' };
  const error = new NativeFileError('quota-exceeded'); error.saveStage = 'prepare';
  await assert.rejects(recoverOriginalSave(f.bridge, f.original, { ...f.handlers, keepUnknown: async () => { throw error; } }));
  await assert.rejects(nativeSourceWriteContext(f.bridge, 'other', false), e => e.code === 'source-unconfirmed');
  assert.equal(f.actor.sent.some(frame => frame.operation === 'save-ack'), false);
  assert.equal((await recoverOriginalSave(f.bridge, f.original, f.handlers)).state, 'retained-unknown');
  await beginNativeSourceClose(f.bridge).flush(); noWrites(f.actor);
});

void test('codec-normalized content is read only at the exact terminal version and digest', async () => {
  const f = await fixture(); f.original.text = '\ufeffnew'; f.original.submittedDigest = await saveContentDigest(f.original.text);
  f.actor.receipt = { ...f.receipt, submittedContentDigest: f.original.submittedDigest, savedContentDigest: await saveContentDigest('new') };
  f.actor.read = { ...f.receipt.result, content: 'new' };
  assert.equal((await recoverOriginalSave(f.bridge, f.original, f.handlers)).document.content, 'new');
  assert.equal(f.actor.sent.filter(frame => frame.operation === 'read').length, 1); noWrites(f.actor);
  const stale = await fixture(); stale.original.text = '\ufeffnew'; stale.original.submittedDigest = await saveContentDigest(stale.original.text);
  stale.actor.receipt = { ...stale.receipt, submittedContentDigest: stale.original.submittedDigest };
  stale.actor.read = { ...stale.receipt.result, content: 'new', fileVersion: 'external-version' };
  await assert.rejects(recoverOriginalSave(stale.bridge, stale.original, stale.handlers), e => e.code === 'save-receipt-target-changed');
  assert.equal(stale.actor.commits, 0); noWrites(stale.actor);
});

void test('a generic unknown source decision is never cleared by a terminal ordinary save', async () => {
  const f = await fixture(); markNativeSourceWriteUnconfirmed(f.bridge);
  await recoverOriginalSave(f.bridge, f.original, f.handlers);
  await assert.rejects(beginNativeSourceClose(f.bridge).flush(), e => e.code === 'source-unconfirmed'); noWrites(f.actor);
});

void test('receipt schema rejects a ticket for a different path before it can be adopted', async () => {
  const f = await fixture();
  assert.equal(isNativeFileResult('save-status', f.receipt), true);
  assert.equal(isNativeFileResult('save-status', { ...f.receipt, result: { ...f.receipt.result, filePath: 'D:/wrong.md' } }), false);
});

void test('confirmed adoption resumes metadata only; an unknown adoption is never replayed', async () => {
  const f = await fixture(); f.original.consumptionStarted = true; f.original.sourceAdopted = true;
  let resumed = 0;
  assert.equal((await recoverOriginalSave(f.bridge, f.original, { ...f.handlers, commit: async () => { throw new Error('adopt replay'); }, resume: async (target, saved) => { resumed++; return { ...target, ...saved, draft: undefined }; } })).state, 'saved');
  assert.equal(resumed, 1); assert.equal(f.actor.commits, 0); noWrites(f.actor);
  const unknown = await fixture(); unknown.original.consumptionStarted = true;
  await assert.rejects(recoverOriginalSave(unknown.bridge, unknown.original, { ...unknown.handlers, resume: async () => { throw new Error('unconfirmed adoption resumed'); } }), e => e.code === 'save-association-needs-review');
  assert.equal(unknown.actor.commits, 0);
  await assert.rejects(nativeSourceWriteContext(unknown.bridge, 'other', false), e => e.code === 'source-unconfirmed'); noWrites(unknown.actor);
});

void test('a failure after confirmed unknown-target adoption resumes preservation without sending its ticket twice', async () => {
  const f = await fixture(); f.actor.receipt = { ...f.receipt, ok: false, result: null, savedContentDigest: null, code: 'io-error', outputPath: 'D:/uncertain.md', outputOutcome: 'unknown' };
  const error = new NativeFileError('source-handoff-conflict'); error.saveStage = 'reconcile'; error.sourceAdopted = true;
  let tickets = 0;
  await assert.rejects(recoverOriginalSave(f.bridge, f.original, { ...f.handlers, keepUnknown: async (_target, _pending, ticket) => { assert.ok(ticket); tickets++; throw error; } }));
  assert.equal(f.actor.sent.some(frame => frame.operation === 'save-ack'), false);
  assert.equal((await recoverOriginalSave(f.bridge, f.original, { ...f.handlers, keepUnknown: async (_target, pending, ticket) => { assert.equal(ticket, undefined); f.actor.durable.push(pending); } })).state, 'retained-unknown');
  assert.equal(tickets, 1); noWrites(f.actor);
});

void test('late query and acknowledgement replies never replay a write or undo accepted durability', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(); f.actor.holdStatus = true;
  const querying = recoverOriginalSave(f.bridge, f.original, f.handlers);
  const unavailable = assert.rejects(querying, e => e.code === 'save-receipt-unavailable');
  for (let index = 0; index < 20; index++) await Promise.resolve();
  assert.equal(typeof f.actor.heldStatus, 'function');
  t.mock.timers.tick(3000); await unavailable;
  f.actor.heldStatus();
  await assert.rejects(nativeSourceWriteContext(f.bridge, 'other', false), e => e.code === 'source-unconfirmed');
  f.actor.holdStatus = false; f.actor.holdAck = true;
  const recovering = recoverOriginalSave(f.bridge, f.original, f.handlers);
  for (let index = 0; index < 30; index++) await Promise.resolve();
  assert.equal(typeof f.actor.heldAck, 'function');
  t.mock.timers.tick(3000);
  assert.equal((await recovering).state, 'saved');
  f.actor.heldAck();
  assert.equal(f.actor.commits, 1); await beginNativeSourceClose(f.bridge).flush(); noWrites(f.actor);
});
