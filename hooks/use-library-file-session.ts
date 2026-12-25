import {
  useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState,
  type Dispatch, type RefObject, type SetStateAction,
} from 'react';
import type { ReaderDocument as Doc } from '@/lib/documents';
import type { DocumentIntakeController } from '@/lib/document-intake';
import { createDocumentSaveTransactions } from '@/lib/document-save-transactions';
import { settleActiveEditorInput } from '@/lib/editor-session';
import { NativeFileError } from '@/lib/native-files';
import { NativeSourceError, pickNativeSourceDocument } from '@/lib/native-sources';
import { collectOutputSourceManifest, mergeOutputSourceManifests, type OutputSourceManifest } from '@/lib/output-source-manifest';
import type { ReaderStorage } from '@/lib/reader-storage';
import type { FileSaveState } from '@/lib/save-recovery';
import { SourceProjection } from '@/lib/source-projection';
import { SourceRetainers } from '@/lib/source-retainers';
import { useDocumentFileCommands } from './use-document-file-commands';
import type { ExternalFileState } from './use-file-monitor';
import { useStructuredLibrarySave } from './use-structured-library-save';

type Options = Pick<Parameters<typeof useDocumentFileCommands>[0], 'current' | 'docs' | 'desktop' | 't' | 'latestLibrary' | 'confirmTask'> & {
  storage: ReaderStorage;
  intake: DocumentIntakeController;
  ready: boolean;
  closePending: RefObject<boolean>;
  setDocs: Dispatch<SetStateAction<Doc[]>>;
  setExternalFiles: Dispatch<SetStateAction<Record<string, ExternalFileState>>>;
  toast: (message: string) => void;
};

const transferError = '关联交接未完成，稿件与保护引用仍保留。请用“检查文件变更”重试。';

/** A single source manifest serves save, relink, backup, removal and close. */
function useLibrarySources({ desktop, intake, storage, latestLibrary }: Options, report: RefObject<() => void>) {
  const [sourceRetainers] = useState(() => new SourceRetainers());
  const [sourceProjection] = useState(() => {
    let backups: OutputSourceManifest = { owners: [], complete: false };
    const manifest = (docs: Doc[]) => mergeOutputSourceManifests([collectOutputSourceManifest(docs), backups]);
    return new SourceProjection({
      bridge: desktop, retainers: sourceRetainers, exclusive: work => intake.exclusive(work),
      prepare: async refresh => {
        const snapshot = latestLibrary.current!;
        await storage.barrier({ ...snapshot, imported: snapshot.imported.filter(doc => doc.origin === '本地导入') });
        backups = await storage.readRetainedBackupSources({ refresh });
        return manifest(snapshot.imported);
      },
      current: () => manifest(latestLibrary.current?.imported ?? []),
      report: () => report.current(),
    });
  });
  useEffect(() => {
    sourceProjection.start();
    return () => sourceProjection.stop();
  }, [sourceProjection]);
  return { sourceProjection, sourceRetainers };
}

/** Serializes user requests. An admitted close or removal already owns its queue. */
export function useLibraryFileSession(options: Options) {
  const { current, docs, desktop, t, latestLibrary, confirmTask, storage, setDocs,
    intake, ready, closePending, setExternalFiles, toast } = options;
  const sourceRestoration = useRef<Promise<unknown> | null>(null);
  const report = useRef<() => void>(() => {});
  const { sourceProjection, sourceRetainers } = useLibrarySources(options, report);
  const transactions = useMemo(() => createDocumentSaveTransactions({
    storage, latest: latestLibrary, desktop, setDocs,
    syncOwner: id => sourceProjection.syncInExclusive([id]),
  }), [storage, latestLibrary, desktop, setDocs, sourceProjection]);

  const files = useDocumentFileCommands({
    current, docs, desktop, t, latestLibrary, confirmTask,
    onRelink: relinkLibraryDocument,
    onPrepareSave: transactions.prepare,
    onCommitSave: transactions.commit,
    pendingSaveFor: transactions.pendingSaveFor,
    onProtectDrafts: transactions.protectDrafts,
    onKeepUnknownSave: transactions.keepUnknown,
    onSaveHistoryEvent: transactions.history,
    onRecoverWorkingCopy: async doc => {
      const name = await transactions.recoverCopy(doc);
      toast(t('已创建独立工作稿') + ' · ' + name);
    },
  });
  const { savingFile, setFileSaving, setFileError, setFileStates, setRelinkTargets } = files;
  useLayoutEffect(() => {
    report.current = () => setFileError(t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。'));
  }, [report, t, setFileError]);

  function restoreSources() {
    if (!desktop || sourceRestoration.current) return;
    sourceRestoration.current = intake.exclusive(() => sourceProjection.restoreInExclusive())
      .catch(() => setFileError(t('来源登记未完成，导出仍使用新文件名；原资料未改动。')));
  }

  const recoverAssociations = useEffectEvent(async () => {
    await sourceRestoration.current;
    const ids = latestLibrary.current?.imported.filter(doc => doc.association?.transfer).map(doc => doc.id) ?? [];
    for (const id of ids) {
      if (closePending.current || intake.isClosing()) return;
      await intake.exclusive(() => transactions.reconcile(id));
    }
  });
  const recoveryStarted = useRef(false);
  useEffect(() => {
    if (!ready || !desktop || recoveryStarted.current) return;
    recoveryStarted.current = true;
    void recoverAssociations().catch(() => setFileError(t(transferError)));
  }, [ready, desktop, t, setFileError]);

  async function relinkLibraryDocument(id: string) {
    if (!desktop || savingFile.current || closePending.current || intake.isClosing()) return;
    const target = latestLibrary.current?.imported.find(item => item.id === id);
    if (!target) return;
    if (target.structured) {
      setFileError(t('校订资料的原件已保留在资料库，当前不支持将文字文件重新关联到结构稿。'));
      return;
    }
    setFileSaving(true);
    setFileError('');
    try {
      const settled = await settleActiveEditorInput();
      settled?.snapshot.save();
      const captured = await intake.exclusive(() => transactions.prepare(target));
      // The native picker can remain open. Recheck the association when its result enters the queue.
      const accepted = await pickNativeSourceDocument(desktop, id, (linked, adopt) => intake.exclusive(async () => {
        if (closePending.current || intake.isClosing()) throw new Error('document-association-stale');
        const occupied = await transactions.relink(captured, linked, adopt);
        if (!occupied) return true;
        setRelinkTargets(old => ({ ...old, [id]: occupied }));
        return false;
      }));
      if (accepted) setExternalFiles(old => { const next = { ...old }; delete next[id]; return next; });
    } catch (error) {
      if ((error instanceof NativeFileError || error instanceof NativeSourceError) && error.code === 'cancelled') return;
      setFileError(t(error instanceof Error && error.message === 'document-association-resources-unverified'
        ? '本地图片与撤销上下文尚未准备好跨目录关联，当前稿件和原关联已保留。' : transferError));
    } finally {
      setFileSaving(false);
    }
  }

  const saveInExclusive = useStructuredLibrarySave({
    storage, latest: latestLibrary, saving: savingFile, setBusy: setFileSaving, setError: setFileError, t, setDocs,
    ordinary: files.saveDocument, setStates: setFileStates,
  });
  const saveRequested = useRef(false);
  async function saveDocument(saveAs = false, target?: Doc, onSaved?: (doc: Doc) => void, valid?: () => boolean) {
    if (saveRequested.current || !target) return false;
    saveRequested.current = true;
    try {
      return await intake.exclusive(() => saveInExclusive(saveAs, target, onSaved, valid));
    } finally {
      saveRequested.current = false;
    }
  }

  function saveStateFor(doc: Doc): FileSaveState | undefined {
    const state = files.fileStates[doc.id];
    // Keep the previous error available for a failed lookup without showing
    // stale recovery actions while the native reply is outstanding.
    if (state?.activity === 'query') return { activity: 'query' };
    if (doc.pendingSave) return {
      ...state, error: t('原保存已经终结，目标结果仍需核对。当前稿件与未决目标已保留，这份资料暂停写入。'),
      errorCode: 'save-terminal-unknown', outputOutcome: 'unknown', errorTargetPath: doc.pendingSave.targetPath,
    };
    if (doc.plainHistory?.pending && !state?.error && !state?.activity)
      return { hasSaveReceipt: true, errorCode: 'save-restart-pending', error: t('上次保存已中断，请核对原请求。') };
    return state;
  }

  return {
    fileError: files.fileError, setFileError, fileSaving: files.fileSaving, setFileSaving, savingFile,
    importImage: files.importImage, relinkFile: files.relinkFile, relinkTargets: files.relinkTargets, relinkLibraryDocument,
    saveDocument, saveInExclusive, saveRequested, saveStateFor, setFileStates, recoverSave: files.recoverSave,
    hasSaveError: () => Object.values(files.fileStates).some(state => state.error),
    checkingSave: files.fileSaving && Object.values(files.fileStates).some(state => state.activity === 'query'),
    hasUnresolvedSave: files.hasUnresolvedSave, pendingReceipt: files.pendingReceipt,
    sourceProjection, sourceRetainers, sourceRestoration, restoreSources, reconcileAssociationInExclusive: transactions.reconcile,
  };
}
