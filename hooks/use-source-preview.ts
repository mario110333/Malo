import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { EditorActions } from '@/components/markdown-editor';
import {
  previewBlocks,
  visiblePreviewLine,
  scrollPreviewToLine,
} from '@/lib/preview-lines';
import { scrollTail } from '@/lib/source-viewport';

type Side = 'editor' | 'reader';
const ignoreNavigation = () => {};
export function useSourcePreview(
  readerRef: RefObject<HTMLElement | null>,
  editorRef: RefObject<EditorActions | null>,
  enabled: boolean,
  ready: boolean,
  html: string,
  documentId: string,
  sync: boolean,
  showRange: boolean,
) {
  const owner = useRef<Side>('editor');
  const navigation = useRef<(side: Side) => void>(ignoreNavigation);
  useLayoutEffect(() => {
    const reader = readerRef.current,
      api = editorRef.current,
      source = api?.scroller();
    if (!enabled || !ready || !reader || !source || !api) {
      api?.showViewport(null);
      return;
    }
    const blocks = previewBlocks(reader);
    let frame = 0,
      settle = 0,
      release = 0,
      disposed = false;
    let writing: Side | null = null;
    let selecting = false;
    let rangeKey = '';
    const protect = (target: Side) => {
      writing = target;
      cancelAnimationFrame(settle);
      cancelAnimationFrame(release);
      settle = requestAnimationFrame(() => {
        release = requestAnimationFrame(() => {
          writing = null;
        });
      });
    };
    navigation.current = protect;
    const marker = () => {
      const from = visiblePreviewLine(reader, blocks),
        to = visiblePreviewLine(reader, blocks, reader.clientHeight - 20);
      const key = showRange ? `${from.toFixed(3)}:${to.toFixed(3)}` : '';
      if (key === rangeKey) return;
      rangeKey = key;
      api.showViewport(showRange ? from : null, to);
    };
    const follow = (side: Side) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (disposed) return;
        if (sync && !selecting) {
          protect(side === 'editor' ? 'reader' : 'editor');
          if (side === 'editor') {
            const position = api.viewport();
            if (position)
              scrollPreviewToLine(reader, blocks, position.line, position.edge, false, position.tail);
          } else {
            const edge =
              reader.scrollTop <= 1
                ? 'start'
                : reader.scrollTop >=
                    reader.scrollHeight - reader.clientHeight - 2
                  ? 'end'
                  : undefined;
            api.scrollToLine(visiblePreviewLine(reader, blocks), edge, scrollTail(reader, offset => visiblePreviewLine(reader, blocks, offset)));
          }
        }
        marker();
      });
    };
    const scroll = (side: Side) => {
      if (writing === side) {
        if (side === 'reader') marker();
        return;
      }
      owner.current = side;
      follow(side);
    };
    const sourceScroll = () => scroll('editor'),
      readerScroll = () => scroll('reader');
    const take = (side: Side) => (event: Event) => {
      if (event instanceof PointerEvent)
        selecting = !!(event.target as Element | null)?.closest(
          '.cm-content,article',
        );
      if (event instanceof KeyboardEvent && event.shiftKey) selecting = true;
      if (
        event instanceof KeyboardEvent &&
        ![
          'PageUp',
          'PageDown',
          'Home',
          'End',
          'ArrowUp',
          'ArrowDown',
          ' ',
        ].includes(event.key)
      )
        return;
      // A new human gesture immediately takes ownership, even during settling.
      writing = null;
      owner.current = side;
      cancelAnimationFrame(frame);
    };
    const takeSource = take('editor'),
      takeReader = take('reader');
    const finishSelection = () => {
      selecting = false;
    };
    document.addEventListener('pointerup', finishSelection);
    document.addEventListener('keyup', finishSelection);
    source.addEventListener('scroll', sourceScroll, { passive: true });
    reader.addEventListener('scroll', readerScroll, { passive: true });
    for (const event of ['wheel', 'pointerdown', 'keydown']) {
      source.addEventListener(event, takeSource, { passive: true });
      reader.addEventListener(event, takeReader, { passive: true });
    }
    const resized = () => follow(owner.current);
    const observer = new ResizeObserver(resized);
    observer.observe(reader);
    observer.observe(source);
    const article = reader.querySelector('article');
    if (article) observer.observe(article);
    reader.addEventListener('load', resized, true);
    document.fonts.addEventListener('loadingdone', resized);
    follow(owner.current);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle);
      cancelAnimationFrame(release);
      observer.disconnect();
      navigation.current = ignoreNavigation;
      api.showViewport(null);
      source.removeEventListener('scroll', sourceScroll);
      reader.removeEventListener('scroll', readerScroll);
      document.removeEventListener('pointerup', finishSelection);
      document.removeEventListener('keyup', finishSelection);
      for (const event of ['wheel', 'pointerdown', 'keydown']) {
        source.removeEventListener(event, takeSource);
        reader.removeEventListener(event, takeReader);
      }
      reader.removeEventListener('load', resized, true);
      document.fonts.removeEventListener('loadingdone', resized);
    };
  }, [readerRef, editorRef, enabled, ready, html, documentId, sync, showRange]);
  return { owner, beforeReveal: (side: Side) => navigation.current(side) };
}
