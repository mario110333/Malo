import {
  documentAssetRoot, ensureDocumentAssociation, finishDocumentAssociation, prepareDocumentRelink,
  prepareDocumentSave, sameAssociation, withDocumentDraft,
} from './document-association';
import { documentPathKey, type OpenDocument, type ReaderDocument as Doc } from './documents';
import { editorValue, hasEditorRetainers, settleActiveEditorInput } from './editor-session';
import { NativeFileError, type FileBridge } from './native-files';
import { settleNativeSource, type NativeSourceTicket } from './native-sources';
import type { PendingSave } from './pending-save';
import { persistPlainSaveHistory } from './plain-save-transaction';
import { recoverPlainWorkingCopy, type PlainSaveHistoryEvent } from './plain-version-history';
import { sameReaderSnapshotInputs, type ReaderSnapshot, type ReaderStorage } from './reader-storage';
import { captureStructuredLibraryInput, mergeStructuredLibraryCapture } from './structured-library-session';

type Host = {
  desktop?: FileBridge;
  latest: { current: ReaderSnapshot | null };
  storage: Pick<ReaderStorage, 'barrier' | 'saveIfCurrent'>;
  setDocs: (update: Doc[] | ((docs: Doc[]) => Doc[])) => void;
  syncOwner: (id: string) => Promise<void>;
};

function captureDraft(doc: Doc) {
  const live = editorValue(doc.id);
  return live === undefined ? doc : withDocumentDraft(doc, live);
}

function localSnapshot(snapshot: ReaderSnapshot): ReaderSnapshot {
  return { ...snapshot, imported: snapshot.imported.filter(doc => doc.origin === '本地导入') };
}

/** The caller owns the intake queue. These operations never acquire it or send another file write. */
export function createDocumentSaveTransactions({ desktop, latest, storage, setDocs, syncOwner }: Host) {
  const find = (id: string) => latest.current?.imported.find(doc => doc.id === id);

  function requireCurrent(id: string, expected?: Doc) {
    const doc = find(id);
    if (!doc || (expected && !sameAssociation(expected, doc))) throw new Error('document-association-stale');
    return doc;
  }

  function publish(candidate: Doc) {
    // A newer edit may have arrived between the native reply and publication.
    const doc = captureDraft(candidate);
    const replace = (docs: Doc[]) => docs.map(item => item.id === doc.id ? doc : item);
    const base = latest.current!;
    const next = { ...base, imported: replace(base.imported) };
    latest.current = next;
    setDocs(replace);
    return next;
  }

  async function reconcile(id: string) {
    if (!desktop) return;
    const doc = find(id);
    const transfer = doc?.association?.transfer;
    await syncOwner(id);
    if (!doc || !transfer) return;
    const current = requireCurrent(id, doc);
    publish(finishDocumentAssociation(current, transfer.id, transfer.toGeneration));
    try {
      await syncOwner(id);
    } catch (error) {
      const live = find(id);
      if (live?.association?.generation === transfer.toGeneration && !live.association.transfer)
        publish({ ...live, association: { ...live.association, transfer } });
      throw error;
    }
  }

  // Save and relink need the same durable association before the picker opens.
  async function prepare(target: Doc) {
    const current = requireCurrent(target.id, target);
    if (current.association?.transfer) await reconcile(target.id);
    const live = requireCurrent(target.id);
    const prepared = ensureDocumentAssociation(live, crypto.randomUUID());
    const snapshot = prepared === live ? latest.current! : publish(prepared);
    await storage.barrier(localSnapshot(snapshot));
    return requireCurrent(target.id);
  }

  async function commit(target: Doc, result: OpenDocument & NativeSourceTicket, resume?: { adopted: true }) {
    if (!desktop) throw new Error('source-unavailable');
    let stage: NonNullable<NativeFileError['saveStage']> = resume ? 'association' : 'settle';
    try {
      if (!resume) await settleNativeSource(desktop, result, target.id, 'adopt');
      stage = 'association';
      const current = requireCurrent(target.id);
      const alreadyPublished = resume && current.filePath === result.filePath &&
        current.fileVersion === result.fileVersion && current.content === result.content;
      if (!alreadyPublished) {
        if (!sameAssociation(target, current)) throw new Error('document-association-stale');
        const { sourceToken: _token, sourceEpoch: _epoch, sourceOwner: _owner, sourceHostSessionId: _host, ...document } = result;
        const candidate = prepareDocumentSave(captureDraft(current), document, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID());
        stage = 'publish';
        publish({ ...candidate, origin: '本地导入' });
      }
      stage = 'reconcile';
      await reconcile(target.id);
      return requireCurrent(target.id);
    } catch (cause) {
      const failure = new NativeFileError('association-unconfirmed', undefined, result.filePath, 'committed-unverified');
      failure.saveStage = stage;
      failure.sourceAdopted = stage !== 'settle';
      failure.cause = cause;
      throw failure;
    }
  }

  async function captureDrafts() {
    const settled = await settleActiveEditorInput();
    settled?.snapshot.save();
    const structured = captureStructuredLibraryInput();
    const snapshot = localSnapshot(latest.current!);
    return { ...snapshot, imported: snapshot.imported.map(doc => {
      if (structured?.documentId === doc.id) return mergeStructuredLibraryCapture(doc, structured);
      return settled?.documentId === doc.id ? withDocumentDraft(doc, settled.snapshot.value) : doc;
    }) };
  }

  async function keepUnknown(target: Doc, pendingSave: PendingSave, ticket?: NativeSourceTicket) {
    let stage: NonNullable<NativeFileError['saveStage']> = 'prepare';
    let adopted = false;
    try {
      const captured = await captureDrafts();
      const doc = captured.imported.find(item => item.id === target.id);
      if (!doc || doc.pendingSave && doc.pendingSave.requestId !== pendingSave.requestId)
        throw new Error('document-association-stale');
      // Quarantine the target durably before consuming the only native ticket.
      await storage.barrier({ ...captured, imported: captured.imported.map(item => item.id === target.id ? { ...item, pendingSave } : item) });
      publish({ ...requireCurrent(target.id), pendingSave });
      stage = 'settle';
      if (ticket && desktop) {
        await settleNativeSource(desktop, ticket, target.id, 'adopt');
        adopted = true;
      }
      stage = 'reconcile';
      await syncOwner(target.id);
    } catch (cause) {
      const failure = new NativeFileError('save-preservation-failed');
      failure.saveStage = stage;
      failure.sourceAdopted = adopted;
      failure.cause = cause;
      throw failure;
    }
  }

  async function recoverCopy(target: Doc) {
    const base = latest.current!;
    const current = find(target.id);
    if (!current?.plainHistory?.pending || current.plainHistory.pending.id !== target.plainHistory?.pending?.id)
      throw new Error('plain-history-target-changed');
    const live = editorValue(target.id);
    const captured = live === undefined ? current : withDocumentDraft(current, live);
    const copy = recoverPlainWorkingCopy(captured, 'local-' + crypto.randomUUID(), Date.now());
    const imported = [...base.imported, copy];
    await storage.saveIfCurrent(localSnapshot({ ...base, imported }),
      () => sameReaderSnapshotInputs(base, latest.current) && editorValue(target.id) === live);
    latest.current = { ...latest.current!, imported };
    setDocs(imported);
    return copy.name;
  }

  async function relink(captured: Doc, linked: OpenDocument, adopt: () => Promise<void>) {
    const doc = requireCurrent(captured.id, captured);
    const existing = latest.current!.imported.find(item => item.id !== doc.id && documentPathKey(item) === documentPathKey(linked));
    if (existing) return existing.id;
    const rootKey = (root?: string) => root?.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    if (rootKey(documentAssetRoot(doc)) !== rootKey(linked.assetRoot) && doc.fileKind !== 'text') {
      if (hasEditorRetainers(doc.id) || (await import('./markdown')).renderDocument(doc.draft ?? doc.content).imagePaths.some(path => !/^(?:https?:|data:)/i.test(path)))
        throw new Error('document-association-resources-unverified');
    }
    const candidate = prepareDocumentRelink(doc, linked, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID());
    await adopt();
    publish(candidate);
    await reconcile(doc.id);
  }

  return {
    prepare, commit, reconcile, relink, keepUnknown, recoverCopy,
    protectDrafts: async () => storage.barrier(await captureDrafts()),
    history: (event: PlainSaveHistoryEvent) => persistPlainSaveHistory(event, { storage, latest, publish }),
    pendingSaveFor: (id: string) => find(id)?.pendingSave,
  };
}
