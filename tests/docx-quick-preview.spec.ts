import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import type { DocxReadingHarness } from './support/docx-reading-harness';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const harnessUrl = '/@fs/' + resolve('tests/support/docx-reading-harness.tsx').replace(/\\/g, '/');
type HarnessWindow = Window & { docxQuickHarness: DocxReadingHarness };
const rel = (id: string, kind: string, target: string, external = false) => `<Relationship Id="${id}" Type="${R}/${kind}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`;
const rels = (value: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${value}</Relationships>`;
const image = (id: string) => `<w:r><w:drawing><a:blip r:embed="${id}"/></w:drawing></w:r>`;
async function fixture(options: { mainImage?: Uint8Array; headerImage?: Uint8Array; imageType?: string; body?: string; relationships?: string; parts?: Record<string, string | Uint8Array>; corruptUnused?: boolean; oversizedUnused?: boolean } = {}): Promise<Buffer> {
  const zip = new JSZip(); let mainRels = options.relationships ?? '';
  zip.file('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="${options.imageType ?? 'image/png'}"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('_rels/.rels', rels(rel('main', 'officeDocument', 'word/document.xml')));
  if (options.mainImage) { mainRels += rel('main-image', 'image', 'media/main.png'); zip.file('word/media/main.png', options.mainImage); }
  if (options.headerImage) {
    mainRels += rel('header', 'header', 'header.xml'); zip.file('word/media/header.png', options.headerImage);
    zip.file('word/header.xml', `<w:hdr xmlns:w="${W}" xmlns:r="${R}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:p>${image('header-image')}</w:p></w:hdr>`);
    zip.file('word/_rels/header.xml.rels', rels(rel('header-image', 'image', 'media/header.png')));
  }
  if (options.corruptUnused) { mainRels += rel('unused', 'image', 'media/unused.png'); zip.file('word/media/unused.png', 'CRC_UNUSED_SENTINEL'); }
  if (options.oversizedUnused) { mainRels += rel('oversized', 'image', 'media/oversized.png'); zip.file('word/media/oversized.png', new Uint8Array(21 * 1024 * 1024), { compression: 'DEFLATE' }); }
  zip.file('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body><w:p><w:r><w:t>主文仍可安全重排</w:t></w:r>${options.mainImage ? image('main-image') : ''}</w:p>${options.body ?? ''}</w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', rels(mainRels));
  for (const [name, bytes] of Object.entries(options.parts ?? {})) zip.file(name, bytes);
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  if (options.corruptUnused) bytes[bytes.indexOf('CRC_UNUSED_SENTINEL')] ^= 1;
  return bytes;
}
async function png(page: Page, width: number): Promise<Buffer> {
  return Buffer.from(await page.evaluate(width => { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = 8; return canvas.toDataURL('image/png').split(',')[1]; }, width), 'base64');
}
test.beforeEach(async ({ page }) => {
  await page.route('**/__docx-quick-guard__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><div id="root"></div>' }));
  await page.goto('/__docx-quick-guard__');
  await page.evaluate(async url => { const module = await import(/* @vite-ignore */ url) as typeof import('./support/docx-reading-harness'); (window as unknown as HarnessWindow).docxQuickHarness = module.mountDocxReadingHarness(); }, harnessUrl);
});
test.afterEach(async ({ page }) => { await page.evaluate(() => (window as unknown as HarnessWindow).docxQuickHarness?.unmount()); });

test('quick preparation reuses checked geometry, keeps exact bytes and stops additional decoding at the total resource pixel budget', async ({ page }) => {
  const bytes = await fixture({ mainImage: await png(page, 12), headerImage: await png(page, 13), relationships: rel('ordinary-link', 'hyperlink', 'https://invalid.test/link', true) });
  const value = await page.evaluate(async base64 => {
    const h = (window as unknown as HarnessWindow).docxQuickHarness;
    const original = new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]);
    const reading = await h.reading.openDocxReading(original, { sourceId: 'quick-safe' });
    // oxlint-disable-next-line typescript/unbound-method -- Native receivers are retained by Reflect.apply/call and restored below.
    const bitmap = window.createImageBitmap, url = URL.createObjectURL, close = ImageBitmap.prototype.close;
    let decodes = 0, urls = 0, closes = 0;
    window.createImageBitmap = ((...args: unknown[]) => { decodes++; return Reflect.apply(bitmap, window, args); }) as typeof createImageBitmap;
    URL.createObjectURL = value => { urls++; return url(value); };
    ImageBitmap.prototype.close = function () { closes++; close.call(this); };
    try {
      const prepared = await h.quick.prepareDocxQuickPreview(reading);
      return { available: prepared.available, reasons: prepared.reasons, sameOriginal: reading.original === original, sameArtifact: prepared.artifact?.bytes === original,
        version: prepared.artifact?.byteVersion, expected: reading.inspection.source.byteVersion, length: prepared.artifact?.byteLength,
        verified: reading.verifiedImageVersions.length, audited: reading.inspection.quickPreview?.images.length, decodes, urls, closes };
    } finally { window.createImageBitmap = bitmap; URL.createObjectURL = url; ImageBitmap.prototype.close = close; }
  }, bytes.toString('base64'));
  expect(value).toMatchObject({ available: true, reasons: [], sameOriginal: true, sameArtifact: true, verified: 1, audited: 2, decodes: 1, urls: 0, closes: 1 });
  expect(value.version).toBe(value.expected); expect(value.length).toBe(bytes.length);
  // Lower only the policy threshold, using real tiny PNGs instead of allocating huge bitmaps.
  // Known main geometry is 12*8=96; either unverified resource already crosses 100.
  const limitedBytes = await fixture({ mainImage: await png(page, 12), headerImage: await png(page, 13), relationships: rel('extra-image', 'image', 'media/extra.png'), parts: { 'word/media/extra.png': await png(page, 14) } });
  const limited = await page.evaluate(async base64 => {
    const h = (window as unknown as HarnessWindow).docxQuickHarness;
    const reading = await h.reading.openDocxReading(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]), { sourceId: 'quick-pixel-limit' });
    // oxlint-disable-next-line typescript/unbound-method -- Native receivers are retained by Reflect.apply/call and restored below.
    const bitmap = window.createImageBitmap, url = URL.createObjectURL, close = ImageBitmap.prototype.close;
    let decodes = 0, closes = 0, urls = 0;
    window.createImageBitmap = ((...args: unknown[]) => { decodes++; return Reflect.apply(bitmap, window, args); }) as typeof createImageBitmap;
    ImageBitmap.prototype.close = function () { closes++; close.call(this); };
    URL.createObjectURL = value => { urls++; return url(value); };
    try {
      const result = await h.quick.prepareDocxQuickPreview(reading, { maxTotalPixels: 100 });
      const cannotRaise = await h.quick.prepareDocxQuickPreview(reading, { maxTotalPixels: h.quick.DOCX_QUICK_PREVIEW_MAX_TOTAL_PIXELS + 1 });
      return { available: result.available, artifact: !!result.artifact, reasons: result.reasons, decodes, closes, urls,
        main: reading.verifiedImageVersions[0], resources: reading.inspection.quickPreview?.images.length,
        reflow: reading.session.content.text, cannotRaise: cannotRaise.available };
    } finally { window.createImageBitmap = bitmap; ImageBitmap.prototype.close = close; URL.createObjectURL = url; }
  }, limitedBytes.toString('base64'));
  expect(limited).toMatchObject({ available: false, artifact: false, decodes: 1, closes: 1, urls: 0, resources: 3, main: { width: 12, height: 8 }, cannotRaise: false });
  expect(limited.reasons.join(' ')).toContain('总像素'); expect(limited.reflow).toContain('主文仍可安全重排');
});

test('bad unused media, malformed auxiliary XML, unsupported images and VML refuse quick readiness while main reflow remains available', async ({ page }) => {
  const valid = await png(page, 12);
  const cases = [
    ['corrupt-unused', await fixture({ corruptUnused: true })],
    ['oversized-unused', await fixture({ oversizedUnused: true })],
    ['bad-main-raster', await fixture({ mainImage: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) })],
    ['mime-mismatch', await fixture({ mainImage: valid, imageType: 'image/jpeg' })],
    ['gif', await fixture({ mainImage: Buffer.from('GIF89a1234567890'), imageType: 'image/gif' })],
    ['svg', await fixture({ relationships: rel('unused-svg', 'image', 'media/unused.svg'), parts: { 'word/media/unused.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' } })],
    ['vml', await fixture({ body: '<w:p><w:r><w:pict><v:shape style="width:1px" onclick="bad()"/></w:pict></w:r></w:p>' })],
    ['alternate', await fixture({ body: '<mc:AlternateContent><mc:Choice Requires="v"><w:p/></mc:Choice><mc:Fallback><w:p/></mc:Fallback></mc:AlternateContent>' })],
    ['auxiliary-xml', await fixture({ relationships: rel('numbering', 'numbering', 'numbering.xml'), parts: { 'word/numbering.xml': '<not-closed>' } })],
    ['external-image', await fixture({ relationships: rel('external', 'image', 'https://invalid.test/image.png', true) })],
    ['missing-image', await fixture({ relationships: rel('missing', 'image', 'media/missing.png') })],
  ] as const;
  for (const [label, bytes] of cases) {
    const result = await page.evaluate(async base64 => {
      const h = (window as unknown as HarnessWindow).docxQuickHarness;
      const reading = await h.reading.openDocxReading(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]), { sourceId: 'blocked-quick' });
      const quick = await h.quick.prepareDocxQuickPreview(reading);
      return { text: reading.session.content.text, available: quick.available, reasons: quick.reasons, artifact: !!quick.artifact };
    }, bytes.toString('base64'));
    expect(result.text, label).toContain('主文仍可安全重排'); expect(result.available, label).toBe(false); expect(result.artifact, label).toBe(false); expect(result.reasons.length, label).toBeGreaterThan(0);
    if (label === 'vml') expect(result.reasons.join(' ')).toContain('VML');
    if (label === 'corrupt-unused' || label === 'auxiliary-xml') expect(result.reasons.join(' ')).toContain('完整性');
  }
});

test('pre-cancel does not read the source, and cancellation after an additional bitmap decode closes it without returning ready', async ({ page }) => {
  const bytes = await fixture({ headerImage: await png(page, 12) });
  const result = await page.evaluate(async base64 => {
    const h = (window as unknown as HarnessWindow).docxQuickHarness, original = new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]);
    const reading = await h.reading.openDocxReading(original, { sourceId: 'cancel-quick' });
    const buffer = original.arrayBuffer.bind(original); let reads = 0;
    Object.defineProperty(original, 'arrayBuffer', { configurable: true, value: () => { reads++; return buffer(); } });
    const pre = new AbortController(); pre.abort(); let preError = '';
    try { await h.quick.prepareDocxQuickPreview(reading, { signal: pre.signal }); } catch (error) { preError = (error as Error).name; }
    // oxlint-disable-next-line typescript/unbound-method -- Native receivers are retained by Reflect.apply/call and restored below.
    const preReads = reads, late = new AbortController(), bitmap = window.createImageBitmap, close = ImageBitmap.prototype.close;
    let decodes = 0, closes = 0, lateError = '';
    window.createImageBitmap = (async (...args: unknown[]) => { const value = await Reflect.apply(bitmap, window, args) as ImageBitmap; decodes++; late.abort(); return value; }) as typeof createImageBitmap;
    ImageBitmap.prototype.close = function () { closes++; close.call(this); };
    try { await h.quick.prepareDocxQuickPreview(reading, { signal: late.signal }); lateError = 'unexpected-ready'; }
    catch (error) { lateError = (error as Error).name; }
    finally { window.createImageBitmap = bitmap; ImageBitmap.prototype.close = close; Reflect.deleteProperty(original, 'arrayBuffer'); }
    return { preError, preReads, lateError, decodes, closes };
  }, bytes.toString('base64'));
  expect(result).toEqual({ preError: 'AbortError', preReads: 0, lateError: 'AbortError', decodes: 1, closes: 1 });
});
