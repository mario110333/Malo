import type { FileBridge } from './native-files';
import {
  OUTPUT_PROTOCOL, isOutputCapabilities, isOutputRequest, isOutputResult,
  type OutputCapabilities, type OutputCommit, type OutputContext, type OutputOperation, type OutputRequests, type OutputResults,
} from './native-output-contract';

export class NativeOutputError extends Error {
  constructor(public code: string, public outcome?: 'unknown') { super(code); }
}
type Pending = {
  operation: OutputOperation;
  request: unknown;
  resolve: (result: unknown) => void;
  reject: (error: NativeOutputError) => void;
  cleanup: () => void;
  promise: Promise<unknown>;
};
type CommitIntent = { fingerprint: string; promise: Promise<OutputCommit>; result?: OutputCommit };
type SessionRegistry = { closing: boolean; owner: number; sessions: Set<NativeOutputSession> };
const registries = new WeakMap<FileBridge, SessionRegistry>();
const registry = (bridge: FileBridge) => {
  let current = registries.get(bridge);
  if (!current) { current = { closing: false, owner: 0, sessions: new Set() }; registries.set(bridge, current); }
  return current;
};
export function beginNativeOutputClose(bridge?: FileBridge): { flush: () => Promise<void>; release: () => void } {
  if (!bridge) return { flush: () => Promise.resolve(), release: () => {} };
  const current = registry(bridge), owner = ++current.owner;
  current.closing = true;
  const resumes = [...current.sessions].map(session => session.pauseAdmission());
  return {
    flush: async () => { await Promise.all([...current.sessions].map(session => session.flush())); },
    release: () => { if (current.owner === owner) { current.closing = false; resumes.forEach(resume => resume()); } },
  };
}
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const envelope = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const reply = value as Record<string, unknown>;
  const allowed = ['type', 'protocol', 'requestId', 'operation', 'hostSessionId', 'ok', 'result', 'error'];
  if (Object.keys(reply).some(key => !allowed.includes(key)) || reply.type !== 'output-result' || reply.protocol !== OUTPUT_PROTOCOL ||
    !['requestId', 'operation', 'hostSessionId'].every(key => typeof reply[key] === 'string' && reply[key].length > 0 && reply[key].length <= 128)) return false;
  if (reply.ok === true) return reply.result !== null && reply.result !== undefined && (reply.error === null || reply.error === undefined);
  if (reply.ok !== false || reply.result !== null && reply.result !== undefined || reply.error === null || typeof reply.error !== 'object' || Array.isArray(reply.error)) return false;
  const error = reply.error as Record<string, unknown>;
  return Object.keys(error).every(key => ['code', 'message'].includes(key)) && typeof error.code === 'string' && error.code.length > 0 && error.code.length <= 128 &&
    (error.message === undefined || typeof error.message === 'string' && error.message.length <= 2048);
};
const frozen = <T,>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(item => frozen(item));
    Object.freeze(value);
  }
  return value;
};

/** A host-session transport. Writes keep observation; only capability/status reads time out. */
export class NativeOutputSession {
  readonly capabilities: OutputCapabilities;
  private readonly pending = new Map<string, Pending>();
  private readonly commits = new Map<string, CommitIntent>();
  private readonly uploads = new Map<string, OutputContext>();
  private readonly artifactTokens = new Map<string, string>();
  private disposed = false;
  private admissionPaused = false;
  private pauseOwner = 0;
  private constructor(private readonly bridge: FileBridge, capabilities: OutputCapabilities) {
    this.capabilities = frozen(clone(capabilities));
    bridge.addEventListener('message', this.receive);
    registry(bridge).sessions.add(this);
  }
  static async connect(bridge: FileBridge, signal?: AbortSignal): Promise<NativeOutputSession> {
    if (registry(bridge).closing) throw new NativeOutputError('output-closing');
    const requestId = crypto.randomUUID();
    const capabilities = await new Promise<OutputCapabilities>((resolve, reject) => {
      const timeout = { id: undefined as ReturnType<typeof setTimeout> | undefined };
      const cleanup = () => { bridge.removeEventListener('message', receive); signal?.removeEventListener('abort', abort); clearTimeout(timeout.id); };
      const abort = () => { cleanup(); reject(new NativeOutputError('cancelled')); };
      const receive = (event: MessageEvent) => {
        const reply = event.data;
        if (reply?.type !== 'output-result' || reply.requestId !== requestId) return;
        cleanup();
        if (envelope(reply) && reply.operation === 'capabilities' && reply.ok === true && isOutputCapabilities(reply.result) && reply.hostSessionId === reply.result.hostSessionId) resolve(reply.result);
        else reject(new NativeOutputError('output-unavailable'));
      };
      bridge.addEventListener('message', receive);
      signal?.addEventListener('abort', abort);
      if (signal?.aborted) { abort(); return; }
      timeout.id = setTimeout(() => { cleanup(); reject(new NativeOutputError('output-unavailable')); }, 3000);
      try { bridge.postMessage('output:' + JSON.stringify({ protocol: OUTPUT_PROTOCOL, requestId, operation: 'capabilities' })); }
      catch { cleanup(); reject(new NativeOutputError('output-unavailable')); }
    });
    if (registry(bridge).closing) throw new NativeOutputError('output-closing');
    return new NativeOutputSession(bridge, capabilities);
  }
  request<K extends Exclude<OutputOperation, 'capabilities'>>(
    operation: K,
    request: NoInfer<OutputRequests[K]>,
    signal?: K extends 'status' ? AbortSignal : never,
  ): Promise<OutputResults[K]> {
    if (this.disposed || this.admissionPaused && !['status', 'cancel', 'release'].includes(operation)) return Promise.reject(new NativeOutputError('output-closing'));
    if (!isOutputRequest(operation, request)) return Promise.reject(new NativeOutputError('output-invalid-request'));
    const serialized = JSON.stringify(request);
    // Reserve envelope space before accepting an intent; an oversized request
    // must fail locally rather than leave an unaddressable native write reply.
    if (serialized.length > 508 * 1024) return Promise.reject(new NativeOutputError('output-frame-limit'));
    const fixed = frozen(JSON.parse(serialized) as OutputRequests[K]);
    if (operation === 'commit') {
      const intent = fixed as OutputRequests['commit'];
      const fingerprint = JSON.stringify({ artifactId: intent.artifactId, snapshotKey: intent.snapshotKey, commitKey: intent.commitKey, suggestedName: intent.suggestedName, sourcePaths: intent.sourcePaths, occupiedPaths: intent.occupiedPaths });
      const previous = this.commits.get(intent.commitKey);
      if (previous) return (previous.fingerprint === fingerprint ? previous.result ? Promise.resolve(previous.result) : previous.promise : Promise.reject(new NativeOutputError('output-commit-key-conflict'))) as Promise<OutputResults[K]>;
      if (this.commits.size >= 64) return Promise.reject(new NativeOutputError('output-receipt-limit'));
      if (this.pending.size >= 16) return Promise.reject(new NativeOutputError('output-busy'));
      const promise = this.send(operation, fixed, undefined) as Promise<OutputCommit>;
      this.commits.set(intent.commitKey, { fingerprint, promise });
      // Store an early synchronous bridge response too; it may settle before
      // the intent enters this map. Do not hide/retry a rejected write.
      void promise.then(result => { const current = this.commits.get(intent.commitKey); if (current) current.result = result; }, () => {});
      return promise as Promise<OutputResults[K]>;
    }
    return this.send(operation, fixed, signal);
  }
  private send<K extends Exclude<OutputOperation, 'capabilities'>>(operation: K, request: OutputRequests[K], signal?: AbortSignal): Promise<OutputResults[K]> {
    if (this.pending.size >= (operation === 'status' ? 17 : 16)) return Promise.reject(new NativeOutputError('output-busy'));
    const requestId = crypto.randomUUID();
    let resolve!: (result: unknown) => void, reject!: (error: NativeOutputError) => void;
    const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
    // An untyped AbortSignal must never detach an accepted write's observation.
    const readSignal = operation === 'status' ? signal : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => { clearTimeout(timer); readSignal?.removeEventListener('abort', abort); this.pending.delete(requestId); };
    const abort = () => { cleanup(); reject(new NativeOutputError('cancelled')); };
    this.pending.set(requestId, { operation, request, resolve, reject, cleanup, promise });
    if (readSignal?.aborted) { abort(); return promise as Promise<OutputResults[K]>; }
    readSignal?.addEventListener('abort', abort);
    if (operation === 'status') timer = setTimeout(() => { cleanup(); reject(new NativeOutputError('output-status-timeout')); }, 3000);
    try { this.bridge.postMessage('output:' + JSON.stringify({ protocol: OUTPUT_PROTOCOL, hostSessionId: this.capabilities.hostSessionId, requestId, operation, ...request })); }
    catch { cleanup(); reject(new NativeOutputError('output-connection-failed', operation === 'commit' ? 'unknown' : undefined)); }
    return promise as Promise<OutputResults[K]>;
  }
  private receive = (event: MessageEvent) => {
    const reply = event.data;
    if (reply?.type !== 'output-result') return;
    const pending = this.pending.get(reply.requestId);
    if (!pending) return;
    pending.cleanup();
    const unknown = pending.operation === 'commit' ? 'unknown' : undefined;
    if (!envelope(reply) || reply.operation !== pending.operation || reply.hostSessionId !== this.capabilities.hostSessionId) {
      pending.reject(new NativeOutputError('output-session-or-result-mismatch', unknown)); return;
    }
    if (reply.ok !== true || !isOutputResult(pending.operation, reply.result)) {
      pending.reject(new NativeOutputError(reply.ok === false && typeof reply.error?.code === 'string' && reply.error.code.length <= 128 ? reply.error.code : 'output-invalid-result', unknown)); return;
    }
    const request = pending.request as Record<string, unknown>;
    const result = reply.result;
    const equalContext = (a: OutputContext, b: OutputContext) => Object.keys(a).every(key => a[key as keyof OutputContext] === b[key as keyof OutputContext]);
    const uploadContext = typeof request.uploadToken === 'string' ? this.uploads.get(request.uploadToken) : undefined;
    const bound = pending.operation === 'begin' ? equalContext(result.context, request.context as OutputContext)
      : pending.operation === 'write' ? result.uploadToken === request.uploadToken && result.nextOffset >= (request.offset as number) + atob(request.base64 as string).length && (!uploadContext || result.nextOffset <= uploadContext.byteLength)
      : pending.operation === 'seal' ? !!uploadContext && equalContext(result.context, uploadContext)
      : pending.operation === 'commit' ? result.commitKey === request.commitKey && result.artifactId === request.artifactId && result.snapshotKey === request.snapshotKey
      : pending.operation === 'status' ? result.commitKey === request.commitKey
      : pending.operation === 'cancel' ? result.taskId === request.taskId && result.epoch === request.epoch
      : pending.operation === 'release' ? result.artifactId === request.artifactId : true;
    if (!bound) { pending.reject(new NativeOutputError('output-context-mismatch', unknown)); return; }
    const fixed = frozen(clone(result));
    const removeUpload = (token: string) => { this.uploads.delete(token); for (const [artifact, owner] of this.artifactTokens) if (owner === token) this.artifactTokens.delete(artifact); };
    if (pending.operation === 'begin') {
      for (const [token, context] of this.uploads) if (context.taskId === fixed.context.taskId && context.epoch < fixed.context.epoch) removeUpload(token);
      this.uploads.set(fixed.uploadToken, fixed.context);
    }
    if (pending.operation === 'seal') this.artifactTokens.set(fixed.artifactId, request.uploadToken as string);
    if (pending.operation === 'cancel') for (const [token, context] of this.uploads) { if (context.taskId === fixed.taskId && context.epoch <= fixed.epoch) removeUpload(token); }
    if (pending.operation === 'release') { const token = this.artifactTokens.get(fixed.artifactId); if (token) removeUpload(token); }
    if (pending.operation === 'status' && fixed.phase === 'terminal') this.reconcile(fixed);
    pending.resolve(fixed);
  };
  private reconcile(result: OutputCommit) {
    const intent = this.commits.get(result.commitKey);
    if (!intent) return;
    const request = JSON.parse(intent.fingerprint) as OutputRequests['commit'];
    if (request.artifactId !== result.artifactId || request.snapshotKey !== result.snapshotKey) return;
    intent.result = result;
    for (const pending of this.pending.values()) {
      if (pending.operation === 'commit' && (pending.request as OutputRequests['commit']).commitKey === result.commitKey) {
        pending.cleanup(); pending.resolve(result);
      }
    }
  }
  pauseAdmission(): () => void {
    const owner = ++this.pauseOwner;
    this.admissionPaused = true;
    return () => { if (!this.disposed && this.pauseOwner === owner) this.admissionPaused = false; };
  }
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending.values()].map(item => item.promise));
    if ([...this.commits.values()].some(intent => intent.result?.phase !== 'terminal')) throw new NativeOutputError('output-unconfirmed-commit', 'unknown');
  }
  dispose(): void {
    if (this.pending.size) throw new NativeOutputError('output-pending');
    if ([...this.commits.values()].some(intent => intent.result?.phase !== 'terminal')) throw new NativeOutputError('output-unconfirmed-commit', 'unknown');
    this.disposed = true;
    this.bridge.removeEventListener('message', this.receive);
    registry(this.bridge).sessions.delete(this);
  }
}
