import { useEffect, useState, type RefObject } from 'react';
import type { TocItem } from '@/lib/markdown';

// The caret owns the chapter indicator while it is on screen. A panel or
// another pane borrowing focus keeps that indicator until this view scrolls.
export function useCaretHeading(
  view:RefObject<HTMLElement | null>, id:string, toc:TocItem[], editing:boolean, prefix='',
) {
  const [last,setLast] = useState<{id:string; heading:string; top:number}>();
  const tracking = last?.id === id;
  useEffect(() => {
    const root = view.current;
    if (!root || !id || !toc.length || (!editing && !tracking)) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const selection = editing ? document.getSelection() : null;
      const node = selection?.focusNode;
      if (!node || !selection || !root.contains(node)) {
        setLast(value => value?.id === id && Math.abs(root.scrollTop - value.top) > 1 ? undefined : value);
        return;
      }
      const range = document.createRange();
      range.setStart(node,selection.focusOffset);
      range.collapse(true);
      const caret = range.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      if (!caret.height || caret.bottom < box.top || caret.top > box.bottom) {
        setLast(undefined);
        return;
      }
      // Use the published outline. Do not scan the editable tree per key.
      let low = 0, high = toc.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const heading = document.getElementById(prefix + toc[mid].id);
        if (!heading || !root.contains(heading)) return;
        if (range.comparePoint(heading,0) <= 0) low = mid + 1;
        else high = mid;
      }
      const heading = prefix + toc[Math.max(0,low-1)].id;
      const top = root.scrollTop;
      setLast(value => value?.id === id && value.heading === heading && value.top === top
        ? value : {id,heading,top});
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const moved = () => {
      if (root.contains(document.getSelection()?.focusNode ?? null)) schedule();
    };
    if (editing) {
      document.addEventListener('selectionchange',moved);
      moved();
    }
    root.addEventListener('scroll',schedule,{passive:true});
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange',moved);
      root.removeEventListener('scroll',schedule);
    };
  },[id,editing,toc,prefix,view,tracking]);
  return tracking && toc.length ? last.heading : undefined;
}
