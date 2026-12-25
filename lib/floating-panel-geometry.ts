import { isCompositionKey } from './keyboard-composition';

type Bounds = { left: number; top: number; width: number; height: number };
export function fitPanel(rect: Bounds) {
  const maxW = Math.max(1, innerWidth - 16),
    maxH = Math.max(1, innerHeight - 52);
  const width = Math.min(maxW, Math.max(Math.min(320, maxW), rect.width));
  const height = Math.min(maxH, Math.max(Math.min(230, maxH), rect.height));
  return {
    width,
    height,
    left: Math.max(8, Math.min(innerWidth - 8 - width, rect.left)),
    top: Math.max(44, Math.min(innerHeight - 8 - height, rect.top)),
  };
}
export function placePanel(element: HTMLElement, rect: Bounds) {
  const bounds = fitPanel(rect);
  Object.assign(element.style, {
    left: bounds.left + 'px',
    top: bounds.top + 'px',
    width: bounds.width + 'px',
    height: bounds.height + 'px',
    maxHeight: bounds.height + 'px',
  });
  return bounds;
}
export function enablePanelAdjustment(
  element: HTMLDialogElement,
  save: (bounds: Bounds) => void,
) {
  function adjust(base: Bounds, dx: number, dy: number, edge?: string) {
    if (!edge) {
      save(
        placePanel(element, {
          left: base.left + dx,
          top: base.top + dy,
          width: base.width,
          height: base.height,
        }),
      );
      return;
    }
    const right = base.left + base.width,
      bottom = base.top + base.height;
    const minW = Math.min(320, innerWidth - 16),
      minH = Math.min(230, innerHeight - 52);
    const x = edge.includes('w')
      ? Math.max(8, Math.min(base.left + dx, right - minW))
      : base.left;
    const y = edge.includes('n')
      ? Math.max(44, Math.min(base.top + dy, bottom - minH))
      : base.top;
    const r = edge.includes('e')
      ? Math.min(innerWidth - 8, Math.max(right + dx, x + minW))
      : right;
    const b = edge.includes('s')
      ? Math.min(innerHeight - 8, Math.max(bottom + dy, y + minH))
      : bottom;
    save(placePanel(element, { left: x, top: y, width: r - x, height: b - y }));
  }
  let stop: (() => void) | undefined;
  function down(event: PointerEvent) {
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      element.matches(':modal') ||
      !(event.target instanceof Element)
    )
      return;
    const handle = event.target.closest<HTMLElement>('[data-panel-adjust]');
    if (
      !handle ||
      (event.target.closest('button,summary,input,select,a') &&
        !event.target.closest('[data-panel-resize],[data-panel-move]'))
    )
      return;
    event.preventDefault();
    stop?.();
    const bounds = element.getBoundingClientRect(),
      { clientX: x, clientY: y, pointerId } = event;
    const resize = handle.dataset.panelResize;
    let frame = 0,
      dx = 0,
      dy = 0;
    const paint = () => {
      frame = 0;
      adjust(bounds, dx, dy, resize);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      dx = e.clientX - x;
      dy = e.clientY - y;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      move(e);
      if (frame) {
        cancelAnimationFrame(frame);
        paint();
      }
      stop?.();
    };
    const cleanup = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', cleanup);
      handle.removeEventListener('lostpointercapture', cleanup);
      if (handle.hasPointerCapture(pointerId))
        handle.releasePointerCapture(pointerId);
      stop = undefined;
    };
    stop = cleanup;
    handle.setPointerCapture(pointerId);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', cleanup);
    handle.addEventListener('lostpointercapture', cleanup);
  }
  function key(event: KeyboardEvent) {
    if (isCompositionKey(event)) return;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      !target.dataset.panelAdjust ||
      element.matches(':modal')
    )
      return;
    const amount = event.shiftKey ? 32 : 8,
      arrows: Record<string, [number, number]> = {
        ArrowLeft: [-amount, 0],
        ArrowRight: [amount, 0],
        ArrowUp: [0, -amount],
        ArrowDown: [0, amount],
      };
    const delta = arrows[event.key];
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    adjust(
      element.getBoundingClientRect(),
      ...delta,
      target.dataset.panelResize,
    );
  }
  element.addEventListener('pointerdown', down);
  element.addEventListener('keydown', key);
  return () => {
    stop?.();
    element.removeEventListener('pointerdown', down);
    element.removeEventListener('keydown', key);
  };
}
