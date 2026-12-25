import type { ReaderDocument } from './documents';
import { withDocumentDraft } from './document-association';
import { editorValue } from './editor-session';
import { applyPlainSaveHistoryEvent, type PlainSaveHistoryEvent } from './plain-version-history';
import { sameReaderSnapshotInputs, type ReaderSnapshot, type ReaderStorage } from './reader-storage';

type HistoryContext = {
  storage: Pick<ReaderStorage, 'saveIfCurrent'>;
  latest: { readonly current: ReaderSnapshot | null };
  publish: (doc: ReaderDocument) => ReaderSnapshot;
};

function onlyPositionsChanged(base: ReaderSnapshot, latest: ReaderSnapshot) {
  const previous = base.comparison, next = latest.comparison;
  if (previous !== next && (!previous || !next ||
      previous.left !== next.left || previous.right !== next.right || previous.focus !== next.focus ||
      previous.ratio !== next.ratio || previous.sync !== next.sync || previous.zooms !== next.zooms ||
      previous.paired?.id !== next.paired?.id)) return false;
  return sameReaderSnapshotInputs({ ...base, positions: latest.positions, comparison: next }, latest);
}

/** Inside the save queue, retry only the library transaction. This module never submits a file write. */
export async function persistPlainSaveHistory(
  event: PlainSaveHistoryEvent,
  { storage, latest, publish }: HistoryContext,
): Promise<ReaderDocument | void> {
  const { target } = event.original;
  if (target.origin !== '本地导入' || target.sourceKind === 'untitled' || target.sourceKind === 'built-in') return;
  const base = latest.current;
  const current = base?.imported.find(doc => doc.id === target.id);
  if (!base || !current || current.structured || current.formatSource) throw new Error('plain-history-target-changed');

  const live = editorValue(current.id);
  const captured = live === undefined ? current : withDocumentDraft(current, live);
  const updated = await applyPlainSaveHistoryEvent(captured, event);
  if (updated === captured) return current;
  const persist = (snapshot: ReaderSnapshot) => storage.saveIfCurrent({
    ...snapshot,
    imported: snapshot.imported.filter(doc => doc.origin === '本地导入').map(doc => doc.id === updated.id ? updated : doc),
  }, () => sameReaderSnapshotInputs(snapshot, latest.current));
  try {
    await persist(base);
  } catch (error) {
    const next = latest.current;
    if (!(error instanceof Error) || error.message !== 'library-input-changed' ||
        !next || !onlyPositionsChanged(base, next)) throw error;
    await persist(next);
  }
  return publish(updated).imported.find(doc => doc.id === updated.id)!;
}
