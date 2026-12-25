import { useCallback, useEffect, useRef, useState } from 'react';

/** Brief feedback only; errors requiring an action use their existing status UI. */
export function useTransientNotice(defaultDuration = 3200) {
  const [notice, setNotice] = useState<{ message: string; duration: number; selection?: Range; anchor?: DOMRect } | null>(null);
  const ref = useRef<HTMLOutputElement>(null);
  const clear = useCallback(() => setNotice(null), []);
  const show = useCallback((message: string, duration = defaultDuration) => {
    // A new object also renews the lifetime when the same message appears again.
    setNotice(message ? { message, duration } : null);
  }, [defaultDuration]);
  const showForSelection = useCallback((message: string, origin?: Element) => {
    const live = window.getSelection();
    const selection = live?.rangeCount && !live.isCollapsed ? live.getRangeAt(0).cloneRange() : undefined;
    setNotice({ message, duration: defaultDuration, selection, anchor:origin?.getBoundingClientRect() ?? selection?.getClientRects()[0] });
  }, [defaultDuration]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => {
      // An expired callback must never dismiss a newer notice.
      setNotice(current => current === notice ? null : current);
    }, notice.duration);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      clear();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear();
    };
    const selectionChanged = () => {
      const live = window.getSelection(), range = live?.rangeCount ? live.getRangeAt(0) : null;
      const previous = notice.selection;
      if (previous && (!range || range.collapsed || previous.startContainer !== range.startContainer ||
        previous.endContainer !== range.endContainer || previous.startOffset !== range.startOffset || previous.endOffset !== range.endOffset)) clear();
    };
    if (notice.selection) { document.addEventListener('selectionchange', selectionChanged); selectionChanged(); }
    if (notice.anchor) { document.addEventListener('scroll',clear,true); window.addEventListener('resize',clear); }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      window.clearTimeout(timer);
      if (notice.selection) document.removeEventListener('selectionchange', selectionChanged);
      if (notice.anchor) { document.removeEventListener('scroll',clear,true); window.removeEventListener('resize',clear); }
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [notice, clear]);

  const anchor=notice?.anchor;
  const style=anchor ? {
    left:Math.max(8,Math.min(anchor.left,window.innerWidth-316)), top:Math.max(8,Math.min(anchor.bottom+6,window.innerHeight-72)),
    bottom:'auto', transform:'none', maxWidth:'min(300px, calc(100vw - 16px))',
  } : undefined;
  return { message: notice?.message ?? '', show, showForSelection, clear, ref, style };
}
