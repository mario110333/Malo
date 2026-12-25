import type { ReaderDocument } from './documents';
import type { PendingSave } from './pending-save';
import type { SaveIntent } from './save-recovery';
import { NativeFileError, requestNativeFile, type FileBridge } from './native-files';
import type { NativeDocument, NativeSaveIdentity, NativeSaveReceipt } from './native-file-contract';
import { confirmNativeSourceSave, nativeSourceWriteContext, type NativeSourceTicket } from './native-sources';
import { interruptedHistoryEvent, type PlainSaveHistoryEvent } from './plain-version-history';
import { sameAssociation } from './document-association';

export type OriginalSave = {
  identity: NativeSaveIdentity;
  intent: SaveIntent;
  target: ReaderDocument;
  text: string;
  submittedDigest: string;
  consumptionStarted?: boolean;
  sourceAdopted?: boolean;
};
export async function saveContentDigest(text: string) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}
function source(identity: NativeSaveIdentity) {
  return { hostSessionId: identity.hostSessionId, frontendEpoch: identity.frontendEpoch, ownerId: identity.ownerId, allowRootChange: false };
}
export async function acknowledgeNativeSave(bridge: FileBridge, identity: NativeSaveIdentity) {
  return requestNativeFile(bridge, { operation: 'save-ack', targetRequestId: identity.originalRequestId, source: source(identity) });
}
export async function queryNativeSave(bridge: FileBridge, original: OriginalSave, operation: 'save-status' | 'cancel-save-selection' = 'save-status'): Promise<NativeSaveReceipt> {
  const receipt = await requestNativeFile(bridge, { operation, targetRequestId: original.identity.originalRequestId, source: source(original.identity) });
  if (receipt.originalRequestId !== original.identity.originalRequestId || receipt.hostSessionId !== original.identity.hostSessionId || receipt.frontendEpoch !== original.identity.frontendEpoch || receipt.ownerId !== original.identity.ownerId ||
    receipt.state !== 'unknown' && receipt.submittedContentDigest !== original.submittedDigest)
    throw new NativeFileError('save-receipt-identity');
  return receipt;
}

/** Reconciliation is read-only on the file. Lost evidence leaves both the preimage and working draft intact. */
export async function recoverInterruptedSave(bridge: FileBridge, doc: ReaderDocument, docs: ReaderDocument[], handlers: {
  history: (event: PlainSaveHistoryEvent) => Promise<ReaderDocument | void>;
  commit: (target: ReaderDocument, result: NativeDocument & NativeSourceTicket) => Promise<ReaderDocument>;
}): Promise<'saved'|'not-committed'|'unknown'|'active'> {
  const original = interruptedHistoryEvent(doc);
  if (!original || doc.association?.transfer || await saveContentDigest(original.target.content) !== doc.plainHistory!.pending!.beforeDigest) return 'unknown';
  const source = await nativeSourceWriteContext(bridge,doc.id,false);
  const same = sameAssociation(doc,original.target);
  if (!same && (!doc.filePath || !doc.fileVersion)) return 'unknown';
  const request = {operation:'save-restart-status' as const,source,previousSave:original.identity,submittedDigest:original.submittedDigest,
    occupiedPaths:docs.flatMap(item => item.id!==doc.id && item.filePath ? [item.filePath] : []),
    ...(!same ? {path:doc.filePath,expectedVersion:doc.fileVersion} : {})};
  const reply = await requestNativeFile(bridge,request);
  if (reply.status === 'active') return 'active';
  if (reply.status === 'saved') {
    if (reply.saved.sourceHostSessionId !== source.hostSessionId || reply.saved.sourceEpoch !== source.frontendEpoch)
      throw new NativeFileError('save-receipt-identity');
    const document = await handlers.commit(doc,reply.saved);
    await handlers.history({phase:'commit',original,document});
  } else if (reply.status === 'not-committed') {
    await handlers.history({phase:'not-committed',original});
  } else return 'unknown';
  await requestNativeFile(bridge,{...request,acknowledge:true}).catch(()=>{});
  return reply.status;
}
async function savedDocument(bridge: FileBridge, original: OriginalSave, receipt: NativeSaveReceipt): Promise<NativeDocument & NativeSourceTicket> {
  const metadata = receipt.result!;
  let content = original.text;
  if (receipt.savedContentDigest !== original.submittedDigest) {
    // A native codec can normalize the returned text (e.g. leading U+FEFF).
    // Read only after terminal proof and require exactly the receipt version.
    const read = await requestNativeFile(bridge, { operation: 'read', path: metadata.filePath, encoding: metadata.encoding });
    if (read.fileVersion !== metadata.fileVersion || await saveContentDigest(read.content) !== receipt.savedContentDigest)
      throw new NativeFileError('save-receipt-target-changed', undefined, metadata.filePath, 'committed-unverified');
    content = read.content;
  }
  return { ...metadata, content };
}

/** Explicit recovery of one original request; never sends save/save-as. */
export async function recoverOriginalSave(bridge: FileBridge, original: OriginalSave, handlers: {
  current: (id: string) => ReaderDocument | undefined;
  commit: (target: ReaderDocument, saved: NativeDocument & NativeSourceTicket) => Promise<ReaderDocument>;
  resume?: (target: ReaderDocument, saved: NativeDocument & NativeSourceTicket) => Promise<ReaderDocument>;
  protectDrafts?: () => Promise<void>;
  keepUnknown?: (target: ReaderDocument, pending: PendingSave, ticket?: NativeSourceTicket) => Promise<void>;
  history?: (event: PlainSaveHistoryEvent) => Promise<ReaderDocument | void>;
}): Promise<{ state: 'unknown' | 'in-flight' | 'saved' | 'retained-unknown' | 'not-committed'; document?: ReaderDocument; receipt: NativeSaveReceipt }> {
  const receipt = await queryNativeSave(bridge, original);
  if (receipt.state !== 'terminal') return { state: receipt.state, receipt };
  let document: ReaderDocument | undefined;
  const confirm = await confirmNativeSourceSave(bridge, receipt, async () => {
    if (receipt.ok) {
      const saved = await savedDocument(bridge, original, receipt);
      if (original.consumptionStarted) {
        if (original.sourceAdopted && handlers.resume) {
          document = await handlers.resume(original.target, saved);
        } else {
        // Never replay an adoption. A later explicit association check may have
        // completed it; only accept the exact saved content/version already live.
        const current = handlers.current(original.target.id);
        if (!current || current.filePath !== saved.filePath || current.fileVersion !== saved.fileVersion || current.content !== saved.content || current.association?.transfer || !handlers.protectDrafts)
          throw new NativeFileError('save-association-needs-review', undefined, saved.filePath, 'committed-unverified');
        await handlers.protectDrafts(); document = current;
        }
      } else {
        original.consumptionStarted = true;
        try { document = await handlers.commit(original.target, saved); }
        catch (error) {
          if (error instanceof NativeFileError && error.sourceAdopted) original.sourceAdopted = true;
          throw error;
        }
      }
      // Keep the original receipt and preimage recoverable until history is durable.
      original.sourceAdopted = true;
      try { document = await handlers.history?.({ phase: 'commit', original, document }) ?? document; }
      catch (cause) {
        const failure = new NativeFileError('save-history-unconfirmed', undefined, saved.filePath, 'committed-unverified');
        failure.saveStage = 'publish'; failure.sourceAdopted = true; failure.cause = cause; throw failure;
      }
    } else if (receipt.outputOutcome === 'not-committed') {
      if (!handlers.protectDrafts) throw new NativeFileError('save-draft-protection-unavailable');
      await handlers.protectDrafts();
      await handlers.history?.({ phase: 'not-committed', original });
    } else {
      const path = receipt.outputPath ?? receipt.source?.path;
      if (!path || !handlers.keepUnknown) throw new NativeFileError('save-draft-protection-unavailable');
      if (original.consumptionStarted && !original.sourceAdopted) throw new NativeFileError('save-association-needs-review');
      original.consumptionStarted = true;
      const ticket = receipt.source && !original.sourceAdopted ? { sourceToken: receipt.source.token, sourceEpoch: receipt.source.epoch,
        sourceOwner: receipt.source.ownerId, sourceHostSessionId: receipt.hostSessionId } : undefined;
      try {
        await handlers.keepUnknown(original.target, { requestId: receipt.originalRequestId, hostSessionId: receipt.hostSessionId,
          frontendEpoch: receipt.frontendEpoch, ownerId: receipt.ownerId, targetPath: path,
          submittedDigest: original.submittedDigest, outcome: 'unknown' }, ticket);
      } catch (error) {
        // A documented pre-adoption storage failure is retryable. Once any
        // adoption was sent, never infer its outcome or replay that decision.
        if (error instanceof NativeFileError && error.sourceAdopted) original.sourceAdopted = true;
        if (error instanceof NativeFileError && error.saveStage === 'prepare' && !original.sourceAdopted) original.consumptionStarted = false;
        throw error;
      }
    }
  });
  if (!confirm) throw new NativeFileError('save-receipt-identity');
  // A lost metadata acknowledgement cannot turn accepted durable content back
  // into an unknown write. No retry or additional file operation is issued.
  await acknowledgeNativeSave(bridge, original.identity).catch(() => {});
  return { state: receipt.ok ? 'saved' : receipt.outputOutcome === 'not-committed' ? 'not-committed' : 'retained-unknown', document, receipt };
}
