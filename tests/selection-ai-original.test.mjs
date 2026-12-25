import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { captureEvidence } = await import(selectionAiModule('selection-ai-evidence'));
const { captureOriginalSelectionAiTarget: capture, originalEvidenceLocator: locator, originalReadingNoteMarkdown: noteMarkdown } = await import(selectionAiModule('selection-ai-original'));
const quote = '原页相同句子😀。';
function evidence(representation = 'original-text', pageIndex = 2) {
  return captureEvidence([{ documentId: 'original-a', title: '合成原件', revision: 'text-result:3', representation,
    source: { sourceId: 'source-a', byteVersion: 'a'.repeat(64) },
    coverage: { method: 'selection', totalUnits: null, examinedUnitIds: ['source-page-3'], omitted: ['仅所选文字'] },
    excerpts: [{ location: { unitId: 'source-page-3', ...(pageIndex === undefined ? {} : { pageIndex }) }, text: quote, start: 0, end: quote.length }] }]);
}

test('original target is strictly read-only and retains exact source version/page when saving a note', () => {
  const snapshot = evidence();
  const notes = [];
  const target = capture({ evidence: snapshot, fragmentId: 'e1', currentVersion: () => snapshot.materials[0], active: () => true,
    saveNote: input => { notes.push(input); return true; } });
  assert.equal(target.text, quote);
  assert.deepEqual(target.evidence, snapshot);
  assert.equal(target.replace, undefined); assert.equal(target.insert, undefined);
  assert.match(target.reason(), /仅支持辅助/u);
  assert.equal(target.saveNote('AI解释，待核。'), true);
  assert.equal(notes[0].material.documentId, 'original-a');
  assert.equal(notes[0].material.source.byteVersion, 'a'.repeat(64));
  assert.equal(notes[0].fragment.location.pageIndex, 2);
  assert.equal(notes[0].fragment.quote, quote);
});

test('a fixed original locator matches retained source identity, byte length and real page rather than the visible page or a same-named source', () => {
  const input = evidence(), material = input.materials[0], fragment = { ...input.fragments[0], location: { unitId: 'page-2', pageIndex: 2 } };
  const source = { ...material.source, byteLength: 200 };
  const fixed = { ...material, revision: `${source.byteVersion}:200:2` };
  assert.deepEqual(locator(fixed, fragment, [{ ...source, sourceId: 'another-source' }, source]), {
    documentId: 'original-a', source, pageIndex: 2, from: 0, to: quote.length, quote,
  });
  assert.equal(locator(fixed, fragment, [{ ...source, sourceId: 'another-source' }]), null);
  assert.equal(locator(fixed, fragment, [{ ...source, byteVersion: 'b'.repeat(64) }]), null);
  assert.equal(locator(fixed, fragment, [{ ...source, byteLength: 201 }]), null);
  assert.equal(locator(fixed, { ...fragment, location: { unitId: 'page-1', pageIndex: 1 } }, [source]), null);
  assert.equal(locator(fixed, { ...fragment, end: fragment.end - 1 }, [source]), null);
});

test('original reading notes keep raw quotation and AI assistance separate with inert external source/version/page labels', () => {
  const input = evidence(), result = noteMarkdown(input, '解释', '<script>AI explanation</script>');
  assert.match(result, /原句/u); assert.ok(result.includes(quote)); assert.match(result, /AI辅助（待核）/u);
  assert.match(result, /第 3 页/u); assert.ok(result.includes('a'.repeat(64))); assert.match(result, /资料ID original-a/u);
  assert.ok(!result.includes('<script>')); assert.ok(result.includes('&lt;script&gt;'));
});

test('source edits, side/view release and manuscript masquerading cannot write original-page notes', () => {
  const snapshot = evidence();
  let current = snapshot.materials[0], active = true, writes = 0;
  const options = { evidence: snapshot, fragmentId: 'e1', currentVersion: () => current, active: () => active,
    saveNote: () => { writes++; return true; } };
  const target = capture(options);
  current = { ...current, source: { ...current.source, byteVersion: 'b'.repeat(64) } };
  assert.equal(target.saveNote('保留旧结果'), false);
  assert.match(target.reason(), /版本或视图已变化/u);
  assert.equal(capture(options), null);
  current = snapshot.materials[0]; active = false;
  assert.equal(target.saveNote('保留旧结果'), false);
  assert.equal(writes, 0);
  const manuscript = evidence('manuscript');
  assert.equal(capture({ ...options, active: () => true, evidence: manuscript, currentVersion: () => manuscript.materials[0] }), null);
});

test('without a proven source-note destination the target offers assistance/copy only', () => {
  const snapshot = evidence();
  const target = capture({ evidence: snapshot, fragmentId: 'e1', currentVersion: () => snapshot.materials[0], active: () => true });
  assert.equal(target.saveNote, undefined);
  assert.equal(capture({ evidence: snapshot, fragmentId: 'unknown', currentVersion: () => snapshot.materials[0], active: () => true }), null);
  const noPage = { ...snapshot, fragments: [{ ...snapshot.fragments[0], location: { unitId: 'source-page-3' } }] };
  assert.equal(capture({ evidence: noPage, fragmentId: 'e1', currentVersion: () => snapshot.materials[0], active: () => true }), null);
});
