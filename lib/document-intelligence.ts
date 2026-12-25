// Shared result contract for OCR adapters and structured drafts. It is deliberately
// separate from ReaderDocument: binary originals never become Markdown content.
export type PageGeometry = {
  width: number;
  height: number;
  unit: 'image-px' | 'pdf-pt';
  origin: 'top-left' | 'bottom-left';
  rotation: 0 | 90 | 180 | 270;
};
export type SourceVersion = {
  sourceId: string;
  byteVersion: string; // SHA-256 of the exact input bytes, lowercase hex.
  byteLength: number;
};
export type SourceLocation = SourceVersion & {
  pageIndex: number; // Zero based; presentation adds one for a visible page number.
  geometry: PageGeometry;
  polygon?: { x: number; y: number }[]; // In the original page's units/origin.
};
export type TextRange = { start: number; length: number; unit: 'utf16' };
export type RecognitionBlock = {
  id: string; // Local to this result, never a cross-recognition identity.
  kind: 'text' | 'table' | 'formula' | 'image';
  location: SourceLocation;
  range?: TextRange;
  confidence: number | null; // Adapter scales its own value to [0, 1].
  // Optional adapter-produced editable structure. Text-only engines omit it;
  // declaring kind=table/formula alone does not manufacture an editable object.
  structure?: StructuredBlock;
};
export type RecognitionPage = {
  schema: 1;
  id: string;
  materialId: string;
  source: SourceVersion;
  pageIndex: number;
  geometry: PageGeometry;
  // Absent means whole-page input. A successful region must not be presented
  // as coverage of the entire source page; coordinates use geometry's origin.
  region?: SourceRegion;
  engine: { id: string; version: string; modelVersion: string };
  optionsVersion: string;
  method: 'ocr' | 'digital-text';
  state: 'complete' | 'blank' | 'failed' | 'unprocessed';
  rawText: string;
  blocks: RecognitionBlock[];
  diagnostics: { code: string; severity: 'info' | 'warning' | 'error'; blockId?: string }[];
};
export type SourceRegion = { x: number; y: number; width: number; height: number };
type BlockBase = {
  id: string;
  provenance: 'recognition' | 'manual' | 'ai';
  sources: SourceLocation[];
  review: 'unreviewed' | 'reviewed' | 'needs-review';
};
export type StructuredBlock = BlockBase & (
  | { kind: 'paragraph'; text: string }
  | { kind: 'heading'; text: string; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { kind: 'list-item'; text: string; ordered: boolean; depth: number }
  | { kind: 'formula'; latex: string; display: boolean }
  | { kind: 'image'; resourceId: string; caption: string }
  | { kind: 'table'; rows: number; columns: number; cells: {
      id: string; row: number; column: number; rowSpan: number; columnSpan: number;
      blocks: StructuredBlock[];
    }[] }
);
export type StructuredContent = {
  schema: 1;
  materialId: string;
  blocks: StructuredBlock[];
};

const MAX_TEXT = 2_000_000;
const MAX_BLOCKS = 10_000;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function fail(code: string): never { throw new Error(code); }
function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 200) fail('invalid-intelligence-id');
}
function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) fail('invalid-intelligence-integer');
}
function finite(value: unknown, min: number, max = Number.MAX_VALUE): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail('invalid-intelligence-number');
}
function text(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > MAX_TEXT) fail('invalid-intelligence-text');
}
export function validateSourceVersion(value: unknown): asserts value is SourceVersion {
  if (!record(value)) fail('invalid-source-version');
  id(value.sourceId);
  if (typeof value.byteVersion !== 'string' || !/^[a-f0-9]{64}$/.test(value.byteVersion)) fail('invalid-source-hash');
  integer(value.byteLength, 0);
}
function geometry(value: unknown): asserts value is PageGeometry {
  if (!record(value)) fail('invalid-page-geometry');
  finite(value.width, Number.MIN_VALUE, 1_000_000);
  finite(value.height, Number.MIN_VALUE, 1_000_000);
  if (!['image-px', 'pdf-pt'].includes(String(value.unit)) ||
      (value.unit === 'image-px' ? value.origin !== 'top-left' : value.origin !== 'bottom-left') ||
      typeof value.rotation !== 'number' || ![0, 90, 180, 270].includes(value.rotation)) fail('invalid-page-geometry');
}
export function validateSourceRegion(value: unknown, page: PageGeometry): asserts value is SourceRegion {
  if (!record(value)) fail('invalid-source-region');
  finite(value.x, 0, page.width); finite(value.y, 0, page.height);
  finite(value.width, Number.MIN_VALUE, page.width); finite(value.height, Number.MIN_VALUE, page.height);
  if (value.x + value.width > page.width || value.y + value.height > page.height) fail('source-region-outside-page');
}
export function validateSourceLocation(value: unknown): asserts value is SourceLocation {
  validateSourceVersion(value);
  const location = value as unknown as Record<string, unknown>;
  integer(location.pageIndex, 0);
  geometry(location.geometry);
  if (location.polygon !== undefined) {
    if (!Array.isArray(location.polygon) || location.polygon.length < 3 || location.polygon.length > 32) fail('invalid-source-polygon');
    for (const point of location.polygon) {
      if (!record(point)) fail('invalid-source-polygon');
      finite(point.x, 0, location.geometry.width);
      finite(point.y, 0, location.geometry.height);
    }
  }
}
function utf16Boundary(value: string, at: number) {
  return !(at > 0 && at < value.length && /[\uD800-\uDBFF]/.test(value[at - 1]) && /[\uDC00-\uDFFF]/.test(value[at]));
}
function locationBelongsToPage(location: SourceLocation, page: RecognitionPage) {
  return location.sourceId === page.source.sourceId && location.byteVersion === page.source.byteVersion &&
    location.byteLength === page.source.byteLength && location.pageIndex === page.pageIndex &&
    (['width', 'height', 'unit', 'origin', 'rotation'] as const).every(key => location.geometry[key] === page.geometry[key]);
}
function samePolygon(left: SourceLocation['polygon'], right: SourceLocation['polygon']) {
  return left === undefined || right === undefined ? left === right :
    left.length === right.length && left.every((point, index) => point.x === right[index].x && point.y === right[index].y);
}
export function recognitionText(page: RecognitionPage, block: RecognitionBlock): string | undefined {
  if (!block.range) return undefined;
  const { start, length, unit } = block.range;
  integer(start, 0, page.rawText.length);
  integer(length, 0, page.rawText.length - start);
  if (unit !== 'utf16' || !utf16Boundary(page.rawText, start) || !utf16Boundary(page.rawText, start + length)) fail('invalid-recognition-range');
  return page.rawText.slice(start, start + length);
}
export function validateRecognitionPage(value: unknown): asserts value is RecognitionPage {
  if (!record(value) || value.schema !== 1) fail('invalid-recognition-page');
  id(value.id); id(value.materialId); id(value.optionsVersion);
  validateSourceVersion(value.source); integer(value.pageIndex, 0); geometry(value.geometry);
  if (value.region !== undefined) validateSourceRegion(value.region, value.geometry);
  if (!record(value.engine)) fail('invalid-recognition-engine');
  id(value.engine.id); id(value.engine.version); id(value.engine.modelVersion);
  if (!['ocr', 'digital-text'].includes(String(value.method)) || !['complete', 'blank', 'failed', 'unprocessed'].includes(String(value.state))) fail('invalid-recognition-state');
  text(value.rawText);
  if (!Array.isArray(value.blocks) || value.blocks.length > MAX_BLOCKS || !Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_BLOCKS) fail('invalid-recognition-blocks');
  if (value.state !== 'complete' && (value.rawText !== '' || value.blocks.length !== 0)) fail('invalid-incomplete-recognition');
  const ids = new Set<string>();
  for (const block of value.blocks) {
    if (!record(block)) fail('invalid-recognition-block');
    id(block.id);
    if (ids.has(block.id)) fail('duplicate-recognition-block');
    ids.add(block.id);
    if (!['text', 'table', 'formula', 'image'].includes(String(block.kind))) fail('invalid-recognition-kind');
    validateSourceLocation(block.location);
    const location = block.location;
    if (!locationBelongsToPage(location, value as RecognitionPage)) fail('recognition-source-mismatch');
    if (block.confidence !== null) finite(block.confidence, 0, 1);
    if (block.range !== undefined && !record(block.range)) fail('invalid-recognition-range');
    recognitionText(value as RecognitionPage, block as RecognitionBlock);
    if (block.kind === 'text' && block.range === undefined) fail('missing-recognition-range');
  }
  for (const diagnostic of value.diagnostics) {
    if (!record(diagnostic)) fail('invalid-recognition-diagnostic');
    id(diagnostic.code);
    if (!['info', 'warning', 'error'].includes(String(diagnostic.severity)) ||
        (diagnostic.blockId !== undefined && (typeof diagnostic.blockId !== 'string' || !ids.has(diagnostic.blockId)))) fail('invalid-recognition-diagnostic');
  }
  const page = value as RecognitionPage;
  const structures = page.blocks.filter(block => block.structure !== undefined).map(block => block.structure!);
  if (structures.length) {
    validateStructuredContent({ schema: 1, materialId: page.materialId, blocks: structures });
    const identities = new Set(page.blocks.map(block => block.id));
    function nested(block: StructuredBlock, root: boolean) {
      if (!root) {
        if (identities.has(block.id)) fail('duplicate-recognition-structure-id');
        identities.add(block.id);
      }
      if (block.provenance !== 'recognition' || block.review !== 'unreviewed') fail('invalid-recognition-structure-provenance');
      if (block.sources.some(source => !locationBelongsToPage(source, page))) fail('recognition-structure-source-mismatch');
      if (block.kind === 'table') for (const cell of block.cells) {
        if (identities.has(cell.id)) fail('duplicate-recognition-structure-id');
        identities.add(cell.id); cell.blocks.forEach(child => nested(child, false));
      }
    }
    for (const block of page.blocks) if (block.structure) {
      const structure = block.structure;
      if (structure.id !== block.id || (block.kind === 'text' ? !['paragraph', 'heading', 'list-item'].includes(structure.kind) : structure.kind !== block.kind)) fail('recognition-structure-kind-mismatch');
      if (structure.sources.length !== 1 || !samePolygon(structure.sources[0].polygon, block.location.polygon)) fail('recognition-structure-location-mismatch');
      if ((structure.kind === 'paragraph' || structure.kind === 'heading' || structure.kind === 'list-item') && structure.text !== recognitionText(page, block)) fail('recognition-structure-text-mismatch');
      nested(structure, true);
    }
  }
}

export function validateStructuredContent(value: unknown): asserts value is StructuredContent {
  if (!record(value) || value.schema !== 1) fail('invalid-structured-content');
  id(value.materialId);
  const ids = new Set<string>();
  let count = 0;
  let characters = 0;
  function blocks(list: unknown, depth: number) {
    if (!Array.isArray(list) || depth > 8) fail('invalid-structured-blocks');
    for (const block of list) {
      if (!record(block) || ++count > MAX_BLOCKS) fail('invalid-structured-block');
      id(block.id);
      if (ids.has(block.id)) fail('duplicate-structured-block');
      ids.add(block.id);
      if (!['recognition', 'manual', 'ai'].includes(String(block.provenance)) || !['unreviewed', 'reviewed', 'needs-review'].includes(String(block.review)) ||
          !Array.isArray(block.sources) || block.sources.length > 32 || (block.provenance === 'recognition' && block.sources.length === 0)) fail('invalid-block-provenance');
      block.sources.forEach(validateSourceLocation);
      if (['paragraph', 'heading', 'list-item'].includes(String(block.kind))) {
        text(block.text); characters += block.text.length;
        if (block.kind === 'heading') integer(block.level, 1, 6);
        if (block.kind === 'list-item') { integer(block.depth, 0, 20); if (typeof block.ordered !== 'boolean') fail('invalid-list-item'); }
      } else if (block.kind === 'formula') {
        text(block.latex); characters += block.latex.length;
        if (typeof block.display !== 'boolean') fail('invalid-formula');
      } else if (block.kind === 'image') {
        id(block.resourceId); text(block.caption); characters += block.caption.length;
      } else if (block.kind === 'table') {
        integer(block.rows, 1, 500); integer(block.columns, 1, 100);
        if (!Array.isArray(block.cells) || block.cells.length > MAX_BLOCKS) fail('invalid-table-cells');
        const occupied = new Uint8Array(block.rows * block.columns);
        for (const cell of block.cells) {
          if (!record(cell) || ++count > MAX_BLOCKS) fail('invalid-table-cell');
          id(cell.id);
          if (ids.has(cell.id)) fail('duplicate-structured-block');
          ids.add(cell.id);
          integer(cell.row, 0, block.rows - 1); integer(cell.column, 0, block.columns - 1);
          integer(cell.rowSpan, 1, block.rows - cell.row); integer(cell.columnSpan, 1, block.columns - cell.column);
          for (let row = cell.row; row < cell.row + cell.rowSpan; row++) {
            for (let column: number = cell.column; column < cell.column + cell.columnSpan; column++) {
              const index = row * block.columns + column;
              if (occupied[index]) fail('overlapping-table-cells');
              occupied[index] = 1;
            }
          }
          blocks(cell.blocks, depth + 1);
        }
        if (occupied.includes(0)) fail('missing-table-cells');
      } else fail('unsupported-structured-block');
      if (characters > MAX_TEXT) fail('structured-content-too-large');
    }
  }
  blocks(value.blocks, 0);
}

// Text-only results keep their existing paragraph conversion. A layout adapter
// can supply validated editable objects; labels alone never flatten to text.
export function draftFromRecognition(pages: RecognitionPage[], options: { requiredStructures?: readonly ('table' | 'formula')[] } = {}): StructuredContent {
  if (!pages.length) fail('missing-recognition-pages');
  const required = options.requiredStructures ?? [];
  if (!Array.isArray(required) || required.length > 2 || required.some(kind => !['table', 'formula'].includes(kind)) || new Set(required).size !== required.length) fail('invalid-required-recognition-structure');
  pages.forEach(validateRecognitionPage);
  const first = pages[0];
  const seenPages = new Set<number>();
  const content: StructuredContent = { schema: 1, materialId: first.materialId, blocks: [] };
  for (const page of [...pages].sort((a, b) => a.pageIndex - b.pageIndex)) {
    if (page.materialId !== first.materialId || page.source.sourceId !== first.source.sourceId || page.source.byteVersion !== first.source.byteVersion || page.source.byteLength !== first.source.byteLength) fail('mixed-recognition-sources');
    if (seenPages.has(page.pageIndex)) fail('duplicate-recognition-page');
    seenPages.add(page.pageIndex);
    if (page.state === 'failed' || page.state === 'unprocessed') fail('incomplete-recognition-selection');
    if (page.blocks.some(block => block.kind !== 'text' && !block.structure)) fail('structure-adapter-required');
    const ranges = page.blocks.flatMap(block => block.range ? [block.range] : []).sort((a, b) => a.start - b.start);
    let end = 0;
    for (const range of ranges) {
      if (range.start < end) fail('overlapping-recognition-text');
      if (page.rawText.slice(end, range.start).trim()) fail('unmapped-recognition-text');
      end = range.start + range.length;
    }
    if (page.rawText.slice(end).trim()) fail('unmapped-recognition-text');
    for (const block of page.blocks) {
      if (block.structure) {
        const structure = structuredClone(block.structure);
        function namespace(value: StructuredBlock) {
          value.id = `${page.id}/${value.id}`;
          if (value.kind === 'table') for (const cell of value.cells) {
            cell.id = `${page.id}/${cell.id}`; cell.blocks.forEach(namespace);
          }
        }
        namespace(structure); content.blocks.push(structure);
      } else content.blocks.push({ id: `${page.id}/${block.id}`, kind: 'paragraph', text: recognitionText(page, block)!,
        provenance: 'recognition', sources: [structuredClone(block.location)], review: 'unreviewed' });
    }
  }
  validateStructuredContent(content);
  const present = new Set<string>();
  function collect(block: StructuredBlock) {
    present.add(block.kind);
    if (block.kind === 'table') block.cells.forEach(cell => cell.blocks.forEach(collect));
  }
  content.blocks.forEach(collect);
  if (required.some(kind => !present.has(kind))) fail('required-recognition-structure-missing');
  return content;
}

export function sourceRegionInViewport(location: SourceLocation, scale: number, extraRotation: 0 | 90 | 180 | 270 = 0) {
  validateSourceLocation(location); finite(scale, Number.MIN_VALUE, 100);
  if (![0, 90, 180, 270].includes(extraRotation)) fail('invalid-viewport-rotation');
  const { width, height, origin } = location.geometry;
  const rotation = (location.geometry.rotation + extraRotation) % 360;
  const points = location.polygon ?? [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
  const polygon = points.map(point => {
    const x = point.x; const y = origin === 'bottom-left' ? height - point.y : point.y;
    const rotated = rotation === 90 ? { x: height - y, y: x } : rotation === 180 ? { x: width - x, y: height - y } : rotation === 270 ? { x: y, y: width - x } : { x, y };
    return { x: rotated.x * scale, y: rotated.y * scale };
  });
  return { polygon, width: (rotation % 180 ? height : width) * scale, height: (rotation % 180 ? width : height) * scale,
    precision: location.polygon ? 'region' as const : 'page' as const };
}
