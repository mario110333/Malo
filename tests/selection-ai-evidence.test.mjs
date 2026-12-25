import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { captureEvidence, evidenceCoverageComplete, evidenceAvailability, resolveEvidenceCitation, evidenceSourceLabel } =
  await import(selectionAiModule('selection-ai-evidence'));
const { createEvidenceQuestion, parseEvidenceAnswer, requestEvidenceAnswer, serializeEvidenceQuestion, evidenceAnswerMarkdown } =
  await import(selectionAiModule('selection-ai-question'));

const first = '合同编号 A-001，费用为 120 元/月。';
const second = '补充协议编号 A-001，费用改为 150 元/月。';
function material(id, quote, overrides = {}) {
  return { documentId: id, title: id === 'a' ? '合同' : '补充协议', revision: 'saved:7', representation: 'original-text',
    source: { sourceId: `source-${id}`, byteVersion: 'a'.repeat(64) },
    coverage: { method: 'retrieval', totalUnits: 10, examinedUnitIds: ['page-2'], omitted: ['未检索图像中的文字'] },
    excerpts: [{ location: { unitId: 'page-2', pageIndex: 1, blockId: 'b3' }, text: quote, start: 0, end: quote.length }],
    ...overrides };
}
const response = (statements = [], gaps = [], conflicts = []) => JSON.stringify({ statements, gaps, conflicts });
const statement = (text, fragmentId, quote) => ({ text, kind: 'evidence', citations: [{ fragmentId, quote }] });

test('captures exact version/page/block and isolates the frozen evidence from later changes', () => {
  const input = material('a', first);
  const snapshot = captureEvidence([input]);
  input.title = '已改名'; input.source.byteVersion = 'b'.repeat(64); input.coverage.examinedUnitIds.push('page-9');
  assert.equal(snapshot.materials[0].title, '合同');
  assert.equal(snapshot.materials[0].source.byteVersion, 'a'.repeat(64));
  assert.deepEqual(snapshot.materials[0].coverage.examinedUnitIds, ['page-2']);
  assert.throws(() => { snapshot.fragments[0].quote = '伪造原句'; }, TypeError);
  const citation = resolveEvidenceCitation(snapshot, 'e1', '120 元/月');
  assert.equal(citation.fragment.location.pageIndex, 1);
  assert.match(evidenceSourceLabel(citation.material, citation.fragment.location), /版本 saved:7.*第 2 页.*块 b3/u);
  assert.equal(resolveEvidenceCitation(snapshot, 'e1', '120 美元/月'), null);
  assert.equal(resolveEvidenceCitation(snapshot, 'e99', first), null);
});

test('retrieval, unknown totals, omitted images and selection never imply whole-original coverage', () => {
  const coverage = captureEvidence([material('a', first)]).materials[0].coverage;
  assert.equal(evidenceCoverageComplete(coverage), false);
  assert.equal(evidenceCoverageComplete({ ...coverage, method: 'read', totalUnits: 1, omitted: [] }), true);
  assert.equal(evidenceCoverageComplete({ ...coverage, method: 'read', totalUnits: null, omitted: [] }), false);
  assert.equal(evidenceCoverageComplete({ ...coverage, method: 'selection', totalUnits: 1, omitted: [] }), false);
  assert.equal(evidenceCoverageComplete({ ...coverage, method: 'read', totalUnits: 1 }), false);
});

test('versions and source identity control availability, never matching by title or repeated quote', () => {
  const source = captureEvidence([material('a', first)]).materials[0];
  assert.equal(evidenceAvailability(source, { ...source }), 'current');
  for (const change of [{ documentId: 'same-title' }, { revision: 'working:8' },
    { source: { ...source.source, byteVersion: 'b'.repeat(64) } }, { representation: 'manuscript' }])
    assert.equal(evidenceAvailability(source, { ...source, ...change }), 'stale');
  assert.equal(evidenceAvailability(source, null), 'missing');
});

test('invalid ranges, false examined units, duplicates and exceeded budgets fail without truncation', () => {
  const input = material('a', first);
  assert.throws(() => captureEvidence([input, input]), /invalid-evidence/u);
  assert.throws(() => captureEvidence([material('a', first, { source: undefined })]), /invalid-evidence/u);
  assert.throws(() => captureEvidence([material('a', first, { coverage: { ...input.coverage, totalUnits: 0 } })]), /invalid-evidence/u);
  assert.throws(() => captureEvidence([material('a', first, { coverage: { ...input.coverage, examinedUnitIds: ['other'] } })]), /invalid-evidence/u);
  assert.throws(() => captureEvidence([material('a', 'x'.repeat(12001))]), /invalid-evidence/u);
  const emoji = material('a', '😀'); emoji.excerpts[0].end = 1;
  assert.throws(() => captureEvidence([emoji]), /invalid-evidence/u);
});

test('answer, missing information, conflicting sources and no evidence keep accurate identities and gaps', () => {
  const evidence = captureEvidence([material('a', first), material('b', second)]);
  const request = createEvidenceQuestion('编号 A-001 的每月费用和签署日期？', evidence);
  const answered = parseEvidenceAnswer(response([statement('合同费用为 120 元/月。', 'e1', first)]), request);
  assert.equal(answered.statements[0].review, 'unverified');
  assert.equal(answered.statements[0].citations[0].quote, first);
  const partial = parseEvidenceAnswer(response([statement('合同费用为 120 元/月。', 'e1', first)], ['所给片段没有签署日期。']), request);
  assert.equal(partial.gaps.length, 1);
  const conflict = parseEvidenceAnswer(response([statement('原合同为120元/月。', 'e1', first),
    statement('补充协议为150元/月。', 'e2', second)], [], [{ explanation: '同一编号的费用存在版本差异，需要核对生效时间。', fragmentIds: ['e1', 'e2'] }]), request);
  assert.equal(conflict.conflicts.length, 1);
  const empty = captureEvidence([material('a', first, { excerpts: [] })]);
  const missing = parseEvidenceAnswer(response([], ['本次检索未提供可支持答案的片段，不能判断原件是否包含。']), createEvidenceQuestion('签署日期？', empty));
  assert.equal(missing.statements.length, 0);
  assert.match(missing.gaps[0], /不能判断原件/u);
});

test('quote presence cannot certify negation, period, value or unit', () => {
  for (const [source,claim,warning] of [
    ['本月未批准1200元。','本月批准了1200元。','否定'], ['费用不超过100元。','费用超过100元。','否定'],
    ['去年费用100元。','今年费用100元。','时间'], ['费用100元。','费用100美元。','数值'],
    ['费用100元。','费用10元。','数值'],['去年批准100元，今年批准200元。','今年批准100元。','时间'],['去年未批准100元，今年批准200元。','去年批准100元。','否定'],
    ['本月未批准1200元，已批准100元。','本月未批准100元。','否定'],
    ['增幅12.5%。','增幅12.5。','数值'],
    ['数量120千克。','数量120千米。','数值'],['数量120万件。','数量120万人。','数值'],
  ]) {
    const request=createEvidenceQuestion('核对',captureEvidence([material('a',source)]));
    const check=text=>parseEvidenceAnswer(response([statement(text,'e1',source)]),request).statements[0];
    assert.equal(check(claim).review,'unverified');
    assert.ok(check(claim).warnings.some(item=>item.includes(warning)));
    assert.deepEqual(check(source).warnings,[]);
  }
});

test('copied answers retain version/page/coverage and stale sources, while provider markup remains inert', () => {
  const evidence = captureEvidence([material('a', first)]);
  const request = createEvidenceQuestion('费用？', evidence);
  const answer = parseEvidenceAnswer(response([statement('<script>120元/月</script>', 'e1', first)]), request);
  const copied = evidenceAnswerMarkdown(request.question, answer, () => null);
  assert.match(copied, /来源缺失，保留发起时引用/u);
  assert.match(copied, /第 2 页/u);
  assert.match(copied, /未覆盖：未检索图像中的文字/u);
  assert.equal(copied.includes('<script>'), false);
  assert.match(copied, /待核/u);
});

test('same title, text and source hash retain distinct fixed document IDs in copied citations', () => {
  const shared = { title: '同名资料', source: { sourceId: 'shared-bytes', byteVersion: 'a'.repeat(64) } };
  const evidence = captureEvidence([material('a', first, shared), material('b', first, shared)]);
  const request = createEvidenceQuestion('费用？', evidence);
  const answer = parseEvidenceAnswer(response([{ text: '两篇原句均列明120元/月。', kind: 'evidence',
    citations: [{ fragmentId: 'e1', quote: first }, { fragmentId: 'e2', quote: first }] }]), request);
  const copied = evidenceAnswerMarkdown(request.question, answer, id => evidence.materials.find(item => item.documentId === id));
  assert.notEqual(evidenceSourceLabel(evidence.materials[0]), evidenceSourceLabel(evidence.materials[1]));
  assert.match(copied, /资料ID a/u);
  assert.match(copied, /资料ID b/u);
});

test('serialized evidence drops undeclared document data and rejects fragments outside explicit materials', () => {
  const snapshot = captureEvidence([material('a', first)]);
  const forged = { ...snapshot, privateDocument: 'UNSELECTED', materials: snapshot.materials.map(item => ({ ...item,
    source: { ...item.source, privateDocument: 'UNSELECTED' }, coverage: { ...item.coverage, privateDocument: 'UNSELECTED' } })) };
  const encoded = serializeEvidenceQuestion(createEvidenceQuestion('费用？', forged));
  assert.equal(encoded.includes('UNSELECTED'), false);
  assert.throws(() => createEvidenceQuestion('费用？', { ...snapshot,
    fragments: [{ ...snapshot.fragments[0], documentId: 'unselected' }] }), /invalid-evidence/u);
});

test('forged quotes, missing citations and unauthorized general knowledge reject the whole answer', () => {
  const request = createEvidenceQuestion('费用？', captureEvidence([material('a', first)]));
  for (const invalid of [response([statement('费用120美元', 'e1', '120 美元')]),
    response([statement('费用120元', 'e2', first)]), response([{ text: '费用120元', kind: 'evidence', citations: [] }]),
    response([{ text: '一般知识', kind: 'general-knowledge', citations: [] }]), response([], [], [{ explanation: '冲突', fragmentIds: ['e1', 'e1'] }]),
    response(), 'not JSON']) assert.throws(() => parseEvidenceAnswer(invalid, request), /invalid-evidence-answer/u);
  const explicit = { ...request, allowGeneralKnowledge: true };
  assert.equal(parseEvidenceAnswer(response([{ text: '这是一般知识，未由所选资料支持。', kind: 'general-knowledge', citations: [] }]), explicit).statements[0].kind, 'general-knowledge');
});

test('transport sends only the explicit frozen selection, cancels late responses and never retries unknown outcomes', async () => {
  const request = createEvidenceQuestion('费用？', captureEvidence([material('a', first)]));
  const body = JSON.parse(serializeEvidenceQuestion(request));
  assert.deepEqual(body.evidence.fragments.map(fragment => fragment.quote), [first]);
  assert.equal(body.allowGeneralKnowledge, false);
  const abort = new AbortController();
  let requests = 0;
  await assert.rejects(requestEvidenceAnswer(request, abort.signal, async input => {
    requests++; assert.equal(input, request); abort.abort(); return response([statement('120元/月', 'e1', first)]);
  }), /cancelled/u);
  assert.equal(requests, 1);
  await assert.rejects(requestEvidenceAnswer(request, new AbortController().signal, async () => {
    requests++; throw new Error('unknown-outcome');
  }), /unknown-outcome/u);
  assert.equal(requests, 2);
  await assert.rejects(requestEvidenceAnswer(request, abort.signal, async () => { requests++; }), /cancelled/u);
  assert.equal(requests, 2);
});
