import { validateSourceLocation, type SourceVersion, type SourceLocation, type StructuredBlock, type StructuredContent } from './document-intelligence';
import { originalInverse, type OriginalRasterPage, type OriginalSource } from './original-source-primitives';
import type { DraftSnapshot } from './structured-draft-store';

export function structuredBlocks(content: StructuredContent): StructuredBlock[] {
  const result: StructuredBlock[] = [];
  const visit = (blocks: StructuredBlock[]) => { for (const block of blocks) { result.push(block); if (block.kind === 'table') block.cells.forEach(cell => visit(cell.blocks)); } };
  visit(content.blocks); return result;
}
export function structuredBlockSources(content: StructuredContent, blockId: string): SourceLocation[] {
  // An empty cell/handwritten block is not assigned its parent's exact polygon.
  return structuredClone(structuredBlocks(content).find(block => block.id === blockId)?.sources ?? []);
}
export function sameOriginalVersion(location: SourceVersion, source: OriginalSource['source']) {
  return location.sourceId === source.sourceId && location.byteVersion === source.byteVersion && location.byteLength === source.byteLength;
}
export function sameGeometry(a: SourceLocation['geometry'], b: SourceLocation['geometry']) {
  return (['width', 'height', 'unit', 'origin', 'rotation'] as const).every(key => a[key] === b[key]);
}
export async function checkProofreadingLocation(source: OriginalSource, location: SourceLocation) {
  validateSourceLocation(location);
  if (!sameOriginalVersion(location, source.source)) throw new Error('proofreading-source-version-mismatch');
  if (location.pageIndex >= source.pageCount) throw new Error('proofreading-page-out-of-range');
  if (!sameGeometry(location.geometry, await source.geometry(location.pageIndex))) throw new Error('proofreading-page-geometry-mismatch');
}
/** Use the actual viewport inverse; PDF crop, userUnit and rotation are included. */
export function proofreadingPolygon(source: OriginalSource['source'], raster: OriginalRasterPage, location: SourceLocation): { x: number; y: number }[] | null {
  validateSourceLocation(location);
  if (!sameOriginalVersion(location, source) || raster.pageIndex !== location.pageIndex || !sameGeometry(raster.geometry, location.geometry)) throw new Error('proofreading-raster-mismatch');
  if (!location.polygon) return null;
  const [a, b, c, d, e, f] = originalInverse(raster.imageToSource);
  return location.polygon.map(point => {
    const x = a * point.x + c * point.y + e, y = b * point.x + d * point.y + f;
    if (x < -.05 || y < -.05 || x > raster.width + .05 || y > raster.height + .05) throw new Error('proofreading-polygon-outside-raster');
    return { x, y };
  });
}

export type StructuredProofreadingPosition = { materialId: string; sourceId: string; byteVersion: string; byteLength: number; pageIndex: number; blockId: string | null };
export function restoreProofreadingPosition(value: StructuredProofreadingPosition, content: StructuredContent, sources: OriginalSource[]): StructuredProofreadingPosition | null {
  if (value.materialId !== content.materialId || !Number.isSafeInteger(value.pageIndex) || value.pageIndex < 0) return null;
  const source = sources.find(item => sameOriginalVersion(value, item.source));
  if (!source || value.pageIndex >= source.pageCount) return null;
  const blockId = value.blockId && structuredBlocks(content).some(block => block.id === value.blockId) ? value.blockId : null;
  return { ...value, blockId };
}

/** Section delivery remains structured, including nested objects and their bytes. */
export function structuredChapterSnapshot(snapshot: DraftSnapshot, headingId: string): DraftSnapshot | null {
  const start = snapshot.content.blocks.findIndex(block => block.kind === 'heading' && block.id === headingId);
  if (start < 0) return null;
  const heading = snapshot.content.blocks[start];
  if (heading.kind !== 'heading') return null;
  let end = start + 1;
  while (end < snapshot.content.blocks.length) {
    const block = snapshot.content.blocks[end];
    if (block.kind === 'heading' && block.level <= heading.level) break;
    end++;
  }
  const content = { ...snapshot.content, blocks: snapshot.content.blocks.slice(start, end) };
  const blocks = structuredBlocks(content);
  const sources = snapshot.sources.filter(source => blocks.some(block => block.sources.some(location =>
    location.sourceId === source.sourceId && location.byteVersion === source.byteVersion && location.byteLength === source.byteLength)));
  const resources = new Set(sources.map(source => source.resourceId));
  for (const block of blocks) if (block.kind === 'image') resources.add(block.resourceId);
  return structuredClone({ content, sources, resourceIds: [...resources] });
}
