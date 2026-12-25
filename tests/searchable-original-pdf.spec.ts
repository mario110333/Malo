import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { searchablePdfFixture } from './support/searchable-pdf-fixture.mjs';
import type { OriginalSource } from '../lib/original-source';
import type { RecognitionPage } from '../lib/document-intelligence';
import type { SearchableOriginalPdfManifest, SearchablePdfRun } from '../lib/searchable-original-pdf';

const output = path.resolve('output/2026-11-13-searchable-pdf/engine');
const moduleUrl = (relative: string) => '/@fs/' + path.resolve(relative).replace(/\\/g, '/');
type TestState = {
  module: typeof import('pdfjs-dist'); workerUrl: string;
  images: Blob[]; results: RecognitionPage[]; plans: SearchablePdfRun[][]; html: string;
};
declare global { interface Window { searchablePdfTest: TestState; } }

test('two real original pages become a searchable PDF with unchanged displayed geometry and aligned appearance', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin && !['data:', 'blob:'].includes(url.protocol)) return route.abort();
    if (url.pathname.endsWith('/main.tsx')) return route.fulfill({ contentType: 'text/javascript', body: '' });
    return route.continue();
  });
  const fixture = searchablePdfFixture();
  await mkdir(output, { recursive: true }); await writeFile(path.join(output, 'original-two-pages.pdf'), fixture.bytes);
  await page.goto('/');
  const prepared = await page.evaluate(async ({ bytes, modules }) => {
    const { openOriginalSource } = await import(/* @vite-ignore */ modules.original) as typeof import('../lib/original-source');
    const { prepareSearchableOriginalPdf, planSearchablePdfPage } = await import(/* @vite-ignore */ modules.exporter) as typeof import('../lib/searchable-original-pdf');
    const pdf = await import(/* @vite-ignore */ modules.pdf) as typeof import('pdfjs-dist');
    const worker = await import(/* @vite-ignore */ modules.worker) as { default: string };
    const blob = new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' });
    const opened: OriginalSource = await openOriginalSource(blob, { sourceId: 'searchable-two-page-original', name: 'original-two-pages.pdf' });
    const source = { ...opened.source }, results: RecognitionPage[] = [];
    try {
      for (let index = 0; index < opened.pageCount; index++) {
        const result = await opened.extractTextPage(index, { materialId: 'searchable-fixture', resultId: 'fixed-page-' + index, optionsVersion: 'fixed-source-digital' });
        if (!result) throw new Error('fixture-digital-text-unavailable');
        results.push(result);
      }
    } finally { await opened.dispose(); }
    const images: Blob[] = [];
    const result = await prepareSearchableOriginalPdf({ name: 'source-two-pages', materialId: 'searchable-fixture', source, pageCount: 2, original: blob, results }, { onResource: async (_id, image) => { images.push(image); } });
    const plans = results.map(result => planSearchablePdfPage({ materialId: result.materialId, source, pageIndex: result.pageIndex, geometry: result.geometry, result }).runs);
    window.searchablePdfTest = { module: pdf, workerUrl: worker.default, images, results, plans, html: result.html };
    return { html: result.html, manifest: result.manifest };
  }, { bytes: Array.from(fixture.bytes), modules: { original: moduleUrl('lib/original-source.ts'), exporter: moduleUrl('lib/searchable-original-pdf.ts'), pdf: moduleUrl('node_modules/pdfjs-dist/build/pdf.mjs'), worker: moduleUrl('node_modules/pdfjs-dist/build/pdf.worker.min.mjs') + '?url' } });
  await writeFile(path.join(output, 'prepared.html'), prepared.html);
  const renderPage = await context.newPage();
  const pdfs: { cssPageSize: boolean; bytes: Buffer }[] = [];
  try {
    await renderPage.setContent(prepared.html);
    await renderPage.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images, image => image.decode())); });
    for (const cssPageSize of [false, true]) {
      const bytes = await renderPage.pdf({ path: path.join(output, cssPageSize ? 'css-page-size.pdf' : 'global-a4-paper.pdf'), format: 'A4', margin: { top: 0, right: 0, bottom: 0, left: 0 }, preferCSSPageSize: cssPageSize, printBackground: true });
      pdfs.push({ cssPageSize, bytes });
    }
  } finally { await renderPage.close(); }
  const reports = [];
  for (const candidate of pdfs) {
    const report = await page.evaluate(async ({ bytes, comparePixels }) => {
      const h = window.searchablePdfTest, pdf = h.module; pdf.GlobalWorkerOptions.workerSrc = h.workerUrl;
      const loading = pdf.getDocument({ data: Uint8Array.from(bytes), enableXfa: false,
        cMapUrl: new URL('/document-engines/pdfjs/cmaps/', location.href).href, cMapPacked: true,
        standardFontDataUrl: new URL('/document-engines/pdfjs/standard_fonts/', location.href).href });
      const documentPdf = await loading.promise;
      const pages = [];
      try {
        for (let index = 0; index < documentPdf.numPages; index++) {
          const pdfPage = await documentPdf.getPage(index + 1), viewport = pdfPage.getViewport({ scale: 2 });
          const text = await pdfPage.getTextContent();
          const items = text.items.filter((item): item is import('pdfjs-dist/types/src/display/api').TextItem => 'str' in item);
          let pixels: { maxDifference: number; changedChannels: number; channels: number } | undefined;
          if (comparePixels) {
            const canvas = document.createElement('canvas'); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
            const context = canvas.getContext('2d')!; await pdfPage.render({ canvas, viewport }).promise;
            const actual = context.getImageData(0, 0, canvas.width, canvas.height).data;
            const image = await createImageBitmap(h.images[index]);
            if (image.width !== canvas.width || image.height !== canvas.height) throw new Error('generated-pdf-raster-size-mismatch');
            context.clearRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0); image.close();
            const expected = context.getImageData(0, 0, canvas.width, canvas.height).data;
            let maxDifference = 0, changedChannels = 0;
            for (let at = 0; at < actual.length; at++) { const difference = Math.abs(actual[at] - expected[at]); maxDifference = Math.max(maxDifference, difference); if (difference) changedChannels++; }
            pixels = { maxDifference, changedChannels, channels: actual.length };
            canvas.width = 0; canvas.height = 0;
          }
          const displayed = pdfPage.getViewport({ scale: 1 });
          const positions = items.filter(item => item.str.trim()).map(item => {
            const transform = pdf.Util.transform(displayed.transform, item.transform), style = text.styles[item.fontName];
            if (!style || !Number.isFinite(style.ascent) || !Number.isFinite(style.descent)) throw new Error('fixture-font-metrics-unavailable');
            const size = Math.hypot(transform[2], transform[3]), advance = Math.hypot(transform[0], transform[1]);
            const across = [transform[0] / advance, transform[1] / advance], up = [transform[2] / size, transform[3] / size];
            const corners = [style.ascent, style.descent].flatMap(factor => [0, item.width].map(distance => [transform[4] + across[0] * distance + up[0] * size * factor, transform[5] + across[1] * distance + up[1] * size * factor]));
            return { text: item.str, width: item.width, transform, corners };
          });
          pages.push({ view: pdfPage.view, rotate: pdfPage.rotate, text: items.map(item => item.str).join(''), positions, expectedRuns: h.plans[index], pixels });
          pdfPage.cleanup();
        }
      } finally { await loading.destroy(); }
      return { pageCount: pages.length, pages };
    }, { bytes: Array.from(candidate.bytes), comparePixels: candidate.cssPageSize });
    reports.push({ cssPageSize: candidate.cssPageSize, sha256: createHash('sha256').update(candidate.bytes).digest('hex'), ...report });
  }
  const css = reports.find(report => report.cssPageSize)!;
  await writeFile(path.join(output, 'validation.json'), JSON.stringify({ manifest: prepared.manifest as SearchableOriginalPdfManifest, originalSha256: createHash('sha256').update(fixture.bytes).digest('hex'), reports }, null, 2) + '\n');
  expect(css.pageCount).toBe(2);
  for (const [index, result] of css.pages.entries()) {
    expect(result.text.replace(/\s/g, '')).toBe(fixture.expectedText[index].replace(/\s/g, ''));
    expect(result.view[2] - result.view[0]).toBeCloseTo(fixture.displayedSizesPt[index][0], 0);
    expect(result.view[3] - result.view[1]).toBeCloseTo(fixture.displayedSizesPt[index][1], 0);
    expect(result.pixels!.maxDifference).toBeLessThanOrEqual(2);
    expect(result.expectedRuns).toHaveLength(1);
    const run = result.expectedRuns[0], [a, b, c, d, e, f] = run.matrix;
    const positions = result.positions.flatMap(item => item.corners).map(([x, y]) => ({ x: (x - e) * a + (y - f) * b, y: (x - e) * c + (y - f) * d }));
    expect(Math.min(...positions.map(point => point.x))).toBeCloseTo(0, 0);
    expect(Math.max(...positions.map(point => point.x))).toBeCloseTo(run.width, 0);
    expect(Math.min(...positions.map(point => point.y))).toBeGreaterThanOrEqual(-run.height * .25);
    expect(Math.max(...positions.map(point => point.y))).toBeLessThanOrEqual(run.height * 1.25);
  }
  expect(prepared.manifest.pages.map(item => item.coverage)).toEqual(['complete', 'complete']);
  await expect.poll(() => page.workers().length).toBe(0);
});
