import { useEffect, useMemo, useRef, useState } from 'react';
import { renderDocument, renderTextPreview } from '@/lib/markdown';
import { markdownPreviews } from '@/lib/markdown-preview-cache';

export const LARGE_DOCUMENT = 100000;
const EMPTY = { html: '', toc: [], imagePaths: [] };
type Result = ReturnType<typeof renderDocument>;
type Completed = {
  documentId: string;
  assetRoot?: string;
  source: string;
  result: Result;
  attempt: number;
  error?: boolean;
  selectionMap?: boolean;
  plainText: boolean;
};

export function pruneMarkdownPreviews(documentIds: readonly string[]) {
  markdownPreviews.prune(documentIds);
}

// At most one render runs in the worker, with one replaceable pending request.
// A stale response is never published, even while the newer job is queued.
export function useMarkdownPreview(
  source: string,
  documentId: string,
  assetRoot?: string,
  selectionMap = false,
  paused = false,
  plainText = false,
) {
  const large = source.length > LARGE_DOCUMENT;
  const [completed, setCompleted] = useState<Completed | null>(null);
  const [retry, setRetry] = useState(0);
  const immediate = useMemo(() => {
    if (paused) return null;
    const key = { documentId, source, assetRoot, selectionMap, plainText, readingChunks: large };
    const cached = markdownPreviews.get(key);
    if (cached) return cached;
    if (large) return null;
    const result = plainText ? renderTextPreview(source, selectionMap, false) : renderDocument(source, assetRoot, selectionMap);
    markdownPreviews.set(key, result);
    return result;
  }, [large, paused, source, documentId, assetRoot, selectionMap, plainText]);
  useEffect(() => {
    if (large || paused || !immediate) return;
    const key = { documentId, source, assetRoot, selectionMap, plainText, readingChunks: false };
    if (markdownPreviews.get(key) === immediate) return;
    // Newly imported small documents render before the library's prune effect
    // includes their IDs. Store that result after the commit without reparsing.
    let disposed = false;
    queueMicrotask(() => { if (!disposed) markdownPreviews.set(key, immediate); });
    return () => { disposed = true; };
  }, [large, paused, immediate, source, documentId, assetRoot, selectionMap, plainText]);
  const request = useRef<((source: string) => void) | null>(null);
  useEffect(() => {
    // Source-only editing does not need a hidden full-document DOM refresh.
    // Resuming reading/preview queues the latest source, never a stale job.
    if (!large || paused || immediate) return;
    let disposed = false,
      busy = false,
      latest = 0;
    let requested = false;
    type Job = { id: number; source: string; cacheRevision: number };
    let queued: Job | null = null;
    let active: Job | null = null;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = (
      job: Job,
      result: Result,
      error = false,
    ) => {
      if (!disposed && job.id === latest) {
        if (!error) markdownPreviews.set({
          documentId, assetRoot, source: job.source, selectionMap, plainText, readingChunks: true,
        }, result, job.cacheRevision);
        setCompleted({
          documentId,
          assetRoot,
          source: job.source,
          result,
          attempt: retry,
          error,
          selectionMap, plainText,
        });
      }
    };
    const pump = () => {
      if (disposed || busy || timer !== undefined || !queued) return;
      active = queued;
      queued = null;
      busy = true;
      try {
        worker ??= new Worker(
          new URL('../lib/markdown-worker.ts', import.meta.url),
          { type: 'module' },
        );
        worker.onmessage = (
          event: MessageEvent<{ id: number; result?: Result; error?: boolean }>,
        ) => {
          if (disposed || event.data.id !== active?.id) return;
          if (active.id === latest)
            publish(active, event.data.result ?? EMPTY, !!event.data.error || !event.data.result);
          busy = false;
          active = null;
          pump();
        };
        worker.onerror = () => {
          if (active?.id === latest) publish(active, EMPTY, true);
          worker?.terminate();
          worker = undefined;
          busy = false;
          active = null;
          pump();
        };
        worker.postMessage({ ...active, assetRoot, selectionMap, plainText });
      } catch {
        if (active) publish(active, EMPTY, true);
        worker?.terminate();
        worker = undefined;
        busy = false;
        active = null;
      }
    };
    request.current = (text) => {
      queued = { id: ++latest, source: text, cacheRevision: markdownPreviews.revision };
      // A mode/document entry has no preceding typing burst to throttle.
      if (!requested) {
        requested = true;
        pump();
        return;
      }
      // Do not restart this timer on each keystroke: continuous input also gets
      // periodic opportunities to render, without an unbounded worker queue.
      if (timer === undefined)
        timer = setTimeout(() => {
          timer = undefined;
          pump();
        }, 100);
    };
    return () => {
      disposed = true;
      request.current = null;
      clearTimeout(timer);
      worker?.terminate();
    };
  }, [documentId, assetRoot, large, retry, selectionMap, plainText, paused, immediate]);
  useEffect(() => {
    if (large && !paused && !immediate) request.current?.(source);
  }, [source, documentId, assetRoot, large, retry, selectionMap, plainText, paused, immediate]);
  const matching =
    completed?.documentId === documentId &&
    completed.assetRoot === assetRoot &&
    completed.selectionMap === selectionMap && completed.plainText === plainText;
  const settled = matching && completed.source === source && completed.attempt === retry;
  const error = large && !immediate && settled && completed.error;
  const pending = large && !immediate && !settled && !error;
  return {
    result: immediate ?? (matching ? completed.result : EMPTY),
    pending: !paused && !!pending,
    error: !!error,
    retry: () => setRetry((value) => value + 1),
  };
}
