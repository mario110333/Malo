import {
  useCallback,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { ReaderDocument as Doc, OpenDocument } from '@/lib/documents';
import { documentAssetRoot, documentContextDraft, sameAssociation } from '@/lib/document-association';
import {
  NativeFileError,
  requestNativeFile,
  saveNativeFile,
  type FileBridge,
} from '@/lib/native-files';
import {
  settleActiveEditorInput,
  hasEditorRetainers,
  markEditorSaveBoundary,
} from '@/lib/editor-session';
import { isNativeSourceTicket, nativeSourceWriteContext, markNativeSourceWriteUnconfirmed, NativeSourceError, type NativeSourceTicket } from '@/lib/native-sources';
import { renderDocument } from '@/lib/markdown';
import type { ReaderSnapshot } from '@/lib/reader-storage';
import type { PendingSave } from '@/lib/pending-save';
import { acknowledgeNativeSave, queryNativeSave, recoverInterruptedSave, recoverOriginalSave, saveContentDigest, type OriginalSave } from '@/lib/native-save-recovery';
import type { PlainSaveHistoryEvent } from '@/lib/plain-version-history';
import {
  resourceRootMatches, resourceRootRestriction, resourceSaveError, saveFailureMessage, saveIntentFor,
  type FileSaveState, type SaveFailureDetails,
} from '@/lib/save-recovery';

type Options = {
  current?: Doc;
  docs: Doc[];
  desktop?: FileBridge;
  t: (key: string) => string;
  latestLibrary: RefObject<ReaderSnapshot | null>;
  confirmTask: (request: {
    title: string;
    body: string;
    action: string;
  }) => Promise<boolean>;
  onRelink: (id: string) => Promise<void>;
  onPrepareSave: (target: Doc) => Promise<Doc>;
  onCommitSave: (target: Doc, result: OpenDocument & NativeSourceTicket, resume?: { adopted: true }) => Promise<Doc>;
  pendingSaveFor?: (id: string) => PendingSave | undefined;
  onProtectDrafts?: () => Promise<void>;
  onKeepUnknownSave?: (target: Doc, pending: PendingSave, ticket?: NativeSourceTicket) => Promise<void>;
  onSaveHistoryEvent?: (event: PlainSaveHistoryEvent) => Promise<Doc | void>;
  onRecoverWorkingCopy?: (doc: Doc) => Promise<void>;
};

/** Document IDs remain fixed through saves, associations and asset insertion. */
export function useDocumentFileCommands({
  current,
  docs,
  desktop,
  t,
  latestLibrary,
  confirmTask,
  onRelink,
  onPrepareSave,
  onCommitSave,
  pendingSaveFor, onProtectDrafts, onKeepUnknownSave, onSaveHistoryEvent, onRecoverWorkingCopy,
}: Options) {
  const [fileError, setFileError] = useState('');
  const [fileSaving, renderSaving] = useState(false);
  const savingFile = useRef(false);
  // Native callbacks can arrive before React commits the visible busy state.
  const setFileSaving = useCallback((busy: boolean) => {
    savingFile.current = busy;
    renderSaving(busy);
  }, []);
  const pendingSaves = useRef(new Map<string, OriginalSave>());
  const [fileStates, setFileStates] = useState<Record<string, FileSaveState>>(
    {},
  );
  const [relinkTargets, setRelinkTargets] = useState<Record<string, string>>(
    {},
  );
  const relinkFile = useCallback(
    async (target = current) => {
      if (target) await onRelink(target.id);
    },
    [current, onRelink],
  );
  const hasUnresolvedSave = useCallback((doc: Doc) => !!doc.pendingSave || !!doc.plainHistory?.pending || pendingSaves.current.has(doc.id), []);
  const recordCancellation = useCallback((id: string) => {
    const noticeAt = Date.now();
    setFileStates(previous => ({ ...previous, [id]: { notice: 'cancel', noticeAt } }));
  }, []);
  const recordSaveFailure = useCallback(
    (id: string, error: string, details: SaveFailureDetails) =>
      setFileStates((previous) => ({
        ...previous,
        [id]: { activity: previous[id]?.activity, error, ...details },
      })),
    [],
  );
  const saveDocument = useCallback(
    async (
      saveAs = false,
      target = current,
      onSaved?: (document: Doc) => void,
      valid?: () => boolean,
    ): Promise<boolean> => {
      if (!target || target.unloaded || savingFile.current) return false;
      const durable = latestLibrary.current?.imported.find(doc=>doc.id===target!.id);
      if (durable?.plainHistory?.pending && !pendingSaves.current.has(target.id) && !durable.pendingSave) {
        const message=t('上次保存已中断，请核对原请求。');
        setFileError(message); recordSaveFailure(target.id,message,{errorCode:'save-restart-pending',hasSaveReceipt:true}); return false;
      }
      if (pendingSaveFor?.(target.id) || pendingSaves.current.has(target.id)) {
        const message = t('这份资料的原保存结果尚未处理，请先查询终态或导出完整恢复备份。');
        setFileError(message);
        recordSaveFailure(target.id, message, { errorCode: 'save-terminal-unknown', outputOutcome: 'unknown', hasSaveReceipt: pendingSaves.current.has(target.id), errorTargetPath: pendingSaveFor?.(target.id)?.targetPath });
        return false;
      }
      if (target.structured) { setFileError(t('校订稿请保存到资料库，外部文件通过导出生成。')); return false; }
      setFileSaving(true);
      let settled: Awaited<ReturnType<typeof settleActiveEditorInput>>;
      try {
        settled = await settleActiveEditorInput();
        settled?.snapshot.save();
        if (valid && !valid()) throw new Error('保存目标已切换，请确认当前文档后重试。');
      } catch (error) {
        setFileSaving(false);
        setFileError(
          t(
            error instanceof Error
              ? error.message
              : '输入尚未提交，请完成当前输入后重试。',
          ),
        );
        return false;
      }
      target =
        latestLibrary.current?.imported.find((doc) => doc.id === target!.id) ??
        target;
      const text =
        settled?.documentId === target.id
          ? settled.snapshot.value
          : (target.draft ?? target.content);
      let intent = saveIntentFor(target, saveAs);
      if (target.association?.transfer || target.filePath && target.fileKind !== 'text' && documentAssetRoot(target) !== target.assetRoot) {
        setFileSaving(false);
        const message = target.association?.transfer
          ? '关联交接未完成，稿件与保护引用仍保留。请用“检查文件变更”重试。'
          : resourceSaveError('association-resources-unverified')!;
        setFileError(t(message));
        recordSaveFailure(target.id, t(message), {
          errorCode: target.association?.transfer ? 'association-unconfirmed' : 'association-resources-unverified',
          intent,
          errorStage: 'prepare',
        });
        return false;
      }
      if (!desktop) {
        const url = URL.createObjectURL(
          new Blob([text], { type: 'text/markdown;charset=utf-8' }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = target.name;
        link.click();
        const documentId=target.id;
        setFileStates(previous => ({ ...previous, [documentId]: {
          ...previous[documentId],notice:'download',noticeAt:Date.now(),
        }}));
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        setFileSaving(false);
        return false;
      }
      const id = target.id;
      setFileStates((previous) => ({
        ...previous,
        [id]: { intent, activity: 'write' },
      }));
      setFileError('');
      let nativeWriteStarted = false, nativeWriteReturned = false, historyPrepared = false;
      let original: OriginalSave | undefined;
      let rootRestriction: ReturnType<typeof resourceRootRestriction>;
      let saveStage: NonNullable<NativeFileError['saveStage']> = 'prepare';
      try {
        target = await onPrepareSave(target);
        intent = saveIntentFor(target, saveAs);
        const as = intent !== 'write';
        const plainText = target.fileKind === 'text' || (!target.fileKind && /\.txt$/i.test(target.name));
        const detached = !target.filePath && target.portableSource;
        const readOnlyAssetSource = detached ? detached.filePath : undefined;
        const firstFile = !target.filePath && !documentAssetRoot(target) && !readOnlyAssetSource && !target.association?.draftSource;
        const imagePaths = as && !plainText
          ? renderDocument(text).imagePaths.filter(path => !/^(?:https?:|data:)/i.test(path))
          : undefined;
        const matchesRoot = resourceRootMatches(target.filePath ?? readOnlyAssetSource, documentAssetRoot(target));
        if (!target.filePath && imagePaths?.length && !matchesRoot)
          throw new NativeFileError('asset-source-unavailable');
        // Native code rechecks the source grant and hashes the pinned original
        // after the picker returns. A previous draft root must never be rebound.
        rootRestriction = resourceRootRestriction({
          plainText, firstFile, retainsEditor: !plainText && !firstFile && hasEditorRetainers(id),
          hasLocalImages: !!imagePaths?.length,
          hasAssetSource: matchesRoot && (!!readOnlyAssetSource || !!target.fileVersion && !documentContextDraft(target)),
        });
        const source = await nativeSourceWriteContext(desktop, id, rootRestriction === undefined);
        const originalRequestId = crypto.randomUUID();
        original = { identity: { originalRequestId, hostSessionId: source.hostSessionId, frontendEpoch: source.frontendEpoch, ownerId: source.ownerId },
          intent, target: structuredClone(target), text, submittedDigest: await saveContentDigest(text) };
        if (onSaveHistoryEvent) {
          try { await onSaveHistoryEvent({ phase: 'prepare', original }); historyPrepared = true; }
          catch (cause) {
            const failure = new NativeFileError('save-history-prepare-failed'); failure.saveStage = 'prepare'; failure.cause = cause; throw failure;
          }
        }
        saveStage = 'write';
        nativeWriteStarted = true;
        const submitted = original;
        const result = await saveNativeFile(desktop, {
          source,
          ...(as
            ? {
                operation: 'save-as' as const,
                readOnlyAssetSource,
                path: target.filePath,
                expectedVersion: target.fileVersion,
              }
            : {
                operation: 'save' as const,
                path: target.filePath!,
                expectedVersion: target.fileVersion!,
              }),
          name: target.name,
          content: text,
          // A close batch can keep this callback while earlier items acquire
          // new paths. Protect those current targets before the next chooser.
          occupiedPaths: (latestLibrary.current?.imported ?? docs)
            .filter((doc) => doc.id !== id && doc.filePath)
            .map((doc) => doc.filePath!),
          imagePaths,
          encoding: as ? 'utf-8' : target.encoding,
        }, originalRequestId, {
          inspect: operation => queryNativeSave(desktop, submitted, operation),
          update: wait => setFileStates(previous => previous[id]?.wait?.stage === wait.stage ? previous : {
            ...previous, [id]: { ...previous[id], wait },
          }),
        });
        nativeWriteReturned = true;
        saveStage = 'receipt';
        setFileStates(previous => previous[id]?.wait ? { ...previous, [id]: { ...previous[id], wait: undefined } } : previous);
        if (!isNativeSourceTicket(result)) {
          pendingSaves.current.set(id, original);
          markNativeSourceWriteUnconfirmed(desktop, original.identity);
          throw new NativeFileError('association-unconfirmed', undefined, result.filePath, 'committed-unverified');
        }
        saveStage = 'association';
        original.consumptionStarted = true;
        let saved = await onCommitSave(target, result);
        original.sourceAdopted = true;
        try { saved = await onSaveHistoryEvent?.({ phase: 'commit', original, document: saved }) ?? saved; }
        catch (cause) {
          const failure = new NativeFileError('save-history-unconfirmed', undefined, result.filePath, 'committed-unverified');
          failure.saveStage = 'publish'; failure.sourceAdopted = true; failure.cause = cause; throw failure;
        }
        await acknowledgeNativeSave(desktop, original.identity).catch(() => {});
        onSaved?.(saved);
        markEditorSaveBoundary(id);
        setFileStates((previous) => ({
          ...previous,
          [id]: { savedAt: Date.now(), intent },
        }));
        return true;
      } catch (caught) {
        let error = caught;
        let historyCleanupFailed = false;
        if (historyPrepared && original && (!nativeWriteStarted || error instanceof NativeFileError && error.outputOutcome === 'not-committed')) {
          try { await onSaveHistoryEvent?.({ phase: 'not-committed', original }); }
          catch (historyError) {
            historyCleanupFailed = true; pendingSaves.current.set(id, original);
            markNativeSourceWriteUnconfirmed(desktop, original.identity); error = historyError;
          }
        }
        if (original && nativeWriteReturned && saveStage === 'association') {
          original.sourceAdopted ||= error instanceof NativeFileError && error.sourceAdopted === true;
          pendingSaves.current.set(id, original);
          markNativeSourceWriteUnconfirmed(desktop, original.identity);
        }
        if (nativeWriteStarted && !nativeWriteReturned && (!(error instanceof NativeFileError) || error.code === 'invalid-result' ||
          error.outputOutcome !== undefined && error.outputOutcome !== 'not-committed')) {
          if (original) pendingSaves.current.set(id, original);
          markNativeSourceWriteUnconfirmed(desktop, original?.identity);
        }
        // onPrepareSave already protected this draft. A definite native
        // non-commit can release its terminal metadata, never a writer guard.
        if (original && !historyCleanupFailed && error instanceof NativeFileError && error.outputOutcome === 'not-committed')
          await acknowledgeNativeSave(desktop, original.identity).catch(() => {});
        if (!historyCleanupFailed && error instanceof NativeFileError && error.code === 'cancelled' && !pendingSaves.current.has(id)) {
          recordCancellation(id);
          return false;
        }
        const code = error instanceof NativeFileError || error instanceof NativeSourceError ? error.code : 'unknown';
        const native = error instanceof NativeFileError ? error : undefined;
        const message = t(saveFailureMessage(code, native?.outputOutcome, rootRestriction));
        setFileError(message + ` (${code})` + (native?.recoveryPath ? ` ${native.recoveryPath}` : ''));
        const cause = error instanceof Error ? error.cause : undefined;
        const causeCode = cause instanceof NativeFileError ? cause.code : cause instanceof Error ? cause.message : undefined;
        recordSaveFailure(id, message, {
          errorCode: code,
          errorStage: native?.saveStage ?? saveStage,
          errorCause: typeof causeCode === 'string' && /^[a-z][a-z0-9-]{0,95}$/i.test(causeCode) ? causeCode : undefined,
          outputOutcome: native?.outputOutcome,
          recoveryPath: native?.recoveryPath,
          errorTargetPath: native?.outputPath,
          hasSaveReceipt: pendingSaves.current.has(id),
          intent,
        });
        return false;
      } finally {
        setFileSaving(false);
        setFileStates((previous) => ({
          ...previous,
          [id]: { ...previous[id], activity: undefined, wait: undefined },
        }));
      }
    },
    [
      current,
      desktop,
      t,
      docs,
      setFileSaving,
      recordCancellation,
      recordSaveFailure,
      latestLibrary,
      onPrepareSave,
      onCommitSave,
      pendingSaveFor,
      onSaveHistoryEvent,
    ],
  );
  const recoverSave = useCallback(async (id: string) => {
    const original = pendingSaves.current.get(id);
    const interrupted = latestLibrary.current?.imported.find(doc=>doc.id===id);
    if (!desktop || savingFile.current || !original && !interrupted?.plainHistory?.pending) return false;
    setFileSaving(true); setFileError('');
    setFileStates(states => ({ ...states, [id]: { ...states[id], activity: 'query' } }));
    try {
      if (!original && interrupted && onSaveHistoryEvent) {
        const result = await recoverInterruptedSave(desktop,interrupted,latestLibrary.current!.imported,{commit:onCommitSave,history:onSaveHistoryEvent});
        if (result === 'unknown') {
          const message=t('无法确认上次是否写入。可以将当前工作稿保留为独立副本，原稿和保存前版本继续保留。');
          setFileError(message);
          if (onRecoverWorkingCopy && await confirmTask({title:t('核对上次保存'),body:interrupted.name+'\n\n'+message,action:t('创建当前工作稿副本')})) {
            const live=latestLibrary.current?.imported.find(doc=>doc.id===id);
            if (!live || live.plainHistory?.pending?.id!==interrupted.plainHistory?.pending?.id) return false;
            await onRecoverWorkingCopy(live);
          }
          return false;
        }
        if (result === 'active') { setFileError(t('原保存仍在进行，未再次写入。请稍后明确查询。')); return false; }
        if (result === 'saved') {
          markEditorSaveBoundary(id); setFileStates(states=>({...states,[id]:{savedAt:Date.now()}}));
        } else {
          setFileStates(states=>{const next={...states};delete next[id];return next;});
          setFileError(t('原保存已确认未提交，稿件仍保留。可以明确重试保存。'));
        }
        return true;
      }
      if (!original) return false;
      const result = await recoverOriginalSave(desktop, original, {
        current: documentId => latestLibrary.current?.imported.find(doc => doc.id === documentId),
        commit: onCommitSave, resume: (target, saved) => onCommitSave(target, saved, { adopted: true }),
        protectDrafts: onProtectDrafts, keepUnknown: onKeepUnknownSave,
        history: onSaveHistoryEvent,
      });
      if (result.state === 'unknown' || result.state === 'in-flight') {
        setFileError(t(result.state === 'in-flight' ? '原保存仍在进行，未再次写入。请稍后明确查询。' : '当前宿主没有这次保存的可信终态，未再次写入。请保留窗口并导出完整恢复备份。'));
        return false;
      }
      pendingSaves.current.delete(id);
      if (result.state === 'saved') {
        markEditorSaveBoundary(id);
        setFileStates(states => ({ ...states, [id]: { savedAt: Date.now(), intent: original.intent } }));
      } else if (result.state === 'not-committed' && result.receipt.code === 'cancelled') {
        recordCancellation(id);
      } else {
        const unknown = result.state === 'retained-unknown';
        const errorCode = unknown ? 'save-terminal-unknown' : result.receipt.code ?? 'save-failed';
        const message = unknown ? '原保存已经终结，目标结果仍需核对。当前稿件与未决目标已保留，这份资料暂停写入。'
          : original.intent === 'as' ? saveFailureMessage(errorCode, 'not-committed')
          : '原保存已确认未提交，稿件仍保留。可以明确重试保存。';
        setFileError(t(message));
        recordSaveFailure(id, t(message), {
          intent: original.intent,
          errorCode,
          outputOutcome: unknown ? 'unknown' : 'not-committed',
          recoveryPath: result.receipt.recoveryPath ?? undefined,
          errorTargetPath: result.receipt.outputPath ?? undefined,
        });
      }
      return true;
    } catch (error) {
      const code = error instanceof NativeFileError || error instanceof NativeSourceError ? error.code : 'save-recovery-failed';
      const message = t(!original && code === 'save-receipt-unavailable'
        ? '查询上次保存结果超时。草稿和保存前版本已保留，请稍后重新查询。'
        : '原保存终态尚未完成恢复，稿件仍在窗口中。请勿重复写入。');
      setFileError(message + ` (${code})`);
      recordSaveFailure(id, message, { errorCode: code, hasSaveReceipt: true,
        ...(error instanceof NativeFileError && error.outputOutcome ? { outputOutcome: error.outputOutcome } : {}) });
      return false;
    } finally {
      setFileSaving(false);
      setFileStates(states => ({ ...states, [id]: { ...states[id], activity: undefined } }));
    }
  }, [desktop, latestLibrary, onCommitSave, onProtectDrafts, onKeepUnknownSave, onSaveHistoryEvent, onRecoverWorkingCopy, confirmTask, recordCancellation, recordSaveFailure, setFileSaving, t]);
  async function importImage(id: string, file?: File): Promise<string | null> {
    let target = docs.find((doc) => doc.id === id);
    if (!target || !desktop || savingFile.current) return null;
    if (file && file.size > 20 * 1024 * 1024) {
      setFileError(t('图片不能超过 20 MB。'));
      return null;
    }
    if (!target.filePath || !target.fileVersion || target.origin === '内置') {
      if (
        !(await saveDocument(true, target, (saved) => {
          target = saved;
        }))
      )
        return null;
    }
    setFileSaving(true);
    setFileError('');
    try {
      let imageBase64: string | undefined;
      if (file)
        imageBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            typeof reader.result === 'string'
              ? resolve(reader.result.split(',')[1])
              : reject(new Error('Invalid image data'));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
      const result = await requestNativeFile(desktop, {
        operation: 'insert-image',
        path: documentAssetRoot(target!) === target!.assetRoot ? target!.filePath! : target!.association?.draftSource?.filePath ?? '',
        imageBase64,
      });
      const latest = latestLibrary.current?.imported.find(doc => doc.id === id);
      if (!latest || !sameAssociation(target!, latest) || documentAssetRoot(target!) !== documentAssetRoot(latest)) throw new Error('document-association-stale');
      return `![${t('图片')}](<${result.relativePath.split('/').map(encodeURIComponent).join('/')}>)`;
    } catch (error) {
      if (!(error instanceof NativeFileError && error.code === 'cancelled'))
        setFileError(
          t(
            error instanceof NativeFileError && error.code === 'image-too-large'
              ? '图片不能超过 20 MB。'
              : '图片插入失败，正文未被替换。请使用 PNG、JPEG、GIF、BMP 或 WebP。',
          ),
        );
      return null;
    } finally {
      setFileSaving(false);
    }
  }

  return {
    fileError,
    setFileError,
    fileSaving,
    setFileSaving,
    savingFile,
    fileStates,
    setFileStates,
    relinkTargets,
    setRelinkTargets,
    saveDocument,
    recoverSave,
    relinkFile,
    hasUnresolvedSave,
    pendingReceipt:(doc:Doc)=>pendingSaves.current.has(doc.id) || !!doc.plainHistory?.pending && !doc.pendingSave,
    importImage,
  };
}
