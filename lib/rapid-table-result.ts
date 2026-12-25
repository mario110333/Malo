import {
  draftFromRecognition, validateRecognitionPage, validateSourceLocation, validateSourceRegion,
  type PageGeometry, type RecognitionPage, type SourceRegion, type SourceVersion, type StructuredBlock,
} from './document-intelligence';
import type { OriginalTransform } from './original-source';

// Data-only bridge for RapidTable 3.x output. No Python, ONNX runtime, network,
// model loading, or product-library writes occur when this module is imported.
export type RapidTableRegionResult = {
  html: string;
  cellBboxes?: readonly (readonly number[])[];
  // Inclusive row-start/end, column-start/end, in HTML cell order.
  logicPoints?: readonly (readonly number[])[];
};
export type RapidTableRegionContext = {
  id: string; materialId: string; source: SourceVersion; pageIndex: number; geometry: PageGeometry;
  region: SourceRegion; adapterVersion: string; modelVersion: string; optionsVersion: string;
  raster: { width: number; height: number; imageToSource: OriginalTransform };
};
type Table = Extract<StructuredBlock, { kind: 'table' }>;
const INLINE = new Set(['B', 'STRONG', 'I', 'EM', 'SUB', 'SUP', 'BR', 'SPAN']);
function fail(code: string): never { throw new Error(code); }
function span(cell: Element, name: string, max: number) {
  const value = cell.getAttribute(name);
  if (value === null) return 1;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max) fail('invalid-rapid-table-span');
  return Number(value);
}
function inlineText(node: Node, depth = 0): string {
  if (depth > 20) fail('rapid-table-inline-too-deep');
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeType !== Node.ELEMENT_NODE) fail('unsupported-rapid-table-markup');
  const element = node as Element;
  if (!INLINE.has(element.tagName) || element.attributes.length) fail('unsupported-rapid-table-markup');
  return element.tagName === 'BR' ? '\n' : [...element.childNodes].map(child => inlineText(child, depth + 1)).join('');
}
function onlyChildren(parent: ParentNode, allowed: Set<string>) {
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()) continue;
    if (node.nodeType !== Node.ELEMENT_NODE || !allowed.has((node as Element).tagName)) fail('unsupported-rapid-table-markup');
  }
}

export function adaptRapidTableRegion(result: RapidTableRegionResult, context: RapidTableRegionContext): RecognitionPage {
  if (!result || typeof result.html !== 'string' || !result.html || result.html.length > 2_000_000) fail('invalid-rapid-table-html');
  validateSourceLocation({ ...context.source, pageIndex: context.pageIndex, geometry: context.geometry });
  validateSourceRegion(context.region, context.geometry);
  const { width, height, imageToSource } = context.raster;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      width > 32767 || height > 32767 || imageToSource.length !== 6 || !imageToSource.every(Number.isFinite)) fail('invalid-rapid-table-transform');
  const [a, b, c, d, e, f] = imageToSource;
  if (Math.abs(a * d - b * c) < Number.EPSILON) fail('invalid-rapid-table-transform');
  function point(x: number, y: number) {
    if (![x, y].every(Number.isFinite) || x < 0 || y < 0 || x > width || y > height) fail('rapid-table-box-outside-raster');
    const sx = a * x + c * y + e, sy = b * x + d * y + f, tolerance = 1e-7;
    if (sx < -tolerance || sy < -tolerance || sx > context.geometry.width + tolerance || sy > context.geometry.height + tolerance) fail('rapid-table-box-outside-source');
    return { x: Math.max(0, Math.min(context.geometry.width, sx)), y: Math.max(0, Math.min(context.geometry.height, sy)) };
  }
  const polygon = [point(0, 0), point(width, 0), point(width, height), point(0, height)];
  // Cropping rounds outwards by at most one raster pixel. A transform for a
  // different crop must never attach this region's source identity.
  const xs = polygon.map(p => p.x), ys = polygon.map(p => p.y), region = context.region;
  const tolerance = Math.max(Math.abs(a) + Math.abs(c), Math.abs(b) + Math.abs(d)) + 1e-7;
  if (Math.abs(Math.min(...xs) - region.x) > tolerance || Math.abs(Math.min(...ys) - region.y) > tolerance ||
      Math.abs(Math.max(...xs) - region.x - region.width) > tolerance || Math.abs(Math.max(...ys) - region.y - region.height) > tolerance) fail('rapid-table-region-transform-mismatch');
  const location = { ...structuredClone(context.source), pageIndex: context.pageIndex, geometry: structuredClone(context.geometry), polygon };

  // A detached template keeps all input inert, including resource-bearing tags
  // that will be refused below. Never append model HTML to the live document.
  const template = document.createElement('template'); template.innerHTML = result.html;
  onlyChildren(template.content, new Set(['TABLE']));
  const elements = [...template.content.children];
  if (elements.length !== 1 || elements[0].tagName !== 'TABLE') fail('rapid-table-single-table-required');
  const tableElement = elements[0];
  if (tableElement.attributes.length) fail('unsupported-rapid-table-markup');
  onlyChildren(tableElement, new Set(['THEAD', 'TBODY', 'TFOOT', 'TR']));
  const rows: Element[] = [];
  for (const child of tableElement.children) {
    if (child.tagName === 'TR') rows.push(child);
    else {
      if (child.attributes.length) fail('unsupported-rapid-table-markup');
      onlyChildren(child, new Set(['TR'])); rows.push(...child.children);
    }
  }
  if (!rows.length || rows.length > 500) fail('invalid-rapid-table-rows');
  const structure: Table = { id: 'table', kind: 'table', rows: rows.length, columns: 0, cells: [],
    provenance: 'recognition', review: 'unreviewed', sources: [location] };
  const occupied = Array.from({ length: rows.length }, () => new Uint8Array(100));
  for (const [row, rowElement] of rows.entries()) {
    if (rowElement.attributes.length) fail('unsupported-rapid-table-markup');
    onlyChildren(rowElement, new Set(['TD', 'TH'])); let column = 0;
    for (const element of rowElement.children) {
      while (column < 100 && occupied[row][column]) column++;
      if ([...element.attributes].some(attr => attr.name !== 'rowspan' && attr.name !== 'colspan')) fail('unsupported-rapid-table-markup');
      const rowSpan = span(element, 'rowspan', 500), columnSpan = span(element, 'colspan', 100);
      if (row + rowSpan > rows.length || column + columnSpan > 100) fail('rapid-table-span-outside-grid');
      for (let y = row; y < row + rowSpan; y++) for (let x = column; x < column + columnSpan; x++) {
        if (occupied[y][x]) fail('overlapping-rapid-table-cells'); occupied[y][x] = 1;
      }
      const cellId = `cell-${structure.cells.length + 1}`;
      const text = [...element.childNodes].map(node => inlineText(node)).join('');
      // Until aligned model boxes are supplied, paragraph provenance is only
      // page-level. Do not fabricate per-cell polygons or model confidence.
      structure.cells.push({ id: cellId, row, column, rowSpan, columnSpan, blocks: [{ id: `${cellId}-text`, kind: 'paragraph', text,
        provenance: 'recognition', review: 'unreviewed', sources: [{ ...location, polygon: undefined }] }] });
      structure.columns = Math.max(structure.columns, column + columnSpan); column += columnSpan;
    }
  }
  if (!structure.columns || structure.cells.length > 4999 || occupied.some(row => row.slice(0, structure.columns).includes(0))) fail('missing-rapid-table-cells');
  const located = result.cellBboxes !== undefined || result.logicPoints !== undefined;
  if (located) {
    if (!Array.isArray(result.cellBboxes) || !Array.isArray(result.logicPoints) || result.cellBboxes.length !== structure.cells.length ||
        result.logicPoints.length !== structure.cells.length) fail('rapid-table-cell-alignment-mismatch');
    for (const [index, cell] of structure.cells.entries()) {
      const logic = result.logicPoints[index], box = result.cellBboxes[index];
      const expected = [cell.row, cell.row + cell.rowSpan - 1, cell.column, cell.column + cell.columnSpan - 1];
      if (!Array.isArray(logic) || logic.length !== 4 || logic.some((v, i) => v !== expected[i]) || !Array.isArray(box) ||
          ![4, 8].includes(box.length) || !box.every(Number.isFinite)) fail('rapid-table-cell-alignment-mismatch');
      const points = box.length === 4 ? [point(box[0], box[1]), point(box[2], box[1]), point(box[2], box[3]), point(box[0], box[3])] :
        [point(box[0], box[1]), point(box[2], box[3]), point(box[4], box[5]), point(box[6], box[7])];
      const area = points.reduce((sum, p, i) => sum + p.x * points[(i + 1) % 4].y - points[(i + 1) % 4].x * p.y, 0);
      if (Math.abs(area) < Number.EPSILON || (box.length === 4 && (box[2] <= box[0] || box[3] <= box[1]))) fail('invalid-rapid-table-cell-box');
      cell.blocks[0].sources = [{ ...location, polygon: points }];
    }
  }
  const rawText = structure.cells.map(cell => (cell.blocks[0] as Extract<StructuredBlock, { kind: 'paragraph' }>).text).join('\n');
  const page: RecognitionPage = { schema: 1, id: context.id, materialId: context.materialId, source: structuredClone(context.source), pageIndex: context.pageIndex,
    geometry: structuredClone(context.geometry), region: { ...region }, engine: { id: 'rapid-table-onnx', version: context.adapterVersion, modelVersion: context.modelVersion },
    optionsVersion: context.optionsVersion, method: 'ocr', state: 'complete', rawText,
    blocks: [{ id: structure.id, kind: 'table', location, confidence: null, range: { start: 0, length: rawText.length, unit: 'utf16' }, structure }],
    diagnostics: [{ code: 'recognition-partial-page-region', severity: 'info' },
      ...(!located ? [{ code: 'rapid-table-cell-location-unavailable', severity: 'warning' as const, blockId: structure.id }] : []),
      ...(tableElement.querySelector('sub, sup, b, strong, i, em') ? [{ code: 'rapid-table-inline-style-flattened', severity: 'warning' as const, blockId: structure.id }] : [])] };
  validateRecognitionPage(page); draftFromRecognition([page], { requiredStructures: ['table'] }); return page;
}
