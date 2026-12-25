import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react';
import type { ReaderSnapshot, ReaderStorage } from '@/lib/reader-storage';
import { storageFailureMessage } from '@/lib/storage-errors';
import { failStartup, setStartupStage } from '@/lib/startup-feedback';

type Options = {
  storage: ReaderStorage;
  snapshot: ReaderSnapshot;
  ready: boolean;
  coalesce: boolean;
  onLoad: (snapshot: ReaderSnapshot) => void;
  paused?:RefObject<boolean>;
  resumeKey?:number;
};

/** Loading and the newest save own status; ReaderStorage owns revision and transactions. */
export function useReaderPersistence({
  storage,
  snapshot,
  ready,
  coalesce,
  onLoad,
  paused,
  resumeKey,
}: Options) {
  const [storageStatus, setStorageStatus] = useState('loading');
  const [storageError, setStorageError] = useState('');
  const saveSequence = useRef(0);
  const hydrate = useEffectEvent(onLoad);
  useEffect(() => {
    let cancelled = false;
    setStartupStage('library');
    void (async () => {
      let saved: ReaderSnapshot;
      try {
        saved = await storage.load();
        if (!saved.workspace)
          await storage.backupBeforeWorkspaceMigration(saved);
      } catch {
        if (!cancelled) {
          setStorageError(
            '文档库读取失败，原数据已保留。请关闭其他 Malo 窗口后重试。',
          );
          setStorageStatus('error');
          failStartup();
        }
        return;
      }
      if (cancelled) return;
      setStartupStage('document');
      hydrate(saved);
    })();
    return () => {
      cancelled = true;
    };
  }, [storage]);
  useEffect(() => {
    if (!ready || paused?.current) return;
    const sequence = ++saveSequence.current;
    queueMicrotask(() => {
      if (sequence === saveSequence.current) setStorageStatus('saving');
    });
    const save = coalesce ? storage.schedule(snapshot) : storage.save(snapshot);
    void save
      .then(() => {
        if (sequence === saveSequence.current) {
          setStorageStatus('saved');
          setStorageError('');
        }
      })
      .catch((error: unknown) => {
        if (sequence === saveSequence.current) {
          setStorageStatus('error');
          setStorageError(storageFailureMessage(error));
        }
      });
  }, [storage, ready, snapshot, coalesce,paused,resumeKey]);
  return { storageStatus, storageError };
}
