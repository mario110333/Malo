import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const tsPath = require.resolve('typescript');
const ts = require('typescript');
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runtimePaths = ['lib/document-association.ts', 'lib/output-source-manifest.ts', 'lib/source-retainers.ts',
  'lib/structured-draft-store.ts', 'lib/document-intelligence.ts', 'lib/pending-save.ts', 'lib/plain-version-history.ts',
  'lib/native-file-contract.ts', 'lib/native-sources.ts', 'lib/source-projection.ts'];
const inputPaths = [...runtimePaths.map(path => resolve(repository, path)), fileURLToPath(import.meta.url), tsPath, process.execPath];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const before = new Map(inputPaths.map(path => [path, sha256(readFileSync(path))]));
const sources = new Map(runtimePaths.map(path => [resolve(repository, path), readFileSync(resolve(repository, path), 'utf8')]));
const urls = new Map();
function moduleUrl(path) {
  if (urls.has(path)) return urls.get(path);
  assert.ok(sources.has(path), `unapproved runtime import: ${path}`);
  const result = ts.transpileModule(sources.get(path), { fileName: path,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, strict: true }, reportDiagnostics: true });
  assert.deepEqual(result.diagnostics, [], `transpile diagnostics: ${path}`);
  const parsed = ts.createSourceFile(path + '.mjs', result.outputText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const replacements = [];
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier) continue;
    assert.ok(ts.isStringLiteral(specifier) && specifier.text.startsWith('./'), `unexpected runtime import: ${path}`);
    replacements.push({ start: specifier.getStart(parsed), end: specifier.getEnd(),
      value: JSON.stringify(moduleUrl(resolve(dirname(path), specifier.text + '.ts'))) });
  }
  let code = result.outputText;
  for (const replacement of replacements.sort((left, right) => right.start - left.start))
    code = code.slice(0, replacement.start) + replacement.value + code.slice(replacement.end);
  const url = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  urls.set(path, url);
  return url;
}
const { SourceRetainers } = await import(moduleUrl(resolve(repository, 'lib/source-retainers.ts')));
const { SourceProjection } = await import(moduleUrl(resolve(repository, 'lib/source-projection.ts')));
const { restoreNativeSources, syncPersistedNativeSources, settleNativeSource, beginNativeSourceClose,
  assertNativeSourceRetirementSafe, markNativeSourceWriteUnconfirmed } = await import(moduleUrl(resolve(repository, 'lib/native-sources.ts')));
console.log(JSON.stringify({ evidence: 'environment', node: process.version, typescript: ts.version,
  inputSHA256: Object.fromEntries(before), compiledModules: urls.size, nativeImplementation: 'real TypeScript SourceSession; model bridge',
  compilerTemporaryDirectoriesCreated: 0, applicationProcessesCreated: 0, userFilesRead: 0 }));

const empty = () => ({ owners: [], complete: true });
const root = ownerId => ({ owners: [{ ownerId, paths: [{ ref: 'document', kind: 'document', path: 'D:/isolated/shared.md' }], unknown: [] }], complete: true });
const ids = manifest => manifest.owners.map(owner => owner.ownerId).sort();
const errorCode = code => error => error?.code === code;
const turn = () => new Promise(resolveTurn => setImmediate(resolveTurn));
const deferred = () => {
  let resolvePromise, rejectPromise;
  const promise = new Promise((yes, no) => { resolvePromise = yes; rejectPromise = no; });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
};
function inbox() {
  const items = [], waiters = [];
  return { push(item) { if (waiters.length) waiters.shift()(item); else items.push(item); },
    next() { return items.length ? Promise.resolve(items.shift()) : new Promise(resolveItem => waiters.push(resolveItem)); } };
}

// This bridge controls acknowledgement timing, not the production SourceSession.
// It performs no filesystem operation and is deliberately not a native gate.
const bridges = [];
function modelBridge() {
  const listeners = new Set(), sent = [], pending = new Map(), consumed = new Set(), waiters = [];
  const host = `model-host:${bridges.length + 1}`;
  let epoch = 'bootstrap', sequence = 0, restored = false, applied = empty(), automatic = false;
  const bridge = {
    host, sent, pending,
    addEventListener(_event, listener) { listeners.add(listener); },
    removeEventListener(_event, listener) { listeners.delete(listener); },
    postMessage(wire) {
      assert.ok(wire.startsWith('source:'));
      const request = JSON.parse(wire.slice(7));
      sent.push(request); pending.set(request.requestId, request);
      const index = waiters.findIndex(waiter => waiter.operation === request.operation);
      if (index >= 0) { consumed.add(request.requestId); waiters.splice(index, 1)[0].resolve(request); }
      if (automatic || ['capabilities', 'begin-restore', 'status'].includes(request.operation))
        queueMicrotask(() => bridge.respond(request));
    },
    next(operation) {
      const found = sent.find(request => request.operation === operation && !consumed.has(request.requestId));
      if (found) { consumed.add(found.requestId); return Promise.resolve(found); }
      return new Promise(resolveRequest => waiters.push({ operation, resolve: resolveRequest }));
    },
    count(operation) { return sent.filter(request => request.operation === operation).length; },
    state(request, patch = {}) {
      return { protocol: 1, hostSessionId: host, frontendEpoch: request.frontendEpoch ?? epoch,
        acceptedSequence: sequence, revision: sequence, restored, manifestComplete: applied.complete,
        catalogComplete: false, replacementReady: false, ownerCount: applied.owners.length,
        pathCount: applied.owners.reduce((sum, owner) => sum + owner.paths.length, 0),
        unknownCount: applied.owners.reduce((sum, owner) => sum + owner.unknown.length, 0),
        pendingCount: 0, adoptedCount: 0, gaps: ['model-not-a-native-gate'], ...patch };
    },
    deliver(request, result, envelope = {}) {
      assert.equal(pending.delete(request.requestId), true, 'reply must match an actual live model request');
      const data = { type: 'source-result', protocol: 1, requestId: request.requestId, operation: request.operation,
        hostSessionId: host, ok: true, result, error: null, ...envelope };
      for (const listener of listeners) listener({ data });
    },
    ack(request, patch = {}) {
      if (request.operation === 'begin-restore') { epoch = request.frontendEpoch; sequence = 0; restored = false; }
      if (request.operation === 'sync') {
        epoch = request.frontendEpoch; sequence = request.sequence; restored = true;
        applied = structuredClone({ owners: request.owners, complete: request.complete });
      }
      bridge.deliver(request, bridge.state(request, patch));
    },
    claims(request, claims = [], remainingCount = claims.length, blockedCount = 0) {
      bridge.deliver(request, { state: bridge.state(request), claims, remainingCount, blockedCount });
    },
    reject(request, code) { bridge.deliver(request, null, { ok: false, error: { code } }); },
    malformed(request) { bridge.ack(request, { replacementReady: true }); },
    respond(request) {
      if (!pending.has(request.requestId)) return;
      if (request.operation === 'claims') bridge.claims(request);
      else bridge.ack(request);
    },
    finishPending() { automatic = true; for (const request of pending.values()) queueMicrotask(() => bridge.respond(request)); },
  };
  bridges.push(bridge);
  return bridge;
}

const harnesses = [];
function harness(initial = empty()) {
  const bridge = modelBridge(), retainers = new SourceRetainers(), reports = inbox(), reportLog = [], prepareLog = [];
  let base = structuredClone(initial), tail = Promise.resolve(), depth = 0;
  const lane = work => {
    const pending = tail.then(async () => { depth++; try { return await work(); } finally { depth--; } });
    tail = pending.catch(() => {});
    return pending;
  };
  const projection = new SourceProjection({ bridge, retainers, exclusive: lane,
    async prepare(refreshBackups) {
      assert.equal(depth, 1, 'prepare must run in the owned source lane');
      prepareLog.push({ refreshBackups, owners: ids(base) });
      return structuredClone(base);
    }, current() { return structuredClone(base); },
    report(error) { reportLog.push(error); reports.push(error); } });
  const value = { bridge, retainers, projection, lane, reports, reportLog, prepareLog,
    setBase(value) { base = structuredClone(value); },
    async holdLane() {
      const entered = deferred(), release = deferred();
      const done = lane(async () => { entered.resolve(); await release.promise; });
      await entered.promise;
      return { release: () => release.resolve(), done };
    } };
  harnesses.push(value);
  return value;
}
async function restoreProjection(value) {
  const restoring = value.lane(() => value.projection.restoreInExclusive());
  const sync = await value.bridge.next('sync'); value.bridge.ack(sync); await restoring;
}
async function bootstrapSession(bridge) {
  const restoring = restoreNativeSources(bridge, empty());
  const sync = await bridge.next('sync'); bridge.ack(sync); await restoring;
  return sync;
}
async function recoverSession(bridge, owners = ['doc:affected']) {
  const recovery = syncPersistedNativeSources(bridge, empty(), owners);
  const sync = await bridge.next('sync'); bridge.ack(sync);
  for (const owner of owners) {
    const claims = await bridge.next('claims'); assert.equal(claims.ownerId, owner); bridge.claims(claims);
  }
  await recovery;
}

after(async () => {
  for (const value of harnesses) { value.projection.stop(); value.projection.seal(); }
  for (const bridge of bridges) bridge.finishPending();
  await turn();
  for (const bridge of bridges) {
    assert.equal(bridge.pending.size, 0, 'no outstanding bridge request or response timer may survive the model package');
    try { await beginNativeSourceClose(bridge).flush(); }
    catch (error) { assert.equal(error.code, 'source-unconfirmed', 'only deliberately retained unknown outcomes may block close'); }
  }
  const changed = inputPaths.filter(path => sha256(readFileSync(path)) !== before.get(path));
  assert.deepEqual(changed, [], 'runtime, compiler, Node and test inputs remain stable');
  console.log(JSON.stringify({ evidence: 'release-and-input-stability', checkedInputs: inputPaths.length, changed,
    modelBridges: bridges.length, pendingBridgeRequests: bridges.reduce((sum, bridge) => sum + bridge.pending.size, 0),
    compilerTemporaryDirectoriesCreated: 0, applicationProcessesCreated: 0 }));
});

test('seal 后 drain 等待两个完整 run，重复结束不提前唤醒，offer 未 dispose 也能完成等待', { timeout: 5000 }, async t => {
  const retainers = new SourceRetainers(), lease = retainers.capture('undo', root('undo:still-offered'));
  const finishes = [lease.beginRun(), lease.beginRun()];
  t.after(() => { finishes.forEach(finish => finish()); lease.dispose(); });
  retainers.seal();
  let drained = 0;
  const waits = [retainers.drainRuns().then(() => drained++), retainers.drainRuns().then(() => drained++)];
  await turn(); assert.equal(drained, 0);
  assert.throws(() => lease.beginRun(), /source-retainer-not-offered/);
  finishes[0](); finishes[0]();
  await turn(); assert.equal(drained, 0);
  assert.equal(retainers.hasRuns(), true);
  assert.equal(retainers.snapshot().revision, 1);
  finishes[1](); finishes[1]();
  await Promise.all(waits);
  assert.equal(drained, 2);
  assert.deepEqual(retainers.snapshot(), { ...root('undo:still-offered'), revision: 1 });
  assert.equal(retainers.hasRuns(), false);
  retainers.resume();
  const retry = lease.beginRun(); retry();
  await retainers.drainRuns();
  assert.equal(retainers.snapshot().revision, 1, 'waiting and pin changes do not announce a membership revision');
});

test('prepare 在 lane 读取最新 base，旧清单迟到不能确认新 holder，显式新 union 才能接管', { timeout: 5000 }, async () => {
  const value = harness(root('doc:old'));
  await restoreProjection(value);
  const sentAtStart = value.bridge.sent.length;
  value.projection.start(); await turn();
  assert.equal(value.bridge.sent.length, sentAtStart, 'subscription start does not pretend to confirm a new projection');
  const blocked = await value.holdLane();
  const previous = value.retainers.capture('undo', root('undo:previous'));
  value.setBase(root('doc:new'));
  assert.equal(value.bridge.count('sync'), 1, 'capture only records an intention while the lane is occupied');
  blocked.release(); await blocked.done;
  const stale = await value.bridge.next('sync');
  assert.deepEqual(ids(stale), ['doc:new', 'undo:previous']);
  const fresh = value.retainers.capture('editor', root('editor:fresh'));
  previous.dispose();
  let flushFinished = false;
  const pendingFlush = value.projection.flush(value.lane).then(() => { flushFinished = true; });
  const rejectedFlush = assert.rejects(pendingFlush, errorCode('source-unconfirmed'));
  await turn(); assert.equal(flushFinished, false);
  assert.equal(value.bridge.count('sync'), 2, 'new registry changes cannot bypass the active confirmation');
  value.bridge.ack(stale);
  assert.equal((await value.reports.next()).code, 'source-roots-changed');
  await rejectedFlush;
  assert.deepEqual(ids(value.retainers.snapshot()), ['editor:fresh']);
  const takeover = value.lane(() => value.projection.syncInExclusive());
  let ready = false; void takeover.then(() => { ready = true; });
  const current = await value.bridge.next('sync');
  assert.deepEqual(ids(current), ['doc:new', 'editor:fresh']);
  await turn(); assert.equal(ready, false, 'the fresh union must receive its own successful acknowledgement');
  value.bridge.ack(current); await takeover;
  await value.projection.flush(value.lane);
  assert.equal(ready, true);
  assert.deepEqual(value.prepareLog.map(item => item.refreshBackups), [true, false, false]);
  assert.deepEqual(value.prepareLog[1].owners, ['doc:new']);
  assert.equal(value.reportLog.length, 1);
  value.projection.stop(); fresh.dispose();
});

test('unknown 同步后不后台重试，flush 保留障碍，seal 通知与 resume 后显式恢复收敛', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const value = harness(); value.projection.start();
  const lease = value.retainers.capture('undo', root('undo:unknown-sync'));
  const sync = await value.bridge.next('sync'); value.bridge.malformed(sync);
  assert.equal((await value.reports.next()).code, 'source-invalid-response');
  await assert.rejects(value.projection.flush(value.lane), errorCode('source-unconfirmed'));
  const sentAfterFailure = value.bridge.sent.length;
  t.mock.timers.tick(60001); await turn();
  assert.equal(value.bridge.sent.length, sentAfterFailure, 'an unresolved intention must not trigger timer retries');
  value.projection.seal(); lease.dispose(); await turn();
  assert.equal(value.bridge.sent.length, sentAfterFailure, 'sealed membership changes stay owned by the close/recovery path');
  await assert.rejects(value.projection.flush(value.lane), errorCode('source-unconfirmed'));
  value.projection.resume(); t.mock.timers.tick(60001); await turn();
  assert.equal(value.bridge.sent.length, sentAfterFailure, 'resume cannot silently clear a prior failed intention');
  const recovery = value.lane(() => value.projection.syncInExclusive([], true));
  const replacement = await value.bridge.next('sync');
  assert.deepEqual(replacement.owners, []);
  assert.ok(replacement.sequence > sync.sequence);
  value.bridge.ack(replacement); await recovery;
  await value.projection.flush(value.lane);
  assert.equal(value.reportLog.length, 1);
  assert.equal(value.prepareLog.length, 2);
  assert.equal(value.prepareLog[1].refreshBackups, true);
  await beginNativeSourceClose(value.bridge).flush();
  console.log(JSON.stringify({ evidence: 'explicit-unknown-recovery', automaticRetries: 0, virtualQuietWindowMs: 120002,
    failedSequence: sync.sequence, confirmedSequence: replacement.sequence }));
});

test('关闭先等真实 run 退出与退休清单确认，再完成 source flush，取消关闭可恢复准入', { timeout: 5000 }, async t => {
  const value = harness(); value.projection.start();
  const lease = value.retainers.capture('undo', root('undo:closing'));
  const initial = await value.bridge.next('sync'); value.bridge.ack(initial);
  await value.projection.flush(value.lane);
  const finish = lease.beginRun(); t.after(finish);
  value.projection.seal();
  const nativeClose = beginNativeSourceClose(value.bridge), order = [];
  const closing = (async () => {
    await value.projection.flush(value.lane); order.push('projection-flushed');
    await nativeClose.flush(); order.push('native-source-flushed');
  })();
  lease.dispose(); await turn();
  assert.deepEqual(order, []);
  assert.equal(value.bridge.count('sync'), 1);
  assert.deepEqual(ids(value.retainers.snapshot()), ['undo:closing']);
  finish(); finish();
  const retirement = await value.bridge.next('sync');
  assert.deepEqual(retirement.owners, []);
  assert.deepEqual(order, [], 'source flush must not overtake the retirement acknowledgement');
  value.bridge.ack(retirement); await closing;
  assert.deepEqual(order, ['projection-flushed', 'native-source-flushed']);
  const afterClose = value.bridge.sent.length; await turn();
  assert.equal(value.bridge.sent.length, afterClose, 'no sealed notification is emitted after source flush');
  assert.throws(() => value.retainers.capture('undo', root('undo:blocked')), /source-retainers-closed/);
  nativeClose.release(); value.projection.resume();
  const next = value.retainers.capture('editor', root('editor:after-cancel'));
  const resumed = await value.bridge.next('sync'); value.bridge.ack(resumed);
  await value.projection.flush(value.lane);
  next.dispose();
  const retiredNext = await value.bridge.next('sync'); value.bridge.ack(retiredNext);
  await value.projection.flush(value.lane);
  assert.equal(value.reportLog.length, 0);
});

test('退休 guard 不发写请求，status 零计数绕不过 pending settle，独立 unknown settle/write 不被 sync/handoff 恢复清除', { timeout: 5000 }, async () => {
  const unused = modelBridge();
  assert.doesNotThrow(() => assertNativeSourceRetirementSafe());
  assert.doesNotThrow(() => assertNativeSourceRetirementSafe(unused));
  assert.equal(unused.sent.length, 0, 'a read-only guard must not create a session');

  const settleBridge = modelBridge(), restored = await bootstrapSession(settleBridge);
  const ticket = { sourceToken: 'settle-token', sourceEpoch: restored.frontendEpoch,
    sourceOwner: 'reservation:owner', sourceHostSessionId: settleBridge.host };
  const settling = settleNativeSource(settleBridge, ticket, 'doc:affected', 'adopt');
  const pendingSettle = await settleBridge.next('settle');
  const beforeGuard = settleBridge.sent.length;
  assert.throws(() => assertNativeSourceRetirementSafe(settleBridge), errorCode('source-busy'));
  assert.equal(settleBridge.sent.length, beforeGuard);
  const failedSync = syncPersistedNativeSources(settleBridge, empty(), []);
  const failed = await settleBridge.next('sync'); settleBridge.reject(failed, 'model-known-rejection');
  await assert.rejects(failedSync, error => error.code === 'model-known-rejection' &&
    error.observedState.pendingCount === 0 && error.observedState.adoptedCount === 0);
  assert.throws(() => assertNativeSourceRetirementSafe(settleBridge), errorCode('source-busy'));
  settleBridge.ack(pendingSettle); await settling;
  assert.doesNotThrow(() => assertNativeSourceRetirementSafe(settleBridge));
  const unknownSettle = settleNativeSource(settleBridge, { ...ticket, sourceToken: 'unknown-settle' }, 'doc:affected', 'reject');
  const malformedSettle = await settleBridge.next('settle'); settleBridge.malformed(malformedSettle);
  await assert.rejects(unknownSettle, errorCode('source-invalid-response'));
  await recoverSession(settleBridge);
  assert.throws(() => assertNativeSourceRetirementSafe(settleBridge), errorCode('source-unconfirmed'));
  await assert.rejects(beginNativeSourceClose(settleBridge).flush(), errorCode('source-unconfirmed'));

  const writeBridge = modelBridge(); await bootstrapSession(writeBridge);
  const handoffWork = syncPersistedNativeSources(writeBridge, empty(), ['doc:affected']);
  const handoffSync = await writeBridge.next('sync'); writeBridge.ack(handoffSync);
  const claims = await writeBridge.next('claims');
  writeBridge.claims(claims, [{ token: 'handoff-token', epoch: handoffSync.frontendEpoch,
    ownerId: 'reservation:owner', path: 'D:/isolated/shared.md' }]);
  const handoff = await writeBridge.next('handoff'); writeBridge.malformed(handoff);
  await assert.rejects(handoffWork, errorCode('source-invalid-response'));
  const uncertainClose = beginNativeSourceClose(writeBridge);
  await assert.rejects(uncertainClose.flush(), errorCode('source-unconfirmed'));
  uncertainClose.release();
  await recoverSession(writeBridge);
  assert.doesNotThrow(() => assertNativeSourceRetirementSafe(writeBridge));
  const recoveredClose = beginNativeSourceClose(writeBridge); await recoveredClose.flush(); recoveredClose.release();
  const beforeMark = writeBridge.sent.length;
  markNativeSourceWriteUnconfirmed(writeBridge); // Manual model injection, no native file I/O.
  assert.throws(() => assertNativeSourceRetirementSafe(writeBridge), errorCode('source-unconfirmed'));
  assert.equal(writeBridge.sent.length, beforeMark);
  await recoverSession(writeBridge);
  const afterRecovery = writeBridge.sent.length;
  assert.throws(() => assertNativeSourceRetirementSafe(writeBridge), errorCode('source-unconfirmed'));
  assert.equal(writeBridge.sent.length, afterRecovery, 'the guard cannot repair or mutate an independent unknown write');
  await assert.rejects(beginNativeSourceClose(writeBridge).flush(), errorCode('source-unconfirmed'));
  console.log(JSON.stringify({ evidence: 'retirement-guard', pendingSettleBlockedDespiteZeroStatus: true,
    unknownHandoffExplicitlyRecovered: true, unknownSettlePreserved: true,
    artificialUnknownWritePreserved: true, actualNativeFileWrites: 0 }));
});
