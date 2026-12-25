import {
  validateRecognitionPage, draftFromRecognition,
  type RecognitionPage, type SourceVersion, type PageGeometry,
} from './document-intelligence';

// Narrow data-only adapter. Importing it does not load Tesseract, start a worker,
// fetch a model, or change the existing Markdown/TXT library.
export type TesseractTextResult = {
  text: string;
  version: string;
  rotateRadians?: number;
  blocks: null | { paragraphs: { lines: {
    text: string;
    bbox: { x0: number; y0: number; x1: number; y1: number };
    confidence: number;
  }[] }[] }[];
};
export function adaptTesseractPage(
  result: TesseractTextResult,
  context: { id: string; materialId: string; source: SourceVersion; pageIndex: number;
    geometry: PageGeometry; adapterVersion: string; modelVersion: string; optionsVersion: string;
    raster?: { width: number; height: number; imageToSource: [number, number, number, number, number, number] } },
): RecognitionPage {
  // Auto-rotated/preprocessed frames need a verified transform back to the
  // original. Reject them here rather than attach plausible but wrong boxes.
  if ((result.rotateRadians !== undefined && result.rotateRadians !== 0) || (!context.raster &&
      (context.geometry.unit !== 'image-px' || context.geometry.origin !== 'top-left' || context.geometry.rotation !== 0))) throw new Error('tesseract-source-transform-required');
  const raster = context.raster ?? { width: context.geometry.width, height: context.geometry.height,
    imageToSource: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number] };
  const [a, b, c, d, e, f] = raster.imageToSource;
  if (!Number.isFinite(raster.width) || !Number.isFinite(raster.height) || raster.width <= 0 || raster.height <= 0 ||
      raster.imageToSource.length !== 6 || !raster.imageToSource.every(Number.isFinite) || Math.abs(a * d - b * c) < Number.EPSILON) throw new Error('invalid-tesseract-transform');
  function sourcePoint(x: number, y: number) {
    const point = { x: a * x + c * y + e, y: b * x + d * y + f };
    // Viewport inversion may introduce tiny floating-point errors at page edges.
    const tolerance = 1e-7;
    if (point.x < -tolerance || point.y < -tolerance || point.x > context.geometry.width + tolerance || point.y > context.geometry.height + tolerance) throw new Error('tesseract-region-outside-source');
    return { x: Math.max(0, Math.min(context.geometry.width, point.x)), y: Math.max(0, Math.min(context.geometry.height, point.y)) };
  }
  const page: RecognitionPage = {
    schema: 1, id: context.id, materialId: context.materialId, source: context.source,
    pageIndex: context.pageIndex, geometry: context.geometry,
    engine: { id: 'tesseract-wasm', version: `${context.adapterVersion}/${result.version}`, modelVersion: context.modelVersion },
    optionsVersion: context.optionsVersion, method: 'ocr', state: result.text.trim() ? 'complete' : 'blank',
    rawText: result.text.trim() ? result.text : '', blocks: [], diagnostics: [],
  };
  let cursor = 0;
  for (const block of result.blocks ?? []) for (const paragraph of block.paragraphs) for (const line of paragraph.lines) {
    const start = result.text.indexOf(line.text, cursor);
    if (!line.text || start < 0) throw new Error('tesseract-line-unmapped');
    const { x0, y0, x1, y1 } = line.bbox;
    if (![x0, y0, x1, y1].every(Number.isFinite) || x0 < 0 || y0 < 0 || x1 > raster.width || y1 > raster.height ||
        x1 <= x0 || y1 <= y0 || !Number.isFinite(line.confidence) || line.confidence < 0 || line.confidence > 100) throw new Error('invalid-tesseract-line');
    page.blocks.push({
      id: `line-${page.blocks.length + 1}`, kind: 'text',
      range: { start, length: line.text.length, unit: 'utf16' },
      confidence: line.confidence / 100,
      location: { ...context.source, pageIndex: context.pageIndex, geometry: context.geometry,
        polygon: [sourcePoint(x0, y0), sourcePoint(x1, y0), sourcePoint(x1, y1), sourcePoint(x0, y1)] },
    });
    cursor = start + line.text.length;
  }
  validateRecognitionPage(page);
  // Detect missing/overlapping text now, before any draft can be persisted.
  draftFromRecognition([page]);
  return page;
}
