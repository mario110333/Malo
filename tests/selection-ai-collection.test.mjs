import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';
const { captureEvidence } = await import(selectionAiModule('selection-ai-evidence'));
const { appendEvidenceSelection, removeEvidenceSelection } = await import(selectionAiModule('selection-ai-collection'));
const selection = (documentId, text = '编号001，费用120元/月。', original = false) => captureEvidence([{
  documentId, title: documentId, revision: original ? 'a'.repeat(64) + ':42:1' : 'saved:1', representation: original ? 'original-text' : 'manuscript',
  ...(original ? { source: { sourceId: 'source-' + documentId, byteVersion: 'a'.repeat(64) } } : {}),
  coverage: { method: 'selection', totalUnits: original ? 3 : 1, examinedUnitIds: [original ? 'page-1' : 'rendered-body'], omitted: ['只覆盖所选片段'] },
  excerpts: [{ location: original ? { unitId: 'page-1', pageIndex: 1 } : { unitId: 'rendered-body' }, text: '前文' + text, start: 2, end: 2 + text.length }],
}]);

test('explicit small-source collection retains each version, exact offset, original page and coverage without merging scope claims', () => {
  const first = selection('稿件'), second = selection('原件', '补充协议150元/月。', true), original = JSON.stringify([first, second]);
  const combined = appendEvidenceSelection(first, second);
  assert.deepEqual(combined.materials, [...first.materials, ...second.materials]);
  assert.deepEqual(combined.fragments.map(fragment => [fragment.id, fragment.documentId, fragment.start, fragment.end, fragment.quote, fragment.location]),
    [['e1', '稿件', 2, first.fragments[0].end, first.fragments[0].quote, first.fragments[0].location], ['e2', '原件', 2, second.fragments[0].end, second.fragments[0].quote, second.fragments[0].location]]);
  assert.equal(JSON.stringify([first, second]), original); assert.equal(Object.isFrozen(combined.fragments[1]), true);
});

test('the same document cannot silently replace a collected version or quote', () => {
  assert.throws(() => appendEvidenceSelection(selection('same'), selection('same', '另一版本150元。')), /evidence-document-already-selected/u);
});

test('same version can contribute two disjoint quotes, with a separate removal and no mixed revisions', () => {
  const first=selection('same','第一条'), second=structuredClone(selection('same','第二条'));
  second.fragments[0].start+=12;second.fragments[0].end+=12;
  const both=appendEvidenceSelection(first,second);
  assert.equal(both.materials.length,1);assert.deepEqual(both.fragments.map(item=>item.quote),['第一条','第二条']);
  assert.deepEqual(removeEvidenceSelection(both,'same','e1').fragments,both.fragments.slice(1));
  assert.throws(()=>appendEvidenceSelection(both,first),/already-selected/u);
  second.materials[0].revision='v2';
  assert.throws(()=>appendEvidenceSelection(first,second),/version-mismatch/u);
});

test('removing one document preserves remaining citation identities and excludes its text from the next request', () => {
  const combined = appendEvidenceSelection(selection('稿件'), selection('原件', '第二份原句', true));
  const remaining = removeEvidenceSelection(combined, '稿件');
  assert.deepEqual(remaining.materials, combined.materials.slice(1));
  assert.deepEqual(remaining.fragments, combined.fragments.slice(1));
  assert.equal(removeEvidenceSelection(remaining, '原件'), null);
  assert.equal(removeEvidenceSelection(remaining, '不存在'), null);
  assert.equal(combined.materials.length, 2);
});

test('small-source count and text budgets reject the entire addition without truncating prior evidence', () => {
  let base = selection('d0');
  for (let index = 1; index < 8; index++) base = appendEvidenceSelection(base, selection('d' + index));
  assert.equal(base.materials.length, 8); const held = JSON.stringify(base);
  assert.throws(() => appendEvidenceSelection(base, selection('d8')), /evidence-collection-limit/u); assert.equal(JSON.stringify(base), held);
  assert.throws(() => appendEvidenceSelection(selection('long-1', '甲'.repeat(7000)), selection('long-2', '乙'.repeat(6000))), /evidence-collection-limit/u);
});
