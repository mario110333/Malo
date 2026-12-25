import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { clampSetting } from '@/lib/settings';

export function scrollFraction(pane: HTMLElement) {
  return pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight);
}

export function scrollToFraction(pane: HTMLElement, fraction: number) {
  pane.scrollTop = fraction * (pane.scrollHeight - pane.clientHeight);
}

type Anchor = { element: HTMLElement; offset: number; fraction: number };

function readingAnchor(pane: HTMLElement, pointerY?: number): Anchor | undefined {
  const { top, bottom } = pane.getBoundingClientRect();
  const active = pane.querySelector<HTMLElement>('[data-current-change], [data-change-index][data-active]');
  const activeTop = active?.getBoundingClientRect().top;
  if (active && activeTop !== undefined && activeTop >= top && activeTop < bottom - 8)
    return { element: active, offset: activeTop - top, fraction: 0 };
  const y = Math.max(top + 1, Math.min(bottom - 1, pointerY ?? top + 13));
  const children = pane.querySelectorAll<HTMLElement>('[data-block], [data-comparison-anchor]');
  if (!children.length) return;
  let low = 0, high = children.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (children[mid].getBoundingClientRect().top <= y) low = mid;
    else high = mid - 1;
  }
  const element = children[low], rect = element.getBoundingClientRect();
  const fraction = Math.max(0, Math.min(1, (y - rect.top) / Math.max(1, rect.height)));
  return { element, offset: rect.top + rect.height * fraction - top, fraction };
}

export function useComparisonViewport(
  left: RefObject<HTMLElement | null>,
  right: RefObject<HTMLElement | null>,
  initialZoom = 100,
  enabled = true,
  contentKind?: string,
) {
  const [zoom, setZoom] = useState(() => clampSetting(initialZoom, 100, 50, 200));
  const requestedZoom = useRef(zoom);
  const pending = useRef<{ pane: HTMLElement; anchor?: Anchor; scroll: number }[] | null>(null);
  const frame = useRef(0);
  const follower = useRef<HTMLElement | null>(null);

  function pauseFollowing(pane?: HTMLElement) {
    cancelAnimationFrame(frame.current);
    follower.current = pane ?? null;
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(() => { frame.current = 0; follower.current = null; });
    });
  }

  function follow(from: HTMLElement, to: HTMLElement | null, move?: (from: HTMLElement, to: HTMLElement) => void) {
    if (!to?.clientHeight || (frame.current && (!follower.current || follower.current === from))) return;
    pauseFollowing(to);
    if (move) move(from, to);
    else scrollToFraction(to, scrollFraction(from));
  }

  function changeZoom(delta: number | null, pointer?: { pane: HTMLElement; y: number }) {
    const value = delta === null ? 100 : clampSetting(requestedZoom.current + delta, 100, 50, 200);
    if (requestedZoom.current === value) return;
    requestedZoom.current = value;
    pending.current ??= [left.current, right.current].flatMap(pane => pane?.clientHeight ? [{
      pane, anchor: readingAnchor(pane, pane === pointer?.pane ? pointer.y : undefined), scroll: scrollFraction(pane),
    }] : []);
    setZoom(value);
  }

  useLayoutEffect(() => {
    const positions = pending.current;
    pending.current = null;
    if (!positions?.length) return;
    pauseFollowing();
    const targets = positions.map(({ pane, anchor, scroll }) => {
      if (!anchor?.element.isConnected) return { pane, top: scroll * (pane.scrollHeight - pane.clientHeight) };
      const rect = anchor.element.getBoundingClientRect();
      return { pane, top: pane.scrollTop + rect.top + rect.height * anchor.fraction - pane.getBoundingClientRect().top - anchor.offset };
    });
    for (const { pane, top } of targets) pane.scrollTop = top;
  }, [zoom]);

  const wheelZoom = useEffectEvent((event: WheelEvent, pane: HTMLElement) => {
    if ((!event.ctrlKey && !event.metaKey) || !event.deltaY) return;
    event.preventDefault();
    changeZoom(event.deltaY < 0 ? 10 : -10, { pane, y: event.clientY });
  });
  useEffect(() => {
    if (!enabled) return;
    const cleanups = [left.current, right.current].flatMap(pane => {
      if (!pane) return [];
      const listener = (event: WheelEvent) => wheelZoom(event, pane);
      pane.addEventListener('wheel', listener, { passive: false });
      return [() => pane.removeEventListener('wheel', listener)];
    });
    return () => {
      cleanups.forEach(cleanup => cleanup());
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      follower.current = null;
    };
  }, [enabled, left, right, contentKind]);

  function onZoomKeyDown(event: KeyboardEvent) {
    if (isCompositionKey(event.nativeEvent)) return;
    if ((!event.ctrlKey && !event.metaKey) || event.altKey) return;
    const delta = event.key === '0' ? null : event.key === '-' ? -10 : event.key === '+' || event.key === '=' ? 10 : undefined;
    if (delta === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    changeZoom(delta);
  }

  return { zoom, changeZoom, onZoomKeyDown, follow, pauseFollowing };
}
