import { useEffect, useLayoutEffect, useRef } from 'react';
import { useWorkspaceFind } from '@/components/workspace-find-context';
import { findHighlightRules } from '@/lib/find-highlight';
import { findViewId } from './use-workspace-find-adapters';
import {
  indexBodyText,
  bodyMatchRange,
  type BodyTextIndex,
} from '@/lib/dom-find-text';
import type { SearchMatch } from '@/lib/compact-search';
import { deferReadingResume, settleReadingNavigation } from '@/lib/reading-navigation';
import { captureAnchor, storeAnchor, loadAnchor, restoreAnchor } from '@/lib/reading-anchor';

// An image above the match can finish after the ordinary navigation has settled.
// Keep the exact range briefly, and never compete with a later reading action.
function watchFindImages(root: HTMLElement, range: Range, place: () => void) {
  const article = range.startContainer.parentElement?.closest<HTMLElement>('article.markdown-body');
  if (!article || article.isContentEditable || !article.querySelector('img')) return;
  const owner = new AbortController();
  const options = { capture:true, passive:true, signal:owner.signal };
  let frame = 0;
  const stop = () => {
    owner.abort();
    cancelAnimationFrame(frame);
    endWait();
  };
  const endWait = deferReadingResume(root, 2_000, stop, stop);
  document.addEventListener('pointerdown',event=>{
    if (!(event.target instanceof Element && event.target.closest('.compact-find,.reading-zoom'))) stop();
  },options);
  document.addEventListener('input',event=>{
    if (event.target instanceof Element && event.target.matches('.reading-progress-track')) stop();
  },options);
  const check = () => {
    if (!root.isConnected || !root.clientHeight || range.collapsed ||
        !root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
    const hit = range.getBoundingClientRect(), view = root.getBoundingClientRect();
    if (hit.height && (hit.bottom <= view.top || hit.top >= view.bottom)) place();
  };
  root.addEventListener('load',event=>{
    const image = event.target;
    if (!(image instanceof HTMLImageElement) ||
        !(image.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    cancelAnimationFrame(frame);
    // First let the reader's ResizeObserver restore its ordinary top line.
    frame = requestAnimationFrame(()=>{frame = requestAnimationFrame(check);});
  },options);
  return stop;
}

export function useBodyFindTarget(
  ref: { current: HTMLElement | null },
  documentId: string,
  version: string,
  enabled: boolean,
  beforeReveal?: () => void,
) {
  const find = useWorkspaceFind(),
    shared = find?.sharedId === documentId,
    register = find?.register,
    refresh = find?.refresh;
  const before = useRef(beforeReveal);
  useLayoutEffect(() => {
    before.current = beforeReveal;
  }, [beforeReveal]);
  useEffect(() => {
    const root = ref.current;
    if (!register || !refresh || !root || !enabled) return;
    let cached: BodyTextIndex | null = null,
      visibleSpans: BodyTextIndex['spans'] | null = null,
      matches: SearchMatch[] = [],
      current: SearchMatch | null = null,
      frame = 0;
    let stopNavigation: (() => void) | undefined;
    let stopImages: (() => void) | undefined;
    const key = shared
      ? `workspace-find-view-${JSON.stringify([documentId, findViewId(root)])}`
      : `workspace-find-${documentId}`;
    let sheet: HTMLStyleElement | undefined;
    const index = () =>
      (cached ??= indexBodyText(
        root.querySelector<HTMLElement>('.ProseMirror,.markdown-body') ?? root,
      ));
    const paint = () => {
      frame = 0;
      if (!('highlights' in CSS)) return;
      if (!matches.length && !current) {
        CSS.highlights.delete(key);
        CSS.highlights.delete(`${key}-current`);
        return;
      }
      // A stylesheet change invalidates every paragraph, even with no search.
      // Create the highlight rules only when there are matches to paint.
      if (!sheet) {
        sheet = document.createElement('style');
        sheet.textContent = findHighlightRules(key);
        document.head.append(sheet);
      }
      const body = index(),
        viewport = root.getBoundingClientRect();
      const spans = visibleSpans ??= body.spans.filter(span => !span.node.parentElement?.closest('[data-chapter-hidden="true"]'));
      // Build only ranges in visible text blocks; scroll never schedules React work.
      let lo = 0,
        hi = spans.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (
          (spans[mid].node.parentElement?.getBoundingClientRect().bottom ??
            0) < viewport.top
        )
          lo = mid + 1;
        else hi = mid;
      }
      const from = spans[Math.max(0, lo - 1)]?.from ?? 0;
      let end = lo;
      while (
        end < spans.length &&
        (spans[end].node.parentElement?.getBoundingClientRect().top ??
          Infinity) <= viewport.bottom
      )
        end++;
      const to =
        spans[Math.min(spans.length - 1, end)]?.to ??
        body.text.length;
      let first = 0,
        last = matches.length;
      while (first < last) {
        const mid = (first + last) >>> 1;
        if (matches[mid].to < from) first = mid + 1;
        else last = mid;
      }
      const ranges: Range[] = [];
      for (
        let i = first;
        i < matches.length && matches[i].from <= to && ranges.length < 512;
        i++
      ) {
        const range = bodyMatchRange(body, matches[i].from, matches[i].to);
        if (range && !range.startContainer.parentElement?.closest('[data-chapter-hidden="true"]')) ranges.push(range);
      }
      CSS.highlights.set(key, new Highlight(...ranges));
      const selected =
        current && bodyMatchRange(body, current.from, current.to);
      CSS.highlights.set(
        `${key}-current`,
        new Highlight(...(selected ? [selected] : [])),
      );
    };
    const requestPaint = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const dispose = register(documentId, 'body', {
      view: () => root,
      capture: () => ({ version, offset: 0, quote: '', top: root.scrollTop,
        anchor: storeAnchor(root, captureAnchor(root, 48)) }),
      restore: location => {
        stopImages?.();
        before.current?.();
        const anchor = loadAnchor(root, location.anchor);
        if (anchor) {
          const target = anchor.node.parentElement;
          if (!target) return false;
          stopNavigation = settleReadingNavigation(root, target, () => restoreAnchor(root, anchor), { recordReturn: false });
          return true;
        }
        if (location.version !== version) return false;
        root.scrollTo({ top: location.top, behavior: 'instant' });
        return true;
      },
      text: () => index().text,
      chapters: () => index().chapters,
      anchor: () => {
        const body = index(),
          top = root.getBoundingClientRect().top + 64;
        let low = 0,
          high = body.spans.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (
            (body.spans[mid].node.parentElement?.getBoundingClientRect()
              .bottom ?? 0) < top
          )
            low = mid + 1;
          else high = mid;
        }
        return body.spans[low]?.from ?? body.text.length;
      },
      highlight: (next, selected) => {
        matches = next;
        current = selected;
        requestPaint();
      },
      reveal: (match, recordReturn = true) => {
        stopImages?.();
        before.current?.();
        const range = bodyMatchRange(index(), match.from, match.to);
        const target = range?.startContainer.parentElement;
        if (!range || !target) return;
        const place = () => {
          const r = range.getBoundingClientRect(),
            v = root.getBoundingClientRect(),
            search = document
              .querySelector<HTMLElement>(
                '.compact-find[data-floating="true"][data-expanded="true"] .compact-find-content',
              )
              ?.getBoundingClientRect();
          const overlap = search && search.left < v.right && search.right > v.left && search.bottom > v.top && search.top < v.bottom;
          const available = overlap ? Math.max(0, search!.top - v.top - 12) : v.height;
          const safeTop = Math.max(0,Math.min(v.height * 0.35, available-r.height-16));
          const top = Math.max(
            0,
            Math.min(
              root.scrollHeight - root.clientHeight,
              root.scrollTop + r.top - v.top - safeTop,
            ),
          );
          if (Math.abs(root.scrollTop - top) > 0.5) root.scrollTo({top, behavior:'instant'});
          requestPaint();
        };
        stopNavigation = settleReadingNavigation(root, target, place, {recordReturn, isValid:()=>!range.collapsed && range.startContainer.isConnected && range.endContainer.isConnected
          && root.contains(range.startContainer) && root.contains(range.endContainer)});
        stopImages = watchFindImages(root,range,place);
      },
    });
    const observer = new MutationObserver(records => {
      visibleSpans = null;
      if (records.some(record => record.type !== 'attributes')) { cached = null; refresh(); }
      requestPaint();
    });
    observer.observe(root, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-chapter-hidden'],
    });
    root.addEventListener('scroll', requestPaint, { passive: true });
    return () => {
      dispose();
      stopNavigation?.();
      stopImages?.();
      sheet?.remove();
      observer.disconnect();
      root.removeEventListener('scroll', requestPaint);
      cancelAnimationFrame(frame);
      CSS.highlights?.delete(key);
      CSS.highlights?.delete(`${key}-current`);
    };
  }, [register, refresh, ref, documentId, version, enabled, shared]);
}
