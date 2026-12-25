import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  useEffect,
  useEffectEvent,
  useState,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { settleActiveEditorInput } from '@/lib/editor-session';
import { storageFailureMessage } from '@/lib/storage-errors';
import type { ReaderDocument as Doc } from '@/lib/documents';
import type { ReaderStorage, ReaderSnapshot } from '@/lib/reader-storage';
import { sameAssociation, withDocumentDraft } from '@/lib/document-association';
import type { FileBridge } from '@/lib/native-files';
import type { UnsubmittedAnnotation } from '@/lib/annotation-workspace';
import type { CloseSaveProgress, CloseActivity, CloseChoice } from '@/lib/document-close';
import {
  documentHasDraft,
  discardDocumentDraft,
} from '@/lib/library-structured';
import {
  captureStructuredLibraryInput,
  mergeStructuredLibraryCapture,
} from '@/lib/structured-library-session';

type Options = {
  setDocs: Dispatch<SetStateAction<Doc[]>>;
  commandDocument?: Doc;
  snapshot: ReaderSnapshot;
  storage: ReaderStorage;
  storageStatus: string;
  desktop?: FileBridge;
  t: (key: string) => string;
  dirty: boolean;
  fileSaving: boolean;
  savingFile: RefObject<boolean>;
  setFileError: (error: string) => void;
  saveDocument: (
    saveAs?: boolean,
    target?: Doc,
    onSaved?: (document: Doc) => void,
  ) => Promise<boolean>;
  beforeClose?: () => Promise<void>;
  beforeApprove?: () => Promise<void>;
  cancelClose?: () => void;
  saveForClose?: Options['saveDocument'];
  latestSnapshot?: () => ReaderSnapshot;
  backgroundBusy?: boolean;
  unresolved?:(doc:Doc)=>boolean;
  pendingNotes?:(snapshot:ReaderSnapshot)=>UnsubmittedAnnotation[];
  getActivities?:()=>CloseActivity[];
};

// A discard applies only to drafts the close prompt was opened for. Some may
// already have been saved by a partially completed batch.
function canDiscard(docs: Doc[], prompted: Doc[]) {
  const originals = new Map(prompted.map(doc => [doc.id, doc]));
  return docs.every(doc => {
    if (!documentHasDraft(doc)) return true;
    const original = originals.get(doc.id);
    return !!original && sameAssociation(original, doc) &&
      original.content === doc.content && original.draft === doc.draft &&
      original.association?.draftSource?.id === doc.association?.draftSource?.id &&
      original.structured?.revision === doc.structured?.revision;
  });
}

/** Native approval follows input submission, every file save and the final storage barrier. */
export function useDocumentClose({
  setDocs,
  commandDocument,
  snapshot,
  storage,
  storageStatus,
  desktop,
  t,
  dirty,
  fileSaving,
  savingFile,
  setFileError,
  saveDocument,
  beforeClose,
  beforeApprove,
  cancelClose,
  saveForClose,
  latestSnapshot,
  backgroundBusy = false,
  unresolved, pendingNotes, getActivities,
}: Options) {
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeReady, setCloseReady] = useState(false);
  const [closeDocuments, setCloseDocuments] = useState<Doc[]>([]);
  const [closeProgress, setCloseProgress] = useState<CloseSaveProgress | null>(null);
  const [closeNotes,setCloseNotes] = useState<UnsubmittedAnnotation[]>([]);
  const [closeActivities,setCloseActivities] = useState<CloseActivity[]>([]);
  const [waitingForClose,setWaitingForClose] = useState(false);
  const closeBatch = useRef({ documents: [] as Doc[], saved: new Map<string, Doc>() });
  const preparingClose = useRef(false);
  const choosingClose = useRef(false);
  const approved = useRef(false);
  const awaitingDiscard = useRef<ReaderSnapshot | null>(null);
  const showingChoice = useRef(false);
  const closeAfterSave = useRef(false);
  const saveShortcut = useEffectEvent((saveAs: boolean) =>
    preparingClose.current || !commandDocument ? Promise.resolve(false) : saveDocument(saveAs, commandDocument),
  );
  // The host can still refuse to close after the local transaction commits.
  // Restore the live draft state before resuming autosave, never replay file writes.
  const restoreAfterRefusal = async (message: string) => {
    const prior = awaitingDiscard.current;
    awaitingDiscard.current = null;
    if (prior) {
      try {
        await storage.barrier(latestSnapshot?.() ?? prior);
      } catch (error) {
        return t(storageFailureMessage(error, true));
      }
    }
    return message;
  };
  const approve = async (final: ReaderSnapshot, discarded = new Set<string>(), keepNotes = true) => {
    const discard = discarded.size > 0;
    if (approved.current) return;
    const prompted = closeBatch.current.documents;
    const discardChanged = () => t('草稿已变化，未放弃修改。请取消关闭后重新检查。');
    const unsafe = (value:ReaderSnapshot) => value.imported.some(doc=>unresolved?.(doc));
    const notes = pendingNotes?.(final) ?? [];
    const notesChanged = (value:ReaderSnapshot)=>JSON.stringify(pendingNotes?.(value) ?? [])!==JSON.stringify(notes);
    if (unsafe(final) || getActivities?.().some(item=>item.blocking)) {
      setFileError(t('保存结果尚未确认，请先核对写入。'));
      if (!showingChoice.current) {preparingClose.current=false;cancelClose?.();}
      setCloseBusy(false);
      return;
    }
    if ((discard && !canDiscard(final.imported, prompted)) ||
        final.imported.some(doc=>discarded.has(doc.id) && doc.structured && !doc.structured.saved) ||
        (pendingNotes && JSON.stringify(closeNotes)!==JSON.stringify(notes))) {
      setFileError(discardChanged());
      setCloseBusy(false);
      return;
    }
    let stored = false;
    try {
      await storage.barrier({
        ...final,
        ...(pendingNotes ? {unsubmittedAnnotations:keepNotes && notes.length ? notes : undefined} : {}),
        imported: discard ? final.imported.map(doc => discarded.has(doc.id) && documentHasDraft(doc) ? discardDocumentDraft(doc) : doc) : final.imported,
      });
      stored = true;
      if (discard || pendingNotes && !keepNotes) awaitingDiscard.current = final;
      await beforeApprove?.();
      const after = latestSnapshot?.();
      if (after && (unsafe(after) || getActivities?.().some(item=>item.blocking) || !canDiscard(after.imported, final.imported) || notesChanged(after))) {
        setFileError(await restoreAfterRefusal(discardChanged()));
        if (!showingChoice.current) {preparingClose.current=false;cancelClose?.();}
        setCloseBusy(false);
        return;
      }
      approved.current = true;
      setCloseReady(true);
      desktop?.postMessage('close-approved');
    } catch (error) {
      approved.current = false;
      const message = stored ? t('窗口未能关闭，请重试或取消。') : t(storageFailureMessage(error, true));
      setFileError(await restoreAfterRefusal(message));
      setCloseReady(false);
      setCloseBusy(false);
      setCloseProgress(previous => previous ? { ...previous, status: 'stopped' } : null);
      if(!showingChoice.current){preparingClose.current=false;cancelClose?.();}
    }
  };
  const handleClose = useEffectEvent(async () => {
    if (preparingClose.current || closeBusy || closeOpen || closeReady) return;
    if (savingFile.current || fileSaving) {
      closeAfterSave.current = true;
      setWaitingForClose(true);
      return;
    }
    closeAfterSave.current = false;
    setWaitingForClose(false);
    const activities = getActivities?.() ?? [];
    setCloseActivities(activities);
    preparingClose.current = true;
    setCloseBusy(true);
    setFileError('');
    let pendingDirty = false;
    let captured = snapshot;
    try {
      await beforeClose?.();
      captured = latestSnapshot?.() ?? snapshot;
      const active = await settleActiveEditorInput();
      if (active) {
        active.snapshot.save();
        const doc = captured.imported.find((item) => item.id === active.documentId);
        pendingDirty ||= !!doc && active.snapshot.value !== doc.content;
        setDocs((existing) =>
          existing.map((item) =>
            item.id === active.documentId
              ? withDocumentDraft(item, active.snapshot.value)
              : item,
          ),
        );
        captured = {
          ...captured,
          imported: captured.imported.map((item) =>
            item.id === active.documentId
              ? withDocumentDraft(item, active.snapshot.value)
              : item,
          ),
        };
      }
      const structured = captureStructuredLibraryInput();
      if (structured) {
        const imported = captured.imported.map((item) =>
          mergeStructuredLibraryCapture(item, structured),
        );
        captured = { ...captured, imported };
        pendingDirty ||= imported.some(documentHasDraft);
        setDocs((existing) =>
          existing.map(
            (doc) => imported.find((item) => item.id === doc.id) ?? doc,
          ),
        );
      }
      pendingDirty ||= captured.imported.some(documentHasDraft);
    } catch (error) {
      preparingClose.current=false;setCloseBusy(false);cancelClose?.();
      setFileError(
        t(error instanceof Error ? error.message : '编辑器交接失败，请重试。'),
      );
      return;
    }
    const notes = pendingNotes?.(captured) ?? [];
    const unconfirmed = captured.imported.filter(doc=>unresolved?.(doc));
    const unresolvedJobs = (getActivities?.() ?? []).filter(item=>item.blocking);
    // A confirmed terminal-unknown receipt is already a durable record.
    // The only way out is to keep the working copy *and* its target evidence.
    const retained = captured.imported.filter(doc=>doc.pendingSave && !unresolved?.(doc))
      .map(doc=>({documentId:doc.id,name:doc.name,state:t('原保存已经终结，目标结果仍需核对。当前稿件与未决目标已保留，这份资料暂停写入。')}));
    const pending = [...retained,...activities.filter(item=>!item.blocking),...unresolvedJobs,...unconfirmed.map(doc=>({
      documentId:doc.id,name:doc.name,state:t('保存结果尚未确认，请先核对写入。'),blocking:true,
    }))];
    setCloseNotes(notes);
    setCloseActivities(pending);
    if (pendingDirty || notes.length || pending.length) {
      const documents = [...new Map(captured.imported.filter(documentHasDraft).map(doc=>[doc.id,doc])).values()];
      closeBatch.current = { documents, saved: new Map() };
      setCloseDocuments(documents);
      setCloseProgress(null);
      showingChoice.current=true;setCloseBusy(false);setCloseOpen(true);
    }
    else {
      setCloseBusy(true);
      await approve(captured);
    }
  });
  const chooseClose = async (
    choice: CloseChoice,
  ) => {
    if (choosingClose.current || approved.current || closeBusy || fileSaving) return;
    if (choice === 'cancel') {
      showingChoice.current=false;preparingClose.current=false;cancelClose?.();
      setCloseOpen(false);
      setCloseProgress(null);
      setCloseDocuments([]);setCloseNotes([]);setCloseActivities([]);
      closeBatch.current = { documents: [], saved: new Map() };
      setFileError('');
      return;
    }
    choosingClose.current=true;
    setCloseBusy(true);
    setFileError('');
    try {
    let final = latestSnapshot?.() ?? snapshot;
    const { documents, saved } = closeBatch.current;
    const action = (id:string) => typeof choice==='string' ? choice : choice.actions.get(id);
    const discarded = new Set(documents.filter(doc=>!saved.has(doc.id) && action(doc.id)==='discard').map(doc=>doc.id));
    if (final.imported.some(doc=>unresolved?.(doc) ||
        doc.pendingSave && (documentHasDraft(doc) && action(doc.id)!=='keep' || discarded.has(doc.id)))) {
      setFileError(t('保存结果尚未确认，请先核对写入。'));setCloseBusy(false);return;
    }
    if (documents.some(doc=>!saved.has(doc.id) && (!action(doc.id) ||
        doc.structured && (action(doc.id)==='saveAs'||discarded.has(doc.id)&&!doc.structured.saved)))) {
      setFileError(t('草稿已变化，未放弃修改。请取消关闭后重新检查。'));setCloseBusy(false);return;
    }
    if (documents.some(doc=>action(doc.id)==='save' || action(doc.id)==='saveAs')) {
      for (const [index, original] of documents.entries()) {
        const outcome = action(original.id);
        if (saved.has(original.id) || (outcome !== 'save' && outcome !== 'saveAs')) continue;
        const doc = (latestSnapshot?.() ?? snapshot).imported.find(item => item.id === original.id);
        const progress: CloseSaveProgress = {
          documentId: original.id, name: doc?.name ?? original.name,
          index: index + 1, total: documents.length, saved: saved.size, completedIds:[...saved.keys()], status: 'saving',
        };
        setCloseProgress(progress);
        if (!doc) {
          setFileError(t('当前资料已离开本次关闭范围，请取消关闭后重新检查。'));
          setCloseProgress({ ...progress, status: 'stopped' });
          setCloseBusy(false);
          return;
        }
        if (!documentHasDraft(doc)) { saved.set(doc.id, doc); continue; }
        if (
          !(await (saveForClose??saveDocument)(outcome==='saveAs', doc, (result) =>
            saved.set(doc.id, result),
          ))
        ) {
          setCloseBusy(false);
          setCloseProgress({ ...progress, saved: saved.size, completedIds:[...saved.keys()], status: 'stopped' });
          return;
        }
      }
      setCloseProgress(previous => previous ? { ...previous, saved: saved.size, completedIds:[...saved.keys()], status: 'protecting' } : null);
      const latest = latestSnapshot?.() ?? snapshot;
      // Completed writes are receipts, not authority to replace a newer Doc.
      // In particular, metadata/source handoffs may finish while another file
      // is saving. Keep the latest object and stop if a new draft appeared.
      const changed = latest.imported.find(doc => saved.has(doc.id) && documentHasDraft(doc));
      if (changed) {
        saved.delete(changed.id);
        setCloseProgress({ documentId: changed.id, name: changed.name,
          index: documents.findIndex(doc => doc.id === changed.id) + 1,
          total: documents.length, saved: saved.size, completedIds:[...saved.keys()], status: 'stopped' });
        setFileError(t('保存后仍有新修改，稿件已保留。请继续保存或取消关闭。'));
        setCloseBusy(false);
        return;
      }
      final = latest;
    } else {
      setCloseProgress(null);
    }
    if (final.imported.some(doc=>documentHasDraft(doc) && (!action(doc.id) || saved.has(doc.id) ||
        !documents.some(original=>original.id===doc.id)))) {
      setFileError(t('草稿已变化，未放弃修改。请取消关闭后重新检查。'));setCloseBusy(false);return;
    }
    await approve(final,discarded,typeof choice==='string' || choice.keepNotes!==false);
    }catch(error){setCloseBusy(false);setCloseProgress(previous => previous ? { ...previous, status: 'stopped' } : null);setFileError(t(storageFailureMessage(error,true)));}
    finally{choosingClose.current=false;}
  };
  useEffect(() => {
    if (!fileSaving && !savingFile.current && closeAfterSave.current) void handleClose();
  }, [fileSaving, savingFile]);
  const handleNativeCloseBlocked = useEffectEvent(async () => {
    if (!approved.current) return;
    approved.current = false;
    const message = await restoreAfterRefusal(t('导出任务仍未确认，窗口已保留。请处理系统输出窗口后再次关闭。'));
    preparingClose.current=false;choosingClose.current=false;showingChoice.current=false;
    setCloseReady(false);setCloseBusy(false);setCloseOpen(false);cancelClose?.();
    setCloseProgress(null);
    setCloseDocuments([]);setCloseNotes([]);setCloseActivities([]);
    closeBatch.current = { documents: [], saved: new Map() };
    setFileError(message);
  });
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (desktop && (event.key === 'F5' || event.ctrlKey && event.key.toLowerCase() === 'r')) {
        if (!isCompositionKey(event) && !event.altKey) event.preventDefault();
        return;
      }
      // AltGr can appear as Ctrl+Alt. Text input must never request a file write.
      if (
        event.defaultPrevented || isCompositionKey(event) || event.altKey || event.getModifierState('AltGraph') ||
        document.querySelector('dialog:modal') ||
        savingFile.current
      )
        return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!event.repeat) void saveShortcut(event.shiftKey);
      }
    };
    const close = (event: MessageEvent) => {
      if (event.data?.type === 'close-request') void handleClose();
      if (event.data?.type === 'native-close-blocked') void handleNativeCloseBlocked();
    };
    window.addEventListener('keydown', keyboard);
    desktop?.addEventListener('message', close);
    return () => {
      window.removeEventListener('keydown', keyboard);
      desktop?.removeEventListener('message', close);
    };
  }, [desktop, savingFile]);
  const unsent = useEffectEvent(()=>!!pendingNotes?.(snapshot).length || !!getActivities?.().length);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (dirty || fileSaving || backgroundBusy || storageStatus !== 'saved' || unsent())
        event.preventDefault();
    };
    // Native closure awaits an explicit storage transaction before approval.
    if (!desktop) window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [desktop, dirty, fileSaving, backgroundBusy, storageStatus]);

  return { closeOpen, closeBusy, closeReady, closeDocuments, closeProgress, chooseClose,
    closeActivities, closeNotes, waitingForClose,
    stopWaiting:()=>{closeAfterSave.current=false;setWaitingForClose(false);} };

}
