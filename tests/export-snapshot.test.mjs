import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = join(repository, 'lib', 'export-snapshot.ts');
const source = readFileSync(sourcePath, 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const temporaryParent = realpathSync(tmpdir());
const temporaryRoot = mkdtempSync(join(temporaryParent, 'malo-export-snapshot-'));
const modulePath = join(temporaryRoot, 'export-snapshot.mjs');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, strict: true },
  fileName: sourcePath,
  reportDiagnostics: true,
});
assert.deepEqual(compiled.diagnostics, [], 'module transpilation must have no syntax diagnostics');
assert.doesNotMatch(compiled.outputText, /^import\s/m, 'type imports must leave no runtime dependencies');
writeFileSync(modulePath, compiled.outputText, 'utf8');
const { ExportSnapshotBuilder, reusableExportParameters } = await import(pathToFileURL(modulePath).href);
console.log(JSON.stringify({ evidence: 'environment', node: process.version, typescript: ts.version,
  source: sourcePath, sourceSHA256: hash(source), testSHA256: hash(readFileSync(fileURLToPath(import.meta.url))),
  temporaryRoot, compiledFiles: 1, applicationProcesses: 0 }));

after(() => {
  // Only delete the uniquely created directory after resolving its actual
  // location. Never enumerate or delete any sibling temporary directory.
  const actualRoot = realpathSync(temporaryRoot);
  const child = relative(temporaryParent, actualRoot);
  assert.ok(child && !child.startsWith(`..${sep}`) && child !== '..' && !resolve(child).startsWith('\\\\'));
  assert.equal(dirname(actualRoot).toLowerCase(), temporaryParent.toLowerCase());
  assert.ok(basename(actualRoot).startsWith('malo-export-snapshot-'));
  rmSync(actualRoot, { recursive: true, force: false });
  assert.equal(existsSync(temporaryRoot), false);
  console.log(JSON.stringify({ evidence: 'cleanup', temporaryRoot, removed: true, remainingApplicationProcesses: 0 }));
});

function fixture() {
  return {
    doc: {
      id: 'doc-1', name: '测试.md', origin: '本地导入', addedAt: 1,
      content: '# Saved\n正文', draft: '# Draft\n修改稿', tags: ['一', '二'],
      structured: {
        schema: 1, id: 'draft-1', materialId: 'material-1', revision: 1, savedAt: null, updatedAt: 1, saved: null,
        working: { content: { schema: 1, materialId: 'material-1', blocks: [
          { id: 'table', kind: 'table', cells: [{ row: 0, column: 0, blocks: [
            { id: 'paragraph', kind: 'paragraph', runs: [{ text: '嵌套人工稿', bold: true }], sources: [] },
          ] }], sources: [] },
        ] }, sources: [{ sourceId: 'source-1', byteVersion: 'disk-version', resourceId: 'resource-1' }], resourceIds: ['resource-1'] },
      },
    },
    annotations: [
      { id: 'annotation-1', documentId: 'doc-1', anchor: { quote: '正文', prefix: '', suffix: '', start: 8, fingerprint: 'x', occurrences: 1 },
        color: 'yellow', note: '批注', createdAt: 1, replies: [{ id: 'reply-1', text: '回复', createdAt: 2 }] },
      { id: 'annotation-2', documentId: 'doc-1', anchor: { quote: '稿', prefix: '', suffix: '', start: 2, fingerprint: 'y', occurrences: 1 },
        color: 'green', note: '第二条', createdAt: 2 },
      { id: 'foreign-annotation', documentId: 'doc-2', anchor: {}, note: '其他文档' },
    ],
    marks: [
      { id: 'mark-1', documentId: 'doc-1', heading: '标题', scrollTop: 1, percent: 2, note: '书签', createdAt: 1, sourceLine: 1 },
      { id: 'mark-2', documentId: 'doc-1', heading: '尾段', scrollTop: 2, percent: 3, note: '第二条', createdAt: 2, sourceLine: 3 },
      { id: 'foreign-mark', documentId: 'doc-2', note: '其他文档' },
    ],
    context: { taskId: 'export-task-1', documentId: 'doc-1', side: 'single', scope: { kind: 'document' },
      sourceContent: '# Complete source\n正文\n# Second chapter\n尾段', sourcePath: 'D:/fixture/source.md', sourceByteVersion: 'disk-version-1' },
    parameters: { kind: 'html', paper: 'A4', margin: 18, landscape: false, pageNumbers: true, headerFooter: false, ignoreMissing: false },
    language: 'zh-CN',
  };
}

const nestedRun = input => input.doc.structured.working.content.blocks[0].cells[0].blocks[0].runs[0];
const snapshot = (input = fixture(), content = '<p>固定导出</p>') => new ExportSnapshotBuilder(input).seal(content);
function reversedKeys(value) {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reversedKeys(item)]));
  return value;
}
function deferredBlob(parts, options) {
  let release, started;
  const gate = new Promise(resolveGate => { release = resolveGate; });
  const reading = new Promise(resolveStarted => { started = resolveStarted; });
  class DelayedBlob extends Blob {
    async arrayBuffer() { started(); await gate; return super.arrayBuffer(); }
  }
  return { bytes: new DelayedBlob(parts, options), release, reading };
}

test('constructor synchronously owns and deeply freezes document, replies, marks and nested structured draft', async () => {
  const input = fixture();
  const expected = structuredClone(input);
  const builder = new ExportSnapshotBuilder(input);
  input.doc.content = '外部新原稿'; input.doc.draft = '外部新草稿'; input.doc.tags.push('三');
  input.annotations[0].anchor.quote = '新锚点'; input.annotations[0].replies[0].text = '新回复';
  input.marks[0].note = '新书签'; nestedRun(input).text = '新结构稿';
  input.context.sourceContent = '外部新完整来源'; input.parameters.margin = 30; input.language = 'en';
  const actual = await builder.seal('fixed');
  expected.annotations = expected.annotations.filter(item => item.documentId === 'doc-1');
  expected.marks = expected.marks.filter(item => item.documentId === 'doc-1');
  assert.deepEqual(actual.input, expected);
  for (const value of [actual, actual.input, actual.input.doc, actual.input.doc.tags, actual.input.annotations,
    actual.input.annotations[0].replies[0], actual.input.marks[0], nestedRun(actual.input), actual.input.context.scope]) assert.ok(Object.isFrozen(value));
  assert.throws(() => { builder.input.doc.draft = 'overwrite'; }, TypeError);
  assert.throws(() => { builder.input = input; }, TypeError);
  assert.equal(input.doc.content, '外部新原稿', 'caller objects must not be frozen');
});

test('unrelated associations are filtered before cloning and never retained', async () => {
  const input = fixture();
  input.annotations[2].uncloneable = () => 'foreign data';
  input.marks[2].uncloneable = () => 'foreign data';
  const result = await snapshot(input);
  assert.deepEqual(result.input.annotations.map(item => item.id), ['annotation-1', 'annotation-2']);
  assert.deepEqual(result.input.marks.map(item => item.id), ['mark-1', 'mark-2']);
});

test('document/context mismatch and invalid context or scope are rejected', () => {
  for (const mutate of [
    input => { input.context.documentId = 'doc-2'; }, input => { input.context.side = 'unknown'; },
    input => { input.context.taskId = ''; }, input => { input.context.sourceContent = null; },
    input => { input.context.sourceByteVersion = 42; }, input => { input.context.scope = { kind: 'selection' }; },
    input => { input.context.scope = { kind: 'chapter', ordinal: -1, title: '', level: 1 }; },
    input => { input.context.scope = { kind: 'chapter', ordinal: 0, title: '', level: 7 }; },
  ]) {
    const input = fixture(); mutate(input);
    assert.throws(() => new ExportSnapshotBuilder(input), /export-(document-mismatch|context|scope)/);
  }
});

test('parameter defaults and finite margin normalization are deterministic', async () => {
  const input = fixture(); input.parameters = {};
  assert.deepEqual(new ExportSnapshotBuilder(input).input.parameters, fixture().parameters);
  for (const [margin, expected] of [[-1, 5], [100, 40], [18.125, 18.125]]) {
    const current = fixture(); current.parameters.margin = margin;
    const normalized = fixture(); normalized.parameters.margin = expected;
    assert.equal((await snapshot(current)).key, (await snapshot(normalized)).key);
  }
  for (const [field, invalid] of [['margin', NaN], ['margin', Infinity], ['margin', '18'], ['margin', null],
    ['kind', 'word'], ['kind', null], ['paper', 'A3'], ['landscape', 1], ['pageNumbers', 'true'], ['headerFooter', null], ['ignoreMissing', 0]]) {
    const current = fixture(); current.parameters[field] = invalid;
    assert.throws(() => new ExportSnapshotBuilder(current), /invalid-export-/);
  }
});

test('canonical identity ignores object insertion order but includes the generator contract', async () => {
  const result = await snapshot();
  assert.equal(result.key, (await snapshot(reversedKeys(fixture()))).key);
  const identity = {
    contract: 'malo-export-snapshot-v1', input: result.input,
    payload: { byteVersion: result.byteVersion, byteLength: result.byteLength }, resources: [],
  };
  const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : value && typeof value === 'object'
    ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
  assert.equal(result.key, hash(canonical(identity)), 'contract and complete input must participate in the key');
});

test('all semantic input fields and actual payload changes invalidate identity', async () => {
  const baseline = (await snapshot()).key;
  const mutations = {
    savedBody: input => { input.doc.content += '!'; }, draftBody: input => { input.doc.draft += '!'; },
    documentName: input => { input.doc.name += '!'; }, fixedSide: input => { input.context.side = 'right'; },
    documentIdentity: input => { input.doc.id = input.context.documentId = 'doc-other'; },
    taskIdentity: input => { input.context.taskId += '-2'; }, sourceBody: input => { input.context.sourceContent += '!'; },
    sourcePath: input => { input.context.sourcePath += '!'; }, diskVersion: input => { input.context.sourceByteVersion += '!'; },
    chapterScope: input => { input.context.scope = { kind: 'chapter', ordinal: 0, title: '一', level: 1 }; },
    kind: input => { input.parameters.kind = 'pdf'; }, paper: input => { input.parameters.paper = 'Letter'; },
    margin: input => { input.parameters.margin = 18.1; }, landscape: input => { input.parameters.landscape = true; },
    pageNumbers: input => { input.parameters.pageNumbers = false; }, headerFooter: input => { input.parameters.headerFooter = true; },
    ignoreMissing: input => { input.parameters.ignoreMissing = true; }, language: input => { input.language = 'en'; },
    annotation: input => { input.annotations[0].anchor.quote += '!'; }, reply: input => { input.annotations[0].replies[0].text += '!'; },
    mark: input => { input.marks[0].note += '!'; }, nestedStructuredText: input => { nestedRun(input).text += '!'; },
  };
  for (const [label, mutate] of Object.entries(mutations)) {
    const input = fixture(); mutate(input);
    assert.notEqual((await snapshot(input)).key, baseline, label);
  }
  assert.notEqual((await snapshot(fixture(), '<p>different bytes</p>')).key, baseline);
  const chapter = fixture(); chapter.context.scope = { kind: 'chapter', ordinal: 0, title: '一', level: 1 };
  const chapterKey = (await snapshot(chapter)).key;
  for (const [field, value] of [['ordinal', 1], ['title', '二'], ['level', 2]]) {
    const changed = structuredClone(chapter); changed.context.scope[field] = value;
    assert.notEqual((await snapshot(changed)).key, chapterKey, `chapter ${field}`);
  }
});

test('semantic array order is preserved in document tags, annotations and marks', async () => {
  const baseline = (await snapshot()).key;
  for (const mutate of [input => input.doc.tags.reverse(), input => input.annotations.reverse(), input => input.marks.reverse()]) {
    const input = fixture(); mutate(input);
    assert.notEqual((await snapshot(input)).key, baseline);
  }
});

test('payload version and length describe actual UTF-8 bytes, including valid empty markdown', async () => {
  for (const content of ['', '中文🙂\r\nالعربية\u0000', '\ud800']) {
    const input = fixture(); input.parameters.kind = 'markdown';
    const result = await snapshot(input, content);
    assert.equal(result.content, content);
    assert.equal(result.byteLength, Buffer.byteLength(content, 'utf8'));
    assert.equal(result.byteVersion, hash(Buffer.from(content, 'utf8')));
  }
});

test('disk source version, complete source body and subset payload versions remain distinct', async () => {
  const input = fixture(); input.doc.content = '章节子集'; input.doc.draft = '';
  input.context.scope = { kind: 'chapter', ordinal: 1, title: '第二章', level: 1 };
  const result = await snapshot(input, '');
  assert.equal(result.input.context.sourceContent, fixture().context.sourceContent);
  assert.equal(result.input.context.sourceByteVersion, 'disk-version-1');
  assert.equal(result.input.doc.draft, '');
  assert.equal(result.byteVersion, hash(''));
  assert.notEqual(result.byteVersion, result.input.context.sourceByteVersion);
  assert.notEqual(result.byteVersion, hash(result.input.context.sourceContent));
});

test('resource manifest contains real immutable Blob bytes and actual SHA-256', async () => {
  const array = new Uint8Array([0, 1, 128, 255]);
  const blob = new Blob([array], { type: 'IMAGE/PNG' }); array.fill(9);
  const builder = new ExportSnapshotBuilder(fixture());
  await builder.captureResource('image', 'https://fixture/image.png', blob);
  const result = await builder.seal('payload');
  assert.ok(Object.isFrozen(result.resources)); assert.ok(Object.isFrozen(result.resources[0]));
  const resource = result.resources[0];
  assert.deepEqual({ ...resource, bytes: undefined }, { kind: 'image', source: 'https://fixture/image.png', status: 'captured',
    byteLength: 4, byteVersion: hash(Buffer.from([0, 1, 128, 255])), mediaType: 'image/png', bytes: undefined });
  assert.deepEqual(Buffer.from(await resource.bytes.arrayBuffer()), Buffer.from([0, 1, 128, 255]));
  assert.notEqual(resource.bytes, blob);
  assert.throws(() => { result.resources.push(resource); }, TypeError);
});

test('resource order is canonical while bytes, media type, role and source affect identity', async () => {
  async function resourceSnapshot(resources) {
    const builder = new ExportSnapshotBuilder(fixture());
    for (const [kind, source, content, type] of resources) await builder.captureResource(kind, source, new Blob([content], { type }));
    return builder.seal('payload');
  }
  const resources = [['image', '/a', 'abcd', 'image/png'], ['font', '/z', 'font', 'font/woff2']];
  const baseline = await resourceSnapshot(resources);
  assert.equal(baseline.key, (await resourceSnapshot([...resources].reverse())).key);
  assert.deepEqual(baseline.resources.map(item => item.kind), ['font', 'image']);
  for (const [index, value] of [[0, 'diagram'], [1, '/b'], [2, 'abce'], [3, 'image/jpeg']]) {
    const changed = structuredClone(resources); changed[0][index] = value;
    assert.notEqual((await resourceSnapshot(changed)).key, baseline.key, `resource field ${index}`);
  }
});

test('same resource bytes are idempotent and do not consume a second budget slot', async () => {
  const builder = new ExportSnapshotBuilder(fixture(), { maxResources: 1, maxResourceBytes: 4 });
  await Promise.all(Array.from({ length: 4 }, () => builder.captureResource('font', '/font', new Blob(['font'], { type: 'font/woff2' }))));
  const result = await builder.seal('fixed');
  assert.equal(result.resources.length, 1); assert.equal(result.resources[0].byteLength, 4);
});

test('conflicting bytes or media type reject without replacing accepted resources and prevent seal', async () => {
  for (const [kind, content, type] of [['image', 'diff', 'image/png'], ['diagram', 'diff', 'image/png'], ['image', 'same', 'image/jpeg']]) {
    const builder = new ExportSnapshotBuilder(fixture(), { maxResourceBytes: 4 });
    await builder.captureResource('image', '/shared', new Blob(['same'], { type: 'image/png' }));
    await assert.rejects(builder.captureResource(kind, '/shared', new Blob([content], { type })), /resource-conflict|resource-byte-limit/);
    await builder.captureResource('image', '/shared', new Blob(['same'], { type: 'image/png' }));
    await assert.rejects(builder.seal('fixed'), /resource-conflict|resource-byte-limit/);
  }
});

test('missing resources explicitly carry no guessed bytes and are idempotent', async () => {
  const builder = new ExportSnapshotBuilder(fixture(), { maxResources: 1, maxResourceBytes: 0 });
  builder.captureMissing('diagram', 'diagram-0'); builder.captureMissing('diagram', 'diagram-0');
  const result = await builder.seal('placeholder');
  assert.deepEqual(result.resources, [{ kind: 'diagram', source: 'diagram-0', status: 'missing', byteLength: 0, byteVersion: null, mediaType: null }]);
  assert.equal('bytes' in result.resources[0], false);
  assert.notEqual(result.key, (await snapshot(fixture(), 'placeholder')).key);
});

test('missing and captured states cannot be mixed for the same source', async () => {
  const missingFirst = new ExportSnapshotBuilder(fixture()); missingFirst.captureMissing('image', '/a');
  await assert.rejects(missingFirst.captureResource('diagram', '/a', new Blob(['a'])), /resource-conflict/);
  await assert.rejects(missingFirst.seal('x'), /resource-conflict/);
  const capturedFirst = new ExportSnapshotBuilder(fixture()); await capturedFirst.captureResource('image', '/a', new Blob(['a']));
  assert.throws(() => capturedFirst.captureMissing('image', '/a'), /resource-conflict/);
  await assert.rejects(capturedFirst.seal('x'), /resource-conflict/);
});

test('concurrent byte budget failures are atomic and do not retain failed-byte reservations', async () => {
  const builder = new ExportSnapshotBuilder(fixture(), { maxResourceBytes: 5, maxResources: 2 });
  const results = await Promise.allSettled([
    builder.captureResource('image', '/first', new Blob(['123'])), builder.captureResource('image', '/too-large', new Blob(['456'])),
  ]);
  assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].status, 'rejected');
  assert.match(results[1].reason.message, /resource-byte-limit/);
  await builder.captureResource('font', '/fits-released-budget', new Blob(['45']));
  await builder.captureResource('image', '/first', new Blob(['123']));
  await assert.rejects(builder.seal('x'), /resource-byte-limit/);
});

test('pending captures reserve item slots, with no partial registration after failed reads', async () => {
  const gate = deferredBlob(['a']);
  const builder = new ExportSnapshotBuilder(fixture(), { maxResources: 1 });
  const pending = builder.captureResource('image', '/pending', gate.bytes); await gate.reading;
  await assert.rejects(builder.captureResource('font', '/overflow', new Blob(['b'])), /resource-count-limit/);
  gate.release(); await pending;
  await assert.rejects(builder.seal('x'), /resource-count-limit/);
  class FailedBlob extends Blob { async arrayBuffer() { throw new Error('read-failed'); } }
  const failed = new ExportSnapshotBuilder(fixture(), { maxResources: 1, maxResourceBytes: 1 });
  await assert.rejects(failed.captureResource('image', '/failed', new FailedBlob(['x'])), /read-failed/);
  await failed.captureResource('font', '/reused-slot', new Blob(['y']));
  await assert.rejects(failed.seal('x'), /read-failed/);
});

test('default item ceiling is 1024 and optional limits can only lower hard ceilings', async () => {
  for (const limits of [{ maxResources: 1025 }, { maxResources: -1 }, { maxResources: 0.5 },
    { maxResourceBytes: 32 * 1024 * 1024 + 1 }, { maxResourceBytes: NaN }, { maxResourceBytes: Infinity }]) {
    assert.throws(() => new ExportSnapshotBuilder(fixture(), limits), /invalid-export-limit/);
  }
  const builder = new ExportSnapshotBuilder(fixture());
  for (let at = 0; at < 1024; at++) builder.captureMissing('image', `/missing-${at}`);
  builder.captureMissing('image', '/missing-0');
  assert.throws(() => builder.captureMissing('image', '/overflow'), /resource-count-limit/);
  await assert.rejects(builder.seal('x'), /resource-count-limit/);
  const none = await new ExportSnapshotBuilder(fixture(), { maxResources: 0, maxResourceBytes: 0 }).seal('');
  assert.deepEqual(none.resources, []);
});

test('actual returned byte length is checked, and unknown read failures never become a snapshot', async () => {
  class MisreportedBlob extends Blob { async arrayBuffer() { return new Uint8Array(6).buffer; } }
  const oversized = new ExportSnapshotBuilder(fixture(), { maxResourceBytes: 5, maxResources: 1 });
  await assert.rejects(oversized.captureResource('image', '/bad', new MisreportedBlob(['x'])), /resource-byte-limit/);
  await oversized.captureResource('image', '/valid', new Blob(['12345']));
  await assert.rejects(oversized.seal('x'), /resource-byte-limit/);
  class UnknownFailure extends Blob { async arrayBuffer() { return Promise.reject(undefined); } }
  const unknown = new ExportSnapshotBuilder(fixture());
  await assert.rejects(unknown.captureResource('image', '/unknown', new UnknownFailure(['a'])));
  await assert.rejects(unknown.seal('x'), /resource-capture-failed/);
});

test('seal waits for accepted resource reads and closes admission synchronously', async () => {
  const builder = new ExportSnapshotBuilder(fixture()); const gate = deferredBlob(['迟到资源']);
  const capture = builder.captureResource('image', '/delayed', gate.bytes); await gate.reading;
  let settled = false; const sealing = builder.seal('fixed').then(value => { settled = true; return value; });
  const repeated = builder.seal('fixed');
  await setImmediate(); assert.equal(settled, false);
  await assert.rejects(builder.captureResource('font', '/late', new Blob(['late'])), /snapshot-sealed/);
  assert.throws(() => builder.captureMissing('font', '/late'), /snapshot-sealed/);
  await assert.rejects(builder.seal('changed'), /content-conflict/);
  gate.release(); await capture;
  const result = await sealing;
  assert.equal(result.resources.length, 1); assert.equal(await repeated, result);
  assert.equal(await builder.seal('fixed'), result);
});

test('disposal refuses new work and cancels late registration from accepted reads and sealing', async () => {
  const builder = new ExportSnapshotBuilder(fixture()); const gate = deferredBlob(['late']);
  const capture = builder.captureResource('image', '/delayed', gate.bytes); await gate.reading;
  const captureRejected = assert.rejects(capture, /snapshot-disposed/);
  const sealRejected = assert.rejects(builder.seal('fixed'), /snapshot-disposed/);
  builder.dispose(); builder.dispose(); gate.release();
  await Promise.all([captureRejected, sealRejected]);
  await assert.rejects(builder.captureResource('image', '/new', new Blob()), /snapshot-disposed/);
  assert.throws(() => builder.captureMissing('image', '/new'), /snapshot-disposed/);
  await assert.rejects(builder.seal('fixed'), /snapshot-disposed/);
});

test('disposing a sealed builder cannot clear or change published resource bytes', async () => {
  const builder = new ExportSnapshotBuilder(fixture());
  await builder.captureResource('license', '/license', new Blob(['许可证'], { type: 'text/plain' }));
  const result = await builder.seal('fixed'); const key = result.key;
  builder.dispose();
  assert.equal(result.key, key); assert.equal(result.resources.length, 1);
  assert.equal(await result.resources[0].bytes.text(), '许可证');
  await assert.rejects(builder.seal('fixed'), /snapshot-disposed/);
});

test('payload character ceiling rejects oversized content without silently sealing another payload', async () => {
  const builder = new ExportSnapshotBuilder(fixture());
  await assert.rejects(builder.seal('x'.repeat(48 * 1024 * 1024 + 1)), /export-content-limit/);
  await assert.rejects(builder.seal(null), /invalid-export-content/);
  const result = await builder.seal(''); assert.equal(result.byteLength, 0);
  await assert.rejects(builder.seal('different'), /content-conflict/);
});

test('non-JSON semantic values and cycles fail explicitly instead of colliding in canonical identity', () => {
  for (const value of [new Date(0), new Map([['a', 'b']]), Infinity, 1n]) {
    const input = fixture(); input.doc.extra = value;
    assert.throws(() => new ExportSnapshotBuilder(input), /invalid-export-/);
  }
  const input = fixture(); input.doc.cycle = input.doc;
  assert.throws(() => new ExportSnapshotBuilder(input), /cyclic-export-input/);
});

test('invalid resource arguments are rejected before admission and valid work remains possible', async () => {
  const builder = new ExportSnapshotBuilder(fixture());
  await assert.rejects(builder.captureResource('unknown', '/x', new Blob()), /invalid-export-resource-kind/);
  await assert.rejects(builder.captureResource('image', '', new Blob()), /invalid-export-resource-source/);
  await assert.rejects(builder.captureResource('image', '/x', new Uint8Array()), /invalid-export-resource-bytes/);
  assert.throws(() => builder.captureMissing('font', ''), /invalid-export-resource-source/);
  assert.equal((await builder.seal('')).resources.length, 0);
});

test('structured table compatibility is an explicit captured output choice and changes snapshot identity', async () => {
  const input = fixture(), first = await new ExportSnapshotBuilder(input).seal('same content');
  input.parameters.structuredTables = 'html';
  const builder = new ExportSnapshotBuilder(input); delete input.parameters.structuredTables;
  const accepted = await builder.seal('same content');
  assert.equal(accepted.input.parameters.structuredTables, 'html');
  assert.notEqual(first.key, accepted.key);
  const invalid = fixture(); invalid.parameters.structuredTables = 'flatten';
  assert.throws(() => new ExportSnapshotBuilder(invalid), /invalid-export-table-mode/);
});

test('successful output preferences never reuse a note selection, table consent, paths or task bytes', () => {
  const input = { ...fixture().parameters, kind: 'markdown', annotationIds: ['private-note'], structuredTables: 'html',
    sourcePath: 'C:/private/source.md', content: 'old private content', taskId: 'old-task', fontSize: 12 };
  const result = reusableExportParameters(input);
  assert.deepEqual(result, { kind: 'markdown', paper: input.paper, margin: input.margin, landscape: input.landscape,
    pageNumbers: input.pageNumbers, headerFooter: input.headerFooter, fontSize: 12 });
  assert.equal(reusableExportParameters({ ...input, kind: 'excerpts' }), undefined, 'selected excerpts must not reopen as all notes');
  for (const invalid of [undefined, null, { kind: 'pdf', margin: NaN }, { kind: 'docx', fontSize: 99 }, { kind: 'unknown' }]) assert.equal(reusableExportParameters(invalid), undefined);
  assert.equal(reusableExportParameters({ ...input, kind: 'pdf', pdfLayout: 'source-pages', margin: 0 }), undefined);
});

test('isolated source-page layout captures zero margins and refuses ordinary reflow or page decorations', async () => {
  const input = fixture(); Object.assign(input.parameters, { kind: 'pdf', pdfLayout: 'source-pages', margin: 0, landscape: false, pageNumbers: false, headerFooter: false });
  const snapshot = await new ExportSnapshotBuilder(input).seal('fixed original pages');
  assert.equal(snapshot.input.parameters.margin, 0); assert.equal(snapshot.input.parameters.pdfLayout, 'source-pages');
  for (const change of [{ margin: 5 }, { kind: 'html' }, { landscape: true }, { pageNumbers: true }, { headerFooter: true }, { pdfLayout: 'unknown' }])
    assert.throws(() => new ExportSnapshotBuilder({ ...input, parameters: { ...input.parameters, ...change } }), /invalid-export-pdf-layout/);
});
