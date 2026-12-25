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
  'lib/structured-draft-store.ts', 'lib/document-intelligence.ts', 'lib/pending-save.ts', 'lib/plain-version-history.ts'];
const inputPaths = [...runtimePaths.map(path => resolve(repository, path)), fileURLToPath(import.meta.url), tsPath, process.execPath];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const before = new Map(inputPaths.map(path => [path, sha256(readFileSync(path))]));
const sources = new Map(runtimePaths.map(path => [resolve(repository, path), readFileSync(resolve(repository, path), 'utf8')]));
const urls = new Map();

// Resolve only the declared runtime modules. Type-only dependencies disappear
// during transpilation; no temporary compiler directory or application is needed.
function moduleUrl(path) {
  if (urls.has(path)) return urls.get(path);
  assert.ok(sources.has(path), `unapproved runtime import: ${path}`);
  const result = ts.transpileModule(sources.get(path), {
    fileName: path,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, strict: true },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics, [], `transpile diagnostics: ${path}`);
  const parsed = ts.createSourceFile(path + '.mjs', result.outputText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const replacements = [];
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier) continue;
    assert.ok(ts.isStringLiteral(specifier) && specifier.text.startsWith('./'), `unexpected runtime import in ${path}`);
    const dependency = resolve(dirname(path), specifier.text + '.ts');
    replacements.push({ start: specifier.getStart(parsed), end: specifier.getEnd(), value: JSON.stringify(moduleUrl(dependency)) });
  }
  let code = result.outputText;
  for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
    code = code.slice(0, replacement.start) + replacement.value + code.slice(replacement.end);
  }
  const url = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
  urls.set(path, url);
  return url;
}

const { SourceRetainers } = await import(moduleUrl(resolve(repository, 'lib/source-retainers.ts')));
const { collectOutputSourceManifest: collect, mergeOutputSourceManifests: merge, OutputSourceManifestError } =
  await import(moduleUrl(resolve(repository, 'lib/output-source-manifest.ts')));

console.log(JSON.stringify({ evidence: 'environment', node: process.version, typescript: ts.version,
  inputSHA256: Object.fromEntries(before), compiledModules: urls.size,
  compilerTemporaryDirectoriesCreated: 0, applicationProcessesCreated: 0, userFilesRead: 0 }));
after(() => {
  const changed = inputPaths.filter(path => sha256(readFileSync(path)) !== before.get(path));
  assert.deepEqual(changed, [], 'executed runtime, compiler, Node and test inputs must remain stable');
  console.log(JSON.stringify({ evidence: 'input-stability', checkedInputs: inputPaths.length, changed,
    compilerTemporaryDirectoriesCreated: 0, applicationProcessesCreated: 0 }));
});

const path = (ref, locator = 'D:/isolated/shared.md', kind = 'document') => ({ ref, kind, path: locator });
const owner = (ownerId, paths = [path('document')], unknown = []) => ({ ownerId, paths, unknown });
const manifest = (owners, complete = !owners.some(item => item.unknown.length)) => ({ owners, complete });
const projection = ownerId => manifest([owner(ownerId)]);
const errorCode = expected => error => error instanceof OutputSourceManifestError &&
  error.code === 'output-source-manifest-' + expected;
const ownerIds = value => value.owners.map(item => item.ownerId);
const deferred = () => {
  let resolvePromise, rejectPromise;
  const promise = new Promise((resolveValue, rejectValue) => { resolvePromise = resolveValue; rejectPromise = rejectValue; });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
};

test('同路径的主文档、两个撤销和备份分别结束，只移除实际结束的 owner', () => {
  const retainers = new SourceRetainers();
  const first = retainers.capture('undo', projection('undo:first'));
  const second = retainers.capture('undo', projection('undo:second'));
  assert.notEqual(first.id, second.id, 'leases require distinct identities');
  const doc = { id: 'doc:live', sourceKind: 'local', name: 'shared.md', filePath: 'D:/isolated/shared.md' };
  const live = collect([doc], { assetsByOwner: new Map([[doc.id, { paths: [], complete: true }]]) });
  const backup = projection('backup:actual-key');
  const current = (docs = live, backups = backup) => merge([docs, retainers.snapshot(), backups]);
  assert.deepEqual(ownerIds(current()), ['backup:actual-key', 'doc:live', 'undo:first', 'undo:second']);
  assert.equal(current().owners.every(item => item.paths[0].path === 'D:/isolated/shared.md'), true);
  assert.equal(current().complete, true);

  const noDocs = manifest([]);
  assert.deepEqual(ownerIds(current(noDocs)), ['backup:actual-key', 'undo:first', 'undo:second']);
  first.dispose(); first.dispose();
  assert.deepEqual(ownerIds(current(noDocs)), ['backup:actual-key', 'undo:second']);
  second.dispose();
  assert.deepEqual(ownerIds(current(noDocs)), ['backup:actual-key'], 'an active backup outlives all undo leases');
  assert.deepEqual(current(noDocs, manifest([])), { owners: [], complete: true });
  assert.equal(retainers.snapshot().revision, 4);
});

test('两个异步运行在 dispose 后继续持有，重复结束不会冒充最后退出', async () => {
  const retainers = new SourceRetainers();
  const lease = retainers.capture('undo', projection('undo:running'));
  const gates = [deferred(), deferred()];
  const finishes = [lease.beginRun(), lease.beginRun()];
  const jobs = gates.map((gate, index) => (async () => {
    try { return await gate.promise; }
    finally { finishes[index](); }
  })());
  assert.equal(retainers.hasRuns(), true, 'both runs are pinned synchronously before awaiting');
  lease.dispose(); lease.dispose();
  assert.throws(() => lease.beginRun(), /source-retainer-not-offered/);
  assert.deepEqual(ownerIds(retainers.snapshot()), ['undo:running']);
  assert.equal(retainers.snapshot().revision, 1);

  gates[0].resolve('first-exited');
  assert.equal(await jobs[0], 'first-exited');
  finishes[0](); finishes[0]();
  assert.equal(retainers.hasRuns(), true);
  assert.deepEqual(ownerIds(retainers.snapshot()), ['undo:running'], 'the second actual run still needs its source');
  assert.equal(retainers.snapshot().revision, 1);
  const failedSecond = assert.rejects(jobs[1], /restore-failed/);
  gates[1].reject(new Error('restore-failed'));
  await failedSecond;
  finishes[1](); lease.dispose();
  assert.equal(retainers.hasRuns(), false);
  assert.deepEqual(retainers.snapshot(), { owners: [], complete: true, revision: 2 });
});

test('封闭只拒绝新准入，失败监听和失败运行不丢所有权，恢复后可重试', async () => {
  const retainers = new SourceRetainers();
  const observed = [];
  let throwingCalls = 0;
  const stopThrowing = retainers.subscribe(() => { throwingCalls++; throw new Error('observer-failed'); });
  const stopObserving = retainers.subscribe(() => observed.push({ revision: retainers.snapshot().revision, owners: ownerIds(retainers.snapshot()) }));
  const lease = retainers.capture('undo', projection('undo:retry'));
  const finishFailed = lease.beginRun();
  const gate = deferred();
  const running = (async () => { try { await gate.promise; } finally { finishFailed(); } })();
  retainers.seal(); retainers.seal();
  assert.throws(() => retainers.capture('editor', projection('editor:blocked')), /source-retainers-closed/);
  assert.throws(() => lease.beginRun(), /source-retainer-not-offered/);
  assert.equal(retainers.hasRuns(), true);
  const failure = assert.rejects(running, /reconnect-failed/);
  gate.reject(new Error('reconnect-failed'));
  await failure;
  assert.deepEqual(retainers.snapshot(), { ...projection('undo:retry'), revision: 1 });
  assert.equal(retainers.hasRuns(), false);

  retainers.resume(); retainers.resume();
  const finishRetry = lease.beginRun();
  lease.dispose(); lease.dispose();
  assert.deepEqual(observed, [{ revision: 1, owners: ['undo:retry'] }], 'pins, admission and offer changes do not change manifest membership');
  finishRetry(); finishRetry();
  const editor = retainers.capture('editor', projection('editor:next'));
  assert.deepEqual(ownerIds(retainers.snapshot()), ['editor:next'], 'a throwing observer cannot make capture lose the new owner');
  stopObserving(); stopObserving();
  editor.dispose();
  assert.deepEqual(observed, [{ revision: 1, owners: ['undo:retry'] }, { revision: 2, owners: [] },
    { revision: 3, owners: ['editor:next'] }]);
  assert.equal(throwingCalls, 4);
  stopThrowing();
  assert.deepEqual(retainers.snapshot(), { owners: [], complete: true, revision: 4 });
});

test('捕获与快照均隔离可变输入，未知状态不能被外部修改成完整', () => {
  const retainers = new SourceRetainers();
  const input = manifest([owner('undo:isolated', [path('source'), path('asset', 'D:/isolated/picture.png', 'asset')], ['assets-unverified'])]);
  const expected = structuredClone(input);
  const lease = retainers.capture('editor', input);
  input.complete = true;
  input.owners[0].ownerId = 'wrong-owner';
  input.owners[0].paths[0].path = 'D:/isolated/changed.md';
  input.owners[0].paths.push(path('injected'));
  input.owners[0].unknown.length = 0;
  input.owners.push(owner('injected-owner'));
  const saved = retainers.snapshot();
  assert.deepEqual(saved, { ...merge([expected]), revision: 1 });
  saved.complete = true; saved.revision = 999;
  saved.owners[0].paths[0].kind = 'original';
  saved.owners[0].paths[0].path = 'D:/isolated/snapshot-mutation.md';
  saved.owners[0].unknown.length = 0;
  saved.owners[0].ownerId = 'snapshot-mutation';
  saved.owners.push(owner('snapshot-extra'));
  assert.deepEqual(retainers.snapshot(), { ...merge([expected]), revision: 1 });
  const merged = merge([expected]);
  merged.owners[0].paths.length = 0; merged.owners[0].unknown.length = 0;
  assert.deepEqual(expected.owners[0].paths.length, 2);
  assert.deepEqual(expected.owners[0].unknown, ['assets-unverified']);
  assert.equal(merge([manifest([]), retainers.snapshot()]).complete, false);
  assert.equal(merge([manifest([owner('known-but-unverified')], false)]).complete, false, 'false completeness remains false even without a listed unknown');
  lease.dispose();
});

test('owner、path、unknown 共用预算逐类核总和，越界拒绝且保留全部旧 lease', () => {
  const budgets = [
    { kind: 'owner', maximum: 4096, make: (prefix, count) => manifest(Array.from({ length: count }, (_, index) => owner(`${prefix}:${index}`, []))) },
    { kind: 'path', maximum: 8192, make: (prefix, count) => manifest([owner(prefix, Array.from({ length: count }, (_, index) => path(`ref:${index}`)))]) },
    { kind: 'unknown', maximum: 8192, make: (prefix, count) => manifest([owner(prefix, [], Array.from({ length: count }, (_, index) => `unknown:${index}`))]) },
  ];
  for (const { kind, maximum, make } of budgets) {
    const retainers = new SourceRetainers();
    const lower = make(`${kind}:base`, maximum - 1);
    const last = make(`${kind}:last`, 1);
    const overflow = make(`${kind}:overflow`, 1);
    for (const input of [lower, last, overflow]) assert.doesNotThrow(() => merge([input]), `${kind}: each root is independently valid`);
    const baseLease = retainers.capture('undo', lower);
    const lastLease = retainers.capture('editor', last);
    const atLimit = retainers.snapshot();
    assert.deepEqual(merge([lower, last]), { owners: atLimit.owners, complete: atLimit.complete });
    assert.throws(() => merge([lower, last, overflow]), errorCode(`${kind}-limit`));
    assert.throws(() => retainers.capture('undo', overflow), errorCode(`${kind}-limit`));
    assert.deepEqual(retainers.snapshot(), atLimit, `${kind}: rejecting new admission cannot delete or evict an existing holder`);
    const finish = baseLease.beginRun();
    baseLease.dispose(); lastLease.dispose();
    assert.equal(retainers.hasRuns(), true);
    assert.deepEqual(retainers.snapshot().owners, merge([lower]).owners, `${kind}: cleanup leaves the still-running prior holder`);
    finish();
    assert.deepEqual(retainers.snapshot(), { owners: [], complete: true, revision: 4 });
  }
});

test('字段、native 文本、定位符和身份冲突被拒绝，不混归属或伪造完整', () => {
  const retainers = new SourceRetainers();
  const held = retainers.capture('undo', projection('undo:original'));
  const original = retainers.snapshot();
  const invalid = [];
  const bad = (name, value, code) => invalid.push({ name, value, code });
  bad('not-an-array', null, 'invalid-manifests');
  bad('manifest-not-an-object', [null], 'invalid-manifest');
  bad('owners-not-an-array', [{ owners: {}, complete: true }], 'invalid-manifest');
  bad('complete-not-boolean', [{ owners: [], complete: 1 }], 'invalid-manifest');
  for (const id of ['', 'x'.repeat(129), 'bad\u0000owner', 'bad\u007fowner', 'bad\u009fowner'])
    bad('owner-text:' + JSON.stringify(id), [manifest([owner(id)])], 'invalid-owner');
  bad('owner-extra-field', [manifest([{ ...owner('bad-owner'), body: 'must-not-be-retained' }])], 'invalid-owner');
  bad('owner-missing-field', [manifest([{ ownerId: 'bad-owner', paths: [] }], true)], 'invalid-owner');
  bad('paths-not-array', [{ owners: [{ ownerId: 'bad-owner', paths: {}, unknown: [] }], complete: true }], 'invalid-owner');
  bad('unknown-not-array', [{ owners: [{ ownerId: 'bad-owner', paths: [], unknown: {} }], complete: false }], 'invalid-owner');
  for (const ref of ['', 'r'.repeat(257), 'bad\u0001ref', 'bad\u0085ref'])
    bad('ref-text:' + JSON.stringify(ref), [manifest([owner('bad-owner', [path(ref)])])], 'invalid-path');
  bad('path-extra-field', [manifest([owner('bad-owner', [{ ...path('document'), payload: 'not-source-metadata' }])])], 'invalid-path');
  bad('path-missing-field', [manifest([owner('bad-owner', [{ ref: 'document', path: 'D:/isolated/file.md' }])])], 'invalid-path');
  bad('invalid-kind', [manifest([owner('bad-owner', [path('document', 'D:/isolated/file.md', 'directory')])])], 'invalid-path');
  for (const locator of ['', 'relative.md', 'file:///D:/file.md', 'D:relative.md', 'D:/a/../b.md', 'D:/./b.md',
    'D:/a//b.md', 'D:/a./b.md', 'D:/a /b.md', 'D:/file.md:stream', '\\\\?\\D:\\file.md',
    '\\\\.\\pipe\\name', 'D:/bad\u001f.md', 'D:/bad\u0085.md', 'D:/bad?.md', 'D:/' + 'x'.repeat(32765)])
    bad('locator:' + JSON.stringify(locator), [manifest([owner('bad-owner', [path('document', locator)])])], 'invalid-path');
  for (const reason of ['', 'u'.repeat(257), 'bad\u0002unknown', 'bad\u009funknown'])
    bad('unknown-text:' + JSON.stringify(reason), [manifest([owner('bad-owner', [], [reason])], false)], 'invalid-unknown');
  bad('repeated-unknown', [manifest([owner('bad-owner', [], ['unknown', 'unknown'])], false)], 'invalid-unknown');
  bad('unknown-with-true-completeness', [manifest([owner('bad-owner', [], ['assets-unverified'])], true)], 'invalid-completeness');
  bad('same-owner-same-path', [projection('undo:original'), projection('undo:original')], 'duplicate-owner');
  bad('same-owner-different-path', [projection('undo:original'), manifest([owner('undo:original', [path('document', 'D:/isolated/other.md')])])], 'duplicate-owner');
  bad('duplicate-ref-same-path', [manifest([owner('bad-owner', [path('same'), path('same')])])], 'duplicate-ref');
  bad('duplicate-ref-other-path', [manifest([owner('bad-owner', [path('same'), path('same', 'D:/isolated/other.md')])])], 'duplicate-ref');
  for (const fixture of invalid) assert.throws(() => merge(fixture.value), errorCode(fixture.code), fixture.name);
  assert.throws(() => retainers.capture('undo', projection('undo:original')), errorCode('duplicate-owner'));
  assert.throws(() => retainers.capture('unexpected-reason', projection('new-owner')), /source-retainer-reason/);
  assert.throws(() => retainers.capture('editor', manifest([owner('new-owner', [], ['unknown'])], true)), errorCode('invalid-completeness'));
  assert.deepEqual(retainers.snapshot(), original, 'bad candidates cannot mutate the established recoverable owner');
  const independent = merge([manifest([owner('owner:甲', [path('same', '\\\\server\\share\\文档.md')], ['unknown'])], false),
    manifest([owner('owner:乙', [path('same', '\\\\server\\share\\文档.md')], ['unknown'])], false)]);
  assert.equal(independent.owners.length, 2);
  assert.equal(independent.owners.reduce((count, item) => count + item.paths.length, 0), 2);
  assert.equal(independent.complete, false);
  held.dispose();
  console.log(JSON.stringify({ evidence: 'invalid-input-fixtures', rejected: invalid.length,
    independentSamePathOwners: independent.owners.length, completeness: independent.complete }));
});
