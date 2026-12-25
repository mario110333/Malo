import { useCallback } from 'react';
import { clampSetting } from '@/lib/settings';
import { current } from '@/lib/workspace-views';
import { changeSession, groupFor, type WorkspaceSession } from '@/lib/workspace-session';
import type { useWorkspaceSession } from './use-workspace-session';

type Side = 'left' | 'right';

function viewZoom({ views, comparison }: WorkspaceSession, base: number, side?: Side) {
  if (!views) return base;
  const view = current(groupFor(views, side));
  return view.zoom ?? comparison.zooms?.[view.place.id] ?? base;
}

export function useDocumentZoom(base: number, workspace: ReturnType<typeof useWorkspaceSession>) {
  const { views, comparisonState: comparison, read, publish } = workspace;
  const paneZoom = (side: Side) => viewZoom({ views, comparison }, base, side);
  const changeZoom = useCallback((delta: number | null, side?: Side) => {
    const state = read();
    if (!state.views) return;
    const group = groupFor(state.views, side);
    const tab = current(group);
    const zoom = delta === null ? 100 : clampSetting(viewZoom(state, base, side) + delta, 100, 50, 200);
    let next = changeSession(state, { type: 'local', viewId: tab.viewId, zoom }, () => true);
    if (!next) return;
    const id = tab.place.id;
    // Keep a legacy document preference only for a unique view. In a
    // same-draft pair changing one side must not change the other's default.
    if (![...state.views.left.tabs, ...(state.views.right?.tabs ?? [])].some(other =>
      other !== tab && other.place.id === id)) {
      next = { ...next, comparison: { ...next.comparison, zooms: { ...next.comparison.zooms, [id]: zoom } } };
    }
    publish(next);
  }, [read, publish, base]);
  return { zoom: viewZoom({ views, comparison }, base), paneZoom, changeZoom };
}
