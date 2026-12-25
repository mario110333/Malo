import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import JSZip from 'jszip';

const require = createRequire(import.meta.url), directory = fs.mkdtempSync(path.join(os.tmpdir(), 'malo-structured-quality-'));
after(() => { const relative = path.relative(os.tmpdir(), directory); assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative)); fs.rmSync(directory, { recursive: true, force: true }); });
for (const name of ['document-intelligence', 'structured-draft-store', 'docx-math', 'document-export', 'structured-docx']) {
  let source = fs.readFileSync(new URL('../lib/' + name + '.ts', import.meta.url), 'utf8');
  if (name === 'document-export') {
    // Keep the real paper sizes and error class without loading browser-only renderers.
    const file = ts.createSourceFile(name + '.ts', source, ts.ScriptTarget.ES2022);
    source = file.statements.filter(node => node.name && ['MissingExportResources', 'paperDimensions'].includes(node.name.getText(file)))
      .map(node => node.getText(file)).join('\n');
  }
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
    .replace(/(from\s+['"])\.\/([\w-]+)(['"])/g, '$1./$2.mjs$3')
    .replace(/(from\s+['"])(docx|katex)(['"])/g, (_, prefix, dependency, quote) => prefix + pathToFileURL(require.resolve(dependency)).href + quote);
  fs.writeFileSync(path.join(directory, name + '.mjs'), compiled);
}
const { generateStructuredDocx } = await import(pathToFileURL(path.join(directory, 'structured-docx.mjs')).href);
const base = id => ({ id, provenance: 'manual', sources: [], review: 'reviewed' });
const paragraph = (id, text) => ({ ...base(id), kind: 'paragraph', text });
function fixture(tallRowLines = 24) {
  const table = { ...base('long-table'), kind: 'table', rows: 81, columns: 3, cells: [] };
  for (let row = 0; row < table.rows; row++) for (let column = 0; column < table.columns; column++) table.cells.push({ id: `cell-${row}-${column}`, row, column, rowSpan: 1, columnSpan: 1,
    blocks: [paragraph(`text-${row}-${column}`, `ROW_${String(row).padStart(3, '0')}_COL_${column}` + (row === 40 && column === 1 ? '\n' + (tallRowLines === 24 ? '高行内容 / tall row\n'.repeat(24) : Array.from({ length: tallRowLines }, (_, line) => `高行内容 / tall row ${String(line + 1).padStart(3, '0')}`).join('\n')) : ''))] });
  const content = { schema: 1, materialId: 'quality-material', blocks: [{ ...base('title'), kind: 'heading', level: 1, text: '结构长表与九层编号' }, table,
    ...Array.from({ length: 27 }, (_, index) => ({ ...base('item-' + index), kind: 'list-item', text: 'LEVEL_' + index % 9 + '_ITEM_' + index, ordered: true, depth: index % 9 }))] };
  return { id: 'quality-material', name: '结构长表与九层编号', content: '', origin: '本地导入', addedAt: 1,
    structured: { schema: 1, id: 'quality-draft', materialId: 'quality-material', revision: 1, savedAt: 1, updatedAt: 1,
      saved: { content, sources: [], resourceIds: [] }, working: null } };
}
const options = { paper: 'A4', margin: 18, landscape: false, pageNumbers: true, headerFooter: true, fontSize: 11, ignoreMissing: false };
const noImages = async () => { throw new Error('No images belong to this fixture'); };

void test('real structured converter preserves 81 native rows, a tall row and all nine numbering levels in editable DOCX', async () => {
  const doc = fixture(), before = JSON.stringify(doc);
  const artifact = await generateStructuredDocx(doc, options, {}, noImages);
  const bytes = Buffer.from(await artifact.bytes.arrayBuffer()), zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
  assert.equal((xml.match(/<w:tr>/g) ?? []).length, 81); assert.equal((xml.match(/<w:tc>/g) ?? []).length, 243);
  for (let row = 0; row < 81; row++) for (let column = 0; column < 3; column++) assert.ok(xml.includes(`ROW_${String(row).padStart(3, '0')}_COL_${column}`));
  assert.equal((xml.match(/高行内容/g) ?? []).length, 24); assert.ok(xml.includes('<w:br/>'));
  for (let level = 0; level < 9; level++) assert.ok(xml.includes(`<w:ilvl w:val="${level}"`));
  assert.ok((await zip.file('word/numbering.xml').async('string')).includes('<w:numFmt w:val="decimal"'));
  assert.equal(JSON.stringify(doc), before); assert.equal(artifact.byteVersion, createHash('sha256').update(bytes).digest('hex'));
  const output = path.resolve('output/2026-11-13-structured-docx-quality'); fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'long-table-numbering.docx'), bytes);
  fs.writeFileSync(path.join(output, 'artifact.json'), JSON.stringify({ byteLength: bytes.length, sha256: artifact.byteVersion,
    rows: 81, cells: 243, numberingLevels: 9, tallRowLines: 24, callerUnchanged: true, wordPagination: 'not-tested',
    firstRowHeader: 'not-declared-by-structured-model' }, null, 2));
});

void test('the tenth numbering level rejects at its exact object without mutating the source', async () => {
  const doc = fixture(); doc.structured.saved.content.blocks = [{ ...base('too-deep'), kind: 'list-item', text: 'unsupported level', ordered: true, depth: 9 }];
  const before = JSON.stringify(doc);
  await assert.rejects(generateStructuredDocx(doc, options, {}, noImages), error => error.name === 'StructuredDocxError' && error.issue.structured.blockId === 'too-deep');
  assert.equal(JSON.stringify(doc), before);
});

void test('an oversized structured row retains every line and allows native Word row splitting without fixed height', async () => {
  // 96 explicit lines at the existing 15pt default spacing exceed one A4
  // content page; the old 24-line row cannot establish this boundary.
  const doc = fixture(96), before = JSON.stringify(doc);
  const artifact = await generateStructuredDocx(doc, options, {}, noImages);
  const bytes = Buffer.from(await artifact.bytes.arrayBuffer()), zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml').async('string');
  assert.equal((xml.match(/<w:tr>/g) ?? []).length, 81);
  assert.equal((xml.match(/<w:tc>/g) ?? []).length, 243);
  for (let row = 0; row < 81; row++) for (let column = 0; column < 3; column++) assert.ok(xml.includes(`ROW_${String(row).padStart(3, '0')}_COL_${column}`));
  for (let line = 1; line <= 96; line++) assert.equal(xml.split(`高行内容 / tall row ${String(line).padStart(3, '0')}`).length - 1, 1);
  assert.equal((xml.match(/<w:br\/>/g) ?? []).length, 96);
  assert.equal((xml.match(/<w:cantSplit w:val="false"\/>/g) ?? []).length, 81);
  assert.equal(/<w:trHeight\b/.test(xml), false);
  for (let level = 0; level < 9; level++) assert.ok(xml.includes(`<w:ilvl w:val="${level}"`));
  assert.equal(JSON.stringify(doc), before);
  assert.equal(artifact.byteVersion, createHash('sha256').update(bytes).digest('hex'));
  const output = path.resolve('output/2026-11-13-structured-docx-quality'); fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'oversized-row-numbering.docx'), bytes);
  fs.writeFileSync(path.join(output, 'oversized-row-artifact.json'), JSON.stringify({ byteLength: bytes.length, sha256: artifact.byteVersion,
    rows: 81, cells: 243, numberingLevels: 9, tallRowLines: 96, explicitLineBreaks: 96, rowSplittingAllowed: true, fixedRowHeight: false,
    callerUnchanged: true, wordPagination: 'not-tested', firstRowHeader: 'not-declared-by-structured-model' }, null, 2));
});
