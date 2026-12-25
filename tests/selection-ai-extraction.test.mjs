import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { selectionAiModule } from './support/selection-ai-modules.mjs';

const { captureEvidence } = await import(selectionAiModule('selection-ai-evidence'));
const { createExtractionSnapshot: extract, buildReviewedExtraction: build, extractionFieldKey: fieldKey, extractionCellKey: cellKey,
  requestEvidenceExtraction, extractionSystemPrompt } =
  await import(selectionAiModule('selection-ai-extraction'));
const texts = ['编号001；价格120元/月；备注=SUM(A1)。', '编号001；价格150元/月。'];
const evidence = captureEvidence(texts.map((text, index) => ({ documentId: `doc${index}`, title: `合同${index}`, revision: 'saved:1', representation: 'manuscript',
  coverage: { method: 'selection', totalUnits: null, examinedUnitIds: ['p1'], omitted: [] },
  excerpts: [{ location: { unitId: 'p1' }, text, start: 0, end: text.length }] })));
const candidate = (value, unit, index = 0) => ({ value, unit, citations: [{ fragmentId: `e${index + 1}`, quote: texts[index] }] });
const input = { fields: [{ id: 'number', label: '编号', candidates: [candidate('001', null)] },
  { id: 'date', label: '日期', candidates: [{ value: null, unit: null, citations: [], missingReason: '未提供日期' }] }],
  tables: [{ id: 'costs', title: '合同费用表', range: '选定首行/价格列', columns: [{ id: 'cost', headerPath: ['费用信息', '月价格'] }],
    rows: [{ id: 'row-1', cells: [{ columnId: 'cost', candidates: [candidate('120', '元/月'), candidate('150', '元/月', 1)] }] }] }] };
const current = id => evidence.materials.find(material => material.documentId === id);
const { createEvidenceDataRequest } = await import(selectionAiModule('selection-ai-question'));

test('extraction transport validates the entire structured response and ignores cancelled late output without retry', async () => {
  const request = createEvidenceDataRequest('extract-fields', '提取编号、日期和费用表。', evidence);
  let count = 0;
  const result = await requestEvidenceExtraction(request, new AbortController().signal, async value => {
    count++; assert.equal(value, request); return JSON.stringify(input);
  });
  assert.equal(result.fields[0].candidates[0].value, '001');
  await assert.rejects(requestEvidenceExtraction(request, new AbortController().signal, async () => 'not JSON'), /invalid-extraction-response/u);
  const abort = new AbortController();
  await assert.rejects(requestEvidenceExtraction(request, abort.signal, async () => { count++; abort.abort(); return JSON.stringify(input); }), /cancelled/u);
  assert.equal(count, 2);
});

test('exact number/unit, missing fields, merged headers, row identity and all conflicting sources survive reviewed MD/CSV', () => {
  const snapshot = extract(input, evidence);
  assert.throws(() => { snapshot.fields[0].candidates[0].value = '意外篡改'; }, TypeError);
  const result = build(snapshot, [{ key: fieldKey('number'), candidateIndex: 0 }, { key: fieldKey('date'), candidateIndex: 0 },
    { key: cellKey('costs', 'row-1', 'cost'), candidateIndex: 1 }], current, 'review');
  assert.equal(result.checkedCount, 3);
  for (const value of ['001', '120', '150', '元/月', '费用信息 / 月价格', 'row-1', '选定首行/价格列', '未提供日期', '冲突候选', '合同0', '合同1', '资料ID doc0', '资料ID doc1']) {
    assert.ok(result.markdown.includes(value), value); assert.ok(result.csv.includes(value), value);
  }
  assert.equal(result.csv.startsWith('\uFEFF'), true);
});

test('no export before review, unselected values excluded, invalid unit/value rejected and stale sources fail', () => {
  const snapshot = extract(input, evidence);
  assert.throws(() => build(snapshot, [], current), /invalid-extraction-review/u);
  const result = build(snapshot, [{ key: fieldKey('number'), candidateIndex: 0 }], current);
  assert.equal(result.markdown.includes('合同费用表'), false);
  assert.throws(() => extract({ fields: [{ id: 'bad', label: '金额', candidates: [candidate('999', '美元')] }], tables: [] }, evidence), /invalid-extraction/u);
  assert.throws(() => build(snapshot, [{ key: fieldKey('number'), candidateIndex: 0 }], () => null), /extraction-evidence-stale/u);
  assert.throws(() => build(snapshot, [{ key: fieldKey('date'), candidateIndex: 0 }], () => null), /extraction-evidence-stale/u);
  assert.throws(() => extract({ ...input, tables: [{ ...input.tables[0], rows: [{ id: 'row1', cells: [] }] }] }, evidence), /invalid-extraction/u);
});

function sample(text) {
  return captureEvidence([{ documentId: 'doc0', title: '原表', revision: 'saved:1', representation: 'manuscript',
    coverage: { method: 'selection', totalUnits: 1, examinedUnitIds: ['p1'], omitted: [] },
    excerpts: [{ location: { unitId: 'p1' }, text, start: 0, end: text.length }] }]);
}
const sourceValue = (value,unit,quote) => ({value,unit,citations:[{fragmentId:'e1',quote}]});
const proposed = (...candidates) => ({ fields: [{ id:'amount',label:'原值',candidates }], tables:[] });

test('match complete original values and units inside the frozen source, including when the quote is truncated', () => {
  for (const [source,value,unit,quote = source] of [
    ['本月未批准1200元。','120','元'], ['本月未批准1200元。','120',null,'120'], ['结余-15元。','15','元'],
    ['应缴1,200元。','200','元'], ['规格1.25毫米。','1.2','毫米'], ['共30件，合计1200元。','1200','件'],
    ['示例 3 mg/L。','3','mg'], ['示例 3 mg/L。','3','mg/mL'], ['编号001。','1',null],
    ['费用5万元。','50000','元'],['费用5万元。','5','元'],['原值−15元。','15','元','15元'],
    ['增幅12.5%。','12.5',null], ['增幅12.5％。','12.5',null], ['增幅12.5%。','12.5','‰'],
    ['金额美元120。','120','元'], ['US$120','120','$'], ['单价5元/千克。','5','元/千'],
    ['费用1 200元。','200','元'], ['费用1\u202f200元。','1',null], ['单价5元/千克。','5元/千',null],
    ['单价5元/千克。','5元/千','克'], ['金额120美元。','120美','元'], ['费用120元/月。','120元/',null],
    ['编号001-A。','001',null], ['应缴120\n元为单位。','120','元'], ['折扣(15元)。','15元',null],
    ['规格1,200万件。','1,200万',null], ['费用1200元，数量30件。','1200元，数量30','件'],
    ['数量120千克。','120','克'], ['总量120千克。','120','千米'], ['票款（$120）。','120','$'],
  ]) assert.throws(()=>extract(proposed(sourceValue(value,unit,quote)),sample(source)), /invalid-extraction/u, source);
  for (const [source,value,unit] of [
    ['本月未批准1200元。','1200','元'],['费用120元/月。','120','元/月'],['编号001。','001',null],
    ['金额-15元。','-15','元'], ['供货 3 mg/L。','3','mg/L'],['金额1,200.35元。','1,200.35','元'],
    ['增幅12.5%。','12.5','%'], ['增幅12.5％。','12.5','％'], ['里程120千米。','120','千米'],
    ['费用1 200元。','1 200','元'], ['费用1\u202f200元。','1\u202f200','元'], ['编号001-A。','001-A',null],
    ['单价5元/千克。','5元/千克',null], ['额度12.5万元。','12.5万','元'], ['折扣15%。','15%',null],
    ['单价5元/千克。','5','元/千克'], ['金额美元120。','120','美元'], ['US$120','120','US$']
  ]) assert.equal(extract(proposed(sourceValue(value,unit,source)),sample(source)).fields[0].candidates[0].value,value);
  const mixed = {value:'120',unit:'件',citations:[{fragmentId:'e1',quote:'价格120元'},{fragmentId:'e2',quote:'数量30件'}]};
  const pair=captureEvidence(['价格120元','数量30件'].map((text,i)=>({ ...sample(text).materials[0],documentId:'doc'+i,
    excerpts:[{location:{unitId:'p1'},text,start:0,end:text.length}] })));
  assert.throws(()=>extract(proposed(mixed),pair), /invalid-extraction/u);
});

test('only an actual same-column header can supply the unit of a quoted table cell', () => {
  const source='| 数量（件） | 金额（元） |\n|---|---|\n| 30 | 1200 |';
  const table = (unit,header) => ({ fields:[], tables:[{id:'t',title:'报价',range:'首行',
    columns:[{id:'c',headerPath:[header]}],rows:[{id:'r',cells:[{columnId:'c',candidates:[sourceValue('1200',unit,source)]}]}]}] });
  assert.doesNotThrow(()=>extract(table('元','金额'),sample(source)));
  assert.throws(()=>extract(table('件','数量'),sample(source)), /invalid-extraction/u);
  const repeated='| 批号 | 金额（元） |\n|---|---|\n| 1 | 2200 |\n| 批号 | 金额（美元） |\n|---|---|\n| 2 | 1200 |';
  const stale=table('元','金额');
  stale.tables[0].rows[0].cells[0].candidates[0].citations[0].quote=repeated;
  assert.throws(()=>extract(stale,sample(repeated)), /invalid-extraction/u);
});

test('malformed amounts cannot be selected or leak into valid rows, and only the review record includes conflicts', () => {
  const snapshot=extract(proposed(candidate('120','元/月'),candidate('150','元/月',1),candidate('12','元/月')),evidence);
  const selected = index=>[{key:fieldKey('amount'), candidateIndex:index}];
  assert.equal(snapshot.fields[0].candidates[2].blocked,true);
  assert.throws(()=>build(snapshot,selected(2),current),/invalid-extraction-review/u);
  const only=build(snapshot,selected(0),current), review=build(snapshot,selected(0),current,'review');
  assert.deepEqual(only.csv.trim().split('\r\n').slice(1).map(row=>row.split(',')[4]),['"120"']);
  assert.doesNotMatch(only.markdown,/150/u);
  assert.match(review.csv,/"150"/u); assert.match(review.markdown,/冲突候选/u);
  assert.doesNotMatch(review.csv,/"12"/u);
});

test('browser and Windows prompt examples parse as real rows with exact quotes and explicit missing cells', () => {
  const native = readFileSync(new URL('../windows/AiService.cs',import.meta.url),'utf8');
  const nativePrompt = JSON.parse(native.match(/private const string ExtractionPrompt = (".*");/u)[1]);
  assert.equal(nativePrompt,extractionSystemPrompt);
  for(const prompt of [nativePrompt,extractionSystemPrompt]) {
    const input=JSON.parse(prompt.slice(prompt.indexOf('{"fields"'),prompt.indexOf('。value与unit')));
    const evidence=sample('金额1200元。');
    const cells=input.tables[0].rows[0].cells;
    assert.equal(extract(input,evidence).tables[0].rows[0].cells.length,2);
    assert.equal(cells[1].candidates[0].value,null);
    assert.doesNotThrow(()=>extract({...input,tables:[]},evidence));
    for(const corrupt of [
      row=>row.pop(), row=>{row[0].candidates=[];}, row=>{row[0].candidates[0].citations[0].quote='伪造';}
    ]) {
      const bad=structuredClone(input);corrupt(bad.tables[0].rows[0].cells);
      assert.throws(()=>extract(bad,evidence),/invalid-extraction/u);
    }
  }
});

test('spreadsheet formulas remain text and quoted source text stays available', () => {
  const snapshot = extract({ fields: [{ id: 'formula', label: '备注', candidates: [candidate('=SUM(A1)', null)] }], tables: [] }, evidence);
  const result = build(snapshot, [{ key: fieldKey('formula'), candidateIndex: 0 }], current);
  assert.ok(result.csv.includes("\"'=SUM(A1)\""));
  assert.ok(result.markdown.includes('备注=SUM(A1)'));
});
