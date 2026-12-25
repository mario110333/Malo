import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ts = createRequire(import.meta.url)('typescript');
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = join(repository, 'lib', 'output-source-manifest.ts');
const source = readFileSync(sourcePath, 'utf8');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const temporaryParent = realpathSync(tmpdir());
const temporaryRoot = mkdtempSync(join(temporaryParent, 'malo-source-manifest-'));
const marker = randomUUID();
writeFileSync(join(temporaryRoot, '.owner'), marker);
after(() => {
  const actual = realpathSync(temporaryRoot);
  assert.equal(actual.toLowerCase(), temporaryRoot.toLowerCase());
  assert.equal(dirname(actual).toLowerCase(), temporaryParent.toLowerCase());
  assert.equal(lstatSync(actual).isSymbolicLink(), false);
  assert.ok(basename(actual).startsWith('malo-source-manifest-'));
  assert.equal(readFileSync(join(actual, '.owner'), 'utf8'), marker);
  rmSync(actual, { recursive: true, force: false });
  assert.equal(existsSync(temporaryRoot), false);
  console.log(JSON.stringify({ evidence: 'cleanup', temporaryRoot, removed: true, ownedApplicationProcessesCreated: 0 }));
});
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, strict: true },
  fileName: sourcePath, reportDiagnostics: true,
});
assert.deepEqual(compiled.diagnostics, []);
const associationSource = readFileSync(join(repository, 'lib/document-association.ts'), 'utf8');
const associationCode = ts.transpileModule(associationSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
assert.doesNotMatch(associationCode, /^import\s/m, 'association validation must remain metadata-only');
writeFileSync(join(temporaryRoot, 'document-association.mjs'), associationCode);
const modulePath = join(temporaryRoot, 'output-source-manifest.mjs');
writeFileSync(modulePath, compiled.outputText.replace('./document-association', './document-association.mjs'));
const { collectOutputSourceManifest: collect, OutputSourceManifestError } = await import(pathToFileURL(modulePath).href);
console.log(JSON.stringify({ evidence: 'environment', node: process.version, typescript: ts.version, temporaryRoot,
  sourceSHA256: hash(source), associationSHA256: hash(associationSource), testSHA256: hash(readFileSync(fileURLToPath(import.meta.url))), compiledModules: 2, ownedApplicationProcessesCreated: 0 }));

const document = (id, extra = {}) => ({ id, name: `${id}.md`, origin: '本地导入', sourceKind: 'local', addedAt: 1, content: '人工正文', ...extra });
const assets = (docs, paths = [], complete = true) => ({ assetsByOwner: new Map(docs.map(doc => [doc.id, { paths, complete }])) });
const version = (sourceId, letter = 'a', byteLength = 100) => ({ sourceId, byteVersion: letter.repeat(64), byteLength });
const spec = (ownerId, source) => ({ materialId: ownerId, source, pageCount: 1, selectedPages: [0], optionsVersion: 'options-1', engines: { ocr: { id: 'ocr', version: '1', modelVersion: '1' } } });
const task = (id, ownerId, source) => ({ schema: 1, id, revision: 1, spec: spec(ownerId, source), state: 'ready', runId: null,
  pages: [{ pageIndex: 0, state: 'pending', attempts: 0, resultId: null, errorCode: null }], createdAt: 1, updatedAt: 1 });
const page = (id, ownerId, source) => ({ schema: 1, id, materialId: ownerId, source, pageIndex: 0,
  geometry: { width: 10, height: 10, unit: 'image-px', origin: 'top-left', rotation: 0 },
  engine: { id: 'ocr', version: '1', modelVersion: '1' }, optionsVersion: 'options-1', method: 'ocr', state: 'blank', rawText: '', blocks: [], diagnostics: [] });
const draft = (ownerId, sources) => ({ content: { schema: 1, materialId: ownerId, blocks: [] },
  sources: sources.map((source, index) => ({ ...source, resourceId: 'resource-' + index })), resourceIds: sources.map((_, index) => 'resource-' + index) });
function structure(id = 'structured') {
  const old = version('source-A'), current = version('source-A', 'b'), other = version('source-B', 'c');
  return document(id, { content: '', sourceKind: 'imported', structured: {
    schema: 1, id: 'draft-' + id, materialId: id, revision: 2, saved: draft(id, [old]), working: draft(id, [old, current, other]), savedAt: 1, updatedAt: 2,
  }, recognition: { schema: 1, spec: spec(id, current), options: {}, accepted: [page('accepted-old', id, old)],
    task: task('task-current', id, current), candidates: [page('candidate-current', id, current)],
    history: [{ task: task('task-old', id, old), candidates: [page('candidate-old', id, old)], options: {} }] },
  sourceLinks: [link(current, 'D:/original/current.pdf'), link(other, 'D:/original/other.png')] });
}
const link = (source, path, status = 'linked') => ({ sourceId: source.sourceId, name: '原件.pdf', path, version: { ...source }, pageCount: 1, status });
function code(expected) { return error => error instanceof OutputSourceManifestError && error.code === 'output-source-manifest-' + expected; }
function freeze(value) {
  if (value && typeof value === 'object') { for (const item of Object.values(value)) freeze(item); Object.freeze(value); }
  return value;
}

test('ordinary, legacy, hidden and unloaded owners all retain known paths and original IDs', () => {
  const docs = [document('visible', { filePath: 'D:/docs/visible.md' }),
    document('legacy', { assetRoot: 'D:\\legacy', name: '旧文件.md' }),
    document('hidden', { filePath: 'D:\\docs\\hidden.md', libraryHidden: true, unloaded: true }),
    document('unc', { filePath: '\\\\server\\share\\network.md' })];
  const result = collect(docs, assets(docs));
  assert.equal(result.complete, true); assert.equal(result.owners.length, 4);
  assert.deepEqual(result.owners.map(owner => owner.ownerId), ['hidden', 'legacy', 'unc', 'visible']);
  assert.equal(result.owners.find(owner => owner.ownerId === 'legacy').paths[0].path, 'D:\\legacy/旧文件.md');
  for (const owner of result.owners) assert.equal(owner.paths[0].kind, 'document');
  const missing = document('missing', { filePath: 'D:/missing.md', missing: true });
  const absent = collect([missing], assets([missing]));
  assert.equal(absent.owners[0].paths[0].path, 'D:/missing.md');
  assert.deepEqual(absent.owners[0].unknown, ['document-missing']); assert.equal(absent.complete, false);
});

test('pathless imports remain unknown while explicit built-in and untitled provenance can be memory-only', () => {
  const docs = [document('imported', { sourceKind: 'imported' }), document('old-local', { sourceKind: undefined }),
    document('built', { sourceKind: 'built-in' }), document('new', { sourceKind: 'untitled' }),
    document('old-built', { sourceKind: undefined, origin: '内置' }), document('contradiction', { sourceKind: 'imported', origin: '内置' })];
  const result = collect(docs, assets(docs));
  for (const id of ['imported', 'old-local', 'contradiction']) assert.deepEqual(result.owners.find(owner => owner.ownerId === id).unknown, ['document-pathless']);
  for (const id of ['built', 'new', 'old-built']) assert.deepEqual(result.owners.find(owner => owner.ownerId === id).unknown, []);
  assert.equal(result.complete, false);
  const builtin = docs.filter(doc => ['built', 'new', 'old-built'].includes(doc.id));
  assert.equal(collect(builtin, assets(builtin)).complete, true);
});

test('missing or incomplete asset inventories remain explicit even for empty or built-in documents', () => {
  const doc = document('empty', { sourceKind: 'untitled', content: '' });
  assert.deepEqual(collect([doc]).owners[0].unknown, ['assets-unverified']);
  const partial = collect([doc], assets([doc], ['D:/assets/image.png'], false));
  assert.equal(partial.complete, false); assert.equal(partial.owners[0].paths[0].kind, 'asset');
  assert.deepEqual(partial.owners[0].unknown, ['assets-unverified']);
  assert.equal(collect([doc], assets([doc])).complete, true);
});

test('invalid locators are unknown and never resolved against cwd or emitted as paths', () => {
  for (const path of ['relative.md', '/root.md', 'D:relative.md', 'file:///D:/source.md', 'https://host/source.md',
    '\\\\?\\D:\\source.md', '\\\\.\\NUL', 'D:/a/../source.md', 'D:/a/./source.md', 'D:/source.md:stream', 'D:/bad\u0000.md', 'D:/dot./source.md']) {
    const doc = document('invalid', { filePath: path });
    const owner = collect([doc], assets([doc])).owners[0];
    assert.deepEqual(owner.paths, [], path); assert.deepEqual(owner.unknown, ['document-invalid-locator'], path);
  }
  const invalidLegacy = document('legacy', { assetRoot: 'relative', name: 'source.md' });
  assert.deepEqual(collect([invalidLegacy], assets([invalidLegacy])).owners[0].unknown, ['document-invalid-legacy-locator']);
  const escapedName = document('legacy', { assetRoot: 'D:/docs', name: '../source.md' });
  assert.deepEqual(collect([escapedName], assets([escapedName])).owners[0].paths, []);
  const explicit = document('primary', { filePath: 'D:/primary.md', assetRoot: 'D:/assets', name: 'different.md' });
  assert.deepEqual(collect([explicit], assets([explicit])).owners[0].paths.map(item => item.path), ['D:/primary.md']);
});

test('all saved, working, recognition and historical source versions are accounted without borrowing a newer locator', () => {
  const doc = structure();
  const result = collect([doc], assets([doc]));
  assert.deepEqual(result.owners[0].paths.map(item => item.path).sort(), ['D:/original/current.pdf', 'D:/original/other.png']);
  assert.equal(result.owners[0].unknown.length, 1);
  assert.match(result.owners[0].unknown[0], /^original-locator-unverified:original:/);
  assert.equal(result.complete, false);
  const old = doc.structured.saved.sources[0];
  doc.sourceLinks[1] = link({ ...old, sourceId: 'source-B' }, 'D:/original/same-bytes-copy.pdf');
  const equalBytes = collect([doc], assets([doc]));
  assert.equal(equalBytes.complete, false, 'equal SHA under another source ID cannot discharge the old version');
  assert.ok(equalBytes.owners[0].unknown.some(reason => reason === result.owners[0].unknown[0]));
});

test('sources reachable only through task, history, accepted, candidates or links are never silently omitted', () => {
  const doc = structure(); const unique = label => version(label);
  const refs = [unique('task-only'), unique('history-only'), unique('accepted-only')];
  // Keep every version in working.sources, as the actual project contract requires.
  doc.structured.working = draft(doc.id, [...doc.structured.working.sources, ...refs]);
  doc.recognition.task = task('task-only', doc.id, refs[0]);
  doc.recognition.history = [{ task: task('history-only', doc.id, refs[1]), candidates: [page('history-candidate-only', doc.id, refs[1])], options: {} }];
  doc.recognition.accepted = [page('accepted-only', doc.id, refs[2])];
  doc.recognition.candidates = [page('candidate-only', doc.id, refs[0])];
  for (const [index, source] of refs.entries()) doc.sourceLinks.push(link(source, `D:/original/history-${index}.pdf`));
  const owner = collect([doc], assets([doc])).owners[0];
  for (let index = 0; index < refs.length; index++) assert.ok(owner.paths.some(item => item.path === `D:/original/history-${index}.pdf`));
  assert.equal(owner.paths.length, 5);
  // Defensive collection still accounts for metadata not present in snapshot.sources.
  doc.structured.working.sources = doc.structured.working.sources.filter(source => !refs.some(item => item.sourceId === source.sourceId));
  const defensive = collect([doc], assets([doc]));
  assert.deepEqual(defensive.owners[0].paths, owner.paths);
  assert.equal(defensive.owners[0].unknown.filter(reason => reason.startsWith('original-source-unretained:')).length, 3);
  assert.equal(defensive.complete, false);
});

test('unchecked and missing source links keep known paths together with explicit uncertainty', () => {
  for (const status of ['unchecked', 'missing']) {
    const doc = structure(); doc.sourceLinks[0].status = status;
    const owner = collect([doc], assets([doc])).owners[0];
    assert.ok(owner.paths.some(item => item.path === 'D:/original/current.pdf'));
    assert.ok(owner.unknown.some(reason => reason.startsWith('original-' + status + ':')));
  }
  const doc = structure(); doc.sourceLinks[0].observedVersion = version('source-A', 'd');
  assert.ok(collect([doc], assets([doc])).owners[0].unknown.some(reason => reason.startsWith('original-observed-mismatch:')));
  doc.sourceLinks[0].path = 'relative.pdf';
  const invalid = collect([doc], assets([doc])).owners[0];
  assert.ok(invalid.unknown.some(reason => reason.startsWith('original-invalid-locator:')));
  assert.ok(!invalid.paths.some(item => item.path === 'relative.pdf'));
});

test('all owners survive equal-content inputs, duplicate IDs and conflicting refs fail atomically', () => {
  const first = document('first', { filePath: 'D:/first.md' }), second = document('second', { filePath: 'D:/second.md' });
  assert.equal(collect([first, second], assets([first, second])).owners.length, 2);
  assert.throws(() => collect([first, { ...second, id: first.id }]), code('duplicate-owner'));
  const conflicting = structure(); conflicting.sourceLinks.push({ ...conflicting.sourceLinks[0], path: 'D:/conflicting.pdf' });
  assert.throws(() => collect([conflicting], assets([conflicting])), code('ref-conflict'));
  const lengths = structure(); lengths.structured.working.sources.push({ ...lengths.structured.working.sources[0], byteLength: 101 });
  assert.throws(() => collect([lengths]), code('source-version-conflict'));
  let published = collect([first], assets([first])); const previous = published;
  try { published = collect([conflicting]); } catch (error) { assert.ok(error instanceof OutputSourceManifestError); }
  assert.equal(published, previous, 'failure never publishes a partial replacement manifest');
});

test('validating source metadata does not silently accept malformed identity fields', () => {
  for (const change of [source => { source.sourceId = ''; }, source => { source.byteVersion = 'not-a-digest'; }, source => { source.byteLength = -1; }]) {
    const doc = structure(); change(doc.structured.saved.sources[0]);
    assert.throws(() => collect([doc]), code('invalid-source-version'));
  }
  const doc = structure(); doc.sourceLinks[0].sourceId = 'mismatched';
  assert.throws(() => collect([doc]), code('invalid-source-link'));
});

test('owner and total unknown ceilings preserve their exact boundary without truncation', () => {
  const docs = Array.from({ length: 4096 }, (_, index) => document('owner-' + index, { sourceKind: 'imported' }));
  const result = collect(docs);
  assert.equal(result.owners.length, 4096); assert.equal(result.owners.reduce((sum, owner) => sum + owner.unknown.length, 0), 8192);
  assert.equal(result.complete, false);
  assert.throws(() => collect([...docs, document('overflow')]), code('owner-limit'));
  const first = structure('owner-0'); first.recognition = undefined; first.sourceLinks = [];
  first.structured.saved = draft(first.id, [version('source-1')]); first.structured.working = draft(first.id, [version('source-2')]);
  assert.throws(() => collect([first, ...docs.slice(1)]), code('unknown-limit'));
  const exactId = document('x'.repeat(128), { sourceKind: 'untitled' });
  assert.equal(collect([exactId], assets([exactId])).owners[0].ownerId.length, 128);
  assert.throws(() => collect([document('x'.repeat(129))]), code('invalid-owner'));
});

test('path and locator length ceilings reject overflow instead of returning a complete prefix', () => {
  const doc = document('assets', { sourceKind: 'untitled' });
  const paths = Array.from({ length: 8192 }, (_, index) => `D:/assets/${index}.png`);
  const result = collect([doc], assets([doc], paths));
  assert.equal(result.complete, true); assert.equal(result.owners[0].paths.length, 8192);
  assert.throws(() => collect([doc], assets([doc], [...paths, 'D:/assets/overflow.png'])), code('path-limit'));
  const longest = 'D:/' + 'x'.repeat(32767 - 3);
  assert.equal(collect([doc], assets([doc], [longest])).owners[0].paths[0].path.length, 32767);
  assert.throws(() => collect([doc], assets([doc], [longest + 'x'])), code('path-length-limit'));
  assert.throws(() => collect([document('long', { filePath: longest + 'x' })]), code('path-length-limit'));
});

test('bounded refs and reasons preserve long source IDs without claiming physical identity', () => {
  const doc = structure(); const long = version('源'.repeat(200), 'f');
  doc.structured.working.sources.push({ ...long, resourceId: 'long-resource' });
  doc.sourceLinks.push(link(long, 'D:/original/long.pdf', 'unchecked'));
  const owner = collect([doc], assets([doc], ['relative-asset.png', 'D:/asset.png', 'D:/asset.png'])).owners[0];
  for (const item of owner.paths) assert.ok(item.ref.length > 0 && item.ref.length <= 256);
  for (const reason of owner.unknown) assert.ok(reason.length > 0 && reason.length <= 256);
  assert.equal(owner.paths.filter(item => item.kind === 'asset').length, 1, 'only the identical logical asset ref is idempotent');
  assert.ok(owner.unknown.some(reason => reason.startsWith('asset-invalid-locator:')));
});

test('output is stable across metadata order and never mutates caller objects or inventory arrays', () => {
  const first = structure('B'), second = document('A', { filePath: 'D:/A.md' });
  const docs = [first, second], before = structuredClone(docs);
  const inventory = assets(docs, ['D:/b.png', 'D:/a.png']); const inventoryBefore = structuredClone(inventory.assetsByOwner);
  const result = collect(freeze(docs), inventory);
  assert.deepEqual(docs, before); assert.deepEqual(inventory.assetsByOwner, inventoryBefore);
  const reversed = structuredClone(before).reverse(); reversed[1].sourceLinks.reverse(); reversed[1].structured.working.sources.reverse();
  assert.deepEqual(collect(reversed, assets(reversed, ['D:/a.png', 'D:/b.png'])), result);
  result.owners[0].paths[0].path = 'changed-output';
  assert.deepEqual(docs, before); assert.deepEqual(inventory.assetsByOwner, inventoryBefore);
});

test('collector never reads document bodies, structural payload, recognition text, blocks or resource bytes', () => {
  const doc = structure();
  const forbidden = { get() { throw new Error('payload-read-forbidden'); }, enumerable: true, configurable: true };
  Object.defineProperty(doc, 'content', forbidden); Object.defineProperty(doc, 'draft', forbidden);
  Object.defineProperty(doc.structured.saved, 'content', forbidden); Object.defineProperty(doc.structured.working, 'content', forbidden);
  for (const item of [doc.recognition.accepted[0], doc.recognition.candidates[0], doc.recognition.history[0].candidates[0]]) {
    Object.defineProperty(item, 'rawText', forbidden); Object.defineProperty(item, 'blocks', forbidden);
  }
  const result = collect([doc], assets([doc]));
  assert.deepEqual(Object.keys(result), ['owners', 'complete']);
  assert.deepEqual(Object.keys(result.owners[0]), ['ownerId', 'paths', 'unknown']);
  assert.ok(JSON.stringify(result).length < 1500, 'only bounded locator metadata is returned');
});
