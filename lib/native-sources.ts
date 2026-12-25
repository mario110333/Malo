import type { FileBridge } from './native-files';
import type { OutputSourceManifest } from './output-source-manifest';
import { isNativeFileResult, type NativeDocument, type NativeSaveIdentity, type NativeSaveReceipt } from './native-file-contract';

export type NativeSourceTicket = { sourceToken: string; sourceEpoch: string; sourceOwner: string; sourceHostSessionId: string };
export type NativeSourceState = {
  protocol: 1; hostSessionId: string; frontendEpoch: string; acceptedSequence: number; revision: number;
  restored: boolean; manifestComplete: boolean; catalogComplete: false; replacementReady: false;
  ownerCount: number; pathCount: number; unknownCount: number; pendingCount: number; adoptedCount: number; gaps: string[];
};
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 128 && !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
export function isNativeSourceTicket(value: unknown): value is NativeSourceTicket {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return ['sourceToken', 'sourceEpoch', 'sourceOwner', 'sourceHostSessionId'].every(key => text(item[key]));
}
function isState(value: unknown): value is NativeSourceState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const fields = ['protocol', 'hostSessionId', 'frontendEpoch', 'acceptedSequence', 'revision', 'restored', 'manifestComplete', 'catalogComplete', 'replacementReady', 'ownerCount', 'pathCount', 'unknownCount', 'pendingCount', 'adoptedCount', 'gaps'];
  return Object.keys(item).length === fields.length && fields.every(key => key in item) && item.protocol === 1 && text(item.hostSessionId) && text(item.frontendEpoch) &&
    ['acceptedSequence', 'revision', 'ownerCount', 'pathCount', 'unknownCount', 'pendingCount', 'adoptedCount'].every(key => Number.isSafeInteger(item[key]) && (item[key] as number) >= 0) &&
    typeof item.restored === 'boolean' && typeof item.manifestComplete === 'boolean' && item.catalogComplete === false && item.replacementReady === false &&
    Array.isArray(item.gaps) && item.gaps.length > 0 && item.gaps.length <= 32 && item.gaps.every(text);
}
export class NativeSourceError extends Error { observedState?: NativeSourceState; constructor(public code: string) { super(code); } }
type SourceClaim = { token: string; epoch: string; ownerId: string; path: string };
type ClaimBatch = { state: NativeSourceState; claims: SourceClaim[]; remainingCount: number; blockedCount: number };
type SourceRead = { state: NativeSourceState; document: NativeDocument; ticket: NativeSourceTicket };
type Operation = 'capabilities' | 'begin-restore' | 'sync' | 'settle' | 'status' | 'read-document' | 'relink-document' | 'cancel-read' | 'claims' | 'handoff';
type Pending = { operation: Operation; sequence?: number; ownerId?: string; resolve: (result: unknown) => void; reject: (error: Error) => void; cleanup: () => void; done: Promise<unknown> };
type ReadRequest = { ownerId: string; path: string; encoding?: string; interactive: boolean } | { ownerId: string; pick: true; interactive: true };
function resultState(operation: Operation, result: unknown): NativeSourceState | null {
  if (operation !== 'claims' && operation !== 'read-document' && operation !== 'relink-document') return isState(result) ? result : null;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const value = result as Record<string, unknown>;
  if (!isState(value.state)) return null;
  if (operation === 'read-document' || operation === 'relink-document') return Object.keys(value).length === 3 && isNativeFileResult('read', value.document) &&
    Object.keys(value.document).every(key => ['name', 'content', 'filePath', 'assetRoot', 'fileVersion', 'encoding', 'lineEnding', 'fileKind', 'recoveryPath'].includes(key)) &&
    isNativeSourceTicket(value.ticket) && Object.keys(value.ticket).length === 4 &&
    value.ticket.sourceHostSessionId === value.state.hostSessionId && value.ticket.sourceEpoch === value.state.frontendEpoch ? value.state : null;
  if (Object.keys(value).length !== 4 || !Array.isArray(value.claims) || value.claims.length > 32 || !Number.isSafeInteger(value.remainingCount) || !Number.isSafeInteger(value.blockedCount) ||
    Number(value.remainingCount) < value.claims.length || Number(value.remainingCount) > 8192 || Number(value.blockedCount) < 0 || Number(value.blockedCount) > Number(value.remainingCount)) return null;
  const tokens = new Set<string>();
  for (const claim of value.claims) {
    if (!claim || typeof claim !== 'object' || Object.keys(claim).length !== 4 || ![claim.token, claim.epoch, claim.ownerId].every(text) ||
      typeof claim.path !== 'string' || !claim.path || claim.path.length > 32767 || tokens.has(claim.token)) return null;
    tokens.add(claim.token);
  }
  return value.state;
}
class SourceSession {
  private host = '';
  private epoch = '';
  private sequence = 0;
  private pending = new Map<string, Pending>();
  private closing = false;
  private closeOwner = 0;
  private unconfirmed = false;
  private unconfirmedWrites = new Map<string, NativeSaveIdentity>();
  private uncertainSync = 0;
  private uncertainHandoffs = new Map<string, number>();
  private jobs = new Set<Promise<unknown>>();
  private readCancels = new Set<() => void>();
  private syncTail: Promise<void> = Promise.resolve();
  private readReady!: () => void;
  private readonly readyForRead = new Promise<void>(resolve => { this.readReady = resolve; });
  readonly connected: Promise<void>;
  constructor(private bridge: FileBridge) {
    bridge.addEventListener('message', this.receive);
    this.connected = this.connect();
  }
  private async connect() {
    const capability = await this.send('capabilities', {}, true);
    this.host = capability.hostSessionId;
    this.epoch = crypto.randomUUID();
    await this.send('begin-restore', { expectedEpoch: capability.frontendEpoch, frontendEpoch: this.epoch });
  }
  private receive = (event: MessageEvent) => {
    const reply = event.data;
    if (reply?.type !== 'source-result' || typeof reply.requestId !== 'string') return;
    const work = this.pending.get(reply.requestId); if (!work) return;
    work.cleanup(); this.pending.delete(reply.requestId);
    const keys = ['type', 'protocol', 'requestId', 'operation', 'hostSessionId', 'ok', 'result', 'error'];
    if (Object.keys(reply).length !== keys.length || !keys.every(key => key in reply) || reply.protocol !== 1 || reply.operation !== work.operation || !text(reply.hostSessionId) || this.host && reply.hostSessionId !== this.host) {
      this.noteUnknown(work); work.reject(new NativeSourceError('source-invalid-response')); return;
    }
    const result = resultState(work.operation, reply.result);
    const matchesSequence = !['sync', 'claims', 'handoff'].includes(work.operation) || result?.restored === true && result.acceptedSequence === work.sequence;
    const matchesRestore = work.operation !== 'begin-restore' || result?.restored === false && result.acceptedSequence === 0;
    if (reply.ok === true && reply.error === null && result && matchesSequence && matchesRestore && result.hostSessionId === reply.hostSessionId &&
      (work.operation === 'capabilities' || result.frontendEpoch === this.epoch)) work.resolve(reply.result);
    else {
      const knownRejection = reply.ok === false && reply.result === null && reply.error && Object.keys(reply.error).length === 1 && text(reply.error.code);
      if (!knownRejection) this.noteUnknown(work);
      work.reject(new NativeSourceError(knownRejection ? reply.error.code : 'source-invalid-response'));
    }
  };
  private noteUnknown(work: Pick<Pending, 'operation' | 'sequence' | 'ownerId'>) {
    if (work.operation === 'sync' && work.sequence !== undefined) this.uncertainSync = Math.max(this.uncertainSync, work.sequence);
    else if (work.operation === 'handoff' && work.sequence !== undefined && work.ownerId) {
      if (this.uncertainHandoffs.size >= 4096 && !this.uncertainHandoffs.has(work.ownerId)) this.unconfirmed = true;
      else this.uncertainHandoffs.set(work.ownerId, Math.max(this.uncertainHandoffs.get(work.ownerId) ?? 0, work.sequence));
    } else if (!['capabilities', 'claims', 'status', 'cancel-read'].includes(work.operation)) this.unconfirmed = true;
  }
  private send<T = NativeSourceState>(operation: Operation, fields: Record<string, unknown>, read = false): Promise<T> {
    if (this.pending.size >= 16) return Promise.reject(new NativeSourceError('source-busy'));
    const requestId = crypto.randomUUID();
    const wire = JSON.stringify({ protocol: 1, requestId, operation, ...(operation === 'capabilities' ? {} : { hostSessionId: this.host }), ...fields });
    if (wire.length > 4 * 1024 * 1024) return Promise.reject(new NativeSourceError('source-frame-limit'));
    let resolve!: (result: unknown) => void, reject!: (error: Error) => void;
    const done = new Promise<T>((yes, no) => { resolve = result => yes(result as T); reject = no; });
    const identity = { operation, sequence: typeof fields.sequence === 'number' ? fields.sequence : undefined, ownerId: typeof fields.ownerId === 'string' ? fields.ownerId : undefined };
    const metadataMutation = operation === 'sync' || operation === 'handoff';
    const waitMs = read || operation === 'claims' || operation === 'cancel-read' ? 3000 : metadataMutation ? 10000 : 0;
    const timer = waitMs ? setTimeout(() => {
      // Stop waiting for this reply, not the native operation. The host keeps
      // its task/references; an explicit newer confirmed sync fences old
      // sequence mutations in the same native gate before owner reconciliation.
      this.pending.delete(requestId);
      if (metadataMutation) this.noteUnknown(identity);
      reject(new NativeSourceError(metadataMutation ? 'source-response-timeout' : 'source-unavailable'));
    }, waitMs) : undefined;
    this.pending.set(requestId, { ...identity, resolve, reject, done, cleanup: () => clearTimeout(timer) });
    try { this.bridge.postMessage('source:' + wire); }
    catch { clearTimeout(timer); this.pending.delete(requestId); if (!read) this.noteUnknown(identity); reject(new NativeSourceError('source-unavailable')); }
    return done;
  }
  async restore(manifest: OutputSourceManifest): Promise<NativeSourceState> {
    // Freeze at admission, before capability negotiation can yield to edits.
    const fixed = JSON.parse(JSON.stringify(manifest)) as OutputSourceManifest;
    await this.connected;
    if (this.closing) throw new NativeSourceError('source-closing');
    return this.send('sync', { frontendEpoch: this.epoch, sequence: ++this.sequence, ...fixed });
  }
  private track<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new NativeSourceError('source-closing'));
    const job = Promise.resolve().then(work); this.jobs.add(job);
    void job.then(() => this.jobs.delete(job), () => this.jobs.delete(job)); return job;
  }
  syncPersisted(manifest: OutputSourceManifest, owners: readonly string[]): Promise<NativeSourceState> {
    // Only callers which have completed the corresponding storage barrier may
    // use this operation. A failed/unknown sync never authorizes any handoff.
    const fixed = JSON.parse(JSON.stringify(manifest)) as OutputSourceManifest;
    const affected = [...new Set(owners)];
    const work = this.syncTail.then(async () => {
      await this.connected;
      let state = await this.send('sync', { frontendEpoch: this.epoch, sequence: ++this.sequence, ...fixed });
      // A newer confirmed whole manifest supersedes only unknown syncs. It
      // cannot establish the outcome of settlement or owner-specific handoff.
      if (state.acceptedSequence > this.uncertainSync) this.uncertainSync = 0;
      for (const ownerId of affected) {
        if (!text(ownerId)) throw new NativeSourceError('source-owner');
        let drained = false;
        for (let page = 0; page <= 256; page++) {
          const batch = await this.send<ClaimBatch>('claims', { frontendEpoch: this.epoch, sequence: state.acceptedSequence, ownerId });
          if (!batch.claims.length) {
            if (batch.blockedCount || batch.remainingCount) throw new NativeSourceError('source-handoff-incomplete');
            drained = true;
            const uncertain = this.uncertainHandoffs.get(ownerId);
            if (uncertain !== undefined && state.acceptedSequence > uncertain) this.uncertainHandoffs.delete(ownerId);
            break;
          }
          state = await this.send('handoff', { frontendEpoch: this.epoch, sequence: state.acceptedSequence, ownerId,
            claims: batch.claims.map(({ token, epoch, ownerId: reservationOwner }) => ({ token, epoch, ownerId: reservationOwner })) });
        }
        if (!drained) throw new NativeSourceError('source-handoff-incomplete');
      }
      return state;
    }).catch(async error => {
      // A state query observes a failed/unknown handoff. It is not a retry and
      // does not by itself release references or clear an unknown write result.
      try {
        const observed = await this.send('status', { frontendEpoch: this.epoch }, true);
        this.sequence = Math.max(this.sequence, observed.acceptedSequence);
        if (error instanceof NativeSourceError) error.observedState = observed;
      } catch { /* Keep both sides and the original failure. */ }
      throw error;
    });
    this.jobs.add(work); void work.then(() => this.jobs.delete(work), () => this.jobs.delete(work));
    this.syncTail = work.then(() => {}, () => {}); return work;
  }
  read(request: ReadRequest, consume: (document: NativeDocument, adopt: () => Promise<void>) => Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
    return this.track(async () => {
      let abandoned = signal?.aborted === true, posted = false, ticket: NativeSourceTicket | undefined, decisionSent = false, timedOut = false, cancelSent = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const readKey = crypto.randomUUID();
      let releaseReady!: () => void;
      const cancelledBeforeReady = new Promise<void>(resolve => { releaseReady = resolve; });
      const cancel = () => {
        abandoned = true;
        releaseReady();
        if (posted && !cancelSent) { cancelSent = true; void this.send('cancel-read', { frontendEpoch: this.epoch, readKey, ownerId: request.ownerId }).catch(() => {}); }
      };
      this.readCancels.add(cancel); signal?.addEventListener('abort', cancel);
      try {
        if (abandoned || this.closing) return false;
        await Promise.race([this.readyForRead, cancelledBeforeReady]);
        if (abandoned || this.closing) return false;
        await this.connected;
        if (abandoned || this.closing) return false;
        const resultPromise = 'pick' in request
          ? this.send<SourceRead>('relink-document', { frontendEpoch: this.epoch, readKey, ownerId: request.ownerId, interactive: true })
          : this.send<SourceRead>('read-document', { frontendEpoch: this.epoch, readKey, ...request }); posted = true;
        if (!request.interactive) timeout = setTimeout(() => { timedOut = true; cancel(); }, 10000);
        if (abandoned) cancel();
        let result: SourceRead;
        try { result = await resultPromise; }
        catch (error) {
          if (abandoned && error instanceof NativeSourceError && error.code === 'cancelled') {
            if (timedOut) throw new NativeSourceError('read-timeout');
            return false;
          }
          throw error;
        }
        clearTimeout(timeout);
        posted = false; ticket = result.ticket;
        if ('path' in request && result.document.filePath.replaceAll('\\', '/').toLowerCase() !== request.path.replaceAll('\\', '/').toLowerCase()) throw new NativeSourceError('source-path-mismatch');
        const reject = async () => { decisionSent = true; await this.settle(ticket!, request.ownerId, 'reject'); };
        if (abandoned || this.closing) { await reject(); return false; }
        const accepted = await consume(result.document, async () => {
          if (decisionSent) throw new NativeSourceError('source-token');
          decisionSent = true; await this.settle(ticket!, request.ownerId, 'adopt');
        });
        if (accepted && !decisionSent) throw new NativeSourceError('source-adoption-required');
        if (!decisionSent) await reject();
        return accepted;
      } finally {
        clearTimeout(timeout);
        this.readCancels.delete(cancel); signal?.removeEventListener('abort', cancel);
        // A consumer failure before any decision has a known unadopted ticket.
        // Once a decision was posted, keep its outcome; never guess/reissue it.
        if (ticket && !decisionSent) await this.settle(ticket, request.ownerId, 'reject');
      }
    });
  }
  markReady() { this.readReady(); }
  async writeContext(ownerId: string, allowRootChange: boolean) {
    await this.connected;
    if (this.unconfirmed || this.unconfirmedWrites.size) throw new NativeSourceError('source-unconfirmed');
    if (!text(ownerId)) throw new NativeSourceError('source-owner');
    return { ownerId, hostSessionId: this.host, frontendEpoch: this.epoch, allowRootChange };
  }
  async settle(ticket: NativeSourceTicket, ownerId: string, decision: 'adopt' | 'reject') {
    await this.connected;
    if (!isNativeSourceTicket(ticket) || ticket.sourceHostSessionId !== this.host || !text(ownerId)) throw new NativeSourceError('source-token');
    return this.send('settle', { frontendEpoch: this.epoch, token: ticket.sourceToken, ticketEpoch: ticket.sourceEpoch, reservationOwner: ticket.sourceOwner, ownerId, decision });
  }
  matches(ticket: NativeSourceTicket) { return isNativeSourceTicket(ticket) && ticket.sourceHostSessionId === this.host; }
  markUnconfirmedWrite(identity?: NativeSaveIdentity) {
    if (!identity || identity.hostSessionId !== this.host || identity.frontendEpoch !== this.epoch || !text(identity.originalRequestId) || !text(identity.ownerId)) {
      this.unconfirmed = true; return;
    }
    this.unconfirmedWrites.set(identity.originalRequestId, { ...identity });
  }
  async confirmSave(receipt: NativeSaveReceipt, preserve: () => Promise<void>): Promise<boolean> {
    const pending = this.unconfirmedWrites.get(receipt.originalRequestId);
    if (!pending || receipt.state !== 'terminal' || !isNativeFileResult('save-status', receipt) ||
      receipt.hostSessionId !== this.host || receipt.frontendEpoch !== this.epoch ||
      pending.hostSessionId !== receipt.hostSessionId || pending.frontendEpoch !== receipt.frontendEpoch || pending.ownerId !== receipt.ownerId) return false;
    await preserve();
    if (this.unconfirmedWrites.get(receipt.originalRequestId) !== pending || receipt.hostSessionId !== this.host || receipt.frontendEpoch !== this.epoch) return false;
    this.unconfirmedWrites.delete(receipt.originalRequestId);
    return true;
  }
  assertRetirable() {
    if (this.unconfirmed || this.unconfirmedWrites.size) throw new NativeSourceError('source-unconfirmed');
    if ([...this.pending.values()].some(work => work.operation === 'settle')) throw new NativeSourceError('source-busy');
  }
  beginClose() {
    const owner = ++this.closeOwner; this.closing = true;
    this.readCancels.forEach(cancel => cancel());
    return {
      flush: async () => {
        await this.connected.catch(() => {});
        while (this.jobs.size) await Promise.allSettled(this.jobs);
        while (this.pending.size) await Promise.all([...this.pending.values()].map(work => work.done));
        if (this.unconfirmed || this.unconfirmedWrites.size || this.uncertainSync || this.uncertainHandoffs.size) throw new NativeSourceError('source-unconfirmed');
      },
      release: () => { if (owner === this.closeOwner) this.closing = false; },
    };
  }
}
const sessions = new WeakMap<FileBridge, SourceSession>();
const session = (bridge: FileBridge) => { let value = sessions.get(bridge); if (!value) { value = new SourceSession(bridge); sessions.set(bridge, value); } return value; };
export function restoreNativeSources(bridge: FileBridge, manifest: OutputSourceManifest) { return session(bridge).restore(manifest); }
export function connectNativeSources(bridge: FileBridge) { return session(bridge).connected; }
export function settleNativeSource(bridge: FileBridge, ticket: NativeSourceTicket, ownerId: string, decision: 'adopt' | 'reject') { return session(bridge).settle(ticket, ownerId, decision); }
export function matchesNativeSource(bridge: FileBridge, ticket: NativeSourceTicket) { return sessions.get(bridge)?.matches(ticket) === true; }
export function syncPersistedNativeSources(bridge: FileBridge, manifest: OutputSourceManifest, owners: readonly string[]) { return session(bridge).syncPersisted(manifest, owners); }
export function readNativeSourceDocument(bridge: FileBridge, request: ReadRequest, consume: (document: NativeDocument, adopt: () => Promise<void>) => Promise<boolean>, signal?: AbortSignal) { return session(bridge).read(request, consume, signal); }
export function pickNativeSourceDocument(bridge: FileBridge, ownerId: string, consume: (document: NativeDocument, adopt: () => Promise<void>) => Promise<boolean>, signal?: AbortSignal) { return session(bridge).read({ ownerId, pick: true, interactive: true }, consume, signal); }
export function markNativeSourceReadReady(bridge: FileBridge) { session(bridge).markReady(); }
export function nativeSourceWriteContext(bridge: FileBridge, ownerId: string, allowRootChange: boolean) { return session(bridge).writeContext(ownerId, allowRootChange); }
export function markNativeSourceWriteUnconfirmed(bridge: FileBridge, identity?: NativeSaveIdentity) { session(bridge).markUnconfirmedWrite(identity); }
/** Only after the exact terminal receipt and this durable preservation callback succeed. */
export function confirmNativeSourceSave(bridge: FileBridge, receipt: NativeSaveReceipt, preserve: () => Promise<void>) { return session(bridge).confirmSave(receipt, preserve); }
export function assertNativeSourceRetirementSafe(bridge?: FileBridge) { if (bridge) sessions.get(bridge)?.assertRetirable(); }
export function beginNativeSourceClose(bridge?: FileBridge) {
  return bridge && sessions.has(bridge) ? session(bridge).beginClose() : { flush: () => Promise.resolve(), release: () => {} };
}
