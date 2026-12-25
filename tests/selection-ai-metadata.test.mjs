import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { captureEvidence } = await import(selectionAiModule('selection-ai-evidence'));
const { createMetadataSuggestions: suggest, prepareMetadataApproval: approve, validSuggestedDate, requestMetadataSuggestions } =
  await import(selectionAiModule('selection-ai-metadata'));
const quote = '服务合同；签署日期 2026-11-13；主题：采购。';
const evidence = captureEvidence([{ documentId: 'a', title: '同名资料', revision: 'saved:7', representation: 'manuscript',
  coverage: { method: 'selection', examinedUnitIds: ['p1'], totalUnits: null, omitted: [] },
  excerpts: [{ location: { unitId: 'p1' }, text: quote, start: 0, end: quote.length }] }]);
const original = { documentId: 'a', revision: 'saved:7', displayName: '旧标题', tags: ['原标签'], documentDate: '2025-12-05', locked: false };
const citations = [{ fragmentId: 'e1', quote }];
const proposals = [{ id: 'title', field: 'displayName', value: '服务合同', citations },
  { id: 'tags', field: 'tags', value: ['采购'], citations }, { id: 'date', field: 'date', value: '2026-11-13', citations }];
const current = () => evidence.materials[0];
const { createEvidenceDataRequest } = await import(selectionAiModule('selection-ai-question'));

test('metadata transport binds one material and original values, rejects invented dates and never adopts automatically', async () => {
  const request = createEvidenceDataRequest('suggest-metadata', '建议本篇显示名、标签及明确日期。', evidence);
  const result = await requestMetadataSuggestions(original, request, new AbortController().signal,
    async () => JSON.stringify({ proposals }));
  assert.equal(result.original.displayName, '旧标题');
  assert.equal(original.displayName, '旧标题');
  await assert.rejects(requestMetadataSuggestions({ ...original, documentId: 'other' }, request, new AbortController().signal,
    async () => { throw Error('must not send'); }), /invalid-metadata-request/u);
  await assert.rejects(requestMetadataSuggestions(original, request, new AbortController().signal,
    async () => JSON.stringify({ proposals: [{ ...proposals[2], value: '2027-11-13' }] })), /invalid-metadata-response/u);
  const abort = new AbortController();
  await assert.rejects(requestMetadataSuggestions(original, request, abort.signal, async () => {
    abort.abort(); return JSON.stringify({ proposals });
  }), /cancelled/u);
});

test('rejection and partial approval only produce explicit library field patches without mutating the original', () => {
  const suggestions = suggest(original, evidence, proposals);
  assert.throws(() => { suggestions.proposals[0].value = '意外篡改'; }, TypeError);
  assert.throws(() => approve(suggestions, [], original, current), /invalid-metadata-selection/u);
  const patch = approve(suggestions, ['title'], original, current);
  assert.deepEqual(patch.changes, { displayName: '服务合同' });
  assert.deepEqual(Object.keys(patch.changes), ['displayName']);
  assert.equal(original.displayName, '旧标题'); assert.deepEqual(original.tags, ['原标签']);
  assert.deepEqual(approve(suggestions, ['tags'], original, current).changes, { tags: ['采购'] });
});

test('same titles cannot cross material identity; stale metadata, source revisions and locked targets refuse approval', () => {
  const suggestions = suggest(original, evidence, proposals);
  for (const change of [{ documentId: 'same-title' }, { revision: 'working:8' }, { displayName: '新人工标题' }, { tags: ['人工标签'] }, { documentDate: '2026-10-02' }])
    assert.throws(() => approve(suggestions, ['title'], { ...original, ...change }, current), /metadata-suggestions-stale/u);
  assert.throws(() => approve(suggestions, ['title'], { ...original, locked: true }, current), /metadata-document-locked/u);
  assert.throws(() => approve(suggestions, ['title'], original, () => ({ ...current(), revision: 'new' })), /metadata-suggestions-stale/u);
  assert.throws(() => suggest({ ...original, documentId: 'b' }, evidence, proposals), /invalid-metadata-suggestions/u);
});

test('only an explicitly selected and cited calendar date can replace the current document date', () => {
  assert.equal(validSuggestedDate('2026-02-30'), false);
  assert.equal(validSuggestedDate('2024-02-29'), true);
  assert.throws(() => suggest(original, evidence, [{ ...proposals[2], value: '2027-11-13' }]), /invalid-metadata-citation/u);
  const unknown = suggest(original, evidence, [{ id: 'unknown', field: 'date', value: null, citations: [] }]);
  assert.equal(unknown.proposals[0].value, null);
  assert.throws(() => approve(unknown, ['unknown'], original, current), /invalid-metadata-selection/u);
  const patch = approve(suggest(original, evidence, proposals), ['date'], original, current);
  assert.deepEqual(patch.changes, { documentDate: '2026-11-13' });
  assert.equal(patch.expectedMetadata.documentDate, '2025-12-05');
});
