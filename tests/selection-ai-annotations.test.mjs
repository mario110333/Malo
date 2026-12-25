import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { queryCommittedAnnotations: query, annotationResultKey: key, buildAnnotationReadingNote: build,
  annotationReadingNoteCurrent: current } = await import(selectionAiModule('selection-ai-annotations'));
const anchor = { quote: '重复原句', prefix: '', suffix: '', start: 0, fingerprint: '7:original', occurrences: 2 };
const a = { id: 'same-id', documentId: 'a', anchor, color: 'yellow', kind: 'comment', note: '已提交说明', createdAt: 1,
  replies: [{ id: 'r1', text: '编号 A-001 的已提交回复', createdAt: 2 }] };
const b = { ...a, documentId: 'b', note: 'AI 字样不能证明来自AI', resolved: true, replies: [] };
const c = { ...a, id: 'other', documentId: 'c', note: '不应混入所选资料' };
const context = item => ({ title: item.documentId === 'a' ? '相同标题' : '相同标题', material: null, location: null,
  availability: item.documentId === 'a' ? 'stale' : 'missing', currentRevision: 'current:9' });
const request = { scope: { kind: 'selected', documentIds: ['a', 'b'] }, text: '', status: 'all' };

test('selected documents and explicit library scope search submitted quotes, notes, replies and states', () => {
  const selected = query([a, b, c], request, context);
  assert.deepEqual(selected.rows.map(row => row.key), [key('a', 'same-id'), key('b', 'same-id')]);
  assert.equal(query([a, b, c], { ...request, text: 'a-001' }, context).rows.length, 1);
  assert.equal(query([a, b, c], { ...request, status: 'resolved' }, context).rows[0].annotation.documentId, 'b');
  assert.equal(query([a, b, c], { ...request, status: 'open' }, context).rows[0].annotation.documentId, 'a');
  assert.equal(query([a, b, c], { ...request, scope: { kind: 'library' } }, context).rows.length, 3);
});

test('bounded results disclose omissions; duplicate identities and source cross-contamination fail', () => {
  const result = query([a, b, c], { ...request, limit: 1 }, context);
  assert.deepEqual(result.coverage, { scope: request.scope, examined: 2, matched: 2, returned: 1, complete: false });
  assert.throws(() => query([a, a], request, context), /duplicate-annotation-identity/u);
  assert.throws(() => query([a], { ...request, scope: { kind: 'unknown' } }, context), /invalid-annotation-scope/u);
  assert.throws(() => query([a], request, () => ({ ...context(a), material: { documentId: 'b' } })), /annotation-source-mismatch/u);
});

test('reading note exports only selected committed records with unknown/stale provenance and distinct repeated quotes', () => {
  const result = query([a, b, c], request, context);
  const note = build(result, [key('a', 'same-id'), key('b', 'same-id')]);
  assert.equal((note.markdown.match(/> 重复原句/gu) ?? []).length, 2);
  assert.match(note.markdown, /引用已过期/u);
  assert.match(note.markdown, /来源缺失/u);
  assert.match(note.markdown, /来源版本未知/u);
  assert.match(note.markdown, /当前资料版本（不代表批注原版本）：current:9/u);
  assert.match(note.markdown, /原记录未标明人工或AI来源/u);
  assert.match(note.markdown, /已提交回复/u);
  assert.equal(note.markdown.includes(c.note), false);
  assert.equal(current(note, result), true);
  const changed = query([{ ...a, note: '修改后的说明' }, b], request, context);
  assert.equal(current(note, changed), false);
  assert.throws(() => build(result, [key('c', 'other')]), /annotation-selection-expired/u);
  assert.equal(build(result, [key('b', 'same-id')]).markdown.includes(a.replies[0].text), false);
});

test('note escapes active markup and never invents page/version from the result ordinal', () => {
  const result = query([{ ...a, note: '<img src=x onerror=alert(1)>', anchor: { ...anchor, quote: '<script>bad()</script>' } }], request, context);
  const note = build(result, [key('a', 'same-id')]);
  assert.equal(note.markdown.includes('<script>'), false);
  assert.equal(note.markdown.includes('<img'), false);
  assert.equal(note.markdown.includes('第 1 页'), false);
});
