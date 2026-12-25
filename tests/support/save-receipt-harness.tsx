import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useDocumentFileCommands } from '../../hooks/use-document-file-commands';
import { useDocumentClose } from '../../hooks/use-document-close';
import { DocumentSaveStatus } from '../../components/document-save-status';
import { UnsavedDialog } from '../../components/unsaved-dialog';
import { NativeFileError, type FileBridge } from '../../lib/native-files';
import { beginNativeSourceClose, nativeSourceWriteContext, restoreNativeSources, settleNativeSource, syncPersistedNativeSources, type NativeSourceTicket } from '../../lib/native-sources';
import { saveContentDigest } from '../../lib/native-save-recovery';
import { saveRecovery } from '../../lib/save-recovery';
import type { ReaderDocument, OpenDocument } from '../../lib/documents';
import type { ReaderSnapshot, ReaderStorage } from '../../lib/reader-storage';
import { sameReaderSnapshotInputs } from '../../lib/reader-storage';
import type { PendingSave } from '../../lib/pending-save';
import type { NativeSaveReceipt } from '../../lib/native-file-contract';
import type { NativeSourceMock } from './native-source-mock';
import { applyPlainSaveHistoryEvent, recoverPlainVersionCopy, type PlainSaveHistoryEvent } from '../../lib/plain-version-history';
import { PlainVersionHistory } from '../../components/plain-version-history';
import '../../app/globals.css';
import '../../app/interface-refresh.css';
import '../../app/b4-shell.css';
import '../../app/b4-dialogs.css';
import '../../app/theme-colors.css';

type Doc = ReaderDocument & { pendingSave?: PendingSave };
const storageBase = new URLSearchParams(location.search).get('storage') ?? '../../lib/';
const frozen = new URL(storageBase, import.meta.url).href.replace(/\/?$/, '/');
const { ReaderStorage: FrozenStorage } = await import(/* @vite-ignore */ frozen + 'reader-storage.ts') as { ReaderStorage: typeof ReaderStorage };
const { collectOutputSourceManifest } = await import(/* @vite-ignore */ frozen + 'output-source-manifest.ts') as typeof import('../../lib/output-source-manifest');
const backup = await import(/* @vite-ignore */ frozen + 'library-backup.ts') as typeof import('../../lib/library-backup');
const storage = new FrozenStorage();
const mode = new URLSearchParams(location.search).get('mode') ?? 'success';
const historyEnabled = new URLSearchParams(location.search).get('history') === '1', activeId = historyEnabled ? 'doc-two' : 'doc-one';
const api = { mode, calls: 0, writes: 0, acknowledgements: 0, adoptions: 0, approvals: 0, failBarrier: false, receipt: null as NativeSaveReceipt | null,
  failHistory: null as PlainSaveHistoryEvent['phase'] | null, historyError: '', failRestore: false, phases: [] as string[], beforeWritePreimage: null as string | null,
  readDisk: async (): Promise<ReaderSnapshot> => ({ imported: [] }),
  otherAllowed: async () => { try { await nativeSourceWriteContext(bridge, 'doc-two', false); return true; } catch { return false; } },
  backup: async () => ({ version: 0, imported: [] as Doc[] }),
};
Object.assign(window, { saveReceiptFixture: api });
const listeners = new Set<(event: MessageEvent) => void>();
const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
const bridge: FileBridge = {
  addEventListener: (_, listener) => { listeners.add(listener); }, removeEventListener: (_, listener) => { listeners.delete(listener); },
  postMessage: message => {
    if (message === 'close-approved') { api.approvals++; return; }
    if (mock?.handle(message)) return;
    if (!message.startsWith('file:')) return;
    const request = JSON.parse(message.slice(5));
    void (async () => {
      let result: unknown;
      if (request.operation === 'save') {
        api.calls++;
        if (historyEnabled) {
          const check = new FrozenStorage(), snapshot = await check.load(); check.close();
          api.beforeWritePreimage = snapshot.imported.find(doc => doc.id === 'doc-one')?.plainHistory?.pending?.content ?? null;
        }
        if (api.mode === 'cancel') {
          api.receipt = { originalRequestId: request.requestId, hostSessionId: request.source.hostSessionId, frontendEpoch: request.source.frontendEpoch,
            ownerId: request.source.ownerId, state: 'terminal', submittedContentDigest: await saveContentDigest(request.content), savedContentDigest: null,
            ok: false, result: null, source: null, code: 'cancelled', error: null, errorTruncated: false, recoveryPath: null, outputPath: null, outputOutcome: 'not-committed' };
          emit({ type: 'file-result', requestId: request.requestId, ok: false, error: { code: 'cancelled', outputOutcome: 'not-committed' }, result: null }); return;
        }
        api.writes++;
        const written = mock.savedDocument(request, { name: 'one.md', content: request.content, filePath: 'D:/one.md', assetRoot: 'D:/', fileVersion: 'v2', encoding: 'utf-8', lineEnding: 'none', fileKind: 'markdown' }) as OpenDocument & NativeSourceTicket;
        const { content: _body, ...metadata } = written;
        const digest = await saveContentDigest(request.content);
        api.receipt = { originalRequestId: request.requestId, hostSessionId: request.source.hostSessionId, frontendEpoch: request.source.frontendEpoch,
          ownerId: request.source.ownerId, state: 'terminal', submittedContentDigest: digest, savedContentDigest: api.mode === 'unknown' ? null : digest,
          ok: api.mode !== 'unknown', result: api.mode === 'unknown' ? null : metadata as NativeSaveReceipt['result'],
          source: { token: written.sourceToken, epoch: written.sourceEpoch, ownerId: written.sourceOwner, path: written.filePath!, documentOwner: request.source.ownerId },
          code: api.mode === 'unknown' ? 'io-error' : null, error: api.mode === 'unknown' ? 'simulated uncertain write' : null, errorTruncated: false,
          recoveryPath: null, outputPath: api.mode === 'unknown' ? 'D:/one.md' : null, outputOutcome: api.mode === 'unknown' ? 'unknown' : null };
        // The original writer finished, but the frontend receives a malformed
        // first reply. Only status may recover it; do not resend the write.
        result = api.mode === 'normal' ? written : { content: 'malformed original response' };
      } else if (request.operation === 'save-status') result = api.receipt;
      else if (request.operation === 'save-ack') { api.acknowledgements++; result = { content: '', acknowledged: true }; }
      else throw new Error('Unexpected fixture request: ' + request.operation);
      emit({ type: 'file-result', requestId: request.requestId, ok: true, error: null, result });
    })();
  },
};
const loaded = await storage.load();
const initial: Doc[] = loaded.imported.length ? loaded.imported : [
  { id: 'doc-one', name: 'one.md', content: 'old', draft: 'new draft', origin: '本地导入', addedAt: 1, filePath: 'D:/one.md', fileVersion: 'v1', assetRoot: 'D:/', fileKind: 'markdown' },
  { id: 'doc-two', name: 'two.md', content: 'other stable', origin: '本地导入', addedAt: 1, filePath: 'D:/two.md', fileVersion: 'v1', assetRoot: 'D:/', fileKind: 'markdown' },
];
await storage.save({ imported: initial, activeId });
const mock: NativeSourceMock = window.createNativeSourceMock({ emit, resolveDocument: () => null });
await restoreNativeSources(bridge, collectOutputSourceManifest(initial));
function Harness() {
  const [docs, setDocs] = useState(initial);
  const snapshot = useMemo(() => ({ imported: docs, activeId }), [docs]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const latest = useRef<ReaderSnapshot | null>(snapshot);
  const lease = useRef<ReturnType<typeof beginNativeSourceClose> | null>(null);
  useLayoutEffect(() => { latest.current = snapshot; });
  const publish = async (documents: Doc[]) => {
    const next = { ...latest.current!, imported: documents };
    await storage.barrier(next); latest.current = next; setDocs(documents);
  };
  const files = useDocumentFileCommands({ current: docs[0], docs, desktop: bridge, t: text => text,
    latestLibrary: latest,
    confirmTask: async () => true, onRelink: async () => {},
    pendingSaveFor: id => (latest.current?.imported.find(doc => doc.id === id) as Doc)?.pendingSave,
    onPrepareSave: async target => { await storage.barrier(latest.current!); return target; },
    onCommitSave: async (target, result, resume) => {
      if (!resume) { await settleNativeSource(bridge, result, target.id, 'adopt'); api.adoptions++; }
      const { sourceToken: _token, sourceEpoch: _epoch, sourceOwner: _owner, sourceHostSessionId: _host, ...document } = result;
      const saved = { ...(historyEnabled ? latest.current!.imported.find(doc => doc.id === target.id)! : target), ...document, draft: historyEnabled ? 'late manual draft' : undefined };
      await publish((latest.current!.imported as Doc[]).map(doc => doc.id === target.id ? saved : doc));
      await syncPersistedNativeSources(bridge, collectOutputSourceManifest(latest.current!.imported), [target.id]);
      return saved;
    },
    onProtectDrafts: () => storage.barrier(latest.current!),
    onSaveHistoryEvent: historyEnabled ? async event => {
      try {
      api.phases.push(event.phase);
      if (api.failHistory === event.phase) { api.failHistory = null; throw new DOMException('Injected history storage failure', 'QuotaExceededError'); }
      const base = latest.current!, current = base.imported.find(doc => doc.id === event.original.target.id)!;
      const updated = await applyPlainSaveHistoryEvent(current, event), next = { ...base, imported: base.imported.map(doc => doc.id === updated.id ? updated : doc) };
      await storage.saveIfCurrent(next, () => sameReaderSnapshotInputs(base, latest.current));
      latest.current = next; setDocs(next.imported); return updated;
      } catch (error) { api.historyError = error instanceof Error ? error.message : String(error); throw error; }
    } : undefined,
    onKeepUnknownSave: async (target, pending, ticket) => {
      let stage: NativeFileError['saveStage'] = 'prepare';
      try {
        if (api.failBarrier) throw new DOMException('Injected storage failure', 'QuotaExceededError');
        await publish((latest.current!.imported as Doc[]).map(doc => doc.id === target.id ? { ...doc, pendingSave: pending } : doc));
        stage = 'settle'; if (ticket) await settleNativeSource(bridge, ticket, target.id, 'adopt');
        stage = 'reconcile'; await syncPersistedNativeSources(bridge, collectOutputSourceManifest(latest.current!.imported), [target.id]);
      } catch (error) { const failure = new NativeFileError('save-preservation-failed'); failure.saveStage = stage; failure.cause = error; throw failure; }
    },
  });
  const close = useDocumentClose({ setDocs, snapshot, storage, storageStatus: 'saved', desktop: bridge, t: text => text,
    unresolved:files.pendingReceipt, dirty: docs.some(doc => doc.draft !== undefined), fileSaving: files.fileSaving, savingFile: files.savingFile,
    setFileError: files.setFileError, saveDocument: files.saveDocument, latestSnapshot: () => latest.current!,
    beforeClose: async () => { lease.current = beginNativeSourceClose(bridge); await lease.current.flush(); },
    cancelClose: () => { lease.current?.release(); lease.current = null; },
  });
  useLayoutEffect(() => {
    api.readDisk = async () => { const check = new FrozenStorage(), snapshot = await check.load(); check.close(); return snapshot; };
    api.backup = async () => {
      const text = await backup.createCompleteLibraryBackup(latest.current!, await storage.resourcesFor(latest.current!));
      const decoded = await backup.readCompleteLibraryBackup(text);
      const target = new FrozenStorage({ databaseName: 'malo-library-test-save-receipt-copy' }); await target.load();
      await target.saveWithResources(decoded.snapshot, decoded.resources); target.close();
      const reopened = new FrozenStorage({ databaseName: 'malo-library-test-save-receipt-copy' });
      const restored = await reopened.load(); reopened.close();
      return { version: JSON.parse(text).version, imported: restored.imported as Doc[] };
    };
  });
  return <main><DocumentSaveStatus doc={docs[0]} state={files.fileStates['doc-one']} native stored busy={files.fileSaving}
    onSave={() => void files.saveDocument(false, docs[0])} onRecover={request => { if (request.action === 'query-save') void files.recoverSave(request.documentId); }} t={text => text} />
    <button onClick={() => emit({ type: 'close-request' })}>Close fixture</button>
    {historyEnabled && <button onClick={() => setHistoryOpen(true)}>Open target history</button>}
    {historyOpen && <PlainVersionHistory doc={docs.find(doc => doc.id === 'doc-one')!} scopeLabel="左侧资料" t={text => text} onClose={() => setHistoryOpen(false)} onRestoreCopy={async versionId => {
      const base = latest.current!, current = base.imported.find(doc => doc.id === 'doc-one')!;
      const { source, copy } = recoverPlainVersionCopy(current, versionId, crypto.randomUUID(), Date.now());
      if (api.failRestore) throw new DOMException('Injected copy failure', 'QuotaExceededError');
      const next = { ...base, imported: [...base.imported.map(doc => doc.id === source.id ? source : doc), copy] };
      await storage.saveIfCurrent(next, () => sameReaderSnapshotInputs(base, latest.current)); latest.current = next; setDocs(next.imported); return true;
    }} />}
    <output data-testid="error">{files.fileError}</output><output data-testid="ready">{String(close.closeReady)}</output>
    {close.closeOpen && <UnsavedDialog documents={close.closeDocuments} activities={close.closeActivities} progress={close.closeProgress} busy={close.closeBusy || files.fileSaving}
      error={files.fileError} onChoose={choice => void close.chooseClose(choice)} t={text => text}
      recovery={close.closeProgress && saveRecovery(files.fileStates[close.closeProgress.documentId]) ? { documentId: close.closeProgress.documentId, ...saveRecovery(files.fileStates[close.closeProgress.documentId])! } : null} />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
