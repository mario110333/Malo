import type { LocalOcrClient } from './original-recognition-backend';
import type { TesseractTextResult } from './tesseract-result';
import { LOCAL_OCR_ADAPTER_VERSION, LOCAL_OCR_MODEL_VERSION, LOCAL_OCR_RESOURCES, localOcrLanguages, LocalOcrPreparationError, type LocalOcrLanguage } from './local-ocr-package';

export type LocalOcrPhase = 'idle' | 'verifying-package' | 'loading-core' | 'loading-language' | 'initializing' | 'ready' | 'recognizing' | 'failed' | 'closed';
export type LocalOcrProgress = { phase: LocalOcrPhase; progress?: number };
type Action = 'load' | 'loadLanguage' | 'initialize' | 'recognize';
type Pending = { id: string; action: Action; resolve: (data: unknown) => void; reject: (error: Error) => void };
const PHASES: Record<Action, LocalOcrPhase> = { load: 'loading-core', loadLanguage: 'loading-language', initialize: 'initializing', recognize: 'recognizing' };

function cancelled() { return new DOMException('local-ocr-cancelled', 'AbortError'); }
function timeout(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 300000) throw new Error('invalid-local-ocr-timeout');
  return value;
}

// Own the native Worker before initialization. Tesseract 7's async createWorker
// exposes terminate only after initialization, so it cannot cancel a stuck load.
// This small transport pins the upstream v7 protocol; no global Worker patch,
// third-party runtime import or network fallback is needed.
export function createLocalOcrClient(options: {
  assetBase: string; onProgress?: (value: LocalOcrProgress) => void;
  language?: LocalOcrLanguage;
  prepareTimeoutMs?: number; recognizeTimeoutMs?: number;
}): LocalOcrClient & { prepare(signal: AbortSignal): Promise<void>; state(): LocalOcrProgress } {
  const base = new URL(options.assetBase.endsWith('/') ? options.assetBase : options.assetBase + '/', location.href);
  if (base.origin !== location.origin || !['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error('local-ocr-assets-not-local');
  const prepareLimit = timeout(options.prepareTimeoutMs ?? 60000);
  const recognizeLimit = timeout(options.recognizeTimeoutMs ?? 120000);
  const language = options.language ?? 'eng+chi_sim';
  const languages = [...localOcrLanguages(language)];
  const lifetime = new AbortController(); const workerId = crypto.randomUUID();
  let worker: Worker | undefined, pending: Pending | undefined;
  let busy = false, ready = false, stopped = false;
  let current: LocalOcrProgress = { phase: 'idle' };
  function report(phase: LocalOcrPhase, progress?: number) {
    current = { phase, ...(progress !== undefined ? { progress } : {}) };
    try { options.onProgress?.({ ...current }); } catch { /* Observation cannot fail a task. */ }
  }
  function stop(error: Error, phase: 'closed' | 'failed') {
    if (stopped) return;
    stopped = true; ready = false;
    worker?.terminate(); worker = undefined;
    const active = pending; pending = undefined; active?.reject(error);
    lifetime.abort(error); report(phase);
  }
  function check(signal: AbortSignal) {
    signal.throwIfAborted();
    if (stopped) throw new Error('local-ocr-client-closed');
  }
  async function verifyPackage(signal: AbortSignal) {
    report('verifying-package');
    // Verify sequentially: at most one bounded resource is read/hash-buffered.
    for (const resource of LOCAL_OCR_RESOURCES) {
      check(signal);
      let response: Response;
      try { response = await fetch(new URL(resource.path, base), { signal, redirect: 'error', credentials: 'same-origin' }); }
      catch { check(signal); throw new Error('local-ocr-package-unavailable'); }
      if (!response.ok || !response.body) throw new Error('local-ocr-package-missing');
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const next = await reader.read(); check(signal);
          if (next.done) break;
          size += next.value.byteLength;
          if (size > resource.bytes) throw new Error('local-ocr-package-corrupt');
          chunks.push(next.value);
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      if (size !== resource.bytes) throw new Error('local-ocr-package-corrupt');
      const bytes = new Uint8Array(size); let at = 0;
      for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
      check(signal);
      if (hash !== resource.sha256) throw new Error('local-ocr-package-corrupt');
    }
  }
  function startWorker(signal: AbortSignal) {
    check(signal);
    worker = new Worker(new URL('js/worker.min.js', base), { name: 'malo-local-ocr' });
    worker.onerror = event => { event.preventDefault(); stop(new Error('local-ocr-worker-failed'), 'failed'); };
    worker.onmessageerror = () => stop(new Error('local-ocr-worker-message-failed'), 'failed');
    worker.onmessage = (event: MessageEvent) => {
      const packet = event.data as { workerId?: unknown; jobId?: unknown; action?: unknown; status?: unknown; data?: unknown } | null;
      const active = pending;
      if (!packet || !active || packet.workerId !== workerId || packet.jobId !== active.id || packet.action !== active.action) return;
      if (packet.status === 'progress') {
        const value = packet.data as { progress?: unknown } | null;
        if (typeof value?.progress === 'number' && Number.isFinite(value.progress) && value.progress >= 0 && value.progress <= 1) report(PHASES[active.action], value.progress);
      } else if (packet.status === 'resolve') { pending = undefined; active.resolve(packet.data); }
      else if (packet.status === 'reject') {
        pending = undefined;
        active.reject(new Error('local-ocr-' + PHASES[active.action] + '-failed'));
      }
    };
  }
  function request(action: Action, payload: unknown, signal: AbortSignal): Promise<unknown> {
    check(signal);
    if (!worker || pending) throw new Error('local-ocr-client-busy');
    report(PHASES[action]); check(signal);
    return new Promise((resolve, reject) => {
      pending = { id: crypto.randomUUID(), action, resolve, reject };
      try { worker!.postMessage({ workerId, jobId: pending.id, action, payload }); }
      catch { pending = undefined; reject(new Error('local-ocr-worker-message-failed')); }
    });
  }
  async function initialize(signal: AbortSignal) {
    if (ready) return;
    await verifyPackage(signal); startWorker(signal);
    await request('load', { options: { lstmOnly: true, corePath: new URL('core', base).href, logging: false } }, signal);
    await request('loadLanguage', { langs: [...languages], options: {
      langPath: new URL('lang', base).href, gzip: false, cacheMethod: 'none', lstmOnly: true,
    } }, signal);
    await request('initialize', { langs: [...languages], oem: 1, config: {} }, signal);
    check(signal); ready = true; report('ready');
  }
  async function operation<T>(signal: AbortSignal, work: (signal: AbortSignal, armTimeout: (limit: number) => void) => Promise<T>): Promise<T> {
    check(signal);
    if (busy) throw new Error('local-ocr-client-busy');
    busy = true;
    const combined = AbortSignal.any([signal, lifetime.signal]);
    let preparing = !ready;
    let rejectStopped!: (error: Error) => void;
    const interruption = new Promise<never>((_, reject) => { rejectStopped = reject; });
    const abort = () => { const error = combined.reason instanceof Error ? combined.reason : cancelled(); stop(error, 'closed'); rejectStopped(error); };
    combined.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = (limit: number) => {
      preparing = !ready;
      clearTimeout(timer);
      timer = setTimeout(() => { const error = new Error('local-ocr-operation-timeout'); stop(error, 'failed'); rejectStopped(error); }, limit);
    };
    try { return await Promise.race([work(combined, armTimeout), interruption]); }
    catch (error) {
      const failure = error instanceof Error ? error : new Error('local-ocr-operation-failed');
      const classified = preparing && failure.name !== 'AbortError' ? new LocalOcrPreparationError(failure.message) : failure;
      stop(classified, 'failed'); throw classified;
    }
    finally { clearTimeout(timer); combined.removeEventListener('abort', abort); busy = false; }
  }
  return {
    adapterVersion: LOCAL_OCR_ADAPTER_VERSION, modelVersion: LOCAL_OCR_MODEL_VERSION, language,
    state: () => ({ ...current }),
    prepare: signal => operation(signal, (combined, armTimeout) => { armTimeout(prepareLimit); return initialize(combined); }),
    recognize(blob, signal) {
      if (!(blob instanceof Blob) || blob.size <= 0 || blob.size > 64 * 1024 * 1024) return Promise.reject(new Error('local-ocr-image-budget'));
      return operation(signal, async (combined, armTimeout) => {
        if (!ready) { armTimeout(prepareLimit); await initialize(combined); }
        armTimeout(recognizeLimit);
        const image = new Uint8Array(await blob.arrayBuffer()); check(combined);
        const data = await request('recognize', { image, options: {}, output: { text: true, blocks: true } }, combined) as TesseractTextResult;
        if (!data || typeof data.text !== 'string' || typeof data.version !== 'string' || !(data.blocks === null || Array.isArray(data.blocks))) throw new Error('local-ocr-invalid-result');
        check(combined); report('ready'); return data;
      });
    },
    async close() { stop(cancelled(), 'closed'); },
  };
}
