import { validateRecognitionPage, validateSourceVersion, type RecognitionPage, type SourceVersion } from './document-intelligence';

type Engine = RecognitionPage['engine'];
export type RecognitionTaskSpec = {
  materialId: string; source: SourceVersion; pageCount: number; selectedPages: number[];
  optionsVersion: string; engines: { ocr: Engine; digitalText?: Engine };
};
export type RecognitionTask = {
  schema: 1; id: string; revision: number; spec: RecognitionTaskSpec;
  state: 'ready' | 'running' | 'completed' | 'partial' | 'cancelled' | 'interrupted';
  runId: string | null;
  pages: { pageIndex: number; state: 'pending' | 'running' | 'complete' | 'blank' | 'failed';
    attempts: number; resultId: string | null; errorCode: string | null }[];
  createdAt: number; updatedAt: number;
};
type CachedPage = { key: string; page: RecognitionPage };
const MAX_PAGES = 2000; // Bounded representative slice; not the final library limit.
const MAX_TASKS = 64;
const MAX_CACHED_PAGES = 256;
const MAX_CACHED_PAGE_BYTES = 512 * 1024; // <=128 MiB of serialized candidate payloads.
function fail(code: string): never { throw new Error(code); }
function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 200) fail('invalid-recognition-task-id');
}
function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): asserts value is number {
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) fail('invalid-recognition-task-integer');
}
function time(value: number) { if (!Number.isFinite(value) || value < 0) fail('invalid-recognition-task-time'); }
function engine(value: Engine) { if (!value) fail('missing-recognition-task-engine'); id(value.id); id(value.version); id(value.modelVersion); }
export function validateTaskSpec(spec: RecognitionTaskSpec) {
  if (!spec) fail('missing-recognition-task-spec');
  id(spec.materialId); validateSourceVersion(spec.source); id(spec.optionsVersion);
  integer(spec.pageCount, 1); engine(spec.engines?.ocr);
  if (spec.engines.digitalText) engine(spec.engines.digitalText);
  if (!Array.isArray(spec.selectedPages) || !spec.selectedPages.length || spec.selectedPages.length > Math.min(MAX_PAGES, spec.pageCount)) fail('invalid-recognition-selection');
  const seen = new Set<number>();
  for (const page of spec.selectedPages) {
    integer(page, 0, spec.pageCount - 1);
    if (seen.has(page)) fail('duplicate-recognition-selection');
    seen.add(page);
  }
}
function sourceMatches(a: SourceVersion, b: SourceVersion) {
  return a.sourceId === b.sourceId && a.byteVersion === b.byteVersion && a.byteLength === b.byteLength;
}
export function validateTaskResult(spec: RecognitionTaskSpec, page: RecognitionPage) {
  validateRecognitionPage(page);
  const expected = page.method === 'ocr' ? spec.engines.ocr : spec.engines.digitalText;
  if (!sourceMatches(spec.source, page.source) || page.materialId !== spec.materialId || page.optionsVersion !== spec.optionsVersion ||
      !spec.selectedPages.includes(page.pageIndex) || !expected || (['id', 'version', 'modelVersion'] as const).some(key => expected[key] !== page.engine[key]) ||
      !['complete', 'blank'].includes(page.state)) fail('recognition-task-result-mismatch');
}
// Explicit ordered fields: object property order must not change cache identity.
function cacheKey(spec: RecognitionTaskSpec, pageIndex: number) {
  const tuple = (value?: Engine) => value ? [value.id, value.version, value.modelVersion] : null;
  return JSON.stringify([1, spec.materialId, spec.source.sourceId, spec.source.byteVersion, spec.source.byteLength,
    spec.pageCount, pageIndex, spec.optionsVersion, tuple(spec.engines.ocr), tuple(spec.engines.digitalText)]);
}
export function validateRecognitionTask(task: RecognitionTask) {
  if (!task || task.schema !== 1) fail('invalid-recognition-task');
  id(task.id); integer(task.revision, 1); validateTaskSpec(task.spec); time(task.createdAt); time(task.updatedAt);
  if (!['ready', 'running', 'completed', 'partial', 'cancelled', 'interrupted'].includes(task.state) ||
      !Array.isArray(task.pages) || task.pages.length !== task.spec.selectedPages.length) fail('invalid-recognition-task-state');
  if (task.state === 'running') id(task.runId); else if (task.runId !== null) fail('invalid-recognition-task-owner');
  const seen = new Set<number>(); let running = 0;
  for (const page of task.pages) {
    integer(page.pageIndex, 0, task.spec.pageCount - 1); integer(page.attempts, 0);
    if (seen.has(page.pageIndex) || !task.spec.selectedPages.includes(page.pageIndex) ||
        !['pending', 'running', 'complete', 'blank', 'failed'].includes(page.state)) fail('invalid-recognition-checkpoint');
    seen.add(page.pageIndex);
    if (page.state === 'complete' || page.state === 'blank') { id(page.resultId); if (page.errorCode !== null) fail('invalid-recognition-checkpoint'); }
    else if (page.resultId !== null) fail('invalid-recognition-checkpoint');
    if (page.state === 'failed') id(page.errorCode); else if (page.errorCode !== null) fail('invalid-recognition-checkpoint');
    if (page.state === 'running') running++;
  }
  if (running > 1 || (task.state !== 'running' && running) ||
      (task.state === 'completed' && task.pages.some(page => !['complete', 'blank'].includes(page.state)))) fail('invalid-recognition-task-state');
}
function request<T>(operation: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => { operation.onsuccess = () => resolve(operation.result); operation.onerror = () => reject(operation.error); });
}
function finished(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error ?? new Error('recognition-transaction-aborted'));
    transaction.onerror = () => {};
  });
}

// Machine candidates/checkpoints only. This isolated store has no API to write
// human drafts, the current Malo library, original bytes or external files.
export async function openRecognitionTaskStore(databaseName: string) {
  id(databaseName);
  if (!databaseName.startsWith('malo-recognition-sample-')) fail('recognition-store-not-integrated');
  const opening = indexedDB.open(databaseName, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore('tasks', { keyPath: 'id' });
    opening.result.createObjectStore('results', { keyPath: 'key' }).createIndex('resultId', 'page.id', { unique: true });
  };
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    let abandoned = false;
    opening.onsuccess = () => { if (abandoned) opening.result.close(); else resolve(opening.result); };
    opening.onerror = () => reject(opening.error);
    opening.onblocked = () => { abandoned = true; reject(new Error('recognition-database-blocked')); };
  });
  database.onversionchange = () => database.close();
  async function read<T>(store: string, key: string): Promise<T | undefined> {
    const transaction = database.transaction(store, 'readonly'); const done = finished(transaction);
    const value = await request<T | undefined>(transaction.objectStore(store).get(key)); await done; return value;
  }
  async function mutate(taskId: string, expectedRevision: number, now: number,
    change: (current?: RecognitionTask) => RecognitionTask, candidate?: RecognitionPage) {
    id(taskId); integer(expectedRevision, 0); time(now);
    const captured = candidate && structuredClone(candidate);
    if (captured) validateRecognitionPage(captured);
    if (captured && new TextEncoder().encode(JSON.stringify(captured)).byteLength > MAX_CACHED_PAGE_BYTES) fail('recognition-result-budget');
    const transaction = database.transaction(['tasks', 'results'], 'readwrite'); const done = finished(transaction);
    let next: RecognitionTask;
    try {
      const tasks = transaction.objectStore('tasks');
      const current = await request<RecognitionTask | undefined>(tasks.get(taskId));
      if (current) validateRecognitionTask(current);
      if ((current?.revision ?? 0) !== expectedRevision) fail('recognition-revision-conflict');
      if (!current && await request<number>(tasks.count()) >= MAX_TASKS) fail('recognition-task-budget');
      next = change(current); next.revision = expectedRevision + 1; next.updatedAt = now; validateRecognitionTask(next);
      if (captured) {
        validateTaskResult(next.spec, captured);
        const key = cacheKey(next.spec, captured.pageIndex);
        const old = await request<CachedPage | undefined>(transaction.objectStore('results').get(key));
        // A completed result is immutable. Reprocessing needs a changed profile
        // or options version, never replacement of the old provenance identity.
        if (old && JSON.stringify(old.page) !== JSON.stringify(captured)) fail('recognition-cache-conflict');
        if (!old) {
          if (await request<number>(transaction.objectStore('results').count()) >= MAX_CACHED_PAGES) fail('recognition-result-budget');
          transaction.objectStore('results').put({ key, page: captured });
        }
      }
      tasks.put(next);
    } catch (error) {
      try { transaction.abort(); } catch { /* Already aborted. */ }
      await done.catch(() => {}); throw error;
    }
    await done; return structuredClone(next);
  }
  function owned(current: RecognitionTask | undefined, runId: string) {
    if (!current || current.state !== 'running' || current.runId !== runId) fail('recognition-run-conflict');
    return current;
  }
  return {
    databaseName,
    close: () => database.close(),
    async create(taskId: string, spec: RecognitionTaskSpec, now: number) {
      const captured = structuredClone(spec); validateTaskSpec(captured); captured.selectedPages.sort((a, b) => a - b);
      return mutate(taskId, 0, now, () => ({ schema: 1, id: taskId, revision: 1, spec: captured, state: 'ready', runId: null,
        pages: captured.selectedPages.map(pageIndex => ({ pageIndex, state: 'pending', attempts: 0, resultId: null, errorCode: null })), createdAt: now, updatedAt: now }));
    },
    async get(taskId: string) {
      id(taskId); const value = await read<RecognitionTask>('tasks', taskId); if (value) validateRecognitionTask(value); return value;
    },
    async cached(spec: RecognitionTaskSpec, pageIndex: number) {
      validateTaskSpec(spec); integer(pageIndex, 0, spec.pageCount - 1);
      if (!spec.selectedPages.includes(pageIndex)) fail('recognition-page-not-selected');
      const value = await read<CachedPage>('results', cacheKey(spec, pageIndex));
      if (value) validateTaskResult(spec, value.page); return value?.page;
    },
    async result(taskId: string, pageIndex: number) {
      const task = await this.get(taskId); if (!task) fail('missing-recognition-task');
      const checkpoint = task.pages.find(page => page.pageIndex === pageIndex);
      if (!checkpoint) fail('recognition-page-not-selected');
      if (!checkpoint.resultId) return undefined;
      const page = await this.cached(task.spec, pageIndex);
      if (!page || page.id !== checkpoint.resultId || page.state !== checkpoint.state) fail('missing-recognition-checkpoint-result');
      return page;
    },
    async begin(taskId: string, expectedRevision: number, runId: string, options: { retryFailed: boolean; resumeInterrupted: boolean }, now: number) {
      id(runId);
      return mutate(taskId, expectedRevision, now, current => {
        if (!current) fail('missing-recognition-task');
        if ((current.state === 'running' || current.state === 'interrupted') && !options.resumeInterrupted) fail('recognition-resume-required');
        return { ...current, state: 'running', runId, pages: current.pages.map(page =>
          page.state === 'running' || (page.state === 'failed' && options.retryFailed) ? { ...page, state: 'pending', errorCode: null } : page) };
      });
    },
    async claim(taskId: string, expectedRevision: number, runId: string, pageIndex: number, now: number) {
      return mutate(taskId, expectedRevision, now, current => {
        const task = owned(current, runId);
        if (task.pages.some(page => page.state === 'running') || !task.pages.some(page => page.pageIndex === pageIndex && page.state === 'pending')) fail('recognition-page-not-pending');
        return { ...task, pages: task.pages.map(page => page.pageIndex === pageIndex ? { ...page, state: 'running', attempts: page.attempts + 1 } : page) };
      });
    },
    async checkpoint(taskId: string, expectedRevision: number, runId: string, page: RecognitionPage, now: number) {
      const captured = structuredClone(page);
      return mutate(taskId, expectedRevision, now, current => {
        const task = owned(current, runId); validateTaskResult(task.spec, captured);
        if (!task.pages.some(item => item.pageIndex === captured.pageIndex && item.state === 'running')) fail('recognition-page-not-running');
        return { ...task, pages: task.pages.map(item => item.pageIndex === captured.pageIndex ?
          { ...item, state: captured.state as 'complete' | 'blank', resultId: captured.id, errorCode: null } : item) };
      }, captured);
    },
    async failPage(taskId: string, expectedRevision: number, runId: string, pageIndex: number, errorCode: string, now: number) {
      id(errorCode);
      return mutate(taskId, expectedRevision, now, current => {
        const task = owned(current, runId);
        if (!task.pages.some(page => page.pageIndex === pageIndex && page.state === 'running')) fail('recognition-page-not-running');
        return { ...task, pages: task.pages.map(page => page.pageIndex === pageIndex ? { ...page, state: 'failed', errorCode } : page) };
      });
    },
    async finish(taskId: string, expectedRevision: number, runId: string, stop: 'cancelled' | 'interrupted' | null, now: number) {
      return mutate(taskId, expectedRevision, now, current => {
        const task = owned(current, runId);
        const pages = task.pages.map(page => page.state === 'running' ? { ...page, state: 'pending' as const } : page);
        return { ...task, pages, runId: null, state: stop ?? (pages.every(page => ['complete', 'blank'].includes(page.state)) ? 'completed' : 'partial') };
      });
    },
  };
}
export type RecognitionTaskStore = Awaited<ReturnType<typeof openRecognitionTaskStore>>;
