import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const modules = new Map();
function moduleUrl(name) {
  if (modules.has(name)) return modules.get(name);
  const source = readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
  const compiled = stripTypeScriptTypes(source, { mode: 'transform' }).replace(/from '(\.\/[^']+)'/gu, (_match, dependency) => `from '${moduleUrl(dependency.slice(2))}'`);
  const url = `data:text/javascript;base64,${Buffer.from(`${compiled}\n//# sourceURL=malo-test:///${name}.mjs`).toString('base64')}`;
  modules.set(name, url); return url;
}
const { prepareMaterialSearch, materialSearchLocations, materialSearchEvidence } = await import(moduleUrl('bounded-material-search'));
const { searchTarget } = await import(moduleUrl('compact-search'));
const source = { sourceId: 'scan-source', byteVersion: 'a'.repeat(64), byteLength: 4096 };
const geometry = { width: 600, height: 800, unit: 'image-px', origin: 'top-left', rotation: 0 };
const page = (index, text, overrides = {}) => ({ schema: 1, id: `page-${index}`, materialId: 'scan', source: { ...source }, pageIndex: index, geometry: { ...geometry }, engine: { id: 'ocr-test', version: '1', modelVersion: 'fixed' }, optionsVersion: 'options-1', method: 'ocr', state: 'complete', rawText: text, blocks: [{ id: 'text', kind: 'text', location: { ...source, pageIndex: index, geometry: { ...geometry }, polygon: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 0, y: 20 }] }, range: { start: 0, length: text.length, unit: 'utf16' }, confidence: 1 }], diagnostics: [], ...overrides });
const scope = (pages, readPage, overrides = {}) => ({ documentId: 'scan', title: '长扫描', revision: 'recognition:1', source: { ...source }, pageCount: 600, pages, readPage, ...overrides });

test('600-page source reads only selected pages and exposes missing, failed and regional coverage', async () => {
  const read = [];
  const plan = await prepareMaterialSearch([scope([0, 1, 2, 3, 4], async index => {
    read.push(index);
    if (index === 1) return null;
    if (index === 2) return page(index, '', { state: 'failed', blocks: [] });
    return page(index, `第${index + 1}页 合同120元`, index === 3 ? { region: { x: 0, y: 0, width: 100, height: 100 } } : {});
  })]);
  assert.deepEqual(read, [0, 1, 2, 3, 4]);
  assert.deepEqual(plan.coverage[0].completePages, [0, 4]);
  assert.deepEqual(plan.coverage[0].partialPages, [3]);
  assert.deepEqual(plan.coverage[0].missingPages, [1]);
  assert.deepEqual(plan.coverage[0].failedPages, [2]);
  assert.equal(plan.coverage[0].coverage.method, 'retrieval');
  assert.equal(plan.coverage[0].coverage.totalUnits, 600);
  assert.equal(plan.coverage[0].textScopeComplete, false);
  assert.equal(plan.coverage[0].coverage.omitted.length, 4);
  assert.equal(plan.targets.length, 3, 'gaps and partial regions cannot manufacture adjoining text');
});

test('short Chinese, amounts, identifiers, whole words and regex use the existing exact matcher and return actual pages', async () => {
  const texts = ['甲方 合同 A-001 120.50元 😀', '乙方 合同 A-002 150元', 'one stone one'];
  const plan = await prepareMaterialSearch([scope([0, 1, 2], async index => page(index, texts[index]))]);
  for (const query of ['甲', '合同', 'A-001', '120.50元', '😀']) {
    const result = searchTarget(plan.targets[0], query);
    assert.ok(result.total > 0, query);
    const locations = materialSearchLocations(plan, result.id, result.matches[0]);
    assert.equal(locations[0].pageIndex, 0);
    assert.equal(locations[0].quote, query);
    assert.equal(locations[0].source.byteVersion, source.byteVersion);
    assert.equal(locations[0].locations[0].pageIndex, 0);
  }
  assert.equal(searchTarget(plan.targets[0], 'one', { caseSensitive: false, wholeWord: true, regexp: false }).total, 2);
  const regex = searchTarget(plan.targets[0], 'A-00[12]', { caseSensitive: true, wholeWord: false, regexp: true });
  assert.equal(regex.total, 2); assert.equal(materialSearchLocations(plan, regex.id, regex.matches[1])[0].pageIndex, 1);
  const cross = searchTarget(plan.targets[0], '😀\\s+乙方', { caseSensitive: false, wholeWord: false, regexp: true });
  assert.deepEqual(materialSearchLocations(plan, cross.id, cross.matches[0]).map(part => part.pageIndex), [0, 1]);
});

test('matched quotes feed the shared evidence contract with exact version and incomplete retrieval coverage', async () => {
  const plan = await prepareMaterialSearch([scope([3], async index => page(index, '合同金额120元'))]);
  const result = searchTarget(plan.targets[0], '120元');
  const evidence = materialSearchEvidence(plan, [{ targetId: result.id, match: result.matches[0] }]);
  assert.equal(evidence.materials[0].revision, 'recognition:1');
  assert.equal(evidence.materials[0].coverage.method, 'retrieval');
  assert.equal(evidence.materials[0].coverage.totalUnits, 600);
  assert.equal(evidence.fragments[0].location.pageIndex, 3);
  assert.equal(evidence.fragments[0].location.unitId, 'page-3');
  assert.equal(evidence.fragments[0].quote, '120元');
  assert.ok(Object.isFrozen(evidence));
  const empty = materialSearchEvidence(plan, []); assert.equal(empty.fragments.length, 0);
});

test('501-page preparation yields between bounded batches and cancellation stops before another read', async () => {
  let reads = 0, yields = 0;
  const plan = await prepareMaterialSearch([scope(Array.from({ length: 501 }, (_, index) => index), async index => { reads++; return page(index, `第${index + 1}页 编号Z${index}`); })], { yieldTask: async () => { yields++; } });
  assert.equal(reads, 501); assert.equal(yields, 62);
  assert.equal(plan.coverage[0].completePages.length, 501); assert.equal(plan.targets.length, 1);
  const hit = searchTarget(plan.targets[0], '编号Z500');
  assert.equal(materialSearchLocations(plan, hit.id, hit.matches[0])[0].pageIndex, 500);
  const abort = new AbortController(); let cancelledReads = 0;
  await assert.rejects(prepareMaterialSearch([scope([0, 1, 2], async index => { cancelledReads++; abort.abort(); return page(index, 'Cancelled'); })], { signal: abort.signal }), { name: 'AbortError' });
  assert.equal(cancelledReads, 1);
});

test('nonadjacent pages consume only their actual search text budget, never a fabricated separator', async () => {
  const body = '字'.repeat(2_000_000);
  const plan = await prepareMaterialSearch([scope([0, 2], async index => page(index, body))]);
  assert.deepEqual(plan.targets.map(target => target.text.length), [2_000_000, 2_000_000]);
  await assert.rejects(prepareMaterialSearch([scope([0, 2, 4], async index =>
    page(index, index === 4 ? '字' : body))]), /material-search-text-budget/);
});

test('changed identities, oversize text and excessive selections fail without false empty/full results', async () => {
  await assert.rejects(prepareMaterialSearch([scope([0], async index => page(index, 'new source', { source: { ...source, byteVersion: 'b'.repeat(64) } }))]), /material-search-source-changed/);
  await assert.rejects(prepareMaterialSearch([scope([0, 0], async index => page(index, 'duplicate'))]), /invalid-material-search-selection/);
  await assert.rejects(prepareMaterialSearch([scope(Array.from({ length: 1025 }, (_, index) => index), async () => null, { pageCount: 2000 })]), /invalid-material-search-selection/);
  await assert.rejects(prepareMaterialSearch([scope([0, 1], async index => page(index, 'x'.repeat(1_000_001)))]), /material-search-target-budget/);
  const plan = await prepareMaterialSearch([scope([0], async index => page(index, 'original'))]);
  plan.targets[0].text = 'mutated!';
  assert.throws(() => materialSearchLocations(plan, plan.targets[0].id, { from: 0, to: 2 }), /material-search-text-changed/);
});
