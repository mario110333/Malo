import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { seedOriginalReading } from './support/original-reading-fixture';
import { originalOutlinePdf } from './support/original-source-fixtures.mjs';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';
import type { OriginalTextLocator } from '../lib/original-text-selection';

const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
declare global { interface Window {
  citationResult: boolean | null;
  citationWorker: { hold: boolean; waiting: (() => void)[]; created: number; terminated: number; maximum: number };
} }
test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.addInitScript(() => {
    const state = { hold: false, waiting: [] as (() => void)[], created: 0, terminated: 0, maximum: 0 };
    window.citationWorker = state;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      private released = false;
      constructor(...args: ConstructorParameters<typeof Worker>) { super(...args); state.created++; state.maximum = Math.max(state.maximum, state.created - state.terminated); }
      postMessage(message: unknown, transfer: Transferable[]): void;
      postMessage(message: unknown, options?: StructuredSerializeOptions): void;
      postMessage(message: unknown, options?: Transferable[] | StructuredSerializeOptions) {
        const send = () => Array.isArray(options) ? super.postMessage(message, options) : super.postMessage(message, options);
        if (state.hold && (message as { action?: string }).action === 'GetTextContent') state.waiting.push(send);
        else send();
      }
      terminate() { if (!this.released) { this.released = true; state.terminated++; } super.terminate(); }
    };
  });
});
async function seed(page: Page) {
  const original = await seedOriginalReading(page);
  await page.goto('/__original_reading_seed__');
  const retained = await page.evaluate(async ({ storageUrl, hashUrl, pdf }) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const { hashBytes } = await import(/* @vite-ignore */ hashUrl) as typeof import('../lib/structured-draft-store');
    const storage = new ReaderStorage(), snapshot = await storage.load();
    const resources = await storage.resourcesFor(snapshot), doc = snapshot.imported[0];
    const bytes = new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), byteVersion = await hashBytes(bytes);
    const source = { sourceId: 'retained-source', byteVersion, byteLength: bytes.size };
    doc.structured!.saved!.sources.push({ ...source, resourceId: 'retained-original' });
    doc.structured!.saved!.resourceIds.push('retained-original');
    await storage.saveWithResources(snapshot, [...resources, { id: 'retained-original', role: 'original', mediaType: 'application/pdf', byteVersion, bytes }]);
    storage.close(); return source;
  }, { storageUrl: url('lib/reader-storage.ts'), hashUrl: url('lib/structured-draft-store.ts'), pdf: [...originalOutlinePdf(), ...Buffer.from('\n% retained same text, different original bytes\n')] });
  await page.goto('/');
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state', 'ready');
  return { source: original.structured!.working!.sources[0], retained };
}
async function reveal(page: Page, target: OriginalTextLocator) {
  return page.evaluate(async ({ moduleUrl, target }) => {
    const { revealStructuredLibraryOriginal } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/structured-library-session');
    return revealStructuredLibraryOriginal(target);
  }, { moduleUrl: url('lib/structured-library-session.ts'), target });
}
async function start(page: Page, target: OriginalTextLocator) {
  await page.evaluate(async ({ moduleUrl, target }) => {
    const { revealStructuredLibraryOriginal } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/structured-library-session');
    window.citationResult = null;
    void revealStructuredLibraryOriginal(target).then(result => { window.citationResult = result; });
  }, { moduleUrl: url('lib/structured-library-session.ts'), target });
}
const locator = (source: OriginalTextLocator['source'], pageIndex = 0): OriginalTextLocator => ({ documentId: 'material-1', source, pageIndex,
  from: pageIndex ? 7 : 0, to: pageIndex ? 14 : 5, quote: pageIndex ? 'rotated' : 'First' });

test('citation reveals an exact rotated page and a retained source despite identical phrases, preserving manuscript and bytes', async ({ page }) => {
  const { source, retained } = await seed(page), before = (await readLibrary(page)).imported[0];
  expect(await reveal(page, locator(source, 1))).toBe(true);
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('2');
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('rotated');
  await page.setViewportSize({ width: 480, height: 520 });
  await page.locator('.structured-narrow-tabs').getByRole('button', { name: '校订稿', exact: true }).click();
  await expect(page.locator('.original-pdf-text-layer')).toBeHidden();
  expect(await reveal(page, locator(retained))).toBe(true);
  await expect(page.locator('.structured-narrow-tabs').getByRole('button', { name: '原件', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => JSON.parse(document.querySelector<HTMLElement>('.original-pdf-text-layer')!.dataset.originalTextPage!))).toEqual([
    'material-1', retained.sourceId, retained.byteVersion, retained.byteLength, 0,
  ]);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('First');
  expect(await reveal(page, locator(source))).toBe(true);
  const after = (await readLibrary(page)).imported[0];
  expect(after.structured).toEqual(before.structured); expect(after.recognition).toEqual(before.recognition);
  const hashes = await page.evaluate(async ({ storageUrl, hashUrl }) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../lib/reader-storage');
    const { hashBytes } = await import(/* @vite-ignore */ hashUrl) as typeof import('../lib/structured-draft-store');
    const storage = new ReaderStorage(), snapshot = await storage.load(), resources = await storage.resourcesFor(snapshot);
    const hashes = await Promise.all(resources.filter(resource => resource.role === 'original').map(resource => hashBytes(resource.bytes)));
    storage.close(); return hashes.sort();
  }, { storageUrl: url('lib/reader-storage.ts'), hashUrl: url('lib/structured-draft-store.ts') });
  expect(hashes).toEqual([source.byteVersion, retained.byteVersion].sort());
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  const worker = await page.evaluate(() => window.citationWorker);
  expect(worker.maximum).toBe(1); expect(worker.created - worker.terminated).toBe(1);
});

test('citation rejects stale identity, wrong offsets or text and an active composition without guessing a matching phrase', async ({ page }) => {
  const { source } = await seed(page), target = locator(source);
  for (const bad of [
    { ...target, documentId: 'other-material' }, { ...target, source: { ...source, byteVersion: '0'.repeat(64) } },
    { ...target, source: { ...source, byteLength: source.byteLength + 1 } }, { ...target, pageIndex: 8 },
    { ...target, quote: 'Wrong' }, { ...target, from: 6, to: 11 },
  ]) expect(await reveal(page, bad)).toBe(false);
  const editor = page.locator('.ProseMirror');
  await editor.dispatchEvent('compositionstart');
  expect(await page.evaluate(async moduleUrl => {
    const { structuredLibrarySessionBusy } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/structured-library-session');
    return structuredLibrarySessionBusy('material-1');
  }, url('lib/structured-library-session.ts'))).toBe(true);
  expect(await reveal(page, target)).toBe(false);
  await editor.dispatchEvent('compositionend');
  await expect.poll(() => page.evaluate(async moduleUrl => {
    const { structuredLibrarySessionBusy } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/structured-library-session');
    return structuredLibrarySessionBusy('material-1');
  }, url('lib/structured-library-session.ts'))).toBe(false);
  expect(await reveal(page, target)).toBe(true);
  const boundaries = await page.evaluate(async ({ mappingUrl, fixtureUrl }) => {
    const { originalTextRange, originalTextPageKey } = await import(/* @vite-ignore */ mappingUrl) as typeof import('../lib/original-text-selection');
    const { taskSpec, taskPage } = await import(/* @vite-ignore */ fixtureUrl) as typeof import('./support/recognition-task-fixture');
    const page = taskPage({ taskId: 'range', resultId: 'range', pageIndex: 0, spec: taskSpec() });
    page.rawText = '甲😀乙'; page.blocks = [{ ...page.blocks[0], range: { start: 0, length: 4, unit: 'utf16' } }];
    const root = document.createElement('div'), span = document.createElement('span');
    root.dataset.originalTextPage = originalTextPageKey(page); span.dataset.originalTextRun = page.blocks[0].id; span.textContent = page.rawText; root.append(span);
    const locator = { documentId: page.materialId, source: page.source, pageIndex: 0, from: 1, to: 3, quote: '😀' };
    const valid = originalTextRange(root, page, locator)?.toString();
    const split = originalTextRange(root, page, { ...locator, to: 2, quote: page.rawText.slice(1, 2) });
    span.textContent = '甲😀丙';
    return { valid, split: !!split, changed: !!originalTextRange(root, page, locator) };
  }, { mappingUrl: url('lib/original-text-selection.ts'), fixtureUrl: url('tests/support/recognition-task-fixture.ts') });
  expect(boundaries).toEqual({ valid: '😀', split: false, changed: false });
});

test('new navigation and unmount cancel a pending text-layer citation; late completion cannot steal selection', async ({ page }) => {
  const { source, retained } = await seed(page);
  await page.evaluate(() => { window.citationWorker.hold = true; });
  await start(page, locator(retained));
  await expect.poll(() => page.evaluate(() => window.citationWorker.waiting.length)).toBeGreaterThan(0);
  const number = page.getByRole('spinbutton', { name: '原件页码', exact: true });
  await number.fill('2'); await number.press('Enter');
  await expect.poll(() => page.evaluate(() => window.citationResult)).toBe(false);
  await expect(number).toHaveValue('2');
  await page.evaluate(() => { window.citationWorker.hold = false; window.citationWorker.waiting.splice(0).forEach(release => release()); });
  await expect(page.locator('.original-page-view')).toHaveAttribute('data-original-text-state', 'ready');
  expect(await page.evaluate(() => getSelection()?.toString())).not.toBe('First');
  await page.evaluate(() => { window.citationWorker.hold = true; });
  await start(page, locator(source, 1));
  await expect.poll(() => page.evaluate(() => window.citationWorker.waiting.length)).toBeGreaterThan(0);
  await clickAction(page, '新建 Markdown');
  await expect.poll(() => page.evaluate(() => window.citationResult)).toBe(false);
  await page.evaluate(() => { window.citationWorker.hold = false; window.citationWorker.waiting.splice(0).forEach(release => release()); });
  await expect(page.locator('.original-pdf-text-layer')).toHaveCount(0);
});
