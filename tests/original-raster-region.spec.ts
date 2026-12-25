import path from 'node:path';
import { test, expect } from '@playwright/test';

const files = ['lib/original-raster-region.ts', 'lib/original-recognition-backend.ts', 'lib/document-intelligence.ts']
  .map(file => '/@fs/' + path.resolve(file).replace(/\\/g, '/'));

test('region pixels and inverse coordinates survive quarter-turns; cancelled/outside requests stop before OCR and whole-page cache keys stay stable', async ({ page }) => {
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  const result = await page.evaluate(async files => {
    const crops = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/original-raster-region');
    const backendModule = await import(/* @vite-ignore */ files[1]) as typeof import('../lib/original-recognition-backend');
    const intelligence: typeof import('../lib/document-intelligence') = await import(/* @vite-ignore */ files[2]);
    const canvas = document.createElement('canvas'); canvas.width = 4; canvas.height = 3;
    const context = canvas.getContext('2d')!;
    for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) { context.fillStyle = `rgb(${x * 50},${y * 60},20)`; context.fillRect(x, y, 1, 1); }
    const blobOf = (input: HTMLCanvasElement) => new Promise<Blob>(resolve => input.toBlob(blob => resolve(blob!), 'image/png'));
    const blob = await blobOf(canvas);
    const geometry = { width: 4, height: 3, unit: 'image-px' as const, origin: 'top-left' as const, rotation: 0 as const };
    const whole: import('../lib/original-source').OriginalRasterPage = { blob, geometry, pageIndex: 0, width: 4, height: 3, imageToSource: [1, 0, 0, 1, 0, 0] };
    const region = { x: 1, y: 1, width: 2, height: 1 };
    async function pixels(raster: import('../lib/original-source').OriginalRasterPage) {
      const bitmap = await createImageBitmap(raster.blob); const target = document.createElement('canvas');
      try { target.width = raster.width; target.height = raster.height; const ctx = target.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0); return [...ctx.getImageData(0, 0, target.width, target.height).data];
      } finally { bitmap.close(); target.width = target.height = 0; }
    }
    const straight = await crops.cropOriginalRaster(whole, region, new AbortController().signal);
    const rotated = document.createElement('canvas'); rotated.width = 3; rotated.height = 4;
    const ctx = rotated.getContext('2d')!; ctx.translate(3, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(canvas, 0, 0);
    const quarter = await crops.cropOriginalRaster({ ...whole, blob: await blobOf(rotated), width: 3, height: 4, imageToSource: [0, -1, 1, 0, 0, 3] }, region, new AbortController().signal);
    async function errorOf(work: Promise<unknown>) { try { await work; return 'unexpected-success'; } catch (error) { return (error as Error).name + ':' + (error as Error).message; } }
    const cancelled = new AbortController(); cancelled.abort();
    const aborted = await errorOf(crops.cropOriginalRaster(whole, region, cancelled.signal));
    const wholeKey = await backendModule.originalRecognitionOptionsVersion();
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([1, true, 2, 0, 16_000_000])));
    const legacy = 'original-v1-' + [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const requestedRegion = { ...region }; const settings = { region: requestedRegion, scale: 1 };
    const regionKey = await backendModule.originalRecognitionOptionsVersion(settings);
    const changedKey = await backendModule.originalRecognitionOptionsVersion({ ...settings, region: { ...region, x: 0 } });
    const effectiveKey = await backendModule.originalRecognitionOptionsVersion({ ...settings, preferDigitalText: false });
    const source = { sourceId: 'pixel-source', byteVersion: 'a'.repeat(64), byteLength: blob.size };
    let digital = 0, renders = 0, recognitions = 0, closes = 0;
    const original: import('../lib/original-source').OriginalSource = { source, kind: 'image', name: 'pixels.png', pageCount: 1,
      async geometry() { return geometry; }, async renderPage() { renders++; return whole; },
      async extractTextPage() { digital++; throw new Error('region-must-not-use-whole-digital-layer'); },
      diagnostics() { return []; }, async dispose() { closes++; } };
    const client: import('../lib/original-recognition-backend').LocalOcrClient = { adapterVersion: 'fixture', modelVersion: 'fixture',
      async recognize(input) { recognitions++; const bitmap = await createImageBitmap(input); const width = bitmap.width, height = bitmap.height; bitmap.close();
        return { text: 'x\n', version: 'fixture', blocks: [{ paragraphs: [{ lines: [{ text: 'x\n', confidence: 100, bbox: { x0: 0, y0: 0, x1: width, y1: height } }] }] }] }; }, async close() {} };
    const backend = backendModule.createOriginalRecognitionBackend(original, client, settings);
    requestedRegion.x = 999; // Capturing options protects the running request.
    const spec: import('../lib/recognition-task-store').RecognitionTaskSpec = { source, materialId: 'pixels', pageCount: 1, selectedPages: [0],
      optionsVersion: regionKey, engines: { ocr: { id: 'tesseract-wasm', version: 'fixture/fixture', modelVersion: 'fixture' },
        digitalText: { id: 'fixture', version: 'fixture', modelVersion: 'fixture' } } };
    const output = await backend.processPage({ taskId: 'region', resultId: 'result', pageIndex: 0, spec }, new AbortController().signal);
    await backend.close();
    const invalid = { region: { ...region, x: 4 }, scale: 1 };
    const bad = backendModule.createOriginalRecognitionBackend(original, client, invalid);
    const rejected = await errorOf(bad.processPage({ taskId: 'bad', resultId: 'bad-result', pageIndex: 0,
      spec: { ...spec, optionsVersion: await backendModule.originalRecognitionOptionsVersion(invalid) } }, new AbortController().signal));
    await bad.close();
    const invalidPage = structuredClone(output); invalidPage.region!.x = 4;
    let invalidMetadata = ''; try { intelligence.validateRecognitionPage(invalidPage); } catch (error) { invalidMetadata = (error as Error).message; }
    const straightPixels = await pixels(straight), rotatedPixels = await pixels(quarter);
    canvas.width = canvas.height = rotated.width = rotated.height = 0;
    return { straight: { width: straight.width, height: straight.height, matrix: straight.imageToSource, pixels: straightPixels },
      quarter: { width: quarter.width, height: quarter.height, matrix: quarter.imageToSource, pixels: rotatedPixels },
      aborted, wholeKey, legacy, regionKey, changedKey, effectiveKey, output, rejected, invalidMetadata, digital, renders, recognitions, closes };
  }, files);
  expect(result.straight).toEqual({ width: 2, height: 1, matrix: [1, 0, 0, 1, 1, 1], pixels: [50, 60, 20, 255, 100, 60, 20, 255] });
  expect(result.quarter).toEqual({ width: 1, height: 2, matrix: [0, -1, 1, 0, 1, 2], pixels: [50, 60, 20, 255, 100, 60, 20, 255] });
  expect(result.aborted).toMatch(/^AbortError:/); expect(result.wholeKey).toBe(result.legacy);
  expect(result.regionKey).not.toBe(result.changedKey); expect(result.regionKey).not.toBe(result.wholeKey); expect(result.regionKey).toBe(result.effectiveKey);
  expect(result.output.region).toEqual({ x: 1, y: 1, width: 2, height: 1 });
  expect(result.output.blocks[0].location.polygon).toEqual([{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 2 }, { x: 1, y: 2 }]);
  expect(result.output.diagnostics).toContainEqual({ code: 'recognition-partial-page-region', severity: 'info' });
  expect(result.digital).toBe(0); expect(result.renders).toBe(1); expect(result.recognitions).toBe(1); expect(result.closes).toBe(2);
  expect(result.rejected).toBe('Error:source-region-outside-page'); expect(result.invalidMetadata).toBe('source-region-outside-page');
});
