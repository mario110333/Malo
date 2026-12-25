import { isCompositionKey } from './keyboard-composition';
import { revealFoldedElement } from './chapter-fold-state';
type PendingNavigation = { cancel: () => void };
const pending = new WeakMap<HTMLElement, PendingNavigation>();
// Handwriting and virtual keyboards can start editing without a keydown.
const navigationInputEvents = [
  'pointerdown', 'touchstart', 'wheel', 'keydown', 'beforeinput', 'compositionstart',
] as const;

// One note may be referenced twice, including in two views of the same
// document. The actual anchor node owns the offset, never the shared hash.
const citationOffsets = new WeakMap<HTMLElement, number>();
export function rememberCitation(ref: HTMLElement) {
  const view = ref.closest('.reader-scroll');
  if (!view) return;
  const y = ref.getBoundingClientRect().top - view.getBoundingClientRect().top;
  if (y >= 0 && y < view.clientHeight) citationOffsets.set(ref, y);
}
export function takeCitationOffset(view: HTMLElement, ref: HTMLElement) {
  const y = citationOffsets.get(ref);
  if (y === undefined) return;
  citationOffsets.delete(ref);
  return Math.min(y, Math.max(0, view.clientHeight - ref.getBoundingClientRect().height - 4));
}

// A return cue is a paint-only range. Never replace a live selection or
// guess a word when the original link could not be uniquely located.
let clearOrigin: (() => void) | undefined;
export function markReadingOrigin(view: HTMLElement, target: Element) {
  clearOrigin?.();
  if (!globalThis.CSS?.highlights || typeof Highlight === 'undefined' ||
      !target.isConnected || !view.contains(target) || document.hidden) return;
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(target, true)) return;

  const range = document.createRange();
  range.selectNodeContents(target);
  const back = target.querySelector('.footnote-backref');
  if (back) range.setEndBefore(back);
  if (range.collapsed) return;
  const key = 'malo-reading-origin';
  const mark = new Highlight(range);
  mark.priority = -1;
  CSS.highlights.set(key, mark);
  const controller = new AbortController();
  const opts = { capture:true, passive:true, signal:controller.signal };
  const top = view.scrollTop, left = view.scrollLeft;
  const clear = () => {
    window.clearTimeout(expiry);
    controller.abort();
    if (CSS.highlights.get(key) === mark) CSS.highlights.delete(key);
    if (clearOrigin === clear) clearOrigin = undefined;
  };
  const expiry = window.setTimeout(clear,590);
  clearOrigin = clear;
  for (const event of [...navigationInputEvents, 'visibilitychange'])
    document.addEventListener(event, clear, opts);
  // Ignore the queued scroll from the jump that installed this range.
  view.addEventListener('scroll', () => {
    if (view.scrollTop !== top || view.scrollLeft !== left) clear();
  }, opts);
  document.addEventListener('malo-reading-navigation-start', event => {
    if ((event as CustomEvent<{view:HTMLElement}>).detail.view === view) clear();
  }, opts);
}

export function markNoteDestination(view: HTMLElement, target: HTMLElement) {
  if (target.matches('.footnote-item,.footnote-ref > a')) markReadingOrigin(view,target);
}

export function cancelReadingNavigation(view: HTMLElement) {
  pending.get(view)?.cancel();
}

// A delayed resume belongs to one view. Explicit navigation or direct scrolling
// in that view takes priority. A scroll event alone can be caused by reflow.
export function deferReadingResume(
  view: HTMLElement,
  delay: number,
  resume: () => void,
  interrupt: () => void,
) {
  const owner = new AbortController();
  const options = { signal: owner.signal, passive: true };
  const stop = () => {
    clearTimeout(timer);
    owner.abort();
  };
  const claim = () => {
    stop();
    interrupt();
  };
  const timer = window.setTimeout(() => {
    stop();
    resume();
  }, delay);
  document.addEventListener('malo-reading-navigation-start', event => {
    if ((event as CustomEvent<{ view: HTMLElement }>).detail?.view === view) claim();
  }, options);
  view.addEventListener('wheel', event => {
    if (event.deltaY && !event.ctrlKey && !event.defaultPrevented) claim();
  }, options);
  view.addEventListener('touchmove', claim, options);
  view.addEventListener('pointerdown', event => {
    if (event.button === 1 || (event.target === view && event.offsetX >= view.clientWidth)) claim();
  }, options);
  view.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || isCompositionKey(event)) return;
    if ((event.target as Element).closest('button,input,textarea,select,[contenteditable=true]')) return;
    if (['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' '].includes(event.key)) claim();
  }, options);
  return stop;
}

const NAVIGATION_DEADLINE_MS = 250;
const GEOMETRY_EPSILON = 0.5;

// Deferred groups can change height after an apparently correct first frame.
// Observe only this navigation's view/article until its geometry settles.
// The deadline releases a failed session; it never delays a stable completion.
export function settleReadingNavigation(
  view: HTMLElement,
  target: Element,
  place: () => void,
  options: {
    initial?: () => void;
    ordinaryFrames?: 0 | 1;
    settleLayout?: boolean;
    onFinish?: (completed: boolean) => void;
    isValid?: () => boolean;
    recordReturn?: boolean;
  } = {},
) {
  const articleSelector = options.settleLayout ? '.markdown-body' : '.markdown-body.long-document';
  const article = target.closest(articleSelector);
  const deferredLayout = !!article || !!target.closest('.reading-chunk');
  const deadline = performance.now() + NAVIGATION_DEADLINE_MS;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: ResizeObserver | undefined;
  let listening = false;
  let phase = 0;
  let layoutRevision = 0;
  let stable: { geometry: number[]; revision: number } | null = null;
  let active = true;
  const owner: PendingNavigation = { cancel: () => finish(false) };
  const owns = () => active && pending.get(view) === owner;
  const valid = () => view.isConnected && target.isConnected && view.contains(target)
    && !document.hidden && view.clientWidth > 0 && view.clientHeight > 0
    && (!article || (article.isConnected && target.closest(articleSelector) === article))
    && (options.isValid?.() ?? true);
  const finish = (completed: boolean) => {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(timer);
    observer?.disconnect();
    if (listening) {
      for (const name of navigationInputEvents)
        document.removeEventListener(name, owner.cancel, true);
      document.removeEventListener('visibilitychange', visibility);
    }
    if (pending.get(view) === owner) pending.delete(view);
    options.onFinish?.(completed);
  };
  const visibility = () => { if (document.hidden) finish(false); };
  const fail = (error: unknown): never => {
    try { finish(false); }
    catch (finishError) { throw new AggregateError([error, finishError], 'Reading navigation and its completion callback failed.'); }
    throw error;
  };
  const requestCheck = () => {
    if (!owns() || frame) return;
    phase = 0;
    frame = requestAnimationFrame(check);
  };
  const check = () => {
    frame = 0;
    if (!owns()) return;
    try {
      if (!valid() || (deferredLayout && performance.now() >= deadline)) {
        finish(false);
        return;
      }
      if (!owns()) return;
      if (deferredLayout && phase === 0) {
        phase = 1;
        frame = requestAnimationFrame(check);
        return;
      }
      const revision = layoutRevision;
      const before = view.scrollTop;
      place();
      if (!owns()) return;
      if (!valid() || (deferredLayout && performance.now() >= deadline)) {
        finish(false);
        return;
      }
      if (!owns()) return;
      if (!deferredLayout) { finish(true); return; }
      const box = target.getBoundingClientRect(), viewport = view.getBoundingClientRect();
      const geometry = [box.left - viewport.left, box.top - viewport.top, box.width, box.height,
        viewport.width, viewport.height, view.scrollHeight, view.scrollTop];
      if (!geometry.every(Number.isFinite)) { finish(false); return; }
      const noMovement = Math.abs(view.scrollTop - before) <= GEOMETRY_EPSILON;
      if (noMovement && stable && revision === layoutRevision && stable.revision === revision
        && geometry.every((value, i) => Math.abs(value - stable!.geometry[i]) <= GEOMETRY_EPSILON)) {
        finish(true);
        return;
      }
      stable = noMovement ? { geometry, revision: layoutRevision } : null;
      requestCheck();
    } catch (error) { fail(error); }
  };

  const previous = pending.get(view);
  pending.set(view, owner);
  try {
    previous?.cancel();
    if (!owns()) return owner.cancel;
    if (!valid() || (deferredLayout && performance.now() >= deadline)) {
      finish(false);
      return owner.cancel;
    }
    if (!owns()) return owner.cancel;
    listening = true;
    for (const name of navigationInputEvents)
      document.addEventListener(name, owner.cancel, { capture: true, passive: true });
    document.addEventListener('visibilitychange', visibility);
    if (deferredLayout) {
      timer = setTimeout(owner.cancel, Math.max(0, deadline - performance.now()));
      observer = new ResizeObserver(() => {
        if (!owns()) return;
        layoutRevision++;
        stable = null;
        requestCheck();
      });
      observer.observe(view);
      if (article && article !== view) observer.observe(article);
    }
    document.dispatchEvent(new CustomEvent('malo-reading-navigation-start', { detail: { view } }));
    if (options.recordReturn !== false)
      document.dispatchEvent(new CustomEvent('malo-reading-jump', { detail: { view } }));
    revealFoldedElement(target);
    if (!owns()) return owner.cancel;
    if (!valid() || (deferredLayout && performance.now() >= deadline)) {
      finish(false);
      return owner.cancel;
    }
    if (!owns()) return owner.cancel;
    (options.initial ?? place)();
    if (!owns()) return owner.cancel;
    if (!valid()) { finish(false); return owner.cancel; }
    if (!owns()) return owner.cancel;
    if (deferredLayout || options.ordinaryFrames) requestCheck();
    else finish(true);
    return owner.cancel;
  } catch (error) { return fail(error); }
}

export function scrollReadingTarget(view: HTMLElement, target: HTMLElement, block: 'start' | 'center', recordReturn = true) {
  const citationY = takeCitationOffset(view, target);
  settleReadingNavigation(view, target, () => {
    const box = target.getBoundingClientRect();
    const viewport = view.getBoundingClientRect();
    const style = getComputedStyle(target);
    const marginTop = Number.parseFloat(style.scrollMarginTop) || 0;
    const marginBottom = Number.parseFloat(style.scrollMarginBottom) || 0;
    const delta = citationY !== undefined ? box.top - viewport.top - citationY : block === 'center'
      ? (box.top - marginTop + box.bottom + marginBottom - viewport.top - viewport.bottom) / 2
      : box.top - marginTop - viewport.top;
    if (Math.abs(delta) > 0.5) view.scrollTop += delta;
  }, {
    initial: citationY !== undefined ? undefined : () => target.scrollIntoView({ block, behavior: 'instant' }),
    recordReturn,
    onFinish: completed => { if (completed) markNoteDestination(view,target); },
  });
}
