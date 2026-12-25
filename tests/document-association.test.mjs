import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
const loader = await createServer({ configFile:false, optimizeDeps:{noDiscovery:true, include:[]}, server:{middlewareMode:true, hmr:false, watch:null} });
const { validateDocumentAssociation: validate, ensureDocumentAssociation: ensure, prepareDocumentRelink: relink,
  finishDocumentAssociation: finish, documentAssetRoot: root, withDocumentDraft: draft,
  documentContextDraft: contextDirty, captureDocumentAssociation: capture, archivedDocumentAssociation: archive,
  sameAssociation, prepareDocumentSave: saved } = await loader.ssrLoadModule('/lib/document-association.ts');
const { collectOutputSourceManifest: collect } = await loader.ssrLoadModule('/lib/output-source-manifest.ts');
await loader.close();
const source = (name, content = '# Body') => ({ name: name + '.md', filePath: 'D:\\' + name + '\\file.md', assetRoot: 'D:\\' + name, content });
const original = () => ensure({ ...source('A'), id: 'doc', origin: '本地导入', addedAt: 1 }, 'gA');
const paths = doc => collect([doc]).owners[0].paths.map(item => item.path);

test('a missing legacy asset root resolves beside the actual draft or portable source', () => {
  const doc = { ...original(), assetRoot:undefined };
  assert.equal(root(doc), 'D:\\A\\');
  assert.equal(root({...doc, filePath:undefined, portableSource:{schema:1,documentId:'doc',filePath:'D:/河岸/记录.md'}}), 'D:/河岸/');
  const relocated = relink(draft(doc, '未保存'), source('B'), 'next', 'op', 'ctx');
  assert.equal(root(relocated), 'D:\\A\\');
  assert.equal(root({...doc,filePath:'记录.md'}), undefined);
});

test('saved body releases semantic A only after an explicit S1 handoff debt', () => {
  const a = draft(original(), '# Saved X');
  const b = saved(a, source('B', '# Saved X'), 'gB', 'saveB', 'ctxA');
  assert.equal(b.draft, undefined); assert.equal(b.association.draftSource, undefined);
  assert.deepEqual(new Set(paths(b)), new Set([a.filePath, source('B').filePath]));
  const final = finish(b, 'saveB', 'gB');
  assert.deepEqual(paths(final), [source('B').filePath]);
});
test('saved X leaves late Y in its actual original resource context', () => {
  const late = draft(original(), '# Later Y');
  const b = saved(late, source('B', '# Submitted X'), 'gB', 'saveB', 'ctxA');
  assert.equal(b.content, '# Submitted X'); assert.equal(b.draft, '# Later Y');
  assert.equal(root(b), source('A').assetRoot); assert.equal(b.association.draftSource.filePath, source('A').filePath);
  assert.equal(finish(b, 'saveB', 'gB').draft, '# Later Y');
});
test('saved second association keeps a late draft context from A rather than inventing B history', () => {
  const b = finish(relink(draft(original(), '# Human A'), source('B', '# Disk B'), 'gB', 'opB', 'ctxA'), 'opB', 'gB');
  const c = saved(draft(b, '# Late A'), source('C', '# Submitted A'), 'gC', 'saveC', 'unused');
  assert.equal(c.association.draftSource.id, 'ctxA');
  const final = finish(c, 'saveC', 'gC');
  assert.ok(paths(final).includes(source('A').filePath)); assert.ok(!paths(final).includes(source('B').filePath));
});

test('legacy metadata is optional and malformed nested or foreign fields are rejected', () => {
  const legacy = { ...source('A'), id: 'doc', origin: '本地导入', addedAt: 1 };
  validate(legacy); assert.equal(legacy.association, undefined);
  for (const value of [{ schema: 2, generation: 'a' }, { schema: 1, generation: '' },
    { schema: 1, generation: 'a\n' },
    { schema: 1, generation: 'a', transfer: { id: 'operation', fromGeneration: 'b', toGeneration: 'a', paths: ['D:\\bad\nfile.md'], unknown: [] } },
    { schema: 1, generation: 'a', hostSessionId: 'foreign' },
    { schema: 1, generation: 'a', draftSource: { id: 'c', generation: 'a', unknown: [] } }])
    assert.throws(() => validate({ ...legacy, association: value }), /invalid-document-association/);
});
test('A to B to C retains the actual carried A draft but retires the unowned intermediate B', () => {
  const a = original();
  const b = finish(relink(a, source('B', '# New'), 'gB', 'opB', 'ctxA'), 'opB', 'gB');
  const c1 = relink(b, source('C', '# Latest'), 'gC', 'opC', 'unused-context');
  assert.equal(c1.association.draftSource.id, 'ctxA'); assert.equal(c1.draft, '# Body');
  assert.ok(paths(c1).includes(source('B').filePath));
  const c2 = finish(c1, 'opC', 'gC');
  assert.ok(paths(c2).includes(source('A').filePath)); assert.ok(paths(c2).includes(source('C').filePath));
  assert.ok(!paths(c2).includes(source('B').filePath)); assert.equal(root(c2), 'D:\\A');
});
test('A to B to A is a new generation and rejects a late old operation even at the same path', () => {
  const a = original(), b = finish(relink(a, source('B'), 'gB', 'opB', 'ctxA'), 'opB', 'gB');
  const newA = relink(b, source('A'), 'gA2', 'opA2', 'ctx-other');
  assert.equal(newA.filePath, a.filePath); assert.equal(sameAssociation(a, newA), false);
  assert.throws(() => finish(newA, 'opB', 'gB'), /stale/);
  assert.throws(() => relink(newA, source('C'), 'gC', 'opC', 'ctxC'), /busy/);
});
test('equal text does not erase a distinct draft resource context and edits extend that context', () => {
  const linked = relink(original(), source('B'), 'gB', 'opB', 'ctxA');
  assert.equal(linked.draft, linked.content); assert.equal(contextDirty(linked), true);
  const equal = draft(linked, linked.content); assert.equal(root(equal), 'D:\\A');
  const edited = draft(equal, '# Later'); assert.equal(edited.association.draftSource.id, 'ctxA');
  assert.equal(finish(edited, 'opB', 'gB').draft, '# Later');
});
test('queued metadata is independent of later mutations and explicit completion drops only its debt', () => {
  const linked = relink(original(), source('B'), 'gB', 'opB', 'ctxA'), fixed = capture(linked);
  linked.association.transfer.paths.push('D:\\other\\secret.md'); linked.association.draftSource.assetRoot = 'D:\\wrong';
  assert.equal(fixed.association.transfer.paths.length, 2); assert.equal(root(fixed), 'D:\\A');
  const completed = finish(fixed, 'opB', 'gB'); assert.equal(completed.association.transfer, undefined);
  assert.deepEqual(completed.association.draftSource, fixed.association.draftSource);
});
test('external archives discard operational debt and keep real draft provenance', () => {
  const linked = relink(original(), source('B'), 'gB', 'opB', 'ctxA'), restored = archive(linked);
  assert.equal(restored.association.transfer, undefined); assert.equal(restored.association.draftSource.filePath, source('A').filePath);
  assert.ok(linked.association.transfer); assert.ok(paths(restored).includes(source('A').filePath));
});
test('unloaded and pathless sources never invent a carried old body or a missing locator', () => {
  const unloaded = { ...original(), content: '', unloaded: true };
  assert.equal(relink(unloaded, source('B'), 'gB', 'opB', 'ctxA').draft, undefined);
  const pathless = { ...original(), filePath: undefined, assetRoot: undefined, draft: '# Human' };
  const next = relink(pathless, source('B'), 'gB', 'opB', 'ctxA');
  assert.equal(next.association.draftSource.filePath, undefined);
  assert.deepEqual(next.association.draftSource.unknown, ['source-path-unknown']);
  assert.ok(collect([next]).owners[0].unknown.includes('draft-source:source-path-unknown'));
});
test('transfer limits reject the complete candidate without rolling away active references', () => {
  const linked = relink(original(), source('B'), 'gB', 'opB', 'ctxA');
  const oversized = structuredClone(linked); oversized.association.transfer.paths = Array.from({ length: 129 }, (_, i) => 'D:\\' + i + '.md');
  assert.throws(() => validate(oversized), /invalid-document-association/);
  assert.equal(linked.association.transfer.paths.length, 2); assert.equal(linked.draft, '# Body');
});
