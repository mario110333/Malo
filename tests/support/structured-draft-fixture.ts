import type { SourceLocation, StructuredBlock, StructuredContent } from '../../lib/document-intelligence';
import type { DraftSnapshot } from '../../lib/structured-draft-store';

// Hand-authored structure oracle. This is not an OCR table/formula quality claim.
export function structuredSample(byteVersion: string, byteLength: number): DraftSnapshot {
  const source: SourceLocation = { sourceId: 'source-1', byteVersion, byteLength, pageIndex: 0,
    geometry: { width: 800, height: 1000, unit: 'image-px', origin: 'top-left', rotation: 0 },
    polygon: [{ x: 10, y: 10 }, { x: 300, y: 10 }, { x: 300, y: 100 }, { x: 10, y: 100 }] };
  const base = (id: string) => ({ id, provenance: 'recognition' as const, sources: [structuredClone(source)], review: 'unreviewed' as const });
  const paragraph = (id: string, text: string): StructuredBlock => ({ ...base(id), kind: 'paragraph', text });
  const content: StructuredContent = { schema: 1, materialId: 'material-1', blocks: [
    { ...base('title'), kind: 'heading', level: 1, text: '讲义 Lecture 😀' },
    { ...base('table'), kind: 'table', rows: 2, columns: 3, cells: [
      { id: 'cell-a', row: 0, column: 0, rowSpan: 2, columnSpan: 1, blocks: [paragraph('cell-a-text', '纵向合并')] },
      { id: 'cell-b', row: 0, column: 1, rowSpan: 1, columnSpan: 2, blocks: [paragraph('cell-b-text', '横向合并')] },
      { id: 'cell-c', row: 1, column: 1, rowSpan: 1, columnSpan: 1, blocks: [paragraph('cell-c-text', '人工校订前')] },
      { id: 'cell-d', row: 1, column: 2, rowSpan: 1, columnSpan: 1, blocks: [{ ...base('formula'), kind: 'formula', latex: '\\frac{a}{b}+x^2', display: true }] },
    ] },
    { ...base('illustration'), kind: 'image', resourceId: 'owned-image', caption: '原图关联保留' },
  ] };
  return { content, sources: [{ sourceId: source.sourceId, byteVersion, byteLength, resourceId: 'original-image' }], resourceIds: ['original-image', 'owned-image'] };
}
