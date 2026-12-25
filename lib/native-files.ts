import type { OpenDocument } from './documents';
import { isNativeFileResult, type NativeFileOperation, type NativeFileRequest, type NativeFileRequests, type NativeFileResults, type NativeSaveReceipt } from './native-file-contract';

export type FileBridge = {
  postMessage: (message: string) => void;
  addEventListener: (
    name: 'message',
    listener: (event: MessageEvent) => void,
  ) => void;
  removeEventListener: (
    name: 'message',
    listener: (event: MessageEvent) => void,
  ) => void;
};
export class NativeFileError extends Error {
  requestId?: string;
  /** Frontend handoff evidence only: the exact source adoption returned success. */
  sourceAdopted?: boolean;
  /** Frontend handoff stage only; never inferred as a native write outcome. */
  saveStage?: 'prepare' | 'write' | 'receipt' | 'settle' | 'association' | 'publish' | 'reconcile';
  constructor(
    public code: string,
    public recoveryPath?: string,
    public outputPath?: string,
    public outputOutcome?: 'not-committed' | 'committed-with-recovery' | 'committed-unverified' | 'unknown',
  ) {
    super(code);
  }
}
type ExportWork = { done: Promise<void>; error?: unknown };
type ExportState = { closing: boolean; owner: number; active: Set<ExportWork> };
const exportStates = new WeakMap<FileBridge, ExportState>();
function exportState(bridge: FileBridge): ExportState {
  let state = exportStates.get(bridge);
  if (!state) { state = { closing: false, owner: 0, active: new Set() }; exportStates.set(bridge, state); }
  return state;
}
export function beginNativeExportClose(bridge?: FileBridge): { flush: () => Promise<void>; release: () => void } {
  if (!bridge) return { flush: () => Promise.resolve(), release: () => {} };
  const state = exportState(bridge), owner = ++state.owner;
  state.closing = true;
  const accepted = [...state.active];
  return {
    flush: async () => {
      await Promise.all(accepted.map(work => work.done));
      const failed = accepted.find(work => work.error && !(work.error instanceof NativeFileError && work.error.code === 'cancelled'));
      if (failed) throw failed.error;
    },
    release: () => { if (state.owner === owner) state.closing = false; },
  };
}
export type SaveWait = { stage: NonNullable<NativeSaveReceipt['selection']> | 'waiting'; cancel?: () => void };
type SaveMonitor = {
  inspect: (operation: 'save-status' | 'cancel-save-selection') => Promise<NativeSaveReceipt>;
  update: (status: SaveWait) => void;
};

// An unanswered message is not a failed write. Probe only the original
// receipt. No read deadline, failed query or missing record releases a writer.
function watchSave(monitor: SaveMonitor, terminal: (receipt: NativeSaveReceipt) => void) {
  let stopped = false, generation = 0;
  let timer = setTimeout(() => void probe(), 2000);
  const cancel = () => { void probe(true); };
  async function probe(cancelSelection = false) {
    if (stopped) return;
    clearTimeout(timer);
    const current = ++generation;
    if (cancelSelection) monitor.update({ stage: 'cancelling' });
    const receipt = await monitor.inspect(cancelSelection ? 'cancel-save-selection' : 'save-status').catch(() => undefined);
    if (stopped || current !== generation) return;
    if (receipt?.state === 'terminal') { terminal(receipt); return; }
    const stage = receipt?.selection ?? 'waiting';
    monitor.update({ stage, cancel: stage === 'choosing' || stage === 'checking' ? cancel : undefined });
    timer = setTimeout(() => void probe(), stage === 'cancelling' ? 500 : 4000);
  }
  return () => { stopped = true; clearTimeout(timer); };
}

export function saveNativeFile(
  bridge: FileBridge,
  request: NativeFileRequest<'save' | 'save-as'>,
  originalRequestId?: string,
  monitor?: SaveMonitor,
): Promise<OpenDocument> {
  return requestNativeFile(bridge, request, undefined, originalRequestId, monitor);
}

export function requestNativeFile<K extends NativeFileOperation>(
  bridge: FileBridge,
  request: { operation: K } & NoInfer<NativeFileRequests[K]>,
  signal?: K extends 'read' | 'stat' | 'read-image' | 'original-read' | 'original-stat' | 'space-read' | 'space-list' ? AbortSignal : never,
  originalRequestId?: string,
  monitor?: SaveMonitor,
): Promise<NativeFileResults[K]> {
  const output = ['export-html', 'export-pdf', 'export-excerpts', 'export-markdown', 'preview-pdf'].includes(request.operation);
  const state = output ? exportState(bridge) : undefined;
  if (state?.closing) return Promise.reject(new NativeFileError('document-close-in-progress'));
  let settled: (() => void) | undefined;
  const work: ExportWork | undefined = state ? { done: new Promise<void>(resolve => { settled = resolve; }) } : undefined;
  // Register ownership before bridge.postMessage can synchronously dispatch
  // another message (including a close request) to this same application.
  if (work) state?.active.add(work);
  const pending = new Promise<NativeFileResults[K]>((resolve, reject) => {
    const requestId = originalRequestId ?? crypto.randomUUID();
    const cancellableBackground = 'background' in request && request.background && ['read', 'stat', 'original-read', 'original-stat', 'space-read', 'space-list'].includes(request.operation);
    // A restart lookup may read the file before replying. Windows reclaims
    // unadopted recovery tickets separately. Never time out an actual write.
    const restartLookup = request.operation === 'save-restart-status' &&
      !('acknowledge' in request && request.acknowledge === true);
    const receiptQuery = request.operation === 'save-status' || request.operation === 'save-ack' ||
      request.operation === 'cancel-save-selection' || request.operation === 'save-restart-status';
    let stopWatching: (() => void) | undefined;
    // Only reads can abandon observation. A write must keep its listener until
    // the native result arrives, even if an untyped caller supplies a signal.
    const readSignal = ['read', 'stat', 'read-image', 'original-read', 'original-stat', 'space-read', 'space-list'].includes(request.operation) ? signal : undefined;
    const cleanup = () => {
      stopWatching?.();
      bridge.removeEventListener('message', receive);
      readSignal?.removeEventListener('abort', abort);
      if (timer) clearTimeout(timer);
    };
    const cancelBackground = () => {
      if (cancellableBackground) {
        try {
          bridge.postMessage('file:' + JSON.stringify({
            operation: 'cancel-request',
            requestId: crypto.randomUUID(),
            targetRequestId: requestId,
          }));
        } catch { /* The bridge may already be closing. */ }
      }
    };
    const abort = () => {
      cleanup();
      cancelBackground();
      reject(new NativeFileError('cancelled'));
    };
    const timer = cancellableBackground || receiptQuery
      ? setTimeout(() => {
          cleanup();
          cancelBackground();
          const failure = new NativeFileError(receiptQuery ? 'save-receipt-unavailable' : 'read-timeout');
          failure.requestId = requestId; reject(failure);
        }, receiptQuery && !restartLookup ? 3000 : 10000)
      : undefined;
    // A save dialog may stay open indefinitely. Never timeout and retry a write
    // whose outcome could still arrive later.
    const receive = (event: MessageEvent) => accept(event.data);
    const accept = (data: MessageEvent['data']) => {
      if (data?.type !== 'file-result' || data.requestId !== requestId) return;
      cleanup();
      if (
        data.ok === true && isNativeFileResult(request.operation, data.result)
      )
        resolve(data.result);
      else
        {
          const failure = new NativeFileError(
            data.ok === false && typeof data.error?.code === 'string' ? data.error.code : 'invalid-result',
            typeof data.error?.recoveryPath === 'string' ? data.error.recoveryPath : undefined,
            typeof data.error?.outputPath === 'string' ? data.error.outputPath : undefined,
            ['not-committed', 'committed-with-recovery', 'committed-unverified', 'unknown'].includes(data.error?.outputOutcome) ? data.error.outputOutcome : undefined,
          );
          failure.requestId = requestId;
          reject(failure);
        }
    };
    bridge.addEventListener('message', receive);
    if (monitor && originalRequestId && (request.operation === 'save' || request.operation === 'save-as') &&
        'content' in request && 'source' in request && request.source) {
      stopWatching = watchSave(monitor, receipt => {
        // The monitor has verified the full identity and submitted digest.
        // A different codec result still requires explicit recovery and reread.
        const ok = receipt.ok && receipt.savedContentDigest === receipt.submittedContentDigest;
        accept({ type: 'file-result', requestId, ok: !!ok,
          result: ok ? { ...receipt.result, content: request.content } : null,
          error: receipt.ok ? { code: 'save-result-unconfirmed', outputOutcome: 'committed-unverified', outputPath: receipt.result?.filePath } : receipt });
      });
    }
    readSignal?.addEventListener('abort', abort);
    if (readSignal?.aborted) {
      abort();
      return;
    }
    try {
      bridge.postMessage('file:' + JSON.stringify({ ...request, requestId }));
    } catch (error) {
      cleanup();
      if (request.operation === 'save' || request.operation === 'save-as') {
        const failure = new NativeFileError('bridge-delivery-unconfirmed', undefined, undefined, 'unknown');
        failure.requestId = requestId; failure.cause = error; reject(failure);
      } else reject(error);
    }
  });
  if (work) {
    const finish = (error?: unknown) => { work.error = error; state?.active.delete(work); settled?.(); };
    void pending.then(() => finish(), error => finish(error));
  }
  return pending;
}
