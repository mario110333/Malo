import { createLocalOcrClient, type LocalOcrPhase, type LocalOcrProgress } from './local-ocr-client';

export const LOCAL_OCR_ASSET_BASE = '/ocr/v7-fast/';

export type DocumentEnhancementSnapshot = Readonly<{
  phase: LocalOcrPhase | 'cancelled';
  progress?: number;
  prepared: boolean;
  error: string;
}>;
export type DocumentEnhancementController = {
  getSnapshot: () => DocumentEnhancementSnapshot;
  subscribe: (listener: () => void) => () => void;
  prepare: (verifyAgain?:boolean) => Promise<void>;
  cancel: () => Promise<void>;
  close: () => Promise<void>;
};
type PreparationClient = Pick<ReturnType<typeof createLocalOcrClient>, 'prepare' | 'close'>;
type ClientFactory = (options: { assetBase: string; onProgress: (value: LocalOcrProgress) => void }) => PreparationClient;
type Attempt = {
  abort: AbortController;
  run: Promise<void>;
  client?: PreparationClient;
  closing?: Promise<void>;
};

function aborted() { return new DOMException('local-ocr-cancelled', 'AbortError'); }
function diagnostic(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return /^[a-z][a-z0-9-]{0,99}$/.test(message) ? message : 'local-ocr-preparation-failed';
}
function interruptible(operation: Promise<void>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => { signal.removeEventListener('abort', cancel); reject(aborted()); };
    if (signal.aborted) { operation.catch(() => {}); reject(aborted()); return; }
    signal.addEventListener('abort', cancel, { once: true });
    operation.then(
      () => { signal.removeEventListener('abort', cancel); resolve(); },
      error => { signal.removeEventListener('abort', cancel); reject(error); },
    );
  });
}

// Construction/subscription does no resource work. Prepared is a session-only
// validation result, never a storage marker or a retained worker. Every later
// recognition task owns a new lazy client under the same origin-wide lock.
export function createDocumentEnhancementController(options: {
  assetBase?: string;
  clientFactory?: ClientFactory;
} = {}): DocumentEnhancementController {
  const assetBase = options.assetBase ?? LOCAL_OCR_ASSET_BASE;
  const factory = options.clientFactory ?? createLocalOcrClient;
  const listeners = new Set<() => void>();
  let snapshot: DocumentEnhancementSnapshot = Object.freeze({ phase: 'idle', prepared: false, error: '' });
  let active: Attempt | undefined;
  let disposed = false, cleanupFailed = false;
  let closing: Promise<void> | undefined;
  function report(next: DocumentEnhancementSnapshot) {
    if (snapshot.phase === next.phase && snapshot.progress === next.progress && snapshot.prepared === next.prepared && snapshot.error === next.error) return;
    snapshot = Object.freeze(next);
    for (const listener of listeners) {
      try { listener(); } catch { /* Observers cannot fail resource cleanup. */ }
    }
  }
  const closeClient = (attempt: Attempt) => attempt.closing ??= Promise.resolve().then(() => attempt.client?.close());
  async function execute(attempt: Attempt) {
    try {
      attempt.abort.signal.throwIfAborted();
      if (!navigator.locks) throw new Error('recognition-locks-unavailable');
      await navigator.locks.request('malo-recognition-sample-engine', { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('recognition-engine-busy');
        let preparationError: unknown, preparationFailed = false;
        try {
          attempt.abort.signal.throwIfAborted();
          attempt.client = factory({ assetBase, onProgress(value) {
            if (disposed || active !== attempt || attempt.abort.signal.aborted || ['ready', 'failed', 'closed'].includes(value.phase)) return;
            const progress = value.progress !== undefined && Number.isFinite(value.progress) && value.progress >= 0 && value.progress <= 1 ? value.progress : undefined;
            report({ phase: value.phase, ...(progress !== undefined ? { progress } : {}), prepared: false, error: '' });
          } });
          await interruptible(attempt.client.prepare(attempt.abort.signal), attempt.abort.signal);
          attempt.abort.signal.throwIfAborted();
        } catch (error) { preparationFailed = true; preparationError = error; }
        // Keep the lock and the active attempt until worker release settles.
        // A failed release cannot authorize another worker on this controller.
        try { await closeClient(attempt); }
        catch { cleanupFailed = true; throw new Error('local-ocr-cleanup-failed'); }
        if (preparationFailed) throw preparationError;
      });
      attempt.abort.signal.throwIfAborted();
      if (!disposed && active === attempt) report({ phase: 'ready', prepared: true, error: '' });
    } catch (error) {
      if (!disposed && active === attempt) report({ phase: attempt.abort.signal.aborted && !cleanupFailed ? 'cancelled' : 'failed', prepared: false, error: cleanupFailed ? 'local-ocr-cleanup-failed' : attempt.abort.signal.aborted ? '' : diagnostic(error) });
      throw error;
    } finally {
      if (active === attempt) active = undefined;
    }
  }
  function prepare(verifyAgain=false): Promise<void> {
    if (disposed) return Promise.reject(new Error('document-enhancement-closed'));
    if (cleanupFailed) return Promise.reject(new Error('local-ocr-cleanup-failed'));
    if (active) return active.run;
    if (snapshot.prepared && !verifyAgain) return Promise.resolve();
    const attempt: Attempt = { abort: new AbortController(), run: Promise.resolve() };
    active = attempt;
    attempt.run = Promise.resolve().then(() => execute(attempt));
    report({ phase: 'verifying-package', prepared: false, error: '' });
    return attempt.run;
  }
  async function cancel() {
    const attempt = active;
    if (!attempt) return;
    attempt.abort.abort(aborted());
    await attempt.run.catch(error => { if (cleanupFailed) throw error; });
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prepare,
    cancel,
    close() {
      if (closing) return closing;
      disposed = true;
      closing = cancel().finally(() => { report({ phase: 'closed', prepared: false, error: cleanupFailed ? 'local-ocr-cleanup-failed' : '' }); listeners.clear(); });
      return closing;
    },
  };
}
