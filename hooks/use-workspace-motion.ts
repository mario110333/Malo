import { useLayoutEffect, useRef } from 'react';
import { listenForLayers } from '@/lib/layer-motion';
import { captureAnchor, readingAnchorRect } from '@/lib/reading-anchor';
import { followMotion, holdReadingFrame, interruptMotion } from '@/lib/reading-motion';
import type { WorkspaceViews } from '@/lib/workspace-views';

const page = 'cubic-bezier(.21,.55,.24,1)';
const reduced = '(prefers-reduced-motion: reduce)';
const motion = 'malo-page';
type Stage = { id: string; view: string; side: 'left' | 'right' | 'single' };
type Run = { animations: Animation[]; observer?: MutationObserver; timer?: number };

function surface(side: Stage['side']) {
  return document.querySelector<HTMLElement>(side === 'single' ?
    '.reader-shell[data-view=single] .reading-stage' : '.reader-shell[data-view=compare] .compare-pane[data-side=' + side + ']');
}

// Split correction is a horizontal decoration on the retained text only.
// Reading anchors are measured inside the scrolling viewport, never in the frame.
function lineStart(element: HTMLElement | null) {
  const viewport = element?.querySelector<HTMLElement>('.reader-scroll:not([hidden]):not(.source-preview)');
  if (!viewport?.clientWidth || viewport.closest('[hidden],.mode-source,.source-active')) return;
  const anchor = captureAnchor(viewport);
  if (!anchor) return;
  return readingAnchorRect(anchor).left - viewport.getBoundingClientRect().left;
}

function stop(run?: Run) {
  run?.observer?.disconnect();
  clearTimeout(run?.timer);
  run?.animations.forEach(animation => animation.cancel());
}

function show(elements: HTMLElement[], x: number, y: number, opacity: number, duration: number) {
  const start = document.timeline.currentTime;
  return elements.map(element => {
    const animation = element.animate([
      { translate: x + 'px ' + y + 'px', opacity },
      { translate: '0px 0px', opacity: 1 },
    ], { id: motion, duration, easing: page });
    if (start !== null) animation.startTime = start;
    return followMotion(animation);
  });
}

export function useWorkspaceMotion(views: WorkspaceViews | null) {
  useLayoutEffect(listenForLayers, []);
  const prior = useRef<Stage[]>([]);
  const runs = useRef(new Map<string, Run>());
  const interrupted = useRef(new Map<string, number>());
  const previousX = useRef(new Map<string, number>());

  function beforeSplit() {
    previousX.current.clear();
    if (matchMedia(reduced).matches) return;
    for (const pane of prior.current) {
      const x = lineStart(surface(pane.side));
      if (x !== undefined) previousX.current.set(pane.view, x);
    }
  }

  useLayoutEffect(() => {
    const active = runs.current;
    const preference = matchMedia(reduced);
    let held: number | undefined, release = 0;
    const recent = interrupted.current;
    function finish(event?: Event) {
      if (event instanceof PointerEvent && event.type === 'pointerdown' && holdReadingFrame(event)) {
        held = event.pointerId;
        return;
      }
      held = undefined;
      clearTimeout(release);
      for (const [key,run] of active) {
        if (run.animations.some(a => a.playState === 'running' && a.id === motion)) recent.set(key,performance.now());
        else if (run.animations.length) recent.delete(key);
      }
      interruptMotion(event);
      active.forEach(stop);
      active.clear();
    }
    const up = (event: PointerEvent) => {
      if (held === event.pointerId) release = window.setTimeout(finish,0);
    };
    document.addEventListener('pointerup',up,true);
    document.addEventListener('pointercancel',up,true);
    window.addEventListener('blur',finish);
    const events = ['beforeinput', 'compositionstart', 'wheel', 'touchstart', 'pointerdown', 'keydown', 'visibilitychange'];
    for (const event of events) document.addEventListener(event,finish,{capture:true,passive:true});
    preference.addEventListener('change',finish);
    window.addEventListener('resize',finish);
    return () => {
      for (const event of events) document.removeEventListener(event,finish,true);
      preference.removeEventListener('change',finish);
      window.removeEventListener('resize',finish);
      window.removeEventListener('blur',finish);
      document.removeEventListener('pointerup',up,true);
      document.removeEventListener('pointercancel',up,true);
      finish();
    };
  }, []);

  const leftId = views?.left.id, left = views?.left.current;
  const rightId = views?.right?.id, right = views?.right?.current;
  useLayoutEffect(() => {
    const previous = prior.current;
    const next: Stage[] = leftId && left ? [{ id:leftId, view:left, side:right ? 'left' : 'single' }] : [];
    if (right && rightId) next.push({id:rightId,view:right,side:'right'});
    prior.current = next;
    const original = previousX.current;
    previousX.current = new Map();
    const active = runs.current;
    for (const [key,run] of active) {
      const before = previous.find(item => item.id === key);
      const after = next.find(item => item.id === key);
      if (!after || after.view !== before?.view || after.side !== before.side) {
        stop(run);
        active.delete(key);
      }
    }
    if (!previous.length || !next.length || matchMedia(reduced).matches || document.hidden ||
        document.querySelector('.reader-shell[data-input=keyboard]')) return;
    const split = next.length > previous.length;
    const reshape = next.length !== previous.length;
    for (const pane of next) {
      const region = surface(pane.side);
      if (!region) continue;
      const retained = previous.some(before => before.view === pane.view);
      if (retained) {
        if (reshape) {
          const start = original.get(pane.view), end = lineStart(region);
          const viewport = region.querySelector<HTMLElement>('.reader-scroll:not([hidden])');
          if (start !== undefined && end !== undefined && viewport && Math.abs(start-end) > .6)
            active.set(pane.id,{ animations:show([viewport],Math.min(12,Math.max(-12,start-end)),0,1,168) });
        }
        continue;
      }
      const run: Run = { animations:[] };
      active.set(pane.id,run);
      const launch = () => {
        if (!region.isConnected || active.get(pane.id) !== run) return;
        const tab = document.querySelector<HTMLElement>('[data-page-tab="' + pane.id + '"]');
        if (!tab || region.querySelector('[data-preview-pending]:not([hidden])')) return;
        stop(run);
        // One animation on each disjoint root. The heading, article, rail
        // and footer are children of the same moving viewport.
        const now = performance.now();
        const quick = now - (interrupted.current.get(pane.id) ?? -Infinity) < 105;
        interrupted.current.delete(pane.id);
        const parts = [tab, region];
        const outgoing = previous.find(old => old.id === pane.id);
        const title = !split && outgoing && document.querySelector<HTMLElement>(
          '.malo-tab[data-view="' + CSS.escape(outgoing.view) + '"] .malo-tab-switch>span',
        );
        run.animations = split ? show(parts,pane.side === 'left' ? -16 : 16,0,.48,210) :
          quick ? show(parts,0,3,.9,104) : show(parts,0,8,.8,176);
        if (title) {
          const exit = title.animate([{translate:'0 -2px', opacity:1},{translate:'0 0',opacity:.75}],{
            id:'malo-old-tab',duration:114,easing:'cubic-bezier(.2,.62,.23,1)',
          });
          if (document.timeline.currentTime !== null) exit.startTime = document.timeline.currentTime;
          run.animations.push(followMotion(exit));
        }
      };
      launch();
      if (!run.animations.length) {
        const observer = new MutationObserver(launch);
        run.observer = observer;
        observer.observe(region, {subtree:true,attributes:true,attributeFilter:['data-preview-pending']});
        const row = document.querySelector('.malo-caption');
        if (row) observer.observe(row,{childList:true,subtree:true});
        run.timer = window.setTimeout(() => stop(run),4000);
      }
    }
  }, [leftId,left,rightId,right]);
  return beforeSplit;
}
