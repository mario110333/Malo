import { test, expect } from '@playwright/test';
import {
  draftFromRecognition, recognitionText, sourceRegionInViewport,
  validateRecognitionPage, validateStructuredContent,
  type RecognitionPage, type SourceLocation,
} from '../lib/document-intelligence';
import { structuredSample } from './support/structured-draft-fixture';
import { structuredRecognition } from './support/structured-recognition-fixture';
import { adaptTesseractPage, type TesseractTextResult } from '../lib/tesseract-result';

function recognition(): RecognitionPage {
  const source = { sourceId: 'source-1', byteVersion: 'a'.repeat(64), byteLength: 1234 };
  const geometry = { width: 800, height: 1000, unit: 'image-px' as const, origin: 'top-left' as const, rotation: 0 as const };
  return { schema: 1, id: 'result-1', materialId: 'material-1', source, pageIndex: 0, geometry,
    engine: { id: 'fixture', version: '1', modelVersion: '1' }, optionsVersion: 'options-1', method: 'ocr', state: 'complete',
    rawText: '甲😀乙\n重 复 文 本', blocks: [
      { id: 'line-1', kind: 'text', confidence: null, range: { start: 0, length: 4, unit: 'utf16' }, location: { ...source, pageIndex: 0, geometry } },
      { id: 'line-2', kind: 'text', confidence: .8, range: { start: 5, length: 7, unit: 'utf16' }, location: { ...source, pageIndex: 0, geometry } },
    ], diagnostics: [] };
}

test('recognition keeps raw UTF-16 text and refuses stale sources, split surrogates and incomplete selections', () => {
  const page = recognition(); validateRecognitionPage(page);
  expect(recognitionText(page, page.blocks[0])).toBe('甲😀乙');
  expect(draftFromRecognition([page]).blocks.map(block => block.kind === 'paragraph' && block.text)).toEqual(['甲😀乙', '重 复 文 本']);
  const split = structuredClone(page); split.blocks[0].range!.length = 2;
  expect(() => validateRecognitionPage(split)).toThrow('invalid-recognition-range');
  const stale = structuredClone(page); stale.blocks[0].location.byteVersion = 'b'.repeat(64);
  expect(() => validateRecognitionPage(stale)).toThrow('recognition-source-mismatch');
  const reordered = structuredClone(page); reordered.blocks[0].location.geometry = { rotation: 0, origin: 'top-left', unit: 'image-px', height: 1000, width: 800 };
  expect(() => validateRecognitionPage(reordered)).not.toThrow();
  const failed = { ...page, id: 'result-2', pageIndex: 1, state: 'failed' as const, rawText: '', blocks: [] };
  expect(() => draftFromRecognition([page, failed])).toThrow('incomplete-recognition-selection');
  expect(() => draftFromRecognition([page, { ...page, id: 'duplicate' }])).toThrow('duplicate-recognition-page');
  const partial = structuredClone(page); partial.blocks.pop();
  expect(() => draftFromRecognition([partial])).toThrow('unmapped-recognition-text');
  const formula = structuredClone(page); formula.blocks[1].kind = 'formula';
  expect(() => draftFromRecognition([formula])).toThrow();
});

test('source regions retain original units through PDF origin, quarter turns and zoom; absent regions stay page precise', () => {
  const location: SourceLocation = { sourceId: 'source-1', byteVersion: 'a'.repeat(64), byteLength: 123,
    pageIndex: 2, geometry: { width: 100, height: 200, unit: 'pdf-pt', origin: 'bottom-left', rotation: 90 },
    polygon: [{ x: 10, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 40 }, { x: 10, y: 40 }] };
  expect(sourceRegionInViewport(location, 2)).toEqual({ width: 400, height: 200, precision: 'region',
    polygon: [{ x: 40, y: 20 }, { x: 40, y: 60 }, { x: 80, y: 60 }, { x: 80, y: 20 }] });
  expect(sourceRegionInViewport(location, 1, 270).polygon[0]).toEqual({ x: 10, y: 180 });
  const image = { ...location, geometry: { ...location.geometry, unit: 'image-px' as const, origin: 'top-left' as const, rotation: 0 as const } };
  expect(sourceRegionInViewport(image, .5, 180).polygon[0]).toEqual({ x: 45, y: 90 });
  expect(sourceRegionInViewport({ ...image, polygon: undefined }, 1).precision).toBe('page');
  expect(() => sourceRegionInViewport({ ...image, geometry: { ...image.geometry, origin: 'bottom-left' } }, 1)).toThrow('invalid-page-geometry');
  expect(() => sourceRegionInViewport({ ...image, polygon: [{ x: -1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 }] }, 1)).toThrow();
});

test('editable merged tables and formulas survive serialization and reject overlaps, gaps and invented provenance', () => {
  const sample = structuredSample('a'.repeat(64), 1234).content;
  const restored = JSON.parse(JSON.stringify(sample)); validateStructuredContent(restored);
  expect(restored).toEqual(sample);
  const table = restored.blocks[1];
  if (table.kind !== 'table') throw new Error('fixture-table');
  const paragraph = table.cells[2].blocks[0]; const formula = table.cells[3].blocks[0];
  if (paragraph.kind !== 'paragraph' || formula.kind !== 'formula') throw new Error('fixture-blocks');
  paragraph.text = '人工校訂後 😀'; formula.latex = '\\frac{9}{b}+x^2'; validateStructuredContent(restored);
  expect(table.cells[0].rowSpan).toBe(2); expect(table.cells[1].columnSpan).toBe(2);
  const overlap = structuredClone(restored);
  if (overlap.blocks[1].kind !== 'table') throw new Error('fixture-table');
  overlap.blocks[1].cells[2].column = 0;
  expect(() => validateStructuredContent(overlap)).toThrow('overlapping-table-cells');
  const gap = structuredClone(restored);
  if (gap.blocks[1].kind !== 'table') throw new Error('fixture-table');
  gap.blocks[1].cells.pop();
  expect(() => validateStructuredContent(gap)).toThrow('missing-table-cells');
  const invented = structuredClone(restored); invented.blocks[0].sources = [];
  expect(() => validateStructuredContent(invented)).toThrow('invalid-block-provenance');
  const manual = { ...restored.blocks[0], id: 'new-manual', sources: [], provenance: 'manual' };
  expect(() => validateStructuredContent({ ...restored, blocks: [manual] })).not.toThrow();
});

test('Tesseract adapter maps duplicate lines in engine order and rejects transformed or text-only results', () => {
  const fixture = recognition();
  const raw: TesseractTextResult = { version: 'fixture-1', text: '相同 😀\n相同 😀\n', rotateRadians: 0,
    blocks: [{ paragraphs: [{ lines: [0, 1].map(index => ({ text: '相同 😀\n',
      bbox: { x0: 10, y0: index * 100, x1: 400, y1: index * 100 + 50 }, confidence: 92 })) }] }] };
  const context = { ...fixture, adapterVersion: '7.0.0', modelVersion: 'fixed-model-hashes', optionsVersion: 'local-lstm-no-rotation' };
  const page = adaptTesseractPage(raw, context);
  expect(page.blocks.map(block => block.range!.start)).toEqual([0, 6]);
  expect(page.blocks[0].confidence).toBe(.92);
  expect(() => adaptTesseractPage({ ...raw, rotateRadians: .1 }, context)).toThrow('tesseract-source-transform-required');
  expect(() => adaptTesseractPage({ ...raw, blocks: null }, context)).toThrow('unmapped-recognition-text');
  expect(adaptTesseractPage({ ...raw, text: '', blocks: null }, context).state).toBe('blank');
});

test('Tesseract raster boxes map back to scaled images and rotated PDF local coordinates', () => {
  const fixture = recognition();
  const raw: TesseractTextResult = { version: 'fixture', text: 'line', blocks: [{ paragraphs: [{ lines: [
    { text: 'line', bbox: { x0: 10, y0: 20, x1: 30, y1: 40 }, confidence: 90 },
  ] }] }] };
  const context = { ...fixture, adapterVersion: '1', modelVersion: 'fixed', optionsVersion: 'fixed' };
  const image = adaptTesseractPage(raw, { ...context, raster: { width: 400, height: 500, imageToSource: [2, 0, 0, 2, 0, 0] } });
  expect(image.blocks[0].location.polygon).toEqual([{ x: 20, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 80 }, { x: 20, y: 80 }]);
  const geometry = { width: 100, height: 200, unit: 'pdf-pt' as const, origin: 'bottom-left' as const, rotation: 90 as const };
  // A 90-degree PDF viewport is (sourceY, sourceX); its crop origin is
  // already subtracted by the source adapter's inverse viewport transform.
  const pdf = adaptTesseractPage(raw, { ...context, geometry, raster: { width: 400, height: 200, imageToSource: [0, .5, .5, 0, 0, 0] } });
  expect(pdf.blocks[0].location.polygon).toEqual([{ x: 10, y: 5 }, { x: 10, y: 15 }, { x: 20, y: 15 }, { x: 20, y: 5 }]);
  expect(sourceRegionInViewport(pdf.blocks[0].location, 2).polygon).toEqual([
    { x: 10, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 40 }, { x: 10, y: 40 },
  ]);
  expect(() => adaptTesseractPage(raw, { ...context, geometry })).toThrow('tesseract-source-transform-required');
  expect(() => adaptTesseractPage(raw, { ...context, raster: { width: 400, height: 500, imageToSource: [0, 0, 0, 0, 0, 0] } })).toThrow('invalid-tesseract-transform');
  expect(() => adaptTesseractPage(raw, { ...context, raster: { width: 400, height: 500, imageToSource: [1, 0, 0, 1, 800, 0] } })).toThrow('tesseract-region-outside-source');
  expect(() => adaptTesseractPage(raw, { ...context, raster: { width: 20, height: 500, imageToSource: [1, 0, 0, 1, 0, 0] } })).toThrow('invalid-tesseract-line');
});

test('layout results preserve editable merged cells and nested formulas in page order with independent result identities', () => {
  const first = structuredRecognition('a'.repeat(64), 1234);
  const second = structuredRecognition('a'.repeat(64), 1234, 1);
  const before = structuredClone([first, second]);
  const content = draftFromRecognition([second, first], { requiredStructures: ['table', 'formula'] });
  expect(content.blocks.map(block => block.id)).toEqual(['structured-result-0/title', 'structured-result-0/table', 'structured-result-0/illustration',
    'structured-result-1/title', 'structured-result-1/table', 'structured-result-1/illustration']);
  const table = content.blocks[1]; if (table.kind !== 'table') throw new Error('fixture-table');
  expect(table.cells.map(cell => [cell.row, cell.column, cell.rowSpan, cell.columnSpan])).toEqual([[0, 0, 2, 1], [0, 1, 1, 2], [1, 1, 1, 1], [1, 2, 1, 1]]);
  expect(table.cells[3].id).toBe('structured-result-0/cell-d');
  const formula = table.cells[3].blocks[0]; if (formula.kind !== 'formula') throw new Error('fixture-formula');
  expect(formula.latex).toBe('\\frac{a}{b}+x^2'); expect(formula.display).toBe(true);
  expect(formula.provenance).toBe('recognition'); expect(formula.review).toBe('unreviewed');
  expect(formula.sources[0].pageIndex).toBe(0);
  expect(content.blocks[4].sources[0].pageIndex).toBe(1);
  formula.latex = '\\frac{9}{b}+x^2';
  expect([first, second]).toEqual(before);
});

test('structured candidates refuse foreign child sources, forged human review, inconsistent regions and corrupt merge relations', () => {
  const original = structuredRecognition('a'.repeat(64), 1234);
  function tableOf(page: RecognitionPage) {
    const table = page.blocks[1].structure!; if (table.kind !== 'table') throw new Error('fixture-table'); return table;
  }
  const stale = structuredClone(original); tableOf(stale).cells[3].blocks[0].sources[0].byteVersion = 'b'.repeat(64);
  expect(() => validateRecognitionPage(stale)).toThrow('recognition-structure-source-mismatch');
  const wrongPage = structuredClone(original); tableOf(wrongPage).cells[3].blocks[0].sources[0].pageIndex = 1;
  expect(() => validateRecognitionPage(wrongPage)).toThrow('recognition-structure-source-mismatch');
  const reviewed = structuredClone(original); tableOf(reviewed).cells[3].blocks[0].review = 'reviewed';
  expect(() => validateRecognitionPage(reviewed)).toThrow('invalid-recognition-structure-provenance');
  const manual = structuredClone(original); tableOf(manual).cells[3].blocks[0].provenance = 'manual';
  expect(() => validateRecognitionPage(manual)).toThrow('invalid-recognition-structure-provenance');
  const region = structuredClone(original); region.blocks[1].structure!.sources[0].polygon![0].x = 20;
  expect(() => validateRecognitionPage(region)).toThrow('recognition-structure-location-mismatch');
  const overlap = structuredClone(original); tableOf(overlap).cells[2].column = 0;
  expect(() => validateRecognitionPage(overlap)).toThrow('overlapping-table-cells');
  const gap = structuredClone(original); tableOf(gap).cells.pop();
  expect(() => validateRecognitionPage(gap)).toThrow('missing-table-cells');
  const crossKind = structuredClone(original); crossKind.blocks[1].kind = 'formula';
  expect(() => validateRecognitionPage(crossKind)).toThrow('recognition-structure-kind-mismatch');
});

test('text-only output cannot satisfy requested editable structure; raw coverage, identities and source lengths remain protected', () => {
  const plain = recognition();
  expect(() => draftFromRecognition([plain], { requiredStructures: ['table'] })).toThrow('required-recognition-structure-missing');
  const original = structuredRecognition('a'.repeat(64), 1234);
  const unmapped = structuredClone(original); unmapped.blocks[1].range!.length--;
  expect(() => draftFromRecognition([unmapped])).toThrow('unmapped-recognition-text');
  const duplicate = structuredClone(original); duplicate.blocks[1].structure!.id = 'other-root';
  expect(() => validateRecognitionPage(duplicate)).toThrow('recognition-structure-kind-mismatch');
  const collision = structuredClone(original);
  const table = collision.blocks[1].structure!; if (table.kind !== 'table') throw new Error('fixture-table');
  table.cells[2].blocks[0].id = collision.blocks[2].id; delete collision.blocks[2].structure;
  expect(() => validateRecognitionPage(collision)).toThrow('duplicate-recognition-structure-id');
  const rewritten = structuredClone(original);
  const heading = rewritten.blocks[0].structure!; if (heading.kind !== 'heading') throw new Error('fixture-heading'); heading.text = '未识别的替换文字';
  expect(() => validateRecognitionPage(rewritten)).toThrow('recognition-structure-text-mismatch');
  const second = structuredRecognition('a'.repeat(64), 999, 1);
  expect(() => draftFromRecognition([original, second])).toThrow('mixed-recognition-sources');
  expect(() => draftFromRecognition([original], { requiredStructures: ['table', 'table'] })).toThrow('invalid-required-recognition-structure');
  const legacyLabel = structuredClone(original); delete legacyLabel.blocks[1].structure;
  expect(() => draftFromRecognition([legacyLabel])).toThrow('structure-adapter-required');
});
