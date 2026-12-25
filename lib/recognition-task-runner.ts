import { validateSourceVersion, type RecognitionPage, type SourceVersion } from './document-intelligence';
import { validateTaskResult, type RecognitionTask, type RecognitionTaskSpec, type RecognitionTaskStore } from './recognition-task-store';

export type RecognitionPageRequest = {
  taskId: string; resultId: string; pageIndex: number; spec: RecognitionTaskSpec;
};
export type RecognitionBackend = {
  processPage(request: RecognitionPageRequest, signal: AbortSignal): Promise<RecognitionPage>;
  // A backend is owned by one run. This must cancel pending initialization and
  // recognition and settle only when its exclusive resources are released.
  close(): Promise<void>;
};
// Unknown resource ownership must stop the run, rather than fail every later
// page or release the engine lock while an old worker may still be alive.
export class RecognitionBackendUnavailableError extends Error {}
export class RecognitionBackendCleanupError extends RecognitionBackendUnavailableError {
  constructor() { super('recognition-backend-cleanup-failed'); }
}
function abortError() { return new DOMException('recognition-cancelled', 'AbortError'); }
function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(abortError());
    if (signal.aborted) { operation.catch(() => {}); reject(abortError()); return; }
    signal.addEventListener('abort', aborted, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

// Durable task ownership plus origin-wide Web Locks prevent two windows from
// restarting the same checkpoint or occupying two offline engines. Reopening a
// store does no work; an interrupted run resumes only after an explicit command.
export async function runRecognitionTask(options: {
  store: RecognitionTaskStore; taskId: string; source: SourceVersion; backend: RecognitionBackend;
  signal?: AbortSignal; retryFailed?: boolean; resumeInterrupted?: boolean;
  now?: () => number; onCheckpoint?: (task: RecognitionTask) => void;
}): Promise<RecognitionTask> {
  const { store, taskId, backend } = options;
  const now = options.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= Promise.resolve().then(() => backend.close());
  try {
    validateSourceVersion(options.source);
    const source = structuredClone(options.source);
    if (signal.aborted) throw abortError();
    if (!navigator.locks) throw new Error('recognition-locks-unavailable');
    return await navigator.locks.request(`malo-recognition-task:${store.databaseName}:${taskId}`, { ifAvailable: true }, async taskLock => {
      if (!taskLock) throw new Error('recognition-task-busy');
      return navigator.locks.request('malo-recognition-sample-engine', { ifAvailable: true }, async engineLock => {
        if (!engineLock) throw new Error('recognition-engine-busy');
        try {
        let task = await store.get(taskId);
        if (!task) throw new Error('missing-recognition-task');
        if (source.sourceId !== task.spec.source.sourceId || source.byteVersion !== task.spec.source.byteVersion || source.byteLength !== task.spec.source.byteLength) throw new Error('recognition-source-changed');
        if (task.state === 'completed') return task;
        if (signal.aborted) throw abortError();
        const runId = crypto.randomUUID();
        task = await store.begin(taskId, task.revision, runId, { retryFailed: !!options.retryFailed, resumeInterrupted: !!options.resumeInterrupted }, now());
        function report(value: RecognitionTask) {
          // UI observers cannot make a durable successful page look failed.
          try { options.onCheckpoint?.(structuredClone(value)); } catch { /* Observer only. */ }
        }
        report(task);
        for (const checkpoint of task.pages) {
          if (signal.aborted) break;
          if (checkpoint.state !== 'pending') continue;
          task = await store.claim(taskId, task.revision, runId, checkpoint.pageIndex, now()); report(task);
          const cached = await store.cached(task.spec, checkpoint.pageIndex);
          let page: RecognitionPage;
          if (cached) page = cached;
          else {
            const resultId = crypto.randomUUID();
            try {
              page = await abortable(backend.processPage({ taskId, resultId, pageIndex: checkpoint.pageIndex, spec: structuredClone(task.spec) }, signal), signal);
              if (page.id !== resultId) throw new Error('recognition-result-identity-mismatch');
              validateTaskResult(task.spec, page);
            } catch (error) {
              if (signal.aborted) break;
              if (error instanceof RecognitionBackendUnavailableError) throw error;
              // Store a bounded diagnostic code, never arbitrary engine logs or
              // document text. Persistence failures below abort the whole run.
              const message = error instanceof Error ? error.message : '';
              const code = /^[a-z][a-z0-9-]{0,99}$/.test(message) ? message : 'recognition-engine-failed';
              task = await store.failPage(taskId, task.revision, runId, checkpoint.pageIndex, code, now()); report(task);
              continue;
            }
          }
          if (signal.aborted) break; // A late result from a cancelled page is not adopted.
          task = await store.checkpoint(taskId, task.revision, runId, page, now()); report(task);
        }
        task = await store.finish(taskId, task.revision, runId, signal.aborted ? 'cancelled' : null, now()); report(task);
        // Keep both locks until cancellation/cleanup settles. A later run cannot
        // overlap a worker that is still releasing its resources.
        return task;
        } finally { await close(); }
      });
    });
  } finally {
    // Also release resources for setup errors, conflicts and write failures.
    // Backends implement an idempotent close, as OriginalSource.dispose does.
    await close();
  }
}
