import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { ReaderSnapshot, ReaderStorage } from '@/lib/reader-storage';
import { commitDocumentDraft } from '@/lib/library-structured';
import {
  captureStructuredLibraryInput,
  mergeStructuredLibraryCapture,
} from '@/lib/structured-library-session';
import { storageFailureMessage } from '@/lib/storage-errors';
import type { FileSaveState } from '@/lib/save-recovery';

export function useStructuredLibrarySave(options: {
  storage: ReaderStorage;
  latest: RefObject<ReaderSnapshot | null>;
  saving: RefObject<boolean>;
  setBusy: (busy: boolean) => void;
  setError: (error: string) => void;
  t: (key: string) => string;
  setDocs: Dispatch<SetStateAction<ReaderDocument[]>>;
  ordinary: (
    saveAs?: boolean,
    target?: ReaderDocument,
    onSaved?: (doc: ReaderDocument) => void,
    valid?: () => boolean,
  ) => Promise<boolean>;
  setStates: Dispatch<SetStateAction<Record<string, FileSaveState>>>;
}) {
  return async (
    saveAs = false,
    target?: ReaderDocument,
    onSaved?: (doc: ReaderDocument) => void,
    valid?: () => boolean,
  ): Promise<boolean> => {
    if (valid && !valid()) return false;
    if(target?.formatSource){options.setError(options.t('此格式保留原件，只读内容不会进入 Markdown 编辑。'));return false;}
    if (!target?.structured) return options.ordinary(saveAs, target, onSaved, valid);
    if (options.saving.current || !options.latest.current) return false;
    if (saveAs) {
      options.setError(
        options.t('校订稿保存到资料库；需要外部文件时请使用导出。'),
      );
      return false;
    }
    options.setBusy(true);
    options.setError('');
    options.setStates((states) => ({
      ...states,
      [target.id]: { activity: 'write' },
    }));
    let aborted = false;
    try {
      const current = options.latest.current.imported.find(
        (doc) => doc.id === target.id,
      );
      if (!current?.structured)
        throw new Error('structured-library-target-changed');
      const input = captureStructuredLibraryInput(target.id);
      const captured = mergeStructuredLibraryCapture(current, input);
      const committed = commitDocumentDraft(captured, Date.now());
      await options.storage.save({
        ...options.latest.current,
        imported: options.latest.current.imported.map((doc) =>
          doc.id === target.id ? committed : doc,
        ),
      }).catch((error: unknown) => {
        // Only the library transaction's own abort permits a retry. A stale
        // revision or a failure publishing an already committed save does not.
        aborted = (error instanceof Error && error.message === 'save-aborted') ||
          (error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TransactionInactiveError'));
        throw error;
      });
      const mergeSaved = (doc: ReaderDocument) => {
        if (doc.id !== target.id || !doc.structured) return doc;
        const newer =
          JSON.stringify(
            (doc.structured.working ?? doc.structured.saved)?.content,
          ) !==
          JSON.stringify(
            (current.structured!.working ?? current.structured!.saved)?.content,
          );
        const merged = newer
          ? {
              ...doc,
              structured: {
                ...doc.structured,
                saved: committed.structured!.saved,
                savedAt: committed.structured!.savedAt,
                history: committed.structured!.history,
                revision: doc.structured.revision + 1,
              },
            }
          : { ...doc, structured: committed.structured };
        return JSON.stringify(doc.structuredView) !==
          JSON.stringify(current.structuredView)
          ? merged
          : { ...merged, structuredView: committed.structuredView };
      };
      options.latest.current = {
        ...options.latest.current,
        imported: options.latest.current.imported.map(mergeSaved),
      };
      options.setDocs((docs) => docs.map(mergeSaved));
      options.setStates((states) => ({
        ...states,
        [target.id]: { savedAt: Date.now() },
      }));
      onSaved?.(committed);
      return true;
    } catch (error) {
      const message = options.t(storageFailureMessage(error));
      options.setError(message);
      options.setStates((states) => ({
        ...states,
        [target.id]: { error: message, ...(aborted ? { outputOutcome: 'not-committed' as const } : {}) },
      }));
      return false;
    } finally {
      options.setBusy(false);
    }
  };
}
