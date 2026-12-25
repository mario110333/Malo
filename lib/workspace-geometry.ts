import { SPLIT_MAX, SPLIT_MIN } from './layout-limits';

// CSS pixels. The 1px rule sits in the middle of this transparent hit area.
export const READING_DIVIDER_HIT_WIDTH = 13;

function clampRatio(value: number) {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, value));
}

export function splitColumns(width: number, ratio: number) {
  const left = (width * clampRatio(ratio)) / 100;
  return { left, right: width - left };
}

// Daily reading starts at the actual grab point. Task/source dividers still
// use the start of their container (originRatio = 0) as before.
export function dragRatio(originRatio: number, delta: number, span: number) {
  return clampRatio(originRatio + (delta / span) * 100);
}

export function keyboardRatio(value: number, key: string, horizontal: boolean) {
  if (key === 'Home') return 50;
  if (key === (horizontal ? 'ArrowUp' : 'ArrowLeft')) return clampRatio(value - 2);
  if (key === (horizontal ? 'ArrowDown' : 'ArrowRight')) return clampRatio(value + 2);
  return null;
}

// The following budgets accept measured sizes, not breakpoints from mockups.
// Only the two preferences survive a resize. An overlay never changes the rail.
export function workspaceSize(
  viewport: { width: number; height: number },
  preference: { width: number; collapsed: boolean },
  metrics: {
    rail: number;
    minimumReadingWidth: number;
    rightInset: number;
    occupiedTaskWidth: number;
    header: number;
    tools: number;
    footer: number;
    bottomInset: number;
  },
  overlayWidth = 0,
) {
  const available = Math.max(0, viewport.width - metrics.rightInset - metrics.occupiedTaskWidth);
  const narrow = available - preference.width < metrics.minimumReadingWidth;
  const sidebar = Math.min(available, narrow || preference.collapsed ? metrics.rail : preference.width);
  return {
    sidebar,
    overlay: narrow ? Math.min(overlayWidth, available) : 0,
    width: available - sidebar,
    height: Math.max(0, viewport.height - metrics.header - metrics.tools - metrics.footer - metrics.bottomInset),
  };
}

// Compare the same candidate row with permanent close cells and with each
// compact close target in its own tab's *free* tail. Never cover text or dots.
export function tabRowBudget(
  width: number,
  reserved: number,
  tabs: readonly { content: number; tail: number }[],
  closeWidth: number,
) {
  const available = Math.max(0, width - reserved);
  const permanent = tabs.reduce((sum, tab) => sum + tab.content + tab.tail + closeWidth, 0);
  const compact = tabs.reduce((sum, tab) => sum + tab.content + Math.max(tab.tail, closeWidth), 0);
  return { available, permanent, compact, fits: compact <= available };
}

type TabTarget = { viewId: string; action: 'switch' | 'close' };

// The same half-open interval can be checked at press and release. A changing
// hover state may cancel the action, but must not turn selection into a close.
export function tabTargetAt(
  viewId: string,
  offset: number,
  width: number,
  visibleCloseWidth: number,
): TabTarget | null {
  if (offset < 0 || offset >= width || width <= visibleCloseWidth) return null;
  return { viewId, action: offset < width - visibleCloseWidth ? 'switch' : 'close' };
}

export function sameTabTarget(down: TabTarget | null, up: TabTarget | null) {
  return down !== null && down.viewId === up?.viewId && down.action === up.action;
}

// Also used for the dedicated progress/bookmark row in a very narrow pane.
export function progressBudget(available: number, track: number, minimumHit: number) {
  const progressHit = Math.max(track, minimumHit);
  return { progressHit, fits: available >= progressHit };
}

// Reserve the largest state in this width tier even when the save slot is empty.
export function footerBudget(
  width: number,
  metrics: {
    padding: number;
    gaps: number;
    leading: number;
    trailing: number;
    zoom: number;
    actionGap: number;
    saveWidths: readonly number[];
    progressTrack: number;
    minimumHit: number;
  },
) {
  const actions = metrics.zoom + metrics.actionGap + Math.max(0, ...metrics.saveWidths);
  const trailing = Math.max(metrics.trailing, actions);
  const center = Math.max(0, width - metrics.padding - metrics.gaps - metrics.leading - trailing);
  return { center, trailing, ...progressBudget(center, metrics.progressTrack, metrics.minimumHit) };
}
