import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { otherSide, type LinkSide } from '@/lib/reading-link';

export type Endpoint = { side: LinkSide; index: number };
export type Pair = { left: number; right: number };

export function pairFrom(start: Endpoint, opposite: number): Pair {
  return start.side === 'left'
    ? { left: start.index, right: opposite }
    : { left: opposite, right: start.index };
}

// Hit-test the actual rendered row, including after scrolling or filtering.
// Pointer capture keeps leaving the dialog and dropping outside cancellable.
function targetAt(list: HTMLElement, x: number, y: number) {
  const row = document
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>('button[data-index]');
  return row && list.contains(row) ? Number(row.dataset.index) : null;
}

type Drag = { start: Endpoint; target: number | null; x: number; y: number };

export function useChapterDrag(
  onDrop: (pair: Pair) => void,
  onStart: () => void,
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const ignoreClick = useRef(false);
  useEffect(() => () => stop.current?.(), []);

  function begin(event: ReactPointerEvent<HTMLButtonElement>, start: Endpoint) {
    if (event.button !== 0 || !event.isPrimary) return;
    stop.current?.();
    ignoreClick.current = false;
    const row: HTMLButtonElement = event.currentTarget;
    const board = row.closest<HTMLElement>('.chapter-board')!;
    const channel = board.querySelector<HTMLElement>('.chapter-cables')!;
    const list = board.querySelector<HTMLElement>(
      '[data-side=' + otherSide(start.side) + ']',
    )!;
    const { pointerId, clientX, clientY } = event;
    let x = clientX,
      y = clientY,
      frame = 0,
      active = false;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    row.setPointerCapture(pointerId);
    function draw() {
      frame = 0;
      const area = channel.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      const target = targetAt(list, x, y);
      const percent = (100 * (x - area.left)) / Math.max(1, area.width);
      setDrag({
        start,
        target,
        x: Math.max(0, Math.min(100, percent)),
        y: y - area.top,
      });
      if (x < box.left || x > box.right || y < box.top || y > box.bottom)
        return;
      const margin = Math.min(30, box.height / 4);
      const speed =
        Math.max(0, y - box.bottom + margin) -
        Math.max(0, box.top + margin - y);
      const max = list.scrollHeight - list.clientHeight;
      if (
        (speed < 0 && list.scrollTop > 0) ||
        (speed > 0 && list.scrollTop < max - 0.5)
      ) {
        list.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) * 0.48);
        frame = requestAnimationFrame(draw);
      }
    }
    function schedule() {
      if (active && !frame) frame = requestAnimationFrame(draw);
    }
    function end() {
      listeners.abort();
      cancelAnimationFrame(frame);
      if (row.hasPointerCapture(pointerId))
        row.releasePointerCapture(pointerId);
      stop.current = null;
      if (active) setDrag(null);
    }
    stop.current = end;
    row.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId !== pointerId) return;
        x = e.clientX;
        y = e.clientY;
        if (!active && Math.hypot(x - clientX, y - clientY) >= 5) {
          active = ignoreClick.current = true;
          onStart();
        }
        schedule();
      },
      options,
    );
    row.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return;
        const target = active ? targetAt(list, e.clientX, e.clientY) : null;
        end();
        if (target !== null) onDrop(pairFrom(start, target));
      },
      options,
    );
    row.addEventListener('lostpointercapture', end, options);
    row.addEventListener('pointercancel', end, options);
    window.addEventListener('blur', end, options);
    list.addEventListener('scroll', schedule, options);
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          ignoreClick.current = true;
          end();
        }
      },
      { ...options, capture: true },
    );
  }
  return { drag, begin, ignoreClick };
}
