import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

// Serve the actual immutable built files, with no Vite transforms/HMR/dev deps.
// A production app directory is mandatory; this must never silently test source.
const app = process.env.MALO_PRODUCTION_APP;
const evidence = path.resolve('output/2026-11-13-epub-output');
const source = '# Integration delivery 98964241\n\nSynthetic material only. Native EPUB validation.\n\n## Chapter One\n\n正文与中文标记：集成候选。\n\n## Chapter Two\n\nSecond chapter sentinel 2026.\n';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const label = process.env.MALO_PRODUCTION_LABEL ?? 'production';
test.skip(!app, 'Run with tests/epub-production.config.ts and MALO_PRODUCTION_APP; source/dev is never a fallback.');

async function openProduction(page: Page) {
  if (!app) throw new Error('MALO_PRODUCTION_APP must name a built app directory.');
  const root = path.resolve(app), assets = await fs.readdir(path.join(root, 'assets'));
  const chunk = assets.find(name => /^document-epub-.*\.js$/.test(name));
  if (!chunk) throw new Error('The production document-epub chunk is missing.');
  const index = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  const entry = index.match(/src=["']\.\/assets\/(index-[^"']+\.js)["']/)?.[1];
  if (!entry) throw new Error('The production entry script is missing.');
  await page.route('http://127.0.0.1:4315/**', async route => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname)), relative = path.relative(root, file);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return route.abort();
    try {
      const contentType = ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' } as Record<string, string>)[path.extname(file)] ?? 'application/octet-stream';
      await route.fulfill({ contentType, body: await fs.readFile(file) });
    } catch { await route.fulfill({ status: 404, body: 'Missing frozen production asset' }); }
  });
  await page.goto('/');
  return { app: root, entry, entrySha256: sha(await fs.readFile(path.join(root, 'assets', entry))),
    chunk, chunkSha256: sha(await fs.readFile(path.join(root, 'assets', chunk))) };
}

test('production EPUB generates Markdown and literal TXT using the actual built dynamic chunks', async ({ page }) => {
  const built = await openProduction(page);
  const results = await page.evaluate(async ({ url, source }) => {
    const { generateEpub } = await import(/* @vite-ignore */ url) as typeof import('../lib/document-epub');
    const output = [];
    for (const format of ['text', 'markdown'] as const) {
      const doc = { id: 'production-' + format, name: 'integration.' + (format === 'text' ? 'txt' : 'md'), content: source, fileKind: format, origin: '本地导入' as const, addedAt: 1 }, before = JSON.stringify(doc);
      try {
        const artifact = await generateEpub(doc);
        output.push({ format, bytes: [...new Uint8Array(await artifact.bytes.arrayBuffer())], byteVersion: artifact.byteVersion, byteLength: artifact.byteLength, unchanged: JSON.stringify(doc) === before });
      } catch (error) { output.push({ format, error: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined, unchanged: JSON.stringify(doc) === before }); }
    }
    return output;
  }, { url: '/assets/' + built.chunk, source });
  await fs.mkdir(evidence, { recursive: true });
  for (const result of results) if (result.bytes) await fs.writeFile(path.join(evidence, label + '-' + result.format + '.epub'), new Uint8Array(result.bytes));
  await fs.writeFile(path.join(evidence, label + '-runtime.json'), JSON.stringify({ ...built, results: results.map(result => ({ ...result, bytes: undefined })) }, null, 2));
  for (const result of results) {
    expect(result.error, result.stack).toBeUndefined(); expect(result.byteLength).toBeGreaterThan(0); expect(result.unchanged).toBe(true);
    expect(sha(new Uint8Array(result.bytes!))).toBe(result.byteVersion);
    const zip = await JSZip.loadAsync(new Uint8Array(result.bytes!));
    expect(await zip.file('mimetype')!.async('string')).toBe('application/epub+zip');
    const body = await zip.file('EPUB/chapters/chapter-1.xhtml')!.async('string');
    expect(body).toContain('Second chapter sentinel 2026.');
    expect(body).toContain('正文与中文标记：集成候选。');
    if (result.format === 'markdown') expect(body).toContain('<h2>Chapter One</h2>');
    else { expect(body).toContain('## Chapter One'); expect(body).not.toContain('<h2>'); }
  }
});

test('production file export downloads the generated EPUB with footnotes and preserves the source', async ({ page }) => {
  const built = await openProduction(page);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const content = source + '\nReference[^n].\n\n[^n]: Production footnote sentinel.\n';
  await page.locator('input[type=file][accept*=".markdown"]').setInputFiles({ name: 'production-ui.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
  await expect.poll(async () => (await readLibrary(page)).imported.some(doc => doc.name === 'production-ui.md')).toBe(true);
  const before = (await readLibrary(page)).imported.find(doc => doc.name === 'production-ui.md')!;
  await clickAction(page, '导出');
  await page.getByLabel('导出格式', { exact: true }).selectOption('epub');
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 EPUB', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.epub$/);
  await fs.mkdir(evidence, { recursive: true });
  const file = path.join(evidence, label + '-ui.epub'); await download.saveAs(file);
  const bytes = await fs.readFile(file), zip = await JSZip.loadAsync(bytes);
  const body = await zip.file('EPUB/chapters/chapter-1.xhtml')!.async('string');
  expect(body).toContain('<h2>Chapter One</h2>'); expect(body).toContain('<h2>Chapter Two</h2>');
  expect(body).toContain('Production footnote sentinel.');
  expect(body).toContain('epub:type="noteref"'); expect(body).toContain('epub:type="footnote"');
  const after = (await readLibrary(page)).imported.find(doc => doc.id === before.id)!;
  expect(after.content).toBe(before.content); expect(after.draft).toBe(before.draft);
  expect(after.association).toEqual(before.association);
  await fs.writeFile(path.join(evidence, label + '-ui.json'), JSON.stringify({ ...built, bytes: bytes.length, sha256: sha(bytes),
    sourceUnchanged: true, footnoteReferenceAndBody: true, filename: download.suggestedFilename() }, null, 2));
});
