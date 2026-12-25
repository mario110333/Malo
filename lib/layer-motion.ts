import { motionEnabled } from './reading-motion';

// Native dialog/popover still owns the top layer, focus, inertness and
// dismissal. Only presentation survives for a few frames after close.
const layers = '.reader-shell :is(.action-menu-popup,.annotation-color-menu,.ai-service-popup,.floating-panel,.task-dialog,.settings-window,.file-comparison,.media-viewer)';
const runs = new Map<HTMLElement, Animation[]>();
const easing = 'cubic-bezier(.2,.72,.2,1)';

export function positionMenu(menu: HTMLElement, trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect();
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const centered = menu.dataset.align === 'center';
  const anchor = centered ? rect.left + (rect.width-width)/2 : menu.dataset.align === 'end' ? rect.right - width : rect.left;
  const boundary = centered ? trigger.closest('.compare-pane,.reading-stage')?.getBoundingClientRect() : undefined;
  const fit = boundary && boundary.width >= width + 28;
  const gap = Number(menu.dataset.gap) || 5;
  const parent = trigger.closest<HTMLElement>('.action-menu-popup:popover-open')?.getBoundingClientRect();
  const toolbar=trigger.closest<HTMLElement>('.selection-bubble');
  const right = parent && parent.right + width + 8 + gap <= innerWidth && (!toolbar || parent.left - width - gap < 8);
  const beside = parent && (right || parent.left - width - 8 - gap >= 0);
  const x = beside ? right ? parent.right + gap : parent.left - width - gap : anchor;
  const left = Math.max(fit ? boundary.left + 14 : 8, Math.min(x, (fit ? boundary.right - 14 : innerWidth - 8) - width)) + 'px';
  const bubble=toolbar?.getBoundingClientRect();
  const head=bubble ? Math.min(Number(toolbar?.dataset.anchorTop),bubble.top) : rect.top;
  const foot=bubble ? Math.max(Number(toolbar?.dataset.anchorBottom),bubble.bottom) : rect.bottom;
  const up=bubble ? head >= height+gap+8 || head > innerHeight-foot
    : foot + height + gap + 8 > innerHeight && head > innerHeight - foot;
  const nextY=beside ? bubble ? parent.bottom-height : rect.top-6 : up ? head-height-gap : foot+gap;
  const top = Math.max(8, Math.min(nextY,innerHeight-height-8)) + 'px';
  menu.dataset.side = beside ? right ? 'right' : 'left' : up ? 'top' : 'bottom';
  if (menu.style.left !== left) menu.style.left = left;
  if (menu.style.top !== top) menu.style.top = top;
}

function cancel(element: HTMLElement) {
  const previous = runs.get(element);
  if (previous) {
    runs.delete(element);
    for (const animation of previous) animation.cancel();
  }
  delete element.dataset.revealing;
}

function present(element: HTMLElement, open: boolean, modal: boolean) {
  const menu = !(element instanceof HTMLDialogElement);
  const duration = open && !menu ? 180 : 120;
  const side = element.dataset.side;
  const distance = modal ? 0 : menu ? 3 : 6;
  const x = side === 'right' ? -distance : side === 'left' ? distance : 0;
  const y = x ? 0 : side === 'top' ? distance : -distance;
  const offset = x + 'px ' + y + 'px';
  const reversing = runs.has(element);
  const style = reversing ? getComputedStyle(element) : null;
  // Save *values* before cancelling. CSSStyleDeclaration itself stays live.
  const opacity = style?.opacity || (open ? '0' : '1');
  const ink = style?.getPropertyValue('--malo-layer-ink') || (open ? '0' : '1');
  const position = style?.translate || (open ? offset : '0px 0px');
  cancel(element);
  element.dataset.revealing = open ? 'in' : 'out';
  const start = document.timeline.currentTime;
  const animations = [
    element.animate([{translate:position}, {translate:open ? '0px 0px' : offset}], {
      id:'malo-layer',duration,easing,
    }),
    element.animate([{opacity}, {opacity:open ? 1 : 0}], {
      id:'malo-surface',duration,easing:open ? 'linear(0,1 13%,1)' : 'linear(0,0 78%,1)',
    }),
    element.animate([{'--malo-layer-ink':ink}, {'--malo-layer-ink':open ? 1 : 0}], {
      id:'malo-ink',duration,easing:open ? 'linear(0,0 7%,.86 25%,1 62%,1)' : 'linear(0,0 10%,1 76%,1)',
    }),
  ];
  if (start !== null) for (const animation of animations) animation.startTime = start;
  runs.set(element,animations);
  const clear = () => {
    if (runs.get(element) !== animations) return;
    runs.delete(element);
    delete element.dataset.revealing;
  };
  animations[0].onfinish = animations[0].oncancel = clear;
}

export function listenForLayers() {
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  const pending = new Map<HTMLElement, number>();
  function clearPending(element: HTMLElement) {
    const id = pending.get(element);
    if (id !== undefined) {
      pending.delete(element);
      cancelAnimationFrame(id);
      delete element.dataset.placing;
    }
  }
  function reset() {
    pending.forEach((_,element) => clearPending(element));
    runs.forEach((_,element) => cancel(element));
  }
  function toggle(event: Event) {
    const element = event.target;
    if (!(element instanceof HTMLElement) || !element.matches(layers)) return;
    const open = (event as ToggleEvent).newState === 'open';
    // A discrete display transition keeps the old menu painted while
    // the next menu may already be taking commands. Exclude its content
    // from both Tab and the accessibility tree after native focus return.
    if (element.hasAttribute('popover')) {
      if (open && element.dataset.departing !== undefined) {
        element.inert = false;
        element.removeAttribute('aria-hidden');
        delete element.dataset.departing;
      } else if (!open) queueMicrotask(() => {
        if (element.matches(':popover-open') || !element.isConnected) return;
        element.dataset.departing = '';
        element.inert = true;
        element.setAttribute('aria-hidden','true');
      });
    }
    const keyboard = element.closest<HTMLElement>('.reader-shell')?.dataset.input === 'keyboard';
    const modal = () => element instanceof HTMLDialogElement && element.matches(':modal');
    const closedBeforePlacement = !open && element.dataset.placing !== undefined;
    clearPending(element);
    // A native popover may already be hit-testable at (0,0) before the
    // deferred toggle event. Position the menu before exposing its commands,
    // including when keyboard input or reduced motion bypasses animation.
    const instant = !motionEnabled() || keyboard || closedBeforePlacement;
    element.dataset.instant = String(instant);
    if (instant) {
      cancel(element);
      if (!open || !element.matches('.action-menu > .action-menu-popup')) return;
    }
    if (!open) {
      present(element,false,modal());
      return;
    }
    if (!runs.has(element)) element.dataset.placing = '';
    const launch = () => {
      if (!pending.has(element)) return;
      if (!element.isConnected || !element.matches('dialog[open],:popover-open')) return;
      clearPending(element);
      const trigger = element.previousElementSibling;
      if (element.matches('.action-menu > .action-menu-popup') && trigger instanceof HTMLButtonElement)
        positionMenu(element,trigger);
      if (!instant) present(element,true,modal());
    };
    // Calling showModal/showPopover from a handler is synchronous. A native
    // default action may complete later than the microtask, before paint.
    pending.set(element,requestAnimationFrame(() => { launch(); clearPending(element); }));
    queueMicrotask(launch);
  }
  document.addEventListener('beforetoggle',toggle,true);
  document.addEventListener('visibilitychange',reset);
  preference.addEventListener('change',reset);
  return () => {
    document.removeEventListener('beforetoggle',toggle,true);
    document.removeEventListener('visibilitychange',reset);
    preference.removeEventListener('change',reset);
    reset();
  };
}
