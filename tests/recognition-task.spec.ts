import path from 'node:path';
import { test, expect } from '@playwright/test';

const files = ['lib/recognition-task-store.ts', 'lib/recognition-task-runner.ts', 'tests/support/recognition-task-fixture.ts',
  'lib/document-intelligence.ts', 'lib/structured-draft-store.ts'].map(file => '/@fs/' + path.resolve(file).replace(/\\/g, '/'));
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
});

test('partial recognition persists blank/success pages; explicit retry processes only the failed page and keeps manual drafts unchanged', async ({ page }) => {
  const result = await page.evaluate(async files => {
    const storage = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/recognition-task-store');
    const runner = await import(/* @vite-ignore */ files[1]) as typeof import('../lib/recognition-task-runner');
    const fixture = await import(/* @vite-ignore */ files[2]) as typeof import('./support/recognition-task-fixture');
    const intelligence = await import(/* @vite-ignore */ files[3]) as typeof import('../lib/document-intelligence');
    const drafts = await import(/* @vite-ignore */ files[4]) as typeof import('../lib/structured-draft-store');
    const manual = await drafts.openStructuredDraftStore('malo-structured-sample-task-isolation');
    const snapshot: import('../lib/structured-draft-store').DraftSnapshot = {
      content: { schema: 1, materialId: 'material-1', blocks: [{ id: 'manual', kind: 'paragraph', text: '人工稿，必须保留', provenance: 'manual', sources: [], review: 'reviewed' }] }, sources: [], resourceIds: [],
    };
    const created = await manual.putWorking('manual', 'material-1', 0, snapshot, [], 1);
    const saved = await manual.commit(created.id, created.revision, 2);
    snapshot.content.blocks.push({ ...snapshot.content.blocks[0], id: 'new', kind: 'paragraph', text: '未保存的人工修改' });
    await manual.putWorking(saved.id, saved.materialId, saved.revision, snapshot, [], 3);
    const before = await manual.exportBackup();
    const store = await storage.openRecognitionTaskStore('malo-recognition-sample-partial'); const spec = fixture.taskSpec();
    await store.create('task', spec, 1); const calls: number[] = []; let closes = 0;
    const partial = await runner.runRecognitionTask({ store, taskId: 'task', source: spec.source, backend: {
      async processPage(request) { calls.push(request.pageIndex); if (request.pageIndex === 2) throw new Error('fixture-page-failed'); return fixture.taskPage(request, request.pageIndex === 1); },
      async close() { closes++; },
    }, onCheckpoint() { throw new Error('observer-failure'); } });
    const originalIds = partial.pages.map(page => page.resultId); store.close();
    const reopened = await storage.openRecognitionTaskStore('malo-recognition-sample-partial');
    const noRetryCalls: number[] = [];
    const stillPartial = await runner.runRecognitionTask({ store: reopened, taskId: 'task', source: spec.source, backend: {
      async processPage(request) { noRetryCalls.push(request.pageIndex); return fixture.taskPage(request); }, async close() {},
    } });
    const retryCalls: number[] = [];
    const complete = await runner.runRecognitionTask({ store: reopened, taskId: 'task', source: spec.source, retryFailed: true, backend: {
      async processPage(request) { retryCalls.push(request.pageIndex); return fixture.taskPage(request); }, async close() {},
    } });
    const pages = await Promise.all(complete.pages.map(page => reopened.result('task', page.pageIndex)));
    const draft = intelligence.draftFromRecognition(pages.filter((page): page is import('../lib/document-intelligence').RecognitionPage => !!page));
    const after = await manual.exportBackup(); manual.close(); reopened.close();
    return { partial, calls, closes, stillPartial, noRetryCalls, retryCalls, complete, originalIds, draft, before, after };
  }, files);
  expect(result.calls).toEqual([0, 1, 2]); expect(result.closes).toBe(1);
  expect(result.partial.state).toBe('partial'); expect(result.partial.pages.map(page => page.state)).toEqual(['complete', 'blank', 'failed']);
  expect(result.noRetryCalls).toEqual([]); expect(result.stillPartial.state).toBe('partial'); expect(result.retryCalls).toEqual([2]);
  expect(result.complete.state).toBe('completed'); expect(result.complete.pages.map(page => page.attempts)).toEqual([1, 1, 2]);
  expect(result.complete.pages.slice(0, 2).map(page => page.resultId)).toEqual(result.originalIds.slice(0, 2));
  expect(result.draft.blocks.map(block => block.kind === 'paragraph' && block.text)).toEqual(['第 1 页 😀', '第 3 页 😀']);
  expect(result.after).toEqual(result.before);
});

test('cancellation discards late results, stops pending pages, prevents concurrent windows and holds the engine lock until cleanup', async ({ page }) => {
  const result = await page.evaluate(async files => {
    const storage = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/recognition-task-store');
    const runner = await import(/* @vite-ignore */ files[1]) as typeof import('../lib/recognition-task-runner');
    const fixture = await import(/* @vite-ignore */ files[2]) as typeof import('./support/recognition-task-fixture');
    const first = await storage.openRecognitionTaskStore('malo-recognition-sample-cancel'); const second = await storage.openRecognitionTaskStore(first.databaseName);
    const spec = fixture.taskSpec(); await first.create('task', spec, 1); await first.create('other-task', spec, 1);
    const controller = new AbortController(); const calls: number[] = []; let late: import('../lib/recognition-task-runner').RecognitionPageRequest;
    let started!: () => void; const starting = new Promise<void>(resolve => { started = resolve; });
    let closing!: () => void; const cleanupStarted = new Promise<void>(resolve => { closing = resolve; });
    let release!: () => void; const cleanup = new Promise<void>(resolve => { release = resolve; });
    let lateResult!: (page: import('../lib/document-intelligence').RecognitionPage) => void;
    const run = runner.runRecognitionTask({ store: first, taskId: 'task', source: spec.source, signal: controller.signal, backend: {
      async processPage(request) {
        calls.push(request.pageIndex); if (request.pageIndex === 0) return fixture.taskPage(request);
        late = request; started(); return new Promise(resolve => { lateResult = resolve; });
      }, async close() { closing(); await cleanup; lateResult(fixture.taskPage(late)); },
    } });
    await starting;
    async function attempt(taskId: string) {
      try { await runner.runRecognitionTask({ store: second, taskId, source: spec.source, backend: {
        async processPage(request) { return fixture.taskPage(request); }, async close() {},
      } }); return 'unexpected-success'; } catch (error) { return (error as Error).message; }
    }
    const duplicate = await attempt('task'); const other = await attempt('other-task');
    controller.abort(); await cleanupStarted;
    const duringCleanup = await attempt('other-task'); const cancelledBeforeCleanup = await second.get('task');
    release(); const cancelled = await run; const discarded = await second.cached(spec, 1);
    const retryCalls: number[] = [];
    const resumed = await runner.runRecognitionTask({ store: second, taskId: 'task', source: spec.source, backend: {
      async processPage(request) { retryCalls.push(request.pageIndex); return fixture.taskPage(request); }, async close() {},
    } });
    first.close(); second.close(); return { calls, duplicate, other, duringCleanup, cancelledBeforeCleanup, cancelled, discarded, retryCalls, resumed };
  }, files);
  expect(result.calls).toEqual([0, 1]); expect(result.duplicate).toBe('recognition-task-busy'); expect(result.other).toBe('recognition-engine-busy');
  expect(result.duringCleanup).toBe('recognition-engine-busy'); expect(result.cancelledBeforeCleanup!.state).toBe('cancelled');
  expect(result.cancelled.pages.map(page => page.state)).toEqual(['complete', 'pending', 'pending']); expect(result.discarded).toBeUndefined();
  expect(result.retryCalls).toEqual([1, 2]); expect(result.resumed.state).toBe('completed');
});

test('reopening an interrupted run never auto-starts; explicit resume skips durable pages and exact cache excludes changed source/profile/options', async ({ page }) => {
  await page.evaluate(async files => {
    const storage = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/recognition-task-store');
    const fixture = await import(/* @vite-ignore */ files[2]) as typeof import('./support/recognition-task-fixture');
    const store = await storage.openRecognitionTaskStore('malo-recognition-sample-interrupted'); const spec = fixture.taskSpec();
    let task = await store.create('task', spec, 1);
    task = await store.begin('task', task.revision, 'lost-process', { retryFailed: false, resumeInterrupted: false }, 2);
    task = await store.claim('task', task.revision, 'lost-process', 0, 3);
    task = await store.checkpoint('task', task.revision, 'lost-process', fixture.taskPage({ taskId: 'task', resultId: 'durable-result', pageIndex: 0, spec }), 4);
    await store.claim('task', task.revision, 'lost-process', 1, 5); store.close();
  }, files);
  await page.reload();
  const result = await page.evaluate(async files => {
    const storage = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/recognition-task-store');
    const runner = await import(/* @vite-ignore */ files[1]) as typeof import('../lib/recognition-task-runner');
    const fixture = await import(/* @vite-ignore */ files[2]) as typeof import('./support/recognition-task-fixture');
    const store = await storage.openRecognitionTaskStore('malo-recognition-sample-interrupted'); const spec = fixture.taskSpec(); const before = await store.get('task');
    const calls: number[] = []; const backend = () => ({ async processPage(request: import('../lib/recognition-task-runner').RecognitionPageRequest) { calls.push(request.pageIndex); return fixture.taskPage(request); }, async close() {} });
    async function errorOf(operation: Promise<unknown>) { try { await operation; return 'unexpected-success'; } catch (error) { return (error as Error).message; } }
    const withoutResume = await errorOf(runner.runRecognitionTask({ store, taskId: 'task', source: spec.source, backend: backend() }));
    const stale = await errorOf(runner.runRecognitionTask({ store, taskId: 'task', source: { ...spec.source, byteVersion: 'b'.repeat(64) }, resumeInterrupted: true, backend: backend() }));
    const complete = await runner.runRecognitionTask({ store, taskId: 'task', source: spec.source, resumeInterrupted: true, backend: backend() });
    const resumeCalls = [...calls]; calls.length = 0;
    await store.create('cached', spec, 6);
    const cached = await runner.runRecognitionTask({ store, taskId: 'cached', source: spec.source, backend: backend() });
    const cacheCalls = [...calls];
    const changed = await Promise.all([
      store.cached({ ...spec, source: { ...spec.source, byteVersion: 'b'.repeat(64) } }, 0),
      store.cached({ ...spec, optionsVersion: 'options-2' }, 0),
      store.cached({ ...spec, engines: { ocr: { ...spec.engines.ocr, modelVersion: 'new-model' } } }, 0),
      store.cached({ ...spec, materialId: 'another-material' }, 0),
    ]);
    // A selected-page task in a long book does not pretend the entire book was
    // processed or reject it solely because unselected pages exceed the budget.
    const longSpec = { ...spec, pageCount: 5000, selectedPages: [4000] };
    await store.create('long-book-selection', longSpec, 7); calls.length = 0;
    const longSelection = await runner.runRecognitionTask({ store, taskId: 'long-book-selection', source: spec.source, backend: backend() });
    const longCalls = [...calls];
    store.close(); return { before, withoutResume, stale, complete, resumeCalls, cached, cacheCalls, changed, longSelection, longCalls };
  }, files);
  expect(result.before!.state).toBe('running'); expect(result.withoutResume).toBe('recognition-resume-required'); expect(result.stale).toBe('recognition-source-changed');
  expect(result.resumeCalls).toEqual([1, 2]); expect(result.complete.pages[0].resultId).toBe('durable-result');
  expect(result.cacheCalls).toEqual([]); expect(result.cached.pages.map(page => page.resultId)).toEqual(result.complete.pages.map(page => page.resultId));
  expect(result.changed.every(page => page === undefined)).toBe(true);
  expect(result.longCalls).toEqual([4000]); expect(result.longSelection.spec.pageCount).toBe(5000); expect(result.longSelection.pages).toHaveLength(1);
});

test('checkpoint writes are atomic, stale ownership/results are refused, and two connections cannot claim the same revision', async ({ page }) => {
  const result = await page.evaluate(async files => {
    const storage = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/recognition-task-store');
    const fixture = await import(/* @vite-ignore */ files[2]) as typeof import('./support/recognition-task-fixture');
    const first = await storage.openRecognitionTaskStore('malo-recognition-sample-atomic'); const second = await storage.openRecognitionTaskStore(first.databaseName);
    const spec = fixture.taskSpec(); let task = await first.create('task', spec, 1);
    task = await first.begin('task', task.revision, 'run', { retryFailed: false, resumeInterrupted: false }, 2);
    const attempts = await Promise.allSettled([first.claim('task', task.revision, 'run', 0, 3), second.claim('task', task.revision, 'run', 0, 3)]);
    task = (await first.get('task'))!; const candidate = fixture.taskPage({ taskId: 'task', resultId: 'result', pageIndex: 0, spec });
    async function errorOf(operation: Promise<unknown>) { try { await operation; return 'unexpected-success'; } catch (error) { return (error as Error).message; } }
    const staleOwner = await errorOf(first.checkpoint('task', task.revision, 'old-run', candidate, 4));
    const mismatch = await errorOf(first.checkpoint('task', task.revision, 'run', { ...candidate, engine: { ...candidate.engine, modelVersion: 'other' } }, 4));
    const huge = structuredClone(candidate); huge.rawText = '字'.repeat(200_000); huge.blocks[0].range!.length = huge.rawText.length;
    const budget = await errorOf(first.checkpoint('task', task.revision, 'run', huge, 4));
    const put = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'put')!.value as IDBObjectStore['put'];
    IDBObjectStore.prototype.put = function (...args) { if (this.name === 'tasks') throw new DOMException('fixture-quota', 'QuotaExceededError'); return put.apply(this, args); };
    let quota: string; try { quota = await errorOf(first.checkpoint('task', task.revision, 'run', candidate, 4)); } finally { IDBObjectStore.prototype.put = put; }
    const afterFailure = await first.get('task'); const leaked = await first.cached(spec, 0);
    const success = await first.checkpoint('task', task.revision, 'run', candidate, 5);
    const actual = await first.result('task', 0);
    first.close(); second.close(); return { attempts: attempts.map(result => result.status === 'fulfilled' ? 'claimed' : (result.reason as Error).message), task, staleOwner, mismatch, budget, quota, afterFailure, leaked, success, actual };
  }, files);
  expect(result.attempts.sort()).toEqual(['claimed', 'recognition-revision-conflict']); expect(result.staleOwner).toBe('recognition-run-conflict');
  expect(result.mismatch).toBe('recognition-task-result-mismatch'); expect(result.quota).toBe('fixture-quota'); expect(result.afterFailure).toEqual(result.task);
  expect(result.budget).toBe('recognition-result-budget');
  expect(result.leaked).toBeUndefined(); expect(result.actual!.id).toBe('result'); expect(result.success.pages[0].state).toBe('complete');
});

test('a wrong-source result fails only its page; invalid setup still closes the run resources', async ({ page }) => {
  const result = await page.evaluate(async files => {
    const storage = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/recognition-task-store');
    const runner = await import(/* @vite-ignore */ files[1]) as typeof import('../lib/recognition-task-runner');
    const fixture = await import(/* @vite-ignore */ files[2]) as typeof import('./support/recognition-task-fixture');
    const store = await storage.openRecognitionTaskStore('malo-recognition-sample-wrong-result'); const spec = fixture.taskSpec();
    await store.create('task', spec, 1); let closes = 0;
    const task = await runner.runRecognitionTask({ store, taskId: 'task', source: spec.source, backend: {
      async processPage(request) { const page = fixture.taskPage(request); if (request.pageIndex === 0) page.engine.modelVersion = 'wrong-model'; return page; },
      async close() { closes++; },
    } });
    const rejected = await store.cached(spec, 0); let setup: string;
    try { await runner.runRecognitionTask({ store, taskId: 'task', source: { ...spec.source, byteVersion: 'invalid' }, backend: {
      async processPage(request) { return fixture.taskPage(request); }, async close() { closes++; },
    } }); setup = 'unexpected-success'; } catch (error) { setup = (error as Error).message; }
    store.close(); return { task, rejected, setup, closes };
  }, files);
  expect(result.task.state).toBe('partial'); expect(result.task.pages.map(page => page.state)).toEqual(['failed', 'complete', 'complete']);
  expect(result.task.pages[0].errorCode).toBe('recognition-task-result-mismatch'); expect(result.rejected).toBeUndefined();
  expect(result.setup).toBe('invalid-source-hash'); expect(result.closes).toBe(2);
});
