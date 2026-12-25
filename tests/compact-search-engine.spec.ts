import { test, expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { vitePath } from './support/vite-path';
import {
  CompactSearchClient, DEFAULT_MATCH_OPTIONS, expandReplacement, searchPreparedTarget, searchTarget,
  SEARCH_CANCELLED, SEARCH_TIMED_OUT, type SearchTarget, type SearchWorkerResponse, type SearchWorkerRequest,
} from '../lib/compact-search';
import { markdownSearchText } from '../lib/markdown-search-text';
import { renderDocument } from '../lib/markdown';

const target = (text: string, extra: Partial<SearchTarget> = {}): SearchTarget => ({ id: 'body:one', documentId: 'one', object: 'body', text, ...extra });
const ENGINE_URL = vitePath('lib/compact-search.ts');
const HOOK_URL = vitePath('hooks/use-compact-search-engine.ts');
const WORKER_URL = vitePath('lib/compact-search.worker.ts');

async function emptyBrowser(page: Page) {
  await page.route('**/__compact-search-engine-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><div id="root"></div></body></html>' }));
  await page.goto('/__compact-search-engine-test');
}

test('complete navigation exceeds 200 and preserves whitespace, casing, newlines and UTF-16 offsets', () => {
  const text = '😀İ A a\r\n word \n' + 'word '.repeat(351);
  const result = searchTarget(target(text), 'word');
  expect(result.total).toBe(352);
  expect(result.matches).toHaveLength(352);
  expect(result.matches[351].from).toBe(text.lastIndexOf('word'));
  expect(result.matches[0]).toMatchObject({ from: text.indexOf('word'), line: 2 });
  const spaced = 'word\n word \nword';
  expect(searchTarget(target(spaced), ' word ').matches.map(match => spaced.slice(match.from, match.to))).toEqual([' word ']);
  expect(searchTarget(target('😀İa A'), 'a').matches.map(match => match.from)).toEqual([3, 5]);
  expect(searchTarget(target('😀İa A'), 'A', { ...DEFAULT_MATCH_OPTIONS, caseSensitive: true }).matches.map(match => match.from)).toEqual([5]);
  expect(searchTarget(target('   '), ' ').total).toBe(3);
  expect(searchTarget(target('[.*]'), '[.*]').total).toBe(1);
  expect(searchTarget(target('x\rx\r\nx\nx'), 'x').matches.map(match => match.line)).toEqual([1, 2, 3, 4]);
});

test('Unicode whole words share English, Chinese, mixed numeric and hyphen boundaries', () => {
  const options = { ...DEFAULT_MATCH_OPTIONS, wholeWord: true };
  const text = 'cat scatter cat-dog 42 142 中文搜索 中文 hello世界 e\u0301clair éclair';
  expect(searchTarget(target(text), 'cat', options).total).toBe(2);
  expect(searchTarget(target(text), 'dog', options).total).toBe(1);
  expect(searchTarget(target(text), 'cat-dog', options).total).toBe(1);
  expect(searchTarget(target(text), '42', options).total).toBe(1);
  expect(searchTarget(target(text), '中文', options).total).toBe(2);
  expect(searchTarget(target(text), '中', options).total).toBe(0);
  expect(searchTarget(target(text), 'hello', options).total).toBe(1);
  expect(searchTarget(target(text), '世界', options).total).toBe(1);
  expect(searchTarget(target(text), 'e', options).total).toBe(0);
});

test('library renderer text excludes syntax, hidden URLs and pixels and keeps inline/block and raw line maps', () => {
  const source = '# Header\n\ncon**tin**uous [visible](https://hidden.invalid/path) ![pixel](image.png)\nnext &amp; `\\*`\n\n| a | b |\n|---|---|\n| cell | value |\n\n- [x] done\n- todo\n\n~~~text\n  code\nsecond\n~~~\n\n~~~mermaid\nhiddenDiagram\n~~~\n';
  const prepared = markdownSearchText(source);
  expect(prepared.text).toBe('Header\ncontinuous visible \nnext & \\*\na\nb\ncell\nvalue\n done\ntodo\n  code\nsecond\n');
  expect(searchPreparedTarget(target(source), prepared, 'continuous').matches[0].line).toBe(3);
  expect(searchPreparedTarget(target(source), prepared, 'next').matches[0].line).toBe(4);
  expect(searchPreparedTarget(target(source), prepared, 'cell').matches[0].line).toBe(8);
  expect(searchPreparedTarget(target(source), prepared, 'code').matches[0].line).toBe(14);
  expect(searchPreparedTarget(target(source), prepared, 'second').matches[0].line).toBe(15);
  for (const hidden of ['hidden.invalid', 'pixel', 'image.png', '**', 'hiddenDiagram', 'Headercontinuous'])
    expect(searchPreparedTarget(target(source), prepared, hidden).total).toBe(0);
  expect(searchPreparedTarget(target(source), prepared, 'Header\ncontinuous').total).toBe(1);
});

test('metadata and generated controls are excluded and rendered math is not duplicated by MathML', () => {
  const prepared = markdownSearchText('---\nhiddenMetadata: value\n---\n\n> [!NOTE]\n> useful **note**.\n\nMath $x^2$.\n\nFootnote[^one].\n\n[^one]: visible footnote\n');
  expect(prepared.text).not.toContain('hiddenMetadata');
  expect(prepared.text).not.toContain('Metadata');
  expect(prepared.text).not.toContain('NOTE');
  expect(prepared.text).not.toContain('↩');
  expect(prepared.text).toContain('useful note.');
  expect(searchPreparedTarget(target(''), prepared, 'useful').matches[0].line).toBe(6);
  expect(prepared.text).toContain('visible footnote');
  expect(prepared.text.match(/x/g)).toHaveLength(1);
});

test('library renderer index agrees with real DOM blocks, inline spans, code whitespace and controls', async ({ page }) => {
  await emptyBrowser(page);
  const source = '# Header\n\ncon**tin**uous [link](hidden.md) ![pixel](image.png)\nnext\n\n- [x] done\n- next item\n\n~~~text\n  code\nsecond\n~~~\n\nAfter code\n\n~~~text\n   \n~~~\n\nEnd\n\nMath $x^2$.';
  const library = markdownSearchText(source);
  const rendered = [renderDocument(source).html, renderDocument(source, undefined, true).html];
  const results = await page.evaluate(async ({ htmls, moduleUrl }) => {
    const { indexBodyText, bodyMatchRange } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/dom-find-text');
    const root = document.getElementById('root')!;
    return htmls.map(html => {
      root.innerHTML = html;
      const index = indexBodyText(root);
      const from = index.text.indexOf('continuous');
      return { text: index.text, chapters: index.chapters, rangeText: bodyMatchRange(index, from, from + 10)?.toString() };
    });
  }, { htmls: rendered, moduleUrl: vitePath('lib/dom-find-text.ts') });
  for (const result of results) {
    expect(result.text).toBe(library.text);
    expect(result.chapters).toEqual(library.chapters);
    expect(result.rangeText).toBe('continuous');
  }
});

test('regular expressions report syntax/budget failures and replacement captures preserve CodeMirror behavior', () => {
  const options = { ...DEFAULT_MATCH_OPTIONS, regexp: true };
  expect(searchTarget(target('a'), '[', options).error).toContain('正则表达式无效');
  const result = searchTarget(target('hello 42'), '(?<word>hello) (\\d+)', options);
  expect(result.matches[0].captures).toEqual(['hello 42', 'hello', '42']);
  expect(expandReplacement(result.matches[0], '${word}-$<word>-$2-$&-$$-$99-$0-$12\\n')).toBe('hello-hello-42-hello 42-$-$99-$0-hello2\n');
  expect(searchTarget(target('😀a'), '(?=.)', options).matches.map(match => match.from)).toEqual([0, 2]);
  expect(searchTarget(target('start\nstart'), '^start$', options).matches.map(match => match.from)).toEqual([0, 6]);
  expect(searchPreparedTarget(target('a'), { text: 'a' }, 'a', DEFAULT_MATCH_OPTIONS, -1).error).toBe(SEARCH_TIMED_OUT);
  expect(searchTarget(target('a'), 'x'.repeat(2049), options).error).toContain('2048');
  expect(searchTarget(target('x'.repeat(2_000_001)), 'x', options).error).toContain('2,000,000');
});

test('client creates no idle Worker, sends deltas, terminates cancellation and ignores obsolete messages', async () => {
  type FakeWorker = {
    onmessage: ((event: MessageEvent<SearchWorkerResponse>) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    onmessageerror: ((event: MessageEvent) => void) | null;
    postMessage: (message: SearchWorkerRequest) => void;
    terminate: () => void;
    messages: SearchWorkerRequest[];
    terminated: boolean;
  };
  const workers: FakeWorker[] = [];
  const client = new CompactSearchClient(() => {
    const worker: FakeWorker = { onmessage: null, onerror: null, onmessageerror: null, messages: [], terminated: false,
      postMessage(message) { this.messages.push(message); }, terminate() { this.terminated = true; } };
    workers.push(worker);
    return worker;
  });
  const states: { pending: boolean; error: string | null; results: unknown[] }[] = [];
  client.search([target('first')], '', DEFAULT_MATCH_OPTIONS, state => states.push(state));
  expect(workers).toHaveLength(0);
  client.search([target('first')], 'first', DEFAULT_MATCH_OPTIONS, state => states.push(state), true);
  await expect.poll(() => workers.length).toBe(1);
  const first = workers[0], firstRequest = first.messages[0];
  first.onmessage?.(new MessageEvent<SearchWorkerResponse>('message', { data: { id: firstRequest.id, results: [], error: null, cacheKeys: ['body:one'] } }));
  client.search([target('first')], 'other', DEFAULT_MATCH_OPTIONS, state => states.push(state), true);
  await expect.poll(() => first.messages.length).toBe(2);
  expect(first.messages[1].updates).toEqual([]);
  const obsolete = first.onmessage;
  client.search([target('second')], 'second', DEFAULT_MATCH_OPTIONS, state => states.push(state), true);
  expect(first.terminated).toBe(true);
  await expect.poll(() => workers.length).toBe(2);
  const second = workers[1];
  expect(second.messages[0].updates.map(entry => entry.text)).toEqual(['second']);
  const count = states.length;
  obsolete?.(new MessageEvent<SearchWorkerResponse>('message', { data: { id: first.messages[1].id, results: [], error: 'obsolete', cacheKeys: [] } }));
  expect(states).toHaveLength(count);
  client.cancel();
  expect(second.terminated).toBe(true);
  expect(states.at(-1)?.error).toBe(SEARCH_CANCELLED);
  client.stop();
});

test('real Worker supports complete results, Markdown cache deltas, invalid-regexp recovery and bounded idle cache', async ({ page }) => {
  await emptyBrowser(page);
  const result = await page.evaluate(async workerUrl => {
    const worker = new Worker(workerUrl, { type: 'module' });
    const send = (message: SearchWorkerRequest) => new Promise<SearchWorkerResponse>((resolve, reject) => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => reject(new Error(event.message));
      worker.postMessage(message);
    });
    const options = { caseSensitive: false, wholeWord: false, regexp: false };
    const markdown: SearchTarget = { id: 'one', documentId: 'one', object: 'body', markdown: true, text: '# Header\n\n' + 'visible '.repeat(321) + '[link](https://hidden.invalid)' };
    const first = await send({ id: 1, targets: ['one'], updates: [markdown], remove: [], query: 'visible', options });
    const second = await send({ id: 2, targets: ['one'], updates: [], remove: [], query: 'hidden.invalid', options });
    const invalid = await send({ id: 3, targets: ['one'], updates: [], remove: [], query: '[', options: { ...options, regexp: true } });
    const recovered = await send({ id: 4, targets: ['one'], updates: [{ ...markdown, text: '# New\n\nchanged' }], remove: [], query: 'changed', options });
    const updates: SearchTarget[] = Array.from({ length: 140 }, (_, index) => ({ id: `many:${index}`, documentId: String(index), object: 'source', text: 'x' }));
    const bounded = await send({ id: 5, targets: updates.map(entry => entry.id), updates, remove: ['one'], query: 'x', options });
    worker.terminate();
    return { first, second, invalid, recovered, bounded };
  }, WORKER_URL);
  expect(result.first.results[0].total).toBe(321);
  expect(result.first.results[0].matches).toHaveLength(321);
  expect(result.second.results[0].total).toBe(0);
  expect(result.invalid.error).toContain('正则表达式无效');
  expect(result.recovered.results[0].matches[0].line).toBe(3);
  expect(result.bounded.results).toHaveLength(140);
  expect(result.bounded.cacheKeys).toHaveLength(128);
});

test('real busy regexp is terminated on query change and watchdog, and search remains usable', async ({ page }) => {
  await emptyBrowser(page);
  const result = await page.evaluate(async engineUrl => {
    const engine = await import(/* @vite-ignore */ engineUrl) as typeof import('../lib/compact-search');
    const events: string[] = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) { super(url, options); events.push('create'); }
      terminate() { events.push('terminate'); super.terminate(); }
    };
    const client = new engine.CompactSearchClient();
    const options = { ...engine.DEFAULT_MATCH_OPTIONS, regexp: true };
    const entry: SearchTarget = { id: 'source', documentId: 'one', object: 'source', text: 'a'.repeat(120_000) + '!' };
    client.search([entry], '(a+)+$', options, () => {}, true);
    await new Promise(resolve => setTimeout(resolve, 350));
    const changed = await new Promise<import('../lib/compact-search').SearchEngineState>(resolve => {
      client.search([{ ...entry, text: 'latest latest' }], 'latest', engine.DEFAULT_MATCH_OPTIONS, state => { if (!state.pending) resolve(state); }, true);
    });
    const timeout = await new Promise<import('../lib/compact-search').SearchEngineState>(resolve => {
      client.search([entry], '(a+)+$', options, state => { if (!state.pending) resolve(state); }, true);
    });
    client.stop();
    window.Worker = NativeWorker;
    return { changed, timeout, events };
  }, ENGINE_URL);
  expect(result.changed.results[0].total).toBe(2);
  expect(result.timeout.error).toBe(SEARCH_TIMED_OUT);
  expect(result.events.filter(event => event === 'create').length).toBe(result.events.filter(event => event === 'terminate').length);
});

test('megabyte Markdown stays off the main thread and can reuse a prepared whole-word index', async ({ page }) => {
  await emptyBrowser(page);
  const result = await page.evaluate(async workerUrl => {
    const worker = new Worker(workerUrl, { type: 'module' });
    const send = (message: SearchWorkerRequest) => new Promise<SearchWorkerResponse>((resolve, reject) => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => reject(new Error(event.message));
      worker.postMessage(message);
    });
    const options = { caseSensitive: false, wholeWord: false, regexp: false };
    const text = 'paragraph body '.repeat(70_000) + '\n\ntail **word**';
    const started = performance.now();
    const first = await send({ id: 1, targets: ['large'], updates: [{ id: 'large', documentId: 'large', object: 'body', markdown: true, text }], remove: [], query: 'tail word', options });
    const firstMs = performance.now() - started;
    const wholeStarted = performance.now();
    const second = await send({ id: 2, targets: ['large'], updates: [], remove: [], query: 'tail', options: { ...options, wholeWord: true } });
    const wholeMs = performance.now() - wholeStarted;
    const cachedStarted = performance.now();
    const third = await send({ id: 3, targets: ['large'], updates: [], remove: [], query: 'word', options: { ...options, wholeWord: true } });
    const cachedMs = performance.now() - cachedStarted;
    worker.terminate();
    return { size: text.length, first, second, third, firstMs, wholeMs, cachedMs };
  }, WORKER_URL);
  expect(result.size).toBeGreaterThan(1_000_000);
  expect(result.first.error).toBeNull();
  expect(result.first.results[0].total).toBe(1);
  expect(result.second.error).toBeNull();
  expect(result.second.results[0].total).toBe(1);
  expect(result.third.error).toBeNull();
  expect(result.third.results[0].total).toBe(1);
  const timing = JSON.stringify({ size: result.size, firstMs: result.firstMs, wholeMs: result.wholeMs, cachedMs: result.cachedMs }, null, 2);
  await writeFile(test.info().outputPath('megabyte-timing.json'), timing);
  await test.info().attach('megabyte-search-timing', { body: timing, contentType: 'application/json' });
});

test('hook remains lazy in StrictMode, reuses one Worker and releases it on clear, disable and unmount', async ({ page }) => {
  await emptyBrowser(page);
  const result = await page.evaluate(async ({ engineUrl, hookUrl, runtimeUrl }) => {
    const { React, createRoot } = await import(/* @vite-ignore */ runtimeUrl) as typeof import('./support/hook-test-runtime');
    const { useCompactSearchEngine } = await import(/* @vite-ignore */ hookUrl) as typeof import('../hooks/use-compact-search-engine');
    const { DEFAULT_MATCH_OPTIONS } = await import(/* @vite-ignore */ engineUrl) as typeof import('../lib/compact-search');
    const events: string[] = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) { super(url, options); events.push('create'); }
      terminate() { events.push('terminate'); super.terminate(); }
    };
    let setInput: React.Dispatch<React.SetStateAction<{ query: string; enabled: boolean }>>;
    let latest: ReturnType<typeof useCompactSearchEngine>;
    const nextState = (condition: () => boolean) => new Promise<void>((resolve, reject) => {
      const started = performance.now();
      const check = () => { if (condition()) resolve(); else if (performance.now() - started > 8000) reject(new Error('hook state timeout')); else setTimeout(check, 10); };
      check();
    });
    function Harness() {
      const [input, changeInput] = React.useState({ query: '', enabled: true });
      const state = useCompactSearchEngine([{ id: 'body', documentId: 'one', object: 'body', text: 'one two one' }], input.query, { ...DEFAULT_MATCH_OPTIONS }, input.enabled);
      React.useEffect(() => { setInput = changeInput; latest = state; }, [state]);
      return React.createElement('div', {}, String(state.pending));
    }
    const root = createRoot(document.getElementById('root')!);
    root.render(React.createElement(React.StrictMode, {}, React.createElement(Harness)));
    await nextState(() => !!setInput);
    await new Promise(resolve => setTimeout(resolve, 160));
    const idleWorkers = events.length;
    setInput!({ query: 'one', enabled: true });
    await nextState(() => latest?.results[0]?.total === 2);
    const firstWorkers = events.filter(event => event === 'create').length;
    setInput!({ query: 'two', enabled: true });
    await nextState(() => latest?.results[0]?.total === 1);
    const reusedWorkers = events.filter(event => event === 'create').length;
    setInput!({ query: '', enabled: true });
    await nextState(() => latest?.pending === false && events.includes('terminate'));
    setInput!({ query: 'one', enabled: false });
    await new Promise(resolve => setTimeout(resolve, 160));
    const disabledWorkers = events.filter(event => event === 'create').length;
    setInput!({ query: 'one', enabled: true });
    await nextState(() => latest?.results[0]?.total === 2);
    root.unmount();
    window.Worker = NativeWorker;
    return { idleWorkers, firstWorkers, reusedWorkers, disabledWorkers, events };
  }, { engineUrl: ENGINE_URL, hookUrl: HOOK_URL, runtimeUrl: vitePath('tests/support/hook-test-runtime.ts') });
  expect(result.idleWorkers).toBe(0);
  expect(result.firstWorkers).toBe(1);
  expect(result.reusedWorkers).toBe(1);
  expect(result.disabledWorkers).toBe(1);
  expect(result.events.filter(event => event === 'create').length).toBe(result.events.filter(event => event === 'terminate').length);
});
