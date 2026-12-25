import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const runtime = path.resolve('public/ocr/v7-fast');
const modulePath = '/@fs/' + path.resolve('lib/document-enhancement.ts').replace(/\\/g, '/');
const clientPath = '/@fs/' + path.resolve('lib/local-ocr-client.ts').replace(/\\/g, '/');

async function harness(page: Page, fault?: 'missing' | 'corrupt') {
  const requests: string[] = [], workers: { closed: boolean }[] = [];
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:5178') { requests.push('external:' + url.href); return route.abort(); }
    if (url.pathname.endsWith('/main.tsx')) return route.fulfill({ contentType: 'text/javascript', body: '' });
    if (!url.pathname.startsWith('/ocr/v7-fast/')) return route.continue();
    requests.push(url.pathname);
    const relative = url.pathname.slice('/ocr/v7-fast/'.length);
    const target = path.resolve(runtime, relative);
    if (!target.startsWith(runtime + path.sep)) throw new Error('fixture-runtime-path');
    if (relative === 'js/worker.min.js' && fault === 'missing') return route.fulfill({ status: 404, body: 'missing' });
    let body = await readFile(target);
    if (relative === 'js/worker.min.js' && fault === 'corrupt') { body = Buffer.from(body); body[0] ^= 1; }
    return route.fulfill({ body, contentType: relative.endsWith('.js') ? 'application/javascript' : 'application/octet-stream' });
  });
  page.on('worker', worker => { const record = { closed: false }; workers.push(record); worker.on('close', () => { record.closed = true; }); });
  await page.goto('/');
  return { requests, workers };
}

test('construction and subscription are lazy; actual pinned preparation merges calls and releases its only worker before ready', async ({ page }) => {
  const trace = await harness(page);
  const lazy = await page.evaluate(async modulePath => {
    const { createDocumentEnhancementController, LOCAL_OCR_ASSET_BASE } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/document-enhancement');
    const controller = createDocumentEnhancementController();
    const stable = controller.getSnapshot() === controller.getSnapshot();
    const unsubscribe = controller.subscribe(() => {});
    await controller.cancel(); unsubscribe(); await controller.close();
    return { base: LOCAL_OCR_ASSET_BASE, stable, phase: controller.getSnapshot().phase };
  }, modulePath);
  expect(lazy).toEqual({ base: '/ocr/v7-fast/', stable: true, phase: 'closed' });
  expect(trace.requests).toEqual([]); expect(trace.workers).toHaveLength(0);
  const result = await page.evaluate(async modulePath => {
    const { createDocumentEnhancementController } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/document-enhancement');
    const controller = createDocumentEnhancementController();
    const phases: string[] = [];
    const unsubscribe = controller.subscribe(() => { phases.push(controller.getSnapshot().phase); });
    const first = controller.prepare(), second = controller.prepare();
    const merged = first === second;
    await first;
    const ready = controller.getSnapshot();
    await controller.prepare(); await controller.cancel();
    const afterCancel = controller.getSnapshot();
    unsubscribe(); const closing = controller.close(); const sameClose = closing === controller.close(); await closing;
    return { merged, ready, afterCancel, phases, sameClose, closed: controller.getSnapshot() };
  }, modulePath);
  expect(result.merged).toBe(true); expect(result.sameClose).toBe(true);
  expect(result.ready).toEqual({ phase: 'ready', prepared: true, error: '' }); expect(result.afterCancel).toEqual(result.ready);
  expect(result.phases).toEqual(expect.arrayContaining(['verifying-package', 'loading-core', 'loading-language', 'initializing', 'ready']));
  expect(result.closed).toEqual({ phase: 'closed', prepared: false, error: '' });
  await expect.poll(() => page.workers().length).toBe(0);
  expect(trace.workers).toHaveLength(1); expect(trace.workers.every(worker => worker.closed)).toBe(true);
  expect(trace.requests.some(url => url.startsWith('external:'))).toBe(false);
});

for (const fault of ['missing', 'corrupt'] as const) test(`actual ${fault} package cannot mark the component ready or start a worker`, async ({ page }) => {
  const trace = await harness(page, fault);
  const result = await page.evaluate(async modulePath => {
    const { createDocumentEnhancementController } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/document-enhancement');
    const controller = createDocumentEnhancementController(); const snapshots: { phase: string; prepared: boolean }[] = [];
    const unsubscribe = controller.subscribe(() => { snapshots.push(controller.getSnapshot()); });
    let message = '';
    try { await controller.prepare(); } catch (error) { message = (error as Error).message; }
    const failed = controller.getSnapshot(); unsubscribe(); await controller.close();
    return { message, failed, snapshots };
  }, modulePath);
  const code = fault === 'missing' ? 'local-ocr-package-missing' : 'local-ocr-package-corrupt';
  expect(result.message).toBe(code); expect(result.failed).toEqual({ phase: 'failed', prepared: false, error: code });
  expect(result.snapshots.some(snapshot => snapshot.prepared || snapshot.phase === 'ready')).toBe(false);
  expect(trace.workers).toHaveLength(0); expect(page.workers()).toHaveLength(0);
});

test('actual core preparation cancellation releases the worker and the same controller can explicitly retry', async ({ page }) => {
  const trace = await harness(page);
  const result = await page.evaluate(async ({ modulePath, clientPath }) => {
    const { createDocumentEnhancementController } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/document-enhancement');
    const { createLocalOcrClient } = await import(/* @vite-ignore */ clientPath) as typeof import('../lib/local-ocr-client');
    let triggered = false, cancellation: Promise<void> | undefined;
    const controller = createDocumentEnhancementController({ clientFactory(options) {
      return createLocalOcrClient({ ...options, onProgress(value) {
        options.onProgress(value);
        if (!triggered && value.phase === 'loading-core' && value.progress === 0) { triggered = true; cancellation = controller.cancel(); }
      } });
    } });
    let aborted = '';
    try { await controller.prepare(); } catch (error) { aborted = (error as Error).name; }
    await cancellation;
    const cancelled = controller.getSnapshot();
    await controller.prepare(); const ready = controller.getSnapshot(); await controller.close();
    return { triggered, aborted, cancelled, ready };
  }, { modulePath, clientPath });
  expect(result.triggered).toBe(true); expect(result.aborted).toBe('AbortError');
  expect(result.cancelled).toEqual({ phase: 'cancelled', prepared: false, error: '' }); expect(result.ready).toEqual({ phase: 'ready', prepared: true, error: '' });
  await expect.poll(() => page.workers().length).toBe(0);
  expect(trace.workers).toHaveLength(2); expect(trace.workers.every(worker => worker.closed)).toBe(true);
});

test('cancel waits for release, ignores a late success, and prevents a retry from creating a second client during cleanup', async ({ page }) => {
  const trace = await harness(page);
  const result = await page.evaluate(async modulePath => {
    const { createDocumentEnhancementController } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/document-enhancement');
    let resolvePrepare!: () => void, release!: () => void, started!: () => void;
    const start = new Promise<void>(resolve => { started = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    let lateProgress!: (value: import('../lib/local-ocr-client').LocalOcrProgress) => void;
    let created = 0, opened = 0, maxOpened = 0, closed = 0;
    const controller = createDocumentEnhancementController({ clientFactory(options) {
      const first = ++created === 1; opened++; maxOpened = Math.max(maxOpened, opened);
      return {
        prepare() {
          options.onProgress({ phase: 'loading-core', progress: 0 });
          if (!first) return Promise.resolve();
          lateProgress = options.onProgress; started();
          return new Promise<void>(resolve => { resolvePrepare = resolve; });
        },
        async close() { if (first) await held; opened--; closed++; },
      };
    } });
    const running = controller.prepare(); const outcome = running.catch(error => (error as Error).name);
    await start;
    let cancelSettled = false;
    const cancelled = controller.cancel().then(() => { cancelSettled = true; });
    await Promise.resolve(); await Promise.resolve();
    const retryDuringCleanupMerged = controller.prepare() === running;
    const beforeRelease = { created, cancelSettled, prepared: controller.getSnapshot().prepared };
    release(); await cancelled; const aborted = await outcome;
    const afterCancel = controller.getSnapshot();
    resolvePrepare(); lateProgress({ phase: 'ready', progress: 1 }); await Promise.resolve();
    const afterLate = controller.getSnapshot();
    await controller.prepare(); const ready = controller.getSnapshot();
    const sameClose = controller.close() === controller.close(); await controller.close();
    let afterClose = ''; try { await controller.prepare(); } catch (error) { afterClose = (error as Error).message; }
    return { retryDuringCleanupMerged, beforeRelease, aborted, afterCancel, afterLate, ready, created, maxOpened, opened, closed, sameClose, afterClose };
  }, modulePath);
  expect(result.retryDuringCleanupMerged).toBe(true); expect(result.beforeRelease).toEqual({ created: 1, cancelSettled: false, prepared: false });
  expect(result.aborted).toBe('AbortError'); expect(result.afterCancel).toEqual({ phase: 'cancelled', prepared: false, error: '' }); expect(result.afterLate).toEqual(result.afterCancel);
  expect(result.ready).toEqual({ phase: 'ready', prepared: true, error: '' });
  expect(result.created).toBe(2); expect(result.maxOpened).toBe(1); expect(result.opened).toBe(0); expect(result.closed).toBe(2); expect(result.sameClose).toBe(true);
  expect(result.afterClose).toBe('document-enhancement-closed'); expect(trace.requests).toEqual([]); expect(trace.workers).toHaveLength(0);
});

test('native engine lock rejects a second controller before client creation and permits an explicit retry after release', async ({ page }) => {
  const trace = await harness(page);
  const result = await page.evaluate(async modulePath => {
    const { createDocumentEnhancementController } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/document-enhancement');
    let created = 0;
    const controller = createDocumentEnhancementController({ clientFactory() { created++; return { prepare: () => Promise.resolve(), close: () => Promise.resolve() }; } });
    let message = '', underLock: unknown;
    await navigator.locks.request('malo-recognition-sample-engine', async () => {
      try { await controller.prepare(); } catch (error) { message = (error as Error).message; }
      underLock = { snapshot: controller.getSnapshot(), created };
    });
    await controller.prepare(); const ready = controller.getSnapshot(); await controller.close();
    return { message, underLock, ready, created };
  }, modulePath);
  expect(result.message).toBe('recognition-engine-busy');
  expect(result.underLock).toEqual({ snapshot: { phase: 'failed', prepared: false, error: 'recognition-engine-busy' }, created: 0 });
  expect(result.ready).toEqual({ phase: 'ready', prepared: true, error: '' }); expect(result.created).toBe(1);
  expect(trace.requests).toEqual([]); expect(trace.workers).toHaveLength(0);
});

test('without native locks, preparation fails closed without creating a client or reading assets', async ({ page }) => {
  const trace = await harness(page);
  const result = await page.evaluate(async modulePath => {
    const { createDocumentEnhancementController } = await import(/* @vite-ignore */ modulePath) as typeof import('../lib/document-enhancement');
    const own = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    let created = 0;
    const controller = createDocumentEnhancementController({ clientFactory() { created++; throw new Error('unexpected-client'); } });
    try { await controller.prepare(); } catch { /* The snapshot must carry the supported-environment diagnosis. */ }
    const failed = controller.getSnapshot(); await controller.close();
    if (own) Object.defineProperty(navigator, 'locks', own); else Reflect.deleteProperty(navigator, 'locks');
    return { created, failed };
  }, modulePath);
  expect(result).toEqual({ created: 0, failed: { phase: 'failed', prepared: false, error: 'recognition-locks-unavailable' } });
  expect(trace.requests).toEqual([]); expect(trace.workers).toHaveLength(0);
});
