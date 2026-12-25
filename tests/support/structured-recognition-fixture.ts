import type { RecognitionPage, StructuredBlock } from '../../lib/document-intelligence';
import { structuredSample } from './structured-draft-fixture';

// Contract oracle, never an actual layout-model quality result. The shared
// storage fixture includes a merged table with an editable formula in a cell.
export function structuredRecognition(byteVersion: string, byteLength: number, pageIndex = 0): RecognitionPage {
  const snapshot = structuredSample(byteVersion, byteLength);
  const structures = snapshot.content.blocks;
  const parts = ['讲义 Lecture 😀', '纵向合并 横向合并 人工校订前 \\frac{a}{b}+x^2', '原图关联保留'];
  function updatePage(block: StructuredBlock) {
    block.sources.forEach(source => { source.pageIndex = pageIndex; });
    if (block.kind === 'table') block.cells.forEach(cell => cell.blocks.forEach(updatePage));
  }
  structures.forEach(updatePage);
  let offset = 0;
  const blocks = structures.map((structure, index) => {
    const start = offset; offset += parts[index].length + 1;
    return { id: structure.id, kind: structure.kind === 'heading' ? 'text' as const : structure.kind as 'table' | 'image',
      location: structuredClone(structure.sources[0]), confidence: null,
      range: { start, length: parts[index].length, unit: 'utf16' as const }, structure };
  });
  const location = structures[0].sources[0];
  return { schema: 1, id: 'structured-result-' + pageIndex, materialId: snapshot.content.materialId,
    source: { sourceId: location.sourceId, byteVersion, byteLength }, pageIndex, geometry: location.geometry,
    engine: { id: 'hand-authored-contract-fixture', version: '1', modelVersion: '1' },
    optionsVersion: 'structured-contract-v1', method: 'ocr', state: 'complete',
    rawText: parts.join('\n'), blocks, diagnostics: [] };
}
