import {
  recognitionText, sourceRegionInViewport, validateRecognitionPage, validateSourceVersion,
  type PageGeometry, type RecognitionPage, type SourceVersion, type SourceRegion,
} from './document-intelligence';
import { openOriginalSource, type OriginalSource } from './original-source';

export type SearchablePdfRun = {
  blockId: string; text: string; width: number; height: number;
  // Local top-left text coordinates -> displayed page points. Handles the
  // original PDF's rotation and the basic OCR adapter's preprocessing rotation.
  matrix: [number, number, number, number, number, number];
};
export type SearchablePdfPageSummary = {
  pageIndex: number; widthPt: number; heightPt: number; resultId: string | null;
  coverage: 'complete' | 'partial' | 'missing';
  recognitionState: RecognitionPage['state'] | 'missing'; region?: SourceRegion;
  engine?: RecognitionPage['engine']; optionsVersion?: string; imageResource?: string;
  emittedRuns: number; emittedUtf16: number;
  omissions: { code: string; blockId?: string; utf16?: number }[];
};
export type SearchableOriginalPdfInput = {
  name: string; materialId: string; source: SourceVersion; pageCount: number;
  original: Blob; results: readonly RecognitionPage[];
};
export type SearchableOriginalPdfManifest = {
  schema: 1; materialId: string; source: SourceVersion; pageCount: number;
  appearance: 'original-page-raster-144dpi'; text: 'recognized-text-only';
  pages: SearchablePdfPageSummary[];
};
const MAX_PAGES = 128, MAX_HTML_BYTES = 48 * 1024 * 1024;
const sameSource = (a: SourceVersion, b: SourceVersion) => a.sourceId === b.sourceId && a.byteVersion === b.byteVersion && a.byteLength === b.byteLength;
const sameGeometry = (a: PageGeometry, b: PageGeometry) => a.width === b.width && a.height === b.height && a.unit === b.unit && a.origin === b.origin && a.rotation === b.rotation;
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const number = (value: number) => Number(value.toFixed(7));

// Pure page planning is also the coordinate/coverage contract for output
// snapshots. No text is invented for a missing page, unlocated block or gap.
export function planSearchablePdfPage(input: {
  materialId: string; source: SourceVersion; pageIndex: number;
  geometry: PageGeometry; result?: RecognitionPage;
}): { summary: SearchablePdfPageSummary; runs: SearchablePdfRun[] } {
  const { source, geometry, pageIndex, materialId, result } = input;
  // PDF units stay physical points. Images have no reliable print DPI in the
  // existing source contract, so use explicit 96dpi rather than claim recovery.
  const scale = geometry.unit === 'pdf-pt' ? 1 : 72 / 96;
  const page = sourceRegionInViewport({ ...source, pageIndex, geometry }, scale);
  const summary: SearchablePdfPageSummary = { pageIndex, widthPt: page.width, heightPt: page.height,
    resultId: result?.id ?? null, coverage: 'missing', recognitionState: result?.state ?? 'missing',
    emittedRuns: 0, emittedUtf16: 0, omissions: [] };
  const runs: SearchablePdfRun[] = [];
  if (!result) { summary.omissions.push({ code: 'page-not-recognized' }); return { summary, runs }; }
  validateRecognitionPage(result);
  if (result.materialId !== materialId || !sameSource(source, result.source) || result.pageIndex !== pageIndex || !sameGeometry(geometry, result.geometry)) throw new Error('searchable-pdf-source-mismatch');
  summary.engine = { ...result.engine }; summary.optionsVersion = result.optionsVersion;
  if (result.region) { summary.region = { ...result.region }; summary.omissions.push({ code: 'partial-page-region' }); }
  if (!['complete', 'blank'].includes(result.state)) { summary.omissions.push({ code: 'page-' + result.state }); return { summary, runs }; }
  let end = 0;
  const markGap = (start: number, stop: number) => {
    const text = result.rawText.slice(start, stop);
    if (text.trim()) summary.omissions.push({ code: 'text-without-location', utf16: text.length });
  };
  for (const block of [...result.blocks].sort((a, b) => (a.range?.start ?? Infinity) - (b.range?.start ?? Infinity))) {
    const text = recognitionText(result, block);
    if (!block.range || text === undefined) { summary.omissions.push({ code: 'block-without-text', blockId: block.id }); continue; }
    if (block.range.start < end) throw new Error('searchable-pdf-overlapping-text');
    markGap(end, block.range.start); end = block.range.start + block.range.length;
    if (!text.trim()) continue;
    if (/[\r\n]/.test(text)) { summary.omissions.push({ code: 'multiline-block-without-line-boxes', blockId: block.id, utf16: text.length }); continue; }
    // SourceLocation alone does not specify text direction. Only consume the
    // vertex orders actually provided by the two current adapters; a future
    // adapter needs an explicit direction contract before being enabled here.
    const ocr = result.method === 'ocr' && result.engine.id === 'tesseract-wasm';
    const digital = result.method === 'digital-text' && result.engine.id === 'pdfjs-digital-text';
    if (!ocr && !digital) { summary.omissions.push({ code: 'text-direction-unavailable', blockId: block.id, utf16: text.length }); continue; }
    if (!block.location.polygon || block.location.polygon.length !== 4) { summary.omissions.push({ code: 'block-without-precise-box', blockId: block.id, utf16: text.length }); continue; }
    const points = sourceRegionInViewport(block.location, scale).polygon;
    const [topLeft, topRight, bottomRight, bottomLeft] = digital ? [points[3], points[2], points[1], points[0]] : points;
    const across = { x: topRight.x - topLeft.x, y: topRight.y - topLeft.y };
    const down = { x: bottomLeft.x - topLeft.x, y: bottomLeft.y - topLeft.y };
    const width = Math.hypot(across.x, across.y), height = Math.hypot(down.x, down.y);
    if (width <= 0 || height <= 0 || Math.abs(across.x * down.y - across.y * down.x) < 1e-7 ||
        Math.hypot(topLeft.x + across.x + down.x - bottomRight.x, topLeft.y + across.y + down.y - bottomRight.y) > 1e-5) {
      summary.omissions.push({ code: 'unsupported-text-polygon', blockId: block.id, utf16: text.length }); continue;
    }
    runs.push({ blockId: block.id, text, width, height,
      matrix: [across.x / width, across.y / width, down.x / height, down.y / height, topLeft.x, topLeft.y] });
    summary.emittedUtf16 += text.length;
  }
  markGap(end, result.rawText.length); summary.emittedRuns = runs.length;
  summary.coverage = result.region || summary.omissions.length ? 'partial' : 'complete';
  return { summary, runs };
}

async function base64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()); let result = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) result += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(result);
}

// Produces input to the existing native PDF/preview task, not a PDF success
// receipt. The owner must freeze the manifest alongside its export snapshot and
// validate the actual PDF's extracted text/positions and page geometry.
export async function prepareSearchableOriginalPdf(input: SearchableOriginalPdfInput, options: {
  signal?: AbortSignal;
  onResource?: (identity: string, bytes: Blob) => Promise<void>;
  // Existing exporter may supply its already-embedded, trusted font CSS and
  // license text. This does not fetch a second font set or copy its loader.
  fonts?: { css: string; notices: string };
  sourceFactory?: typeof openOriginalSource;
} = {}): Promise<{ html: string; manifest: SearchableOriginalPdfManifest }> {
  validateSourceVersion(input.source);
  if (typeof input.materialId !== 'string' || !input.materialId || input.materialId.length > 200 || typeof input.name !== 'string' || !input.name || input.name.length > 1000 ||
      !(input.original instanceof Blob) || input.original.size !== input.source.byteLength ||
      !Number.isSafeInteger(input.pageCount) || input.pageCount < 1 || input.pageCount > MAX_PAGES ||
      !Array.isArray(input.results) || input.results.length > input.pageCount) throw new Error('invalid-searchable-pdf-input');
  if (options.fonts && (/[<>]/.test(options.fonts.css) || options.fonts.css.length > 16 * 1024 * 1024)) throw new Error('invalid-searchable-pdf-fonts');
  const fixed = { ...input, source: structuredClone(input.source), results: structuredClone(input.results) };
  const results = new Map<number, RecognitionPage>();
  const ids = new Set<string>();
  for (const result of fixed.results) {
    validateRecognitionPage(result);
    if (result.materialId !== fixed.materialId || !sameSource(result.source, fixed.source) || result.pageIndex >= fixed.pageCount) throw new Error('searchable-pdf-source-mismatch');
    if (results.has(result.pageIndex) || ids.has(result.id)) throw new Error('searchable-pdf-result-ambiguous');
    results.set(result.pageIndex, result); ids.add(result.id);
  }
  options.signal?.throwIfAborted();
  const original: OriginalSource = await (options.sourceFactory ?? openOriginalSource)(fixed.original, {
    sourceId: fixed.source.sourceId, name: fixed.name, signal: options.signal, maxBytes: 32 * 1024 * 1024,
  });
  try {
    if (!sameSource(original.source, fixed.source) || original.pageCount !== fixed.pageCount) throw new Error('searchable-pdf-source-mismatch');
    const manifest: SearchableOriginalPdfManifest = { schema: 1, source: fixed.source, materialId: fixed.materialId,
      pageCount: fixed.pageCount, appearance: 'original-page-raster-144dpi', text: 'recognized-text-only', pages: [] };
    const fonts = options.fonts;
    const notices = fonts ? `<pre class="font-notices">${escape(fonts.notices)}</pre>` : '';
    const sections: string[] = [], rules: string[] = []; let byteBudget = new Blob([fonts?.css ?? '', notices]).size, totalRuns = 0;
    for (let pageIndex = 0; pageIndex < fixed.pageCount; pageIndex++) {
      options.signal?.throwIfAborted();
      const geometry = await original.geometry(pageIndex);
      const plan = planSearchablePdfPage({ materialId: fixed.materialId, source: fixed.source, pageIndex, geometry, result: results.get(pageIndex) });
      const raster = await original.renderPage(pageIndex, { scale: geometry.unit === 'pdf-pt' ? 2 : 1.5, rotation: 0, maxPixels: 16_000_000, signal: options.signal });
      options.signal?.throwIfAborted();
      if (raster.pageIndex !== pageIndex || !sameGeometry(raster.geometry, geometry) || raster.blob.type !== 'image/png') throw new Error('searchable-pdf-raster-mismatch');
      const rasterRatio = raster.width / raster.height, pageRatio = plan.summary.widthPt / plan.summary.heightPt;
      // Full-page rendering rounds each pixel extent up independently. Refuse
      // a cropped/incorrect raster; never stretch it to disguise a mismatch.
      if (Math.abs(rasterRatio - pageRatio) > 2 / Math.min(raster.width, raster.height)) throw new Error('searchable-pdf-raster-mismatch');
      if (byteBudget + Math.ceil(raster.blob.size / 3) * 4 > MAX_HTML_BYTES) throw new Error('searchable-pdf-output-budget');
      const encoded = await base64(raster.blob); options.signal?.throwIfAborted();
      plan.summary.imageResource = `original-page:${fixed.source.byteVersion}:${pageIndex}`;
      const width = number(plan.summary.widthPt), height = number(plan.summary.heightPt);
      const text = plan.runs.map(run => `<text x="0" y="${number(run.height * .8)}" font-size="${number(run.height)}" textLength="${number(run.width)}" lengthAdjust="spacingAndGlyphs" transform="matrix(${run.matrix.map(number).join(' ')})">${escape(run.text)}</text>`).join('');
      totalRuns += plan.runs.length;
      rules.push(`@page original${pageIndex}{size:${width}pt ${height}pt;margin:0}.original-page-${pageIndex}{page:original${pageIndex};width:${width}pt;height:${height}pt}`);
      const section = `<section class="original-page original-page-${pageIndex}" data-page-index="${pageIndex}"><img alt="" src="data:image/png;base64,${encoded}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" aria-hidden="true"><g fill="#000" fill-opacity="0.001" font-family="'Noto Serif Variable','Noto Serif SC Variable','Noto Serif TC Variable','Noto Serif JP Variable','Noto Serif KR Variable',Arial,sans-serif" xml:space="preserve">${text}</g></svg></section>`;
      byteBudget += new Blob([section]).size;
      if (byteBudget > MAX_HTML_BYTES) throw new Error('searchable-pdf-output-budget');
      await options.onResource?.(plan.summary.imageResource, raster.blob);
      options.signal?.throwIfAborted();
      sections.push(section);
      manifest.pages.push(plan.summary);
    }
    if (!totalRuns) throw new Error('searchable-pdf-no-positioned-text');
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;font-src data:;style-src 'unsafe-inline';base-uri 'none';form-action 'none'"><title>${escape(fixed.name)}</title><style>${fonts?.css ?? ''}html,body{margin:0;padding:0;background:white}.original-page{position:relative;overflow:hidden;break-after:page;break-inside:avoid}.original-page:last-of-type{break-after:auto}.original-page>img,.original-page>svg{position:absolute;inset:0;width:100%;height:100%;display:block}.original-page>svg{overflow:hidden}.font-notices{display:none}${rules.join('')}</style></head><body>${sections.join('')}${notices}</body></html>`;
    if (new Blob([html]).size > MAX_HTML_BYTES) throw new Error('searchable-pdf-output-budget');
    options.signal?.throwIfAborted();
    return { html, manifest };
  } finally { await original.dispose(); }
}
