import { useLayoutEffect, useRef, type RefObject } from 'react';
import { followMotion, motionEnabled } from '@/lib/reading-motion';

export function useTabMovement(strip: RefObject<HTMLElement | null>, current: string,
  move: (id: string, before?: string) => void) {
  const keyboardTarget = useRef<string | undefined>(undefined);
  const reorder = useRef<{ moving: string; before: Map<string,number> } | undefined>(undefined);
  function relocate(id: string, next?: string) {
    if (strip.current && motionEnabled()) {
      const parent = strip.current.getBoundingClientRect().left;
      const before = new Map<string,number>();
      for (const tab of strip.current.querySelectorAll<HTMLElement>('[data-view]'))
        before.set(tab.dataset.view!,tab.getBoundingClientRect().left - parent);
      reorder.current = { moving:id, before };
    }
    move(id,next);
  }
  useLayoutEffect(() => {
    const root = strip.current;
    if (!root) return;
    if (keyboardTarget.current === current) {
      const button = root.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]');
      if (button) {
        keyboardTarget.current = undefined;
        button.focus({preventScroll:true});
      }
    }
    const change = reorder.current;
    if (!change) return;
    reorder.current = undefined;
    if (!motionEnabled()) return;
    const parent = root.getBoundingClientRect().left;
    const shifted = [...root.querySelectorAll<HTMLElement>('[data-view]')].map(tab => {
      const id = tab.dataset.view!;
      const old = change.before.get(id);
      const delta = old === undefined || change.moving === id ? 0 : old - (tab.getBoundingClientRect().left - parent);
      return {tab,dx:Math.min(38,Math.max(-38,delta))};
    });
    const start = document.timeline.currentTime;
    for (const {tab,dx} of shifted) {
      if (Math.abs(dx) <= .6) continue;
      for (const part of tab.querySelectorAll<HTMLElement>('button > span,button > i,button > svg')) {
        const effect = part.animate([{translate:dx+'px 0'}, {translate:'0px 0px'}],
          {id:'malo-reorder',duration:145,easing:'cubic-bezier(.21,.55,.24,1)'});
        if (start !== null) effect.startTime = start;
        followMotion(effect);
      }
    }
  });
  return { keyboardTarget, relocate };
}
