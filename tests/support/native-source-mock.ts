import type { Page } from '@playwright/test';
import type { NativeDocument, NativeFileRequests } from '../../lib/native-file-contract';
import type { NativeSourceState, NativeSourceTicket } from '../../lib/native-sources';

// Protocol simulation only. This helper does not grant native access or prove
// real picker, disk, identity, lease, persistence or window-close behavior.
export type MockSourceRequest = { protocol: 1; requestId: string; operation: string; hostSessionId?: string; frontendEpoch?: string; [key: string]: unknown };
export type MockSourceReadRequest = MockSourceRequest & { operation: 'read-document' | 'relink-document'; ownerId: string; readKey: string; interactive: boolean; path?: string; encoding?: string };
export type MockSourceSaveRequest = { operation: 'save' | 'save-as'; path?: string; source?: NativeFileRequests['save']['source'] };
export type HeldSourceRead = {
  request: MockSourceReadRequest; ticket: NativeSourceTicket;
  complete: (document?: NativeDocument, options?: { allowLateSuccess?: boolean }) => void;
  fail: (code: string) => void;
};
export type NativeSourceMock = {
  handle: (message: string) => boolean;
  openDocument: (document: NativeDocument) => NativeDocument & NativeSourceTicket & { type: 'open-document' };
  /** Call only for a fixture's known successful write; failures must not reserve. */
  savedDocument: (request: MockSourceSaveRequest, document: NativeDocument) => NativeDocument & Partial<NativeSourceTicket>;
  snapshot: () => NativeSourceState;
  requests: MockSourceRequest[];
  inspect: () => { pending: NativeSourceTicket[]; adopted: { ownerId: string; ticket: NativeSourceTicket }[]; reads: { readKey: string; ownerId: string; cancelled: boolean }[] };
};
export type NativeSourceMockOptions = {
  emit: (data: unknown) => void;
  resolveDocument: (request: MockSourceReadRequest) => NativeDocument | null;
  hold?: (request: MockSourceReadRequest) => boolean;
  onHold?: (read: HeldSourceRead) => void;
  onRequest?: (request: MockSourceRequest) => void;
  schedule?: (deliver: () => void) => void;
};
declare global {
  interface Window {
    createNativeSourceMock: (options: NativeSourceMockOptions) => NativeSourceMock;
    __nativeSourceMock?: NativeSourceMock;
  }
}

/** The factory is read lazily by each fixture after all init scripts ran. */
export async function installNativeSourceMock(page: Page) {
  await page.addInitScript(() => {
    window.createNativeSourceMock = options => {
      type Reference = { ticket: NativeSourceTicket; path: string; documentOwner?: string };
      type Read = { request: MockSourceReadRequest; reference: Reference; document: NativeDocument; cancelled: boolean; queued: boolean };
      const host = 'mock-source-host-' + crypto.randomUUID();
      let epoch = 'mock-bootstrap-' + crypto.randomUUID(), sequence = 0, revision = 0, restored = false, manifestComplete = false;
      let manifest = new Map<string, { paths: string[]; unknown: string[] }>();
      const pending = new Map<string, Reference>(), adopted = new Map<string, Map<string, Reference>>(), reads = new Map<string, Read>();
      const requests: MockSourceRequest[] = [];
      const schedule = options.schedule ?? queueMicrotask;
      const fail = (code: string): never => { throw new Error(code); };
      const text = (value: unknown, max = 128): string => typeof value === 'string' && value.trim() && value.length <= max && !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ? value : fail('source-invalid-request');
      const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail('source-invalid-request');
      const keys = (value: Record<string, unknown>, expected: string[]) => { if (Object.keys(value).length !== expected.length || expected.some(key => !(key in value))) fail('source-invalid-request'); };
      const number = (value: unknown): number => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : fail('source-invalid-request');
      const locator = (value: unknown) => { const path = text(value, 32767); return /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path : fail('source-locator'); };
      const adoptedCount = () => [...adopted.values()].reduce((sum, owner) => sum + owner.size, 0);
      const snapshot = (): NativeSourceState => ({ protocol: 1, hostSessionId: host, frontendEpoch: epoch, acceptedSequence: sequence, revision, restored, manifestComplete, catalogComplete: false, replacementReady: false, ownerCount: manifest.size, pathCount: [...manifest.values()].reduce((sum, owner) => sum + owner.paths.length, 0), unknownCount: [...manifest.values()].reduce((sum, owner) => sum + owner.unknown.length, 0), pendingCount: pending.size, adoptedCount: adoptedCount(), gaps: ['remaining-native-routes', 'asset-inventory', 'live-manifest-handoff', 'physical-identity-and-leases'] });
      const reply = (request: MockSourceRequest, result: unknown, code?: string) => options.emit({ type: 'source-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: host, ok: !code, result: code ? null : result, error: code ? { code } : null });
      const stateReply = (request: MockSourceRequest) => { const state = snapshot(); schedule(() => reply(request, state)); };
      const reserve = (document: NativeDocument, documentOwner?: string): Reference => {
        if (pending.size >= 128 || pending.size + adoptedCount() >= 8192) return fail('source-limit');
        const token = crypto.randomUUID(), reference = { path: locator(document.filePath), documentOwner, ticket: { sourceToken: token, sourceEpoch: epoch, sourceOwner: 'mock-reservation-' + token, sourceHostSessionId: host } };
        pending.set(token, reference); revision++; return reference;
      };
      const covers = (ownerId: string, path: string) => manifest.get(ownerId)?.paths.some(value => value.toLowerCase() === path.toLowerCase()) === true;
      const requireConfirmed = (request: MockSourceRequest) => { if (!restored || sequence === 0) fail('source-restore-required'); if (number(request.sequence) !== sequence) fail('source-sequence'); };
      const candidateManifest = (request: MockSourceRequest) => {
        if (typeof request.complete !== 'boolean' || !Array.isArray(request.owners) || request.owners.length > 4096) return fail('source-invalid-request');
        const candidate = new Map<string, { paths: string[]; unknown: string[] }>(); let pathCount = 0, unknownCount = 0;
        for (const value of request.owners) {
          const owner = object(value); keys(owner, ['ownerId', 'paths', 'unknown']); const ownerId = text(owner.ownerId);
          if (candidate.has(ownerId) || !Array.isArray(owner.paths) || !Array.isArray(owner.unknown) || (pathCount += owner.paths.length) > 8192 || (unknownCount += owner.unknown.length) > 8192) fail('source-limit');
          const refs = new Set<string>();
          const paths = (owner.paths as unknown[]).map(value => { const entry = object(value); keys(entry, ['ref', 'kind', 'path']); const ref = text(entry.ref, 256); if (refs.has(ref) || !['document', 'original', 'asset'].includes(String(entry.kind))) fail('source-invalid-request'); refs.add(ref); return locator(entry.path); });
          const unknown = (owner.unknown as unknown[]).map(reason => text(reason, 256));
          if (request.complete && unknown.length) fail('source-invalid-request');
          candidate.set(ownerId, { paths, unknown });
        }
        return candidate;
      };
      const complete = (read: Read, document = read.document, code?: string, allowLateSuccess = false) => {
        if (read.queued || reads.get(read.request.readKey) !== read) fail('source-read-already-completed');
        if (!code && document.filePath.toLowerCase() !== read.reference.path.toLowerCase()) fail('source-path-mismatch');
        const fixed = structuredClone(document); read.queued = true;
        schedule(() => {
          const failure = code ?? (read.cancelled && !allowLateSuccess ? 'cancelled' : undefined);
          reads.delete(read.request.readKey);
          if (failure) { if (pending.get(read.reference.ticket.sourceToken) === read.reference) { pending.delete(read.reference.ticket.sourceToken); revision++; } reply(read.request, null, failure); }
          else reply(read.request, { state: snapshot(), document: fixed, ticket: structuredClone(read.reference.ticket) });
        });
      };
      const mock: NativeSourceMock = {
        requests, snapshot,
        inspect: () => ({ pending: [...pending.values()].map(value => structuredClone(value.ticket)), adopted: [...adopted].flatMap(([ownerId, refs]) => [...refs.values()].map(value => ({ ownerId, ticket: structuredClone(value.ticket) }))), reads: [...reads.values()].map(read => ({ readKey: read.request.readKey, ownerId: read.request.ownerId, cancelled: read.cancelled })) }),
        openDocument(document) { const reference = reserve(document); return { ...structuredClone(document), ...reference.ticket, type: 'open-document' }; },
        savedDocument(request, document) {
          if (request.operation !== 'save' && request.operation !== 'save-as') fail('source-invalid-request');
          const fixed = structuredClone(document);
          if (request.source == null) return fixed; // Existing untracked file fixtures remain supported.
          const source = object(request.source); keys(source, ['ownerId', 'hostSessionId', 'frontendEpoch', 'allowRootChange']);
          const ownerId = text(source.ownerId);
          if (typeof source.allowRootChange !== 'boolean') fail('source-invalid-request');
          if (text(source.hostSessionId) !== host || text(source.frontendEpoch) !== epoch || !restored) fail('source-epoch');
          const directory = (value: unknown) => { const path = locator(value).replaceAll('/', '\\'); return path.slice(0, path.lastIndexOf('\\')).toLowerCase(); };
          if (request.operation === 'save-as' && !source.allowRootChange && (!request.path || directory(request.path) !== directory(fixed.filePath))) fail('association-resources-unverified');
          if (request.operation === 'save' && locator(request.path).toLowerCase() !== locator(fixed.filePath).toLowerCase()) fail('source-path-mismatch');
          // Share reservation mechanics, but keep a save bound to its document owner.
          // Never use openDocument(): that represents an unbound native-open event.
          const reference = reserve(fixed, ownerId);
          return { ...fixed, ...structuredClone(reference.ticket) };
        },
        handle(message) {
          if (!message.startsWith('source:')) return false;
          let request: MockSourceRequest = { protocol: 1, requestId: 'invalid-source-request', operation: 'invalid' };
          try {
            if (message.length > 4 * 1024 * 1024) fail('source-frame-limit');
            request = object(JSON.parse(message.slice(7))) as MockSourceRequest;
            text(request.requestId); text(request.operation); if (request.protocol !== 1) fail('source-protocol');
            requests.push(structuredClone(request)); options.onRequest?.(structuredClone(request));
            const fields: Record<string, string[]> = { capabilities: [], 'begin-restore': ['expectedEpoch', 'frontendEpoch'], sync: ['frontendEpoch', 'sequence', 'owners', 'complete'], status: ['frontendEpoch'], settle: ['frontendEpoch', 'token', 'ticketEpoch', 'reservationOwner', 'ownerId', 'decision'], claims: ['frontendEpoch', 'sequence', 'ownerId'], handoff: ['frontendEpoch', 'sequence', 'ownerId', 'claims'], 'read-document': ['frontendEpoch', 'readKey', 'ownerId', 'path', 'interactive', ...('encoding' in request ? ['encoding'] : [])], 'relink-document': ['frontendEpoch', 'readKey', 'ownerId', 'interactive'], 'cancel-read': ['frontendEpoch', 'readKey', 'ownerId'] };
            if (!fields[request.operation]) fail('source-operation');
            keys(request, ['protocol', 'requestId', 'operation', ...(request.operation === 'capabilities' ? [] : ['hostSessionId']), ...fields[request.operation]]);
            if (request.operation === 'capabilities') { stateReply(request); return true; }
            if (text(request.hostSessionId) !== host) fail('source-session');
            if (request.operation === 'begin-restore') { const next = text(request.frontendEpoch); if (text(request.expectedEpoch) !== epoch || next === epoch) fail('source-epoch'); epoch = next; sequence = 0; restored = false; manifestComplete = false; revision++; stateReply(request); return true; }
            if (text(request.frontendEpoch) !== epoch) fail('source-epoch');
            if (request.operation === 'sync') { const candidate = candidateManifest(request), next = number(request.sequence); if (next <= sequence) fail('source-sequence'); manifest = candidate; sequence = next; restored = true; manifestComplete = request.complete as boolean; revision++; stateReply(request); }
            else if (request.operation === 'status') stateReply(request);
            else if (request.operation === 'settle') {
              const token = text(request.token), ownerId = text(request.ownerId), reference = pending.get(token);
              if (!reference || reference.ticket.sourceEpoch !== text(request.ticketEpoch) || reference.ticket.sourceOwner !== text(request.reservationOwner)) fail('source-token');
              if (request.decision !== 'adopt' && request.decision !== 'reject') fail('source-decision');
              if (reference!.documentOwner ? reference!.documentOwner !== ownerId : request.decision === 'reject' && reference!.ticket.sourceOwner !== ownerId) fail('source-owner');
              if (request.decision === 'adopt') { if (!adopted.has(ownerId)) { if (adopted.size >= 4096) fail('source-limit'); adopted.set(ownerId, new Map()); } adopted.get(ownerId)!.set(token, reference!); }
              pending.delete(token); revision++; stateReply(request);
            } else if (request.operation === 'claims' || request.operation === 'handoff') {
              requireConfirmed(request); const ownerId = text(request.ownerId), owner = adopted.get(ownerId);
              if (request.operation === 'claims') { const all = [...owner?.values() ?? []].sort((left, right) => left.ticket.sourceToken.localeCompare(right.ticket.sourceToken)), eligible = all.filter(value => covers(ownerId, value.path)); const result = { state: snapshot(), claims: eligible.slice(0, 32).map(value => ({ token: value.ticket.sourceToken, epoch: value.ticket.sourceEpoch, ownerId: value.ticket.sourceOwner, path: value.path })), remainingCount: all.length, blockedCount: all.length - eligible.length }; schedule(() => reply(request, result)); }
              else {
                if (!Array.isArray(request.claims) || request.claims.length < 1 || request.claims.length > 32) fail('source-limit');
                const tokens = new Set<string>();
                for (const value of request.claims as unknown[]) { const claim = object(value); keys(claim, ['token', 'epoch', 'ownerId']); const token = text(claim.token), reference = owner?.get(token); if (tokens.has(token)) fail('source-invalid-request'); tokens.add(token); if (!reference || reference.ticket.sourceEpoch !== text(claim.epoch) || reference.ticket.sourceOwner !== text(claim.ownerId) || !covers(ownerId, reference.path)) fail('source-handoff-conflict'); }
                for (const token of tokens) owner!.delete(token); if (owner!.size === 0) adopted.delete(ownerId); revision++; stateReply(request);
              }
            } else if (request.operation === 'cancel-read') {
              const readKey = text(request.readKey), ownerId = text(request.ownerId), read = reads.get(readKey);
              if (read && (read.request.ownerId !== ownerId || read.request.frontendEpoch !== request.frontendEpoch)) fail('source-owner');
              if (read) read.cancelled = true; stateReply(request); // A cancel acknowledgement never erases the pending read/ticket.
            } else {
              if (!restored || sequence === 0) fail('source-restore-required');
              const readRequest = request as MockSourceReadRequest; text(readRequest.ownerId); text(readRequest.readKey);
              if (typeof readRequest.interactive !== 'boolean' || request.operation === 'relink-document' && !readRequest.interactive) fail('source-invalid-request');
              if (request.operation === 'read-document') locator(readRequest.path);
              if (reads.has(readRequest.readKey) || reads.size >= 16) fail('source-busy');
              const document = options.resolveDocument(readRequest);
              if (!document) { schedule(() => reply(request, null, request.operation === 'relink-document' ? 'cancelled' : 'not-opened')); return true; }
              if (request.operation === 'read-document' && readRequest.path!.toLowerCase() !== document.filePath.toLowerCase()) fail('source-path-mismatch');
              const hold = options.hold?.(readRequest) ?? false;
              if (hold && !options.onHold) fail('source-invalid-request');
              const reference = reserve(document, readRequest.ownerId), read: Read = { request: readRequest, reference, document: structuredClone(document), cancelled: false, queued: false };
              reads.set(readRequest.readKey, read);
              if (hold) options.onHold!({ request: structuredClone(readRequest), ticket: structuredClone(reference.ticket), complete: (value, settings) => complete(read, value, undefined, settings?.allowLateSuccess), fail: code => complete(read, undefined, code) });
              else complete(read);
            }
          } catch (error) { const code = error instanceof Error && error.message.startsWith('source-') ? error.message : 'source-invalid-request'; schedule(() => reply(request, null, code)); }
          return true;
        },
      };
      window.__nativeSourceMock = mock;
      return mock;
    };
  });
}
