import { useLayoutEffect, useRef } from 'react';
import { captureAnchor, restoreAnchor, type ReadingAnchor } from '@/lib/reading-anchor';
import type { Settings } from '@/lib/settings';

type Place = { view:HTMLElement; mark:ReadingAnchor; top:number };

// Reflow applies to every visible typeset page. Preserve a line in each one,
// including visual input, without addressing a hidden tab or source editor.
export function useSettingsPosition(open:boolean, settings:Settings) {
  const places = useRef<Place[]>([]);
  const {font, fontSize, fontWeight, width, lineHeight} = settings;
  useLayoutEffect(() => {
    if (!open) { places.current = []; return; }
    const captured = places.current;
    for (const place of captured) {
      restoreAnchor(place.view,place.mark);
      place.top = place.view.scrollTop;
    }
    if (!captured.length || document.fonts.status === 'loaded') return;
    let stale = false;
    void document.fonts.ready.then(()=>{
      if (stale) return;
      for (const {view,mark,top} of captured) {
        if (Math.abs(view.scrollTop - top) <= 1) restoreAnchor(view,mark);
      }
    });
    return () => { stale = true; };
  },[open,font,fontSize,fontWeight,width,lineHeight]);
  return (patch:Partial<Settings>) => {
    if (!open || !['font','fontSize','fontWeight','lineHeight','width'].some(key=>key in patch)) return;
    const rows:Place[] = [];
    const views = document.querySelectorAll<HTMLElement>('.malo-paper .reader-scroll:not([hidden])');
    for (const view of views) {
      if (!view.getClientRects().length || view.classList.contains('compare-source-preview')) continue;
      const prior = places.current.find(entry=>entry.view === view);
      const mark = prior?.mark.node.isConnected && Math.abs(prior.top - view.scrollTop) <= 1
        ? prior.mark : captureAnchor(view);
      if (mark) rows.push({view,mark,top:view.scrollTop});
    }
    places.current = rows;
  };
}
