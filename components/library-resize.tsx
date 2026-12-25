import { isCompositionKey } from '@/lib/keyboard-composition';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

export const libraryMinimum = 208;
export const libraryMaximum = 345;
const clamp = (width: number) => Math.max(libraryMinimum, Math.min(libraryMaximum,Math.round(width)));

export function useLibraryLayout(preferred: number) {
  // null = no drawer has opened in this narrow window. In particular the
  // permanent shelf must disappear immediately, without a drawer exit.
  const [drawer, setDrawer] = useState<boolean | null>(null);
  const setTemporary = useCallback((open:boolean) => {
    setDrawer(previous => open ? true : previous === null ? null : false);
  }, []);
  const temporary = drawer === true;
  const breakpointFocus = useRef<Element | null>(null);
  // A drawer does not own an editor selection. Only keep the original live
  // text endpoints for a read-only range while focus is on the library.
  const restore = useRef<(() => void) | null>(null);
  function rememberReadingRange() {
    restore.current = null;
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const {anchorNode:a,anchorOffset:i,focusNode:b,focusOffset:j} = selection;
    if (!a || !b || a.nodeType !== Node.TEXT_NODE || b.nodeType !== Node.TEXT_NODE) return;
    const article = a.parentElement?.closest<HTMLElement>('.malo-paper article');
    if (!article || article.isContentEditable || !article.contains(b)) return;
    const start = a.nodeValue, end = b.nodeValue;
    restore.current = () => {
      if (!article.isConnected || article.isContentEditable || article.closest('[hidden],[inert]') ||
          !article.contains(a) || !article.contains(b) || a.nodeValue !== start || b.nodeValue !== end) return;
      window.getSelection()?.setBaseAndExtent(a,i,b,j);
    };
  }
  const restoreReadingRange = useCallback(() => {
    restore.current?.();
    restore.current = null;
  },[]);
  useEffect(() => {
    if (!temporary) restore.current = null;
  },[temporary]);
  // Reserve 760px for reading and 10px for the frame. Subscribe only at
  // the crossing, and read the same media state for initial and later frames.
  const query = useMemo(() => matchMedia(`(width < ${preferred + 770}px)`), [preferred]);
  const subscribe = useCallback((notify: () => void) => {
    const crossing = () => {
      const active = document.activeElement;
      breakpointFocus.current = active?.closest('#document-library') ? active : null;
      if (!query.matches) setDrawer(null);
      notify();
    };
    query.addEventListener('change', crossing);
    return () => query.removeEventListener('change', crossing);
  }, [query]);
  const compact = useSyncExternalStore(subscribe, () => query.matches);
  return { compact, temporary, animateDrawer:compact && drawer !== null, setTemporary,
    breakpointFocus, rememberReadingRange, restoreReadingRange };
}

export function LibraryResize({ width, commit, label }: {
  width: number; commit: (width:number) => void; label: string;
}) {
  const drag = useRef<{ pointer:number; x:number; start:number; next:number; frame:number; parent:HTMLElement } | null>(null);
  function finish(apply: boolean) {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    cancelAnimationFrame(state.frame);
    state.parent.removeAttribute('data-sizing-library');
    state.parent.style.removeProperty('--resizing-library');
    if (apply) commit(state.next);
  }
  useEffect(() => () => {
    const state = drag.current;
    if (state) {
      cancelAnimationFrame(state.frame);
      state.parent.removeAttribute('data-sizing-library');
      state.parent.style.removeProperty('--resizing-library');
    }
  }, []);
  return <div
    // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- An interactive splitter exposes values, keyboard steps and pointer capture.
    role="separator" aria-label={label} tabIndex={0} aria-orientation="vertical"
    aria-valuemin={libraryMinimum} aria-valuemax={libraryMaximum} aria-valuenow={width}
    className="malo-library-resize"
    onKeyDown={event => {
      if (isCompositionKey(event.nativeEvent)) return;
      const next = event.key === 'ArrowRight' ? width + 8 : event.key === 'ArrowLeft' ? width - 8 :
        event.key === 'Home' ? 264 : null;
      if (event.key === 'Escape') finish(false);
      if (next === null) return;
      event.preventDefault();
      commit(clamp(next));
    }}
    onPointerDown={event => {
      const parent = event.currentTarget.closest<HTMLElement>('.reader-shell');
      if (event.button !== 0 || !parent || drag.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer:event.pointerId, x:event.clientX, start:width, next:width, frame:0, parent };
      parent.setAttribute('data-sizing-library','');
    }}
    onPointerMove={event => {
      const state = drag.current;
      if (!state || state.pointer !== event.pointerId) return;
      state.next = clamp(state.start + event.clientX - state.x);
      if (!state.frame) state.frame = requestAnimationFrame(() => {
        state.frame = 0;
        state.parent.style.setProperty('--resizing-library', state.next + 'px');
      });
    }} onPointerUp={event => {
      const state = drag.current;
      if (!state || state.pointer !== event.pointerId) return;
      state.next = clamp(state.start + event.clientX - state.x);
      finish(true);
    }}
    onPointerCancel={() => finish(false)} onLostPointerCapture={() => finish(false)} />;
}
