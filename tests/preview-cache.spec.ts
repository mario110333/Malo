import { test, expect } from '@playwright/test';
import { vitePath } from './support/vite-path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { useMarkdownPreview, pruneMarkdownPreviews } from '../hooks/use-markdown-preview';
import { namespaceDocument } from '../lib/comparison';
import { renderDocument } from '../lib/markdown';
import {
  createMarkdownPreviewCache,
  markdownPreviews,
  type MarkdownPreviewIdentity,
  type MarkdownPreviewResult,
} from '../lib/markdown-preview-cache';

const identity = (documentId = 'preview-a', source = '# Original'): MarkdownPreviewIdentity => ({
  documentId, source, selectionMap: false, readingChunks: false,
});
const result = (html = '<p>Preview</p>'): MarkdownPreviewResult => ({ html, toc: [], imagePaths: [] });

function snapshot(key: MarkdownPreviewIdentity, paused = false) {
  function Probe() {
    const preview = useMarkdownPreview(key.source, key.documentId, key.assetRoot, key.selectionMap, paused);
    return createElement('script', { type: 'application/json' }, JSON.stringify({
      result: preview.result, pending: preview.pending, error: preview.error,
    }));
  }
  const markup = renderToString(createElement(Probe));
  return JSON.parse(markup.slice(markup.indexOf('>') + 1, markup.lastIndexOf('</script>'))) as
    Pick<ReturnType<typeof useMarkdownPreview>, 'result' | 'pending' | 'error'>;
}

const previewModules = {
  runtimeUrl: vitePath('tests/support/hook-test-runtime.ts'),
  hookUrl: vitePath('hooks/use-markdown-preview.ts'),
  cacheUrl: vitePath('lib/markdown-preview-cache.ts'),
};

test.beforeEach(() => pruneMarkdownPreviews([]));

test('reading and comparison remounts reuse the exact successful preview without altering its anchors', () => {
  const key = { ...identity(), source: '# Heading\n\n[Jump](#heading) ![Cover](cover.png)', assetRoot: 'D:/assets' };
  pruneMarkdownPreviews([key.documentId]);
  const first = snapshot(key);
  const originalResult = markdownPreviews.get(key);
  expect(first.pending).toBe(false);
  expect(first.error).toBe(false);
  expect(first.result.html).toContain('moon-file.local/image?path=D%3A%2Fassets%2Fcover.png');
  expect(snapshot(key, true).pending).toBe(false);
  const resumed = snapshot(key);
  expect(resumed.result).toEqual(first.result);
  expect(markdownPreviews.get(key)).toBe(originalResult);
  const comparisonHtml = namespaceDocument(resumed.result.html, 'cmp-left');
  expect(comparisonHtml).toContain('id="cmp-left-heading"');
  expect(comparisonHtml).toContain('href="#cmp-left-heading"');
  expect(snapshot(key).result).toEqual(first.result);
  expect(markdownPreviews.get(key)).toBe(originalResult);
  expect(first.result.html).toContain('id="heading"');
  expect(first.result.html).not.toContain('cmp-left');
});

test('preview identity isolates exact source, document, image root, selection mappings and reading chunks', () => {
  const cache = createMarkdownPreviewCache();
  const key = { ...identity(), assetRoot: 'D:/first' };
  pruneMarkdownPreviews([key.documentId]);
  const original = result();
  cache.set(key, original);
  expect(cache.get({ ...key })).toBe(original);
  for (const other of [
    { ...key, documentId: 'preview-b' },
    { ...key, source: '# Replaced' },
    { ...key, assetRoot: 'D:/second' },
    { ...key, selectionMap: true },
    { ...key, readingChunks: true },
  ]) expect(cache.get(other)).toBeUndefined();
  const mapped = snapshot({ ...key, selectionMap: true });
  const plain = snapshot(key);
  expect(mapped.result.html).toContain('data-source-from=');
  expect(plain.result.html).not.toContain('data-source-from=');
});

test('a completed content update removes previous variants while preserving another document', () => {
  const cache = createMarkdownPreviewCache();
  const old = identity();
  const mapped = { ...old, selectionMap: true };
  const other = identity('preview-b');
  cache.set(old, result());
  cache.set(mapped, result());
  cache.set(other, result());
  const latest = { ...old, source: '# Updated' };
  const completed = result('<h1>Updated</h1>');
  cache.set(latest, completed);
  expect(cache.get(old)).toBeUndefined();
  expect(cache.get(mapped)).toBeUndefined();
  expect(cache.get(latest)).toBe(completed);
  expect(cache.get(other)).toBeDefined();
});

test('entry and text budgets evict least recently used results and exclude oversized previews', () => {
  const countCache = createMarkdownPreviewCache(10000, 2);
  const keys = [identity('a', 'x'), identity('b', 'x'), identity('c', 'x')];
  for (const key of keys.slice(0, 2)) countCache.set(key, result('y'));
  countCache.get(keys[0]);
  countCache.set(keys[2], result('y'));
  expect(countCache.get(keys[0])).toBeDefined();
  expect(countCache.get(keys[1])).toBeUndefined();
  expect(countCache.get(keys[2])).toBeDefined();

  const textCache = createMarkdownPreviewCache(300, 6);
  textCache.set(keys[0], result('y'));
  textCache.set(keys[1], result('y'));
  textCache.set(keys[2], result('y'));
  expect(textCache.get(keys[0])).toBeUndefined();
  expect(textCache.get(keys[1])).toBeDefined();
  expect(textCache.get(keys[2])).toBeDefined();
  textCache.set(identity('oversized', 'x'.repeat(151)), result('y'));
  expect(textCache.get(identity('oversized', 'x'.repeat(151)))).toBeUndefined();
  expect(textCache.get(keys[1])).toBeDefined();
  const metadata = identity('metadata', 'x');
  textCache.set(metadata, { html: 'y', toc: [], imagePaths: ['x'.repeat(151)] });
  expect(textCache.get(metadata)).toBeUndefined();
});

test('library pruning drops removed documents and prevents an earlier job from restoring them', () => {
  const cache = createMarkdownPreviewCache();
  const removed = identity('removed');
  const retained = identity('retained');
  cache.set(removed, result());
  cache.set(retained, result());
  const startedBeforeDeletion = cache.revision;
  cache.prune(['retained']);
  expect(cache.get(removed)).toBeUndefined();
  expect(cache.get(retained)).toBeDefined();
  cache.set(removed, result('late completion'), startedBeforeDeletion);
  expect(cache.get(removed)).toBeUndefined();
  cache.prune([]);
  expect(cache.get(retained)).toBeUndefined();
});

test('an already completed large preview is available on the first render with no pending state', () => {
  const key = { ...identity('large', '# Heading\n\n' + 'text '.repeat(21000)), readingChunks: true };
  pruneMarkdownPreviews([key.documentId]);
  const completed = renderDocument(key.source, key.assetRoot, key.selectionMap, true);
  markdownPreviews.set(key, completed);
  const remounted = snapshot(key);
  expect(remounted.result).toEqual(completed);
  expect(markdownPreviews.get(key)).toBe(completed);
  expect(remounted.pending).toBe(false);
  expect(remounted.error).toBe(false);
  expect(snapshot({ ...key, source: key.source + 'updated' }).pending).toBe(true);
});

test('unchanged and growing library ID sets preserve valid in-flight completions', () => {
  const cache = createMarkdownPreviewCache();
  const key = identity('in-flight');
  const startedBeforePrune = cache.revision;
  cache.prune(['in-flight']);
  cache.prune(['in-flight']);
  cache.prune(['in-flight', 'new-document']);
  const completed = result();
  cache.set(key, completed, startedBeforePrune);
  expect(cache.get(key)).toBe(completed);
  cache.set(identity('absent-document'), result());
  expect(cache.get(identity('absent-document'))).toBeUndefined();
});

test('isolated Worker hook starts immediately, drops stale work, recovers failures and releases paused resources', async ({ page }) => {
  await page.route('**/__preview-cache-test', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><div id="root"></div>',
  }));
  await page.goto(process.env.PREVIEW_CACHE_TEST_URL
    ? new URL('/__preview-cache-test', process.env.PREVIEW_CACHE_TEST_URL).href
    : '/__preview-cache-test');
  const observations = await page.evaluate(async ({ runtimeUrl, hookUrl, cacheUrl }) => {
    const { React, createRoot } = await import(/* @vite-ignore */ runtimeUrl) as typeof import('./support/hook-test-runtime');
    const { useMarkdownPreview, pruneMarkdownPreviews } = await import(/* @vite-ignore */ hookUrl) as typeof import('../hooks/use-markdown-preview');
    const { markdownPreviews } = await import(/* @vite-ignore */ cacheUrl) as typeof import('../lib/markdown-preview-cache');
    const nativeWorker = window.Worker;
    const nativeTimeout = window.setTimeout.bind(window);
    const nativeClear = window.clearTimeout.bind(window);
    const timers = new Map<number, () => void>();
    let timerId = 0;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay !== 100) return nativeTimeout(handler, delay, ...args);
      const id = --timerId;
      if (typeof handler !== 'function') throw new Error('Expected a preview timer callback');
      timers.set(id, () => handler(...args));
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined && timers.delete(id)) return;
      nativeClear(id);
    }) as typeof window.clearTimeout;
    type Response = { data: { id: number; result?: MarkdownPreviewResult; error?: boolean } };
    type Job = { id: number; source: string };
    const calls: { worker: PreviewWorker; job: Job }[] = [];
    const workers: PreviewWorker[] = [];
    class PreviewWorker {
      onmessage: ((event: Response) => void) | null = null;
      onerror: (() => void) | null = null;
      terminated = false;
      constructor() { workers.push(this); }
      postMessage(job: Job) { calls.push({ worker: this, job }); }
      terminate() { this.terminated = true; }
    }
    window.Worker = PreviewWorker as unknown as typeof Worker;
    const source = '# Original\n\n' + 'text '.repeat(21000);
    let change: ((value: { source: string; paused: boolean }) => void) | undefined;
    let latest: ReturnType<typeof useMarkdownPreview> | undefined;
    let committed: { source: string; paused: boolean } | undefined;
    const wait = (condition: () => boolean) => new Promise<void>((resolve, reject) => {
      const start = performance.now();
      const check = () => {
        if (condition()) resolve();
        else if (performance.now() - start > 5000) reject(new Error('Preview hook state timeout'));
        else nativeTimeout(check, 10);
      };
      check();
    });
    function Harness() {
      const [input, setInput] = React.useState({ source, paused: false });
      const preview = useMarkdownPreview(input.source, 'worker-probe', undefined, false, input.paused);
      React.useEffect(() => { change = setInput; latest = preview; committed = input; }, [input, preview]);
      return null;
    }
    pruneMarkdownPreviews(['worker-probe']);
    const root = createRoot(document.getElementById('root')!);
    try {
      root.render(React.createElement(Harness));
      await wait(() => committed?.source === source);
      const first = { posted: calls.length, delayed: timers.size };
      const secondSource = source + 'second';
      change!({ source: secondSource, paused: false });
      await wait(() => committed?.source === secondSource);
      calls[0].worker.onmessage!({ data: { id: calls[0].job.id, result: { html: 'STALE', toc: [], imagePaths: [] } } });
      const stale = { posted: calls.length, delayed: timers.size, html: latest?.result.html };
      const thirdSource = source + 'third';
      change!({ source: thirdSource, paused: false });
      await wait(() => committed?.source === thirdSource);
      for (const [id, run] of timers) { timers.delete(id); run(); }
      const queuedSource = calls[1].job.source;
      calls[1].worker.onmessage!({ data: { id: calls[1].job.id } });
      await wait(() => latest?.error === true);
      const key = { documentId: 'worker-probe', source: thirdSource, selectionMap: false, readingChunks: true };
      const failureCached = !!markdownPreviews.get(key);
      latest!.retry();
      await wait(() => calls.length === 3);
      const retrying = { pending: latest?.pending, error: latest?.error };
      calls[2].worker.onmessage!({ data: { id: calls[2].job.id, result: { html: 'LATEST', toc: [], imagePaths: [] } } });
      await wait(() => latest?.result.html === 'LATEST' && !latest.pending && !latest.error);
      change!({ source: thirdSource, paused: true });
      await wait(() => committed?.paused === true);
      const pausedTerminated = calls[2].worker.terminated;
      change!({ source: thirdSource, paused: false });
      await wait(() => committed?.paused === false);
      const resumed = { posted: calls.length, pending: latest?.pending, html: latest?.result.html };
      return { first, stale, queuedLatest: queuedSource === thirdSource, failureCached, retrying, pausedTerminated, resumed,
        released: workers.every(worker => worker.terminated) };
    } finally {
      root.unmount();
      window.Worker = nativeWorker;
      window.setTimeout = nativeTimeout;
      window.clearTimeout = nativeClear;
    }
  }, previewModules);
  expect(observations.first).toEqual({ posted: 1, delayed: 0 });
  expect(observations.stale).toEqual({ posted: 1, delayed: 1, html: '' });
  expect(observations.queuedLatest).toBe(true);
  expect(observations.failureCached).toBe(false);
  expect(observations.retrying).toEqual({ pending: true, error: false });
  expect(observations.pausedTerminated).toBe(true);
  expect(observations.resumed).toEqual({ posted: 3, pending: false, html: 'LATEST' });
  expect(observations.released).toBe(true);
});

test('isolated new small-document render enters the cache after the library commit without reparsing', async ({ page }) => {
  await page.route('**/__preview-cache-test', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><div id="root"></div>',
  }));
  await page.goto(process.env.PREVIEW_CACHE_TEST_URL
    ? new URL('/__preview-cache-test', process.env.PREVIEW_CACHE_TEST_URL).href
    : '/__preview-cache-test');
  const reused = await page.evaluate(async ({ runtimeUrl, hookUrl, cacheUrl }) => {
    const { React, createRoot } = await import(/* @vite-ignore */ runtimeUrl) as typeof import('./support/hook-test-runtime');
    const { useMarkdownPreview, pruneMarkdownPreviews } = await import(/* @vite-ignore */ hookUrl) as typeof import('../hooks/use-markdown-preview');
    const { markdownPreviews } = await import(/* @vite-ignore */ cacheUrl) as typeof import('../lib/markdown-preview-cache');
    const key = { documentId: 'new-import', source: '# Imported', selectionMap: false, readingChunks: false };
    let observed: MarkdownPreviewResult | undefined;
    function Harness() {
      const preview = useMarkdownPreview(key.source, key.documentId);
      React.useEffect(() => { pruneMarkdownPreviews([key.documentId]); }, []);
      React.useEffect(() => { observed = preview.result; }, [preview.result]);
      return null;
    }
    const wait = (condition: () => boolean) => new Promise<void>((resolve, reject) => {
      const start = performance.now();
      const check = () => {
        if (condition()) resolve();
        else if (performance.now() - start > 5000) reject(new Error('Small preview cache timeout'));
        else setTimeout(check, 10);
      };
      check();
    });
    pruneMarkdownPreviews([]);
    const element = document.getElementById('root')!;
    const root = createRoot(element);
    root.render(React.createElement(Harness));
    await wait(() => !!observed && markdownPreviews.get(key) === observed);
    const original = observed;
    root.unmount();
    observed = undefined;
    const remount = createRoot(element);
    try {
      remount.render(React.createElement(Harness));
      await wait(() => !!observed);
      return observed === original;
    } finally { remount.unmount(); }
  }, previewModules);
  expect(reused).toBe(true);
});
