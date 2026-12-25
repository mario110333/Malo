import { useEffect, useReducer } from 'react';
import { chapterScope, subscribeChapterFolds } from '@/lib/chapter-fold-state';
/** Repaint existing outline labels only when this document's view state changes. */
export function useChapterViewState(documentId: string, context: string) {
  const [, update] = useReducer((value: number) => value + 1, 0);
  useEffect(() => subscribeChapterFolds(chapterScope(documentId, context), update), [documentId, context]);
}
