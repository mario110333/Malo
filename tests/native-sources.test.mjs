import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../lib/native-sources.ts', import.meta.url), 'utf8');
const contract = ts.transpileModule(readFileSync(new URL('../lib/native-file-contract.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const contractUrl = 'data:text/javascript;base64,' + Buffer.from(contract).toString('base64');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace("'./native-file-contract'", JSON.stringify(contractUrl));
const { restoreNativeSources, settleNativeSource, beginNativeSourceClose, matchesNativeSource, readNativeSourceDocument, pickNativeSourceDocument, syncPersistedNativeSources, markNativeSourceReadReady, nativeSourceWriteContext, markNativeSourceWriteUnconfirmed } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const empty = { owners: [], complete: true };
const state = { protocol: 1, hostSessionId: 'host', frontendEpoch: 'bootstrap', acceptedSequence: 0, revision: 0, restored: false, manifestComplete: false, catalogComplete: false, replacementReady: false, ownerCount: 0, pathCount: 0, unknownCount: 0, pendingCount: 0, adoptedCount: 0, gaps: ['remaining-routes'] };
const turn = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
function bridge() {
  const listeners = new Set(), sent = [];
  return {
    sent, addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn),
    postMessage(wire) { assert.ok(wire.startsWith('source:')); sent.push(JSON.parse(wire.slice(7))); },
    reply(request, patch = {}, envelope = {}) { for (const fn of listeners) fn({ data: { type: 'source-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: 'host', ok: true, error: null, result: { ...state, frontendEpoch: request.frontendEpoch ?? 'bootstrap', ...patch }, ...envelope } }); },
  };
}
async function ready(native, pending) {
  native.reply(native.sent[0]); await turn();
  assert.equal(native.sent[1].operation, 'begin-restore'); native.reply(native.sent[1]); await turn();
  assert.equal(native.sent[2].operation, 'sync'); native.reply(native.sent[2], { restored: true, acceptedSequence: 1 });
  return pending;
}

test('an unconfirmed write blocks a new write context even after metadata sync is confirmed', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  assert.equal((await nativeSourceWriteContext(native, 'document-owner', false)).ownerId, 'document-owner');
  markNativeSourceWriteUnconfirmed(native);
  const before = native.sent.length;
  await assert.rejects(nativeSourceWriteContext(native, 'document-owner', false), error => error.code === 'source-unconfirmed');
  assert.equal(native.sent.length, before);
  const sync = syncPersistedNativeSources(native, empty, []); await turn();
  native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 2 }); await sync;
  await assert.rejects(nativeSourceWriteContext(native, 'document-owner', false), error => error.code === 'source-unconfirmed');
});
test('cold restoration freezes complete metadata before yielding and waits for its own native acknowledgement', async () => {
  const native = bridge(), input = { owners: [{ ownerId: 'hidden-unloaded', paths: [{ ref: 'document', kind: 'document', path: 'D:\\cold.md' }], unknown: ['assets-unverified'] }], complete: false };
  const pending = restoreNativeSources(native, input); input.owners.length = 0;
  native.reply(native.sent[0]); await turn(); native.reply(native.sent[1]); await turn();
  const sync = native.sent[2]; assert.equal(sync.owners[0].ownerId, 'hidden-unloaded'); assert.equal(sync.complete, false);
  assert.equal(sync.sequence, 1); assert.notEqual(sync.frontendEpoch, 'bootstrap');
  let done = false; void pending.then(() => { done = true; }); await turn(); assert.equal(done, false);
  native.reply(sync, { restored: true, unknownCount: 1, acceptedSequence: 1 }); assert.equal((await pending).restored, true);
});
test('accepted settlement remains observed through close and late rejects; cancel close restores sync admission', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  const ticket = { sourceToken: 'native-token', sourceEpoch: 'bootstrap', sourceOwner: 'native-owner', sourceHostSessionId: 'host' };
  assert.equal(matchesNativeSource(native, ticket), true);
  const adopting = settleNativeSource(native, ticket, 'real-document-owner', 'adopt');
  const lease = beginNativeSourceClose(native); let closed = false;
  const flushing = lease.flush().then(() => { closed = true; }); await turn();
  assert.equal(closed, false); const request = native.sent.at(-1);
  assert.equal(request.reservationOwner, 'native-owner'); assert.equal(request.ownerId, 'real-document-owner');
  await assert.rejects(restoreNativeSources(native, empty), error => error.code === 'source-closing');
  native.reply(request, { adoptedCount: 1 }); await adopting; await flushing;
  const rejecting = settleNativeSource(native, { ...ticket, sourceToken: 'late-token' }, 'native-owner', 'reject'); await turn();
  assert.equal(native.sent.at(-1).decision, 'reject'); native.reply(native.sent.at(-1)); await rejecting;
  lease.release(); const restored = restoreNativeSources(native, empty); await turn();
  native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 2 }); await restored;
});
test('old host read timeout does not claim restoration or prevent safe close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge(), pending = restoreNativeSources(native, empty);
  t.mock.timers.tick(3001); await assert.rejects(pending, error => error.code === 'source-unavailable');
  assert.equal(native.sent.length, 1); await beginNativeSourceClose(native).flush();
});
test('unknown mutation reply is never ready and blocks close without automatically repeating writes', async () => {
  const native = bridge(), pending = restoreNativeSources(native, empty);
  native.reply(native.sent[0]); await turn(); native.reply(native.sent[1]); await turn();
  native.reply(native.sent[2], { replacementReady: true });
  await assert.rejects(pending, error => error.code === 'source-invalid-response');
  await assert.rejects(beginNativeSourceClose(native).flush(), error => error.code === 'source-unconfirmed');
  assert.equal(native.sent.length, 3);
});

const document = { name: 'lazy.md', filePath: 'D:\\lazy.md', assetRoot: 'D:\\', content: '# Loaded', fileVersion: 'version', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' };
const manifest = { owners: [{ ownerId: 'document-owner', paths: [{ ref: 'document', kind: 'document', path: document.filePath }], unknown: ['assets-unverified'] }], complete: false };
function replyRead(native, request) {
  const ticket = { sourceToken: 'read-token', sourceEpoch: request.frontendEpoch, sourceOwner: 'native-read-owner', sourceHostSessionId: 'host' };
  native.reply(request, {}, { result: { state: { ...state, frontendEpoch: request.frontendEpoch, pendingCount: 1 }, document, ticket } });
}
test('read adoption waits for storage and confirmed live manifest before exact claims handoff', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
  let persisted = false, persist;
  const barrier = new Promise(resolve => { persist = resolve; });
  const reading = readNativeSourceDocument(native, { ownerId: 'document-owner', path: document.filePath, interactive: true }, async (value, adopt) => {
    assert.equal(value.content, document.content); await adopt(); await barrier; persisted = true;
    await syncPersistedNativeSources(native, manifest, ['document-owner']); return true;
  });
  await turn(); const request = native.sent.at(-1); assert.equal(request.operation, 'read-document'); replyRead(native, request); await turn();
  const adopting = native.sent.at(-1); assert.equal(adopting.ownerId, 'document-owner'); assert.equal(adopting.reservationOwner, 'native-read-owner'); native.reply(adopting, { adoptedCount: 1 }); await turn();
  assert.equal(native.sent.at(-1).operation, 'settle'); persist(); await turn();
  const sync = native.sent.at(-1); assert.equal(sync.operation, 'sync'); assert.equal(persisted, true); native.reply(sync, { restored: true, acceptedSequence: 2, adoptedCount: 1 }); await turn();
  const claims = native.sent.at(-1); assert.equal(claims.operation, 'claims');
  const claim = { token: 'read-token', epoch: request.frontendEpoch, ownerId: 'native-read-owner', path: document.filePath };
  native.reply(claims, {}, { result: { state: { ...state, frontendEpoch: request.frontendEpoch, restored: true, acceptedSequence: 2 }, claims: [claim], remainingCount: 1, blockedCount: 0 } }); await turn();
  const handoff = native.sent.at(-1); assert.equal(handoff.operation, 'handoff'); assert.deepEqual(handoff.claims, [{ token: claim.token, epoch: claim.epoch, ownerId: claim.ownerId }]); native.reply(handoff, { restored: true, acceptedSequence: 2 }); await turn();
  const emptyClaims = native.sent.at(-1); native.reply(emptyClaims, {}, { result: { state: { ...state, frontendEpoch: request.frontendEpoch, restored: true, acceptedSequence: 2 }, claims: [], remainingCount: 0, blockedCount: 0 } });
  assert.equal(await reading, true); await beginNativeSourceClose(native).flush();
});
test('failed storage after adoption retains the native reference and never sends a manifest or guessed release', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
  const reading = readNativeSourceDocument(native, { ownerId: 'document-owner', path: document.filePath, interactive: true }, async (_, adopt) => { await adopt(); throw new Error('storage-failed'); });
  await turn(); replyRead(native, native.sent.at(-1)); await turn(); native.reply(native.sent.at(-1), { adoptedCount: 1 });
  await assert.rejects(reading, /storage-failed/); assert.equal(native.sent.filter(item => item.operation === 'sync').length, 1);
  assert.deepEqual(native.sent.filter(item => item.operation === 'settle').map(item => item.decision), ['adopt']);
});
test('cancel and timeout retain read observation until the actual native completion, then close can finish', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const timeout of [false, true]) {
    const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
    const controller = new AbortController();
    const reading = readNativeSourceDocument(native, { ownerId: 'document-owner', path: document.filePath, interactive: !timeout }, async () => { throw new Error('late read must not be adopted'); }, controller.signal);
    await turn(); const request = native.sent.at(-1);
    if (timeout) t.mock.timers.tick(10001); else controller.abort();
    await turn(); const cancellation = native.sent.at(-1); assert.equal(cancellation.operation, 'cancel-read'); native.reply(cancellation, { pendingCount: 1 });
    const lease = beginNativeSourceClose(native); let closed = false; const closing = lease.flush().then(() => { closed = true; }); await turn(); assert.equal(closed, false);
    native.reply(request, {}, { ok: false, result: null, error: { code: 'cancelled' } });
    if (timeout) await assert.rejects(reading, error => error.code === 'read-timeout'); else assert.equal(await reading, false);
    await closing; assert.equal(native.sent.filter(item => item.operation === 'settle').length, 0);
  }
});
test('handoff conflict preserves observation without retrying a mutation or repeating the adoption', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  const committing = syncPersistedNativeSources(native, manifest, ['document-owner']); await turn();
  const sync = native.sent.at(-1); native.reply(sync, { restored: true, acceptedSequence: 2, adoptedCount: 1 }); await turn();
  const claims = native.sent.at(-1), epoch = sync.frontendEpoch;
  native.reply(claims, {}, { result: { state: { ...state, frontendEpoch: epoch, restored: true, acceptedSequence: 2 }, claims: [{ token: 'token', epoch, ownerId: 'reservation', path: document.filePath }], remainingCount: 1, blockedCount: 0 } }); await turn();
  native.reply(native.sent.at(-1), {}, { ok: false, result: null, error: { code: 'source-handoff-conflict' } });
  await turn(); const status = native.sent.at(-1); assert.equal(status.operation, 'status'); native.reply(status, { acceptedSequence: 2, adoptedCount: 1 });
  await assert.rejects(committing, error => error.code === 'source-handoff-conflict' && error.observedState.adoptedCount === 1);
  assert.equal(native.sent.filter(item => item.operation === 'handoff').length, 1); assert.equal(native.sent.filter(item => item.operation === 'settle').length, 0);
  const explicitRetry = syncPersistedNativeSources(native, manifest, ['document-owner']); await turn();
  const nextSync = native.sent.at(-1); assert.equal(nextSync.sequence, 3); native.reply(nextSync, { restored: true, acceptedSequence: 3 }); await turn();
  native.reply(native.sent.at(-1), {}, { result: { state: { ...state, frontendEpoch: epoch, restored: true, acceptedSequence: 3 }, claims: [{ token: 'token', epoch, ownerId: 'reservation', path: document.filePath }], remainingCount: 1, blockedCount: 0 } }); await turn();
  native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 3 }); await turn();
  native.reply(native.sent.at(-1), {}, { result: { state: { ...state, frontendEpoch: epoch, restored: true, acceptedSequence: 3 }, claims: [], remainingCount: 0, blockedCount: 0 } });
  await explicitRetry; assert.equal(native.sent.filter(item => item.operation === 'handoff').length, 2);
});
test('a correlated result for another path is rejected with its own ticket before changing the document', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
  const reading = readNativeSourceDocument(native, { ownerId: 'document-owner', path: document.filePath, interactive: true }, async () => { throw new Error('wrong path must not reach the consumer'); });
  await turn(); const request = native.sent.at(-1);
  native.reply(request, {}, { result: { state: { ...state, frontendEpoch: request.frontendEpoch }, document: { ...document, filePath: 'D:\\other.md' }, ticket: { sourceToken: 'read-token', sourceEpoch: request.frontendEpoch, sourceOwner: 'native-read-owner', sourceHostSessionId: 'host' } } }); await turn();
  assert.equal(native.sent.at(-1).decision, 'reject'); assert.equal(native.sent.at(-1).ownerId, 'document-owner'); native.reply(native.sent.at(-1));
  await assert.rejects(reading, error => error.code === 'source-path-mismatch');
});
test('an old sequence or unconfirmed restoration cannot be accepted as the current sync acknowledgement', async () => {
  const native = bridge(), restoring = restoreNativeSources(native, empty);
  native.reply(native.sent[0]); await turn(); native.reply(native.sent[1]); await turn();
  native.reply(native.sent[2], { restored: false, acceptedSequence: 0 });
  await assert.rejects(restoring, error => error.code === 'source-invalid-response');
  await assert.rejects(beginNativeSourceClose(native).flush(), error => error.code === 'source-unconfirmed');
});

const pickedDocument = { ...document, name: 'picked.md', filePath: 'D:\\selected\\picked.md', assetRoot: 'D:\\selected', content: '# Picked source' };
function pickerResult(request) {
  return { state: { ...state, frontendEpoch: request.frontendEpoch, restored: true, acceptedSequence: 1, pendingCount: 1 }, document: pickedDocument,
    ticket: { sourceToken: 'picker-token', sourceEpoch: request.frontendEpoch, sourceOwner: 'native-picker-reservation', sourceHostSessionId: 'host' } };
}
test('picker: exact document owner and selected ticket cross adoption, persisted sync and explicit claims handoff', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
  const selectedManifest = { owners: [{ ownerId: 'real-document-owner', paths: [{ ref: 'document', kind: 'document', path: pickedDocument.filePath }], unknown: ['assets-unverified'] }], complete: false };
  let commit, consumed = 0;
  const persisted = new Promise(resolve => { commit = resolve; });
  const picking = pickNativeSourceDocument(native, 'real-document-owner', async (value, adopt) => {
    consumed++; assert.deepEqual(value, pickedDocument); await adopt(); await persisted;
    await syncPersistedNativeSources(native, selectedManifest, ['real-document-owner']); return true;
  });
  await turn(); const request = native.sent.at(-1);
  assert.deepEqual(Object.keys(request).sort(), ['protocol', 'requestId', 'operation', 'hostSessionId', 'frontendEpoch', 'readKey', 'ownerId', 'interactive'].sort());
  assert.equal(request.operation, 'relink-document'); assert.equal(request.ownerId, 'real-document-owner'); assert.equal(request.hostSessionId, 'host'); assert.equal(request.interactive, true);
  assert.equal(typeof request.readKey, 'string'); assert.ok(request.readKey.length); assert.ok(request.frontendEpoch);
  native.reply({ ...request, requestId: 'foreign-request-id' }, {}, { result: pickerResult(request) }); await turn(); assert.equal(consumed, 0);
  const result = pickerResult(request); native.reply(request, {}, { result }); await turn();
  const adoption = native.sent.at(-1);
  assert.deepEqual({ operation: adoption.operation, ownerId: adoption.ownerId, token: adoption.token, ticketEpoch: adoption.ticketEpoch, reservationOwner: adoption.reservationOwner, hostSessionId: adoption.hostSessionId, frontendEpoch: adoption.frontendEpoch, decision: adoption.decision },
    { operation: 'settle', ownerId: 'real-document-owner', token: result.ticket.sourceToken, ticketEpoch: result.ticket.sourceEpoch, reservationOwner: result.ticket.sourceOwner, hostSessionId: 'host', frontendEpoch: request.frontendEpoch, decision: 'adopt' });
  native.reply(adoption, { restored: true, acceptedSequence: 1, adoptedCount: 1 }); await turn();
  assert.equal(native.sent.at(-1), adoption); commit(); await turn();
  const sync = native.sent.at(-1); assert.equal(sync.operation, 'sync'); assert.deepEqual(sync.owners, selectedManifest.owners);
  native.reply(sync, { restored: true, acceptedSequence: 2, adoptedCount: 1 }); await turn();
  const claims = native.sent.at(-1); assert.equal(claims.operation, 'claims'); assert.equal(claims.ownerId, 'real-document-owner');
  const claim = { token: result.ticket.sourceToken, epoch: result.ticket.sourceEpoch, ownerId: result.ticket.sourceOwner, path: pickedDocument.filePath };
  native.reply(claims, {}, { result: { state: { ...state, frontendEpoch: request.frontendEpoch, restored: true, acceptedSequence: 2, adoptedCount: 1 }, claims: [claim], remainingCount: 1, blockedCount: 0 } }); await turn();
  const handoff = native.sent.at(-1);
  assert.equal(handoff.operation, 'handoff'); assert.equal(handoff.ownerId, 'real-document-owner'); assert.equal(handoff.sequence, 2);
  assert.deepEqual(handoff.claims, [{ token: claim.token, epoch: claim.epoch, ownerId: claim.ownerId }]);
  native.reply(handoff, { restored: true, acceptedSequence: 2 }); await turn();
  const finalClaims = native.sent.at(-1); assert.equal(finalClaims.operation, 'claims');
  native.reply(finalClaims, {}, { result: { state: { ...state, frontendEpoch: request.frontendEpoch, restored: true, acceptedSequence: 2 }, claims: [], remainingCount: 0, blockedCount: 0 } });
  assert.equal(await picking, true); assert.equal(consumed, 1);
  assert.deepEqual(native.sent.map(item => item.operation), ['capabilities', 'begin-restore', 'sync', 'relink-document', 'settle', 'sync', 'claims', 'handoff', 'claims']);
  await beginNativeSourceClose(native).flush();
});
test('picker: user cancellation and owner rejection never guess a settlement, timeout a chooser or retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const code of ['cancelled', 'source-owner']) {
    const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
    let consumed = 0, finished = false;
    const picking = pickNativeSourceDocument(native, 'real-document-owner', async () => { consumed++; return false; });
    const rejected = assert.rejects(picking, error => error.code === code).then(() => { finished = true; });
    await turn(); const request = native.sent.at(-1); t.mock.timers.tick(60000); await turn();
    assert.equal(finished, false); assert.equal(native.sent.at(-1), request);
    native.reply(request, {}, { ok: false, result: null, error: { code } }); await rejected;
    assert.equal(consumed, 0); assert.deepEqual(native.sent.map(item => item.operation), ['capabilities', 'begin-restore', 'sync', 'relink-document']);
    await beginNativeSourceClose(native).flush();
  }
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  const controller = new AbortController();
  const waiting = pickNativeSourceDocument(native, 'real-document-owner', async () => { throw new Error('cancelled ready wait must not consume'); }, controller.signal);
  await turn(); controller.abort(); assert.equal(await waiting, false);
  assert.equal(native.sent.some(item => item.operation === 'relink-document' || item.operation === 'cancel-read'), false);
  await beginNativeSourceClose(native).flush();
});
test('picker: late success after cancellation remains observed and rejects only its exact selected ticket before close', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
  const controller = new AbortController(); let consumed = 0;
  const picking = pickNativeSourceDocument(native, 'real-document-owner', async () => { consumed++; return true; }, controller.signal);
  await turn(); const request = native.sent.at(-1); controller.abort(); controller.abort(); await turn();
  const cancellation = native.sent.at(-1);
  assert.equal(cancellation.operation, 'cancel-read'); assert.equal(cancellation.readKey, request.readKey); assert.equal(cancellation.ownerId, request.ownerId); assert.equal(cancellation.frontendEpoch, request.frontendEpoch);
  native.reply(cancellation, { restored: true, acceptedSequence: 1, pendingCount: 1 });
  let closed = false; const close = beginNativeSourceClose(native).flush().then(() => { closed = true; }); await turn(); assert.equal(closed, false);
  const result = pickerResult(request); native.reply(request, {}, { result }); await turn();
  const rejection = native.sent.at(-1);
  assert.equal(rejection.operation, 'settle'); assert.equal(rejection.decision, 'reject'); assert.equal(rejection.ownerId, 'real-document-owner');
  assert.equal(rejection.token, result.ticket.sourceToken); assert.equal(rejection.ticketEpoch, result.ticket.sourceEpoch); assert.equal(rejection.reservationOwner, result.ticket.sourceOwner);
  assert.equal(closed, false); native.reply(rejection, { restored: true, acceptedSequence: 1 });
  assert.equal(await picking, false); await close; assert.equal(closed, true); assert.equal(consumed, 0);
  assert.equal(native.sent.filter(item => item.operation === 'cancel-read').length, 1);
  assert.equal(native.sent.filter(item => item.operation === 'settle').length, 1);
});
test('picker: cancellation after an adoption decision does not send a guessed reject or cancel that decision', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
  const controller = new AbortController();
  const picking = pickNativeSourceDocument(native, 'real-document-owner', async (_, adopt) => { await adopt(); return true; }, controller.signal);
  await turn(); const request = native.sent.at(-1); native.reply(request, {}, { result: pickerResult(request) }); await turn();
  const adoption = native.sent.at(-1); assert.equal(adoption.decision, 'adopt'); controller.abort(); await turn();
  assert.equal(native.sent.at(-1), adoption); native.reply(adoption, { restored: true, acceptedSequence: 1, adoptedCount: 1 });
  assert.equal(await picking, true);
  assert.deepEqual(native.sent.filter(item => item.operation === 'settle').map(item => item.decision), ['adopt']);
  assert.equal(native.sent.some(item => item.operation === 'cancel-read'), false);
  await beginNativeSourceClose(native).flush();
});
test('picker: malformed or foreign host epoch and operation replies cannot reach the consumer or create a guessed settlement', async () => {
  const cases = [
    { name: 'envelope-host', envelope: { hostSessionId: 'foreign-host' } },
    { name: 'state-host', mutate: result => { result.state.hostSessionId = 'foreign-host'; result.ticket.sourceHostSessionId = 'foreign-host'; } },
    { name: 'state-epoch', mutate: result => { result.state.frontendEpoch = 'old-epoch'; result.ticket.sourceEpoch = 'old-epoch'; } },
    { name: 'ticket-epoch', mutate: result => { result.ticket.sourceEpoch = 'old-epoch'; } },
    { name: 'ticket-host', mutate: result => { result.ticket.sourceHostSessionId = 'foreign-host'; } },
    { name: 'operation', envelope: { operation: 'read-document' } },
    { name: 'extra-ticket-owner', mutate: result => { result.ticket.documentOwner = 'forged-owner'; } },
    { name: 'extra-document-owner', mutate: result => { result.document = { ...result.document, ownerId: 'forged-owner' }; } },
  ];
  for (const entry of cases) {
    const native = bridge(); await ready(native, restoreNativeSources(native, empty)); markNativeSourceReadReady(native);
    let consumed = false;
    const picking = pickNativeSourceDocument(native, 'real-document-owner', async () => { consumed = true; return true; });
    const rejected = assert.rejects(picking, error => error.code === 'source-invalid-response', entry.name);
    await turn(); const request = native.sent.at(-1), result = structuredClone(pickerResult(request)); entry.mutate?.(result);
    native.reply(request, {}, { result, ...entry.envelope }); await rejected;
    assert.equal(consumed, false, entry.name); assert.equal(native.sent.filter(item => item.operation === 'relink-document').length, 1, entry.name);
    assert.equal(native.sent.some(item => item.operation === 'settle' || item.operation === 'handoff'), false, entry.name);
    await assert.rejects(beginNativeSourceClose(native).flush(), error => error.code === 'source-unconfirmed', entry.name);
  }
});

async function expectUnconfirmedClose(native) {
  const lease = beginNativeSourceClose(native);
  await assert.rejects(lease.flush(), error => error.code === 'source-unconfirmed');
  lease.release();
}
function replyClaims(native, request, claims, remainingCount, blockedCount = 0, patch = {}) {
  assert.equal(request.operation, 'claims');
  native.reply(request, {}, { result: { state: { ...state, frontendEpoch: request.frontendEpoch, restored: true, acceptedSequence: request.sequence, ...patch }, claims, remainingCount, blockedCount } });
}

test('recovery: an explicit newer persisted manifest supersedes unknown sync and permits close without replay', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  const syncing = syncPersistedNativeSources(native, manifest, []);
  const rejected = assert.rejects(syncing, error => error.code === 'source-invalid-response');
  await turn(); const unknownSync = native.sent.at(-1);
  assert.equal(unknownSync.operation, 'sync'); assert.equal(unknownSync.sequence, 2);
  native.reply(unknownSync, { restored: true, acceptedSequence: 2, replacementReady: true });
  await turn(); const observation = native.sent.at(-1); assert.equal(observation.operation, 'status');
  // Even a malformed observation cannot itself become a permanent unknown write.
  native.reply(observation, { restored: true, acceptedSequence: 2 }, { operation: 'handoff' });
  await rejected; await expectUnconfirmedClose(native);
  assert.deepEqual(native.sent.map(item => item.operation), ['capabilities', 'begin-restore', 'sync', 'sync', 'status']);

  const updating = syncPersistedNativeSources(native, manifest, []); await turn();
  const newer = native.sent.at(-1);
  assert.equal(newer.operation, 'sync'); assert.equal(newer.sequence, 3); assert.notEqual(newer.requestId, unknownSync.requestId);
  assert.deepEqual(newer.owners, manifest.owners);
  native.reply(newer, { restored: true, acceptedSequence: 3 }); await updating;
  await beginNativeSourceClose(native).flush();
  assert.deepEqual(native.sent.filter(item => item.operation === 'sync').map(item => item.sequence), [1, 2, 3]);
  assert.equal(native.sent.some(item => item.operation === 'settle' || item.operation === 'handoff' || item.operation === 'claims'), false);
});

test('recovery: only a newer exact-owner drain clears unknown handoff; observations and other owners cannot replay or clear it', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  const epoch = native.sent[2].frontendEpoch, ownerId = 'real-document-owner', otherOwner = 'other-document-owner';
  const retained = { owners: [
    { ownerId, paths: [{ ref: 'document', kind: 'document', path: document.filePath }], unknown: ['assets-unverified'] },
    { ownerId: otherOwner, paths: [{ ref: 'document', kind: 'document', path: 'D:\\other.md' }], unknown: ['assets-unverified'] },
  ], complete: false };
  const firstTicket = { sourceToken: 'already-handed-off', sourceEpoch: epoch, sourceOwner: 'first-reservation-owner', sourceHostSessionId: 'host' };
  const adopting = settleNativeSource(native, firstTicket, ownerId, 'adopt'); await turn();
  native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 1, adoptedCount: 1 }); await adopting;
  const committing = syncPersistedNativeSources(native, retained, [ownerId]);
  const unknown = assert.rejects(committing, error => error.code === 'source-invalid-response' && error.observedState.adoptedCount === 0);
  await turn(); const originalSync = native.sent.at(-1); native.reply(originalSync, { restored: true, acceptedSequence: 2, adoptedCount: 1 }); await turn();
  const firstClaim = { token: firstTicket.sourceToken, epoch, ownerId: firstTicket.sourceOwner, path: document.filePath };
  assert.equal(native.sent.at(-1).ownerId, ownerId); replyClaims(native, native.sent.at(-1), [firstClaim], 1); await turn();
  const uncertainHandoff = native.sent.at(-1);
  assert.equal(uncertainHandoff.operation, 'handoff'); assert.equal(uncertainHandoff.ownerId, ownerId); assert.equal(uncertainHandoff.sequence, 2);
  assert.deepEqual(uncertainHandoff.claims, [{ token: firstTicket.sourceToken, epoch, ownerId: firstTicket.sourceOwner }]);
  // Model a native commit whose acknowledgement is damaged. Status sees zero,
  // but cannot prove the owner-scoped handoff acknowledgement to this client.
  native.reply(uncertainHandoff, { restored: true, acceptedSequence: 2, replacementReady: true }); await turn();
  assert.equal(native.sent.at(-1).operation, 'status'); native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 2, adoptedCount: 0 });
  await unknown; await expectUnconfirmedClose(native);
  assert.equal(native.sent.filter(item => item.operation === 'handoff').length, 1);

  const otherDrain = syncPersistedNativeSources(native, retained, [otherOwner]); await turn();
  native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 3 }); await turn();
  assert.equal(native.sent.at(-1).ownerId, otherOwner); replyClaims(native, native.sent.at(-1), [], 0); await otherDrain;
  await expectUnconfirmedClose(native); // An empty different owner is unrelated.

  const incomplete = syncPersistedNativeSources(native, retained, [ownerId]);
  const incompleteRejected = assert.rejects(incomplete, error => error.code === 'source-handoff-incomplete');
  await turn(); native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 4, adoptedCount: 1 }); await turn();
  assert.equal(native.sent.at(-1).ownerId, ownerId); replyClaims(native, native.sent.at(-1), [], 1, 0, { adoptedCount: 1 }); await turn();
  assert.equal(native.sent.at(-1).operation, 'status'); native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 4, adoptedCount: 1 });
  await incompleteRejected; await expectUnconfirmedClose(native);
  assert.equal(native.sent.filter(item => item.operation === 'handoff').length, 1);

  // A later, independent adoption must be drained by its own returned claim;
  // the old committed token must never be guessed or replayed.
  const laterTicket = { sourceToken: 'later-adoption', sourceEpoch: epoch, sourceOwner: 'later-reservation-owner', sourceHostSessionId: 'host' };
  const laterAdopting = settleNativeSource(native, laterTicket, ownerId, 'adopt'); await turn();
  native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 4, adoptedCount: 1 }); await laterAdopting;
  const finalDrain = syncPersistedNativeSources(native, retained, [ownerId]); await turn();
  const finalSync = native.sent.at(-1); assert.equal(finalSync.sequence, 5); native.reply(finalSync, { restored: true, acceptedSequence: 5, adoptedCount: 1 }); await turn();
  const laterClaim = { token: laterTicket.sourceToken, epoch, ownerId: laterTicket.sourceOwner, path: document.filePath };
  assert.equal(native.sent.at(-1).ownerId, ownerId); replyClaims(native, native.sent.at(-1), [laterClaim], 1); await turn();
  const finalHandoff = native.sent.at(-1);
  assert.equal(finalHandoff.ownerId, ownerId); assert.equal(finalHandoff.sequence, 5);
  assert.deepEqual(finalHandoff.claims, [{ token: laterTicket.sourceToken, epoch, ownerId: laterTicket.sourceOwner }]);
  native.reply(finalHandoff, { restored: true, acceptedSequence: 5 }); await turn();
  replyClaims(native, native.sent.at(-1), [], 0, 0); await finalDrain;
  await beginNativeSourceClose(native).flush();
  assert.deepEqual(native.sent.filter(item => item.operation === 'handoff').map(item => ({ sequence: item.sequence, ownerId: item.ownerId, tokens: item.claims.map(claim => claim.token) })),
    [{ sequence: 2, ownerId, tokens: [firstTicket.sourceToken] }, { sequence: 5, ownerId, tokens: [laterTicket.sourceToken] }]);
  assert.deepEqual(native.sent.filter(item => item.operation === 'settle').map(item => ({ token: item.token, ownerId: item.ownerId, decision: item.decision })),
    [{ token: firstTicket.sourceToken, ownerId, decision: 'adopt' }, { token: laterTicket.sourceToken, ownerId, decision: 'adopt' }]);
});

test('recovery: unknown settlement remains independent after confirmed persisted sync, empty claims and ordinary restore', async () => {
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  const epoch = native.sent[2].frontendEpoch, ownerId = 'document-owner';
  const ticket = { sourceToken: 'uncertain-settlement', sourceEpoch: epoch, sourceOwner: 'settlement-reservation-owner', sourceHostSessionId: 'host' };
  const adopting = settleNativeSource(native, ticket, ownerId, 'adopt');
  const rejected = assert.rejects(adopting, error => error.code === 'source-invalid-response');
  await turn(); const settlement = native.sent.at(-1); assert.equal(settlement.operation, 'settle');
  native.reply(settlement, { restored: true, acceptedSequence: 1, adoptedCount: 0 }, { operation: 'sync' });
  await rejected; await expectUnconfirmedClose(native);

  const syncing = syncPersistedNativeSources(native, manifest, [ownerId]); await turn();
  native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 2 }); await turn();
  assert.equal(native.sent.at(-1).ownerId, ownerId); replyClaims(native, native.sent.at(-1), [], 0, 0); await syncing;
  await expectUnconfirmedClose(native);
  const restoring = restoreNativeSources(native, manifest); await turn();
  const newer = native.sent.at(-1); assert.equal(newer.operation, 'sync'); assert.equal(newer.sequence, 3);
  native.reply(newer, { restored: true, acceptedSequence: 3 }); await restoring;
  await expectUnconfirmedClose(native);
  assert.deepEqual(native.sent.filter(item => item.operation === 'settle').map(item => ({ token: item.token, ownerId: item.ownerId, decision: item.decision })), [{ token: ticket.sourceToken, ownerId, decision: 'adopt' }]);
  assert.equal(native.sent.some(item => item.operation === 'handoff'), false);
});

// A controlled semantic model of the existing native sequence gate, NOT native
// evidence. Execution and response delivery are intentionally separate so a
// request can be unexecuted, committed without acknowledgement, or delivered late.
function sequenceModel(native) {
  const epoch = native.sent[2].frontendEpoch, references = new Map();
  let acceptedSequence = 1, owners = [];
  const snapshot = () => ({ ...state, frontendEpoch: epoch, restored: true, acceptedSequence, ownerCount: owners.length,
    pathCount: owners.reduce((count, owner) => count + owner.paths.length, 0), unknownCount: owners.reduce((count, owner) => count + owner.unknown.length, 0),
    adoptedCount: [...references.values()].reduce((count, owner) => count + owner.size, 0) });
  const covers = (ownerId, path) => owners.find(owner => owner.ownerId === ownerId)?.paths.some(entry => entry.path.toLowerCase() === path.toLowerCase()) === true;
  return {
    snapshot,
    owners: () => structuredClone(owners),
    add(ownerId, ticket, path) { if (!references.has(ownerId)) references.set(ownerId, new Map()); references.get(ownerId).set(ticket.sourceToken, { ...ticket, path }); },
    execute(request) {
      let result, code;
      if (request.frontendEpoch !== epoch) code = 'source-epoch';
      else if (request.operation === 'sync') {
        if (request.sequence <= acceptedSequence) code = 'source-sequence';
        else { acceptedSequence = request.sequence; owners = structuredClone(request.owners); }
      } else if (request.operation === 'claims' || request.operation === 'handoff') {
        if (request.sequence !== acceptedSequence) code = 'source-sequence';
        else {
          const owner = references.get(request.ownerId), all = [...owner?.values() ?? []];
          if (request.operation === 'claims') {
            const eligible = all.filter(ticket => covers(request.ownerId, ticket.path));
            result = { state: snapshot(), claims: eligible.slice(0, 32).map(ticket => ({ token: ticket.sourceToken, epoch: ticket.sourceEpoch, ownerId: ticket.sourceOwner, path: ticket.path })), remainingCount: all.length, blockedCount: all.length - eligible.length };
          } else {
            if (request.claims.some(claim => { const ticket = owner?.get(claim.token); return !ticket || ticket.sourceEpoch !== claim.epoch || ticket.sourceOwner !== claim.ownerId || !covers(request.ownerId, ticket.path); })) code = 'source-handoff-conflict';
            else { for (const claim of request.claims) owner.delete(claim.token); if (!owner.size) references.delete(request.ownerId); }
          }
        }
      } else assert.equal(request.operation, 'status');
      return { request, envelope: structuredClone({ ok: !code, result: code ? null : result ?? snapshot(), error: code ? { code } : null }) };
    },
    deliver(outcome, patch = {}) { native.reply(outcome.request, {}, { ...outcome.envelope, ...patch }); },
  };
}
function observeSettlement(promise) {
  const observation = { settled: false };
  void promise.then(() => { observation.settled = true; }, () => { observation.settled = true; });
  return observation;
}

test('no reply: sync wait and observation are bounded; only a confirmed fresh intent recovers despite late execution or acknowledgements', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const originallyExecuted of [true, false]) {
    const native = bridge(); await ready(native, restoreNativeSources(native, empty));
    const model = sequenceModel(native), first = syncPersistedNativeSources(native, manifest, []), observed = observeSettlement(first);
    const failed = assert.rejects(first, error => error.code === 'source-response-timeout');
    await turn(); const oldSync = native.sent.at(-1); assert.equal(oldSync.operation, 'sync'); assert.equal(oldSync.sequence, 2);
    const oldOutcome = originallyExecuted ? model.execute(oldSync) : undefined;
    t.mock.timers.tick(9999); await turn(); assert.equal(observed.settled, false);
    t.mock.timers.tick(1); await turn(); const status = native.sent.at(-1); assert.equal(status.operation, 'status');
    // Drop the read-only observation too: it has its own 3s bound and must not
    // become another permanent unknown mutation or leave syncTail blocked.
    t.mock.timers.tick(2999); await turn(); assert.equal(observed.settled, false);
    t.mock.timers.tick(1); await failed; await expectUnconfirmedClose(native);
    assert.deepEqual(native.sent.filter(request => request.operation === 'sync').map(request => request.sequence), [1, 2]);

    const second = syncPersistedNativeSources(native, manifest, []);
    const secondFailed = assert.rejects(second, error => error.code === (originallyExecuted ? 'source-invalid-response' : 'source-response-timeout'));
    await turn(); const newer = native.sent.at(-1); assert.equal(newer.operation, 'sync'); assert.equal(newer.sequence, 3);
    assert.notEqual(newer.requestId, oldSync.requestId); const newerOutcome = model.execute(newer);
    if (originallyExecuted) model.deliver(newerOutcome, { result: { ...newerOutcome.envelope.result, replacementReady: true } });
    else t.mock.timers.tick(10000); // A second explicit attempt may also lose its reply.
    await turn(); assert.equal(native.sent.at(-1).operation, 'status'); model.deliver(model.execute(native.sent.at(-1)));
    await secondFailed; await expectUnconfirmedClose(native);

    const fresh = { owners: [{ ...manifest.owners[0], paths: [{ ref: 'document', kind: 'document', path: 'D:\\fresh-after-timeout.md' }] }], complete: false };
    const final = syncPersistedNativeSources(native, fresh, []); await turn();
    const finalSync = native.sent.at(-1); assert.equal(finalSync.operation, 'sync'); assert.equal(finalSync.sequence, 4);
    model.deliver(model.execute(finalSync)); await final;
    const barrierOwners = model.owners();
    const late = oldOutcome ?? model.execute(oldSync);
    if (!originallyExecuted) assert.equal(late.envelope.error.code, 'source-sequence');
    model.deliver(late); model.deliver(model.execute(status)); await turn();
    assert.deepEqual(model.owners(), barrierOwners); assert.equal(model.snapshot().acceptedSequence, 4);
    await beginNativeSourceClose(native).flush();
    assert.deepEqual(native.sent.filter(request => request.operation === 'sync').map(request => request.sequence), [1, 2, 3, 4]);
    assert.equal(native.sent.some(request => request.operation === 'settle' || request.operation === 'handoff'), false);
  }
});

test('no reply: owner-bound handoff recovery queries fresh claims after the sequence barrier and never replays a retired decision', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const originallyExecuted of [true, false]) {
    const native = bridge(); await ready(native, restoreNativeSources(native, empty));
    const model = sequenceModel(native), epoch = native.sent[2].frontendEpoch, ownerId = 'document-owner', otherOwner = 'another-owner';
    const retained = { owners: [...manifest.owners, { ownerId: otherOwner, paths: [], unknown: [] }], complete: false };
    const ticket = { sourceToken: 'lost-handoff-ticket', sourceEpoch: epoch, sourceOwner: 'actual-reservation', sourceHostSessionId: 'host' };
    const adopting = settleNativeSource(native, ticket, ownerId, 'adopt'); await turn();
    assert.equal(native.sent.at(-1).ownerId, ownerId); assert.equal(native.sent.at(-1).reservationOwner, ticket.sourceOwner);
    model.add(ownerId, ticket, document.filePath); native.reply(native.sent.at(-1), model.snapshot()); await adopting;
    const first = syncPersistedNativeSources(native, retained, [ownerId]);
    const failed = assert.rejects(first, error => error.code === 'source-response-timeout');
    await turn(); model.deliver(model.execute(native.sent.at(-1))); await turn(); model.deliver(model.execute(native.sent.at(-1))); await turn();
    const oldHandoff = native.sent.at(-1); assert.equal(oldHandoff.operation, 'handoff'); assert.equal(oldHandoff.sequence, 2);
    assert.equal(oldHandoff.ownerId, ownerId); assert.deepEqual(oldHandoff.claims, [{ token: ticket.sourceToken, epoch, ownerId: ticket.sourceOwner }]);
    const oldOutcome = originallyExecuted ? model.execute(oldHandoff) : undefined;
    t.mock.timers.tick(10000); await turn(); assert.equal(native.sent.at(-1).operation, 'status'); model.deliver(model.execute(native.sent.at(-1)));
    await failed; await expectUnconfirmedClose(native);
    assert.equal(model.snapshot().adoptedCount, originallyExecuted ? 0 : 1);

    const other = syncPersistedNativeSources(native, retained, [otherOwner]); await turn(); model.deliver(model.execute(native.sent.at(-1))); await turn();
    assert.equal(native.sent.at(-1).ownerId, otherOwner); model.deliver(model.execute(native.sent.at(-1))); await other;
    await expectUnconfirmedClose(native);

    const queryAttempt = syncPersistedNativeSources(native, retained, [ownerId]);
    const queryFailed = assert.rejects(queryAttempt, error => error.code === (originallyExecuted ? 'source-unavailable' : 'source-invalid-response'));
    await turn(); model.deliver(model.execute(native.sent.at(-1))); await turn();
    const missingClaims = native.sent.at(-1); assert.equal(missingClaims.operation, 'claims'); assert.equal(missingClaims.sequence, 4);
    if (originallyExecuted) { t.mock.timers.tick(2999); await turn(); assert.equal(native.sent.at(-1), missingClaims); t.mock.timers.tick(1); }
    else { const outcome = model.execute(missingClaims); model.deliver(outcome, { result: { ...outcome.envelope.result, state: { ...outcome.envelope.result.state, replacementReady: true } } }); }
    await turn(); assert.equal(native.sent.at(-1).operation, 'status'); model.deliver(model.execute(native.sent.at(-1)));
    await queryFailed; await expectUnconfirmedClose(native);
    assert.equal(native.sent.filter(request => request.operation === 'handoff').length, 1);

    const final = syncPersistedNativeSources(native, retained, [ownerId]), observedFinal = observeSettlement(final);
    await turn(); const finalSync = native.sent.at(-1); assert.equal(finalSync.sequence, 5); model.deliver(model.execute(finalSync)); await turn();
    const freshClaims = native.sent.at(-1); assert.equal(freshClaims.operation, 'claims'); assert.equal(freshClaims.ownerId, ownerId);
    const late = oldOutcome ?? model.execute(oldHandoff);
    if (!originallyExecuted) assert.equal(late.envelope.error.code, 'source-sequence');
    model.deliver(late); model.deliver(model.execute(missingClaims)); await turn();
    assert.equal(observedFinal.settled, false); assert.equal(native.sent.at(-1), freshClaims);
    const currentClaims = model.execute(freshClaims);
    assert.equal(currentClaims.envelope.result.remainingCount, originallyExecuted ? 0 : 1);
    model.deliver(currentClaims); await turn();
    if (!originallyExecuted) {
      const currentHandoff = native.sent.at(-1); assert.equal(currentHandoff.operation, 'handoff'); assert.equal(currentHandoff.sequence, 5);
      assert.notEqual(currentHandoff.requestId, oldHandoff.requestId); assert.deepEqual(currentHandoff.claims, oldHandoff.claims);
      // Same token is allowed only because a new exact-owner query returned it.
      model.deliver(model.execute(currentHandoff)); await turn(); model.deliver(model.execute(native.sent.at(-1)));
    }
    await final; await beginNativeSourceClose(native).flush();
    assert.equal(model.snapshot().adoptedCount, 0);
    assert.deepEqual(native.sent.filter(request => request.operation === 'handoff').map(request => request.sequence), originallyExecuted ? [2] : [2, 5]);
    assert.deepEqual(native.sent.filter(request => request.operation === 'settle').map(request => request.decision), ['adopt']);
  }
});

test('no reply: recovering a timed-out sync never clears an independently unknown settlement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const native = bridge(); await ready(native, restoreNativeSources(native, empty));
  const epoch = native.sent[2].frontendEpoch;
  const ticket = { sourceToken: 'independent-unknown-adopt', sourceEpoch: epoch, sourceOwner: 'independent-reservation', sourceHostSessionId: 'host' };
  const adopting = settleNativeSource(native, ticket, 'document-owner', 'adopt');
  const adoptionFailed = assert.rejects(adopting, error => error.code === 'source-invalid-response');
  await turn(); const adoption = native.sent.at(-1); native.reply(adoption, {}, { operation: 'sync' }); await adoptionFailed;
  const timedOut = syncPersistedNativeSources(native, manifest, []);
  const syncFailed = assert.rejects(timedOut, error => error.code === 'source-response-timeout');
  await turn(); const neverReplied = native.sent.at(-1); assert.equal(neverReplied.sequence, 2);
  t.mock.timers.tick(10000); await turn(); assert.equal(native.sent.at(-1).operation, 'status'); native.reply(native.sent.at(-1), { restored: true, acceptedSequence: 2 });
  await syncFailed; await expectUnconfirmedClose(native);
  const explicit = syncPersistedNativeSources(native, manifest, ['document-owner']); await turn();
  const barrier = native.sent.at(-1); assert.equal(barrier.sequence, 3); native.reply(barrier, { restored: true, acceptedSequence: 3 }); await turn();
  replyClaims(native, native.sent.at(-1), [], 0, 0); await explicit;
  native.reply(neverReplied, { restored: true, acceptedSequence: 2 }); await turn();
  await expectUnconfirmedClose(native);
  assert.deepEqual(native.sent.filter(request => request.operation === 'settle').map(request => ({ token: request.token, decision: request.decision })), [{ token: ticket.sourceToken, decision: 'adopt' }]);
  assert.equal(native.sent.some(request => request.operation === 'handoff'), false);
});
