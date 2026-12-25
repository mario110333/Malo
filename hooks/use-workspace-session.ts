import { useCallback, useMemo, useRef, useState, type SetStateAction } from 'react';
import type { ComparisonState } from '@/lib/comparison';
import type { Trails } from '@/lib/reading-trail';
import {
  emptySession, serializeTabs, trailsOf, updatePaneState, withTrails,
  workspaceId, type WorkspaceSession,
} from '@/lib/workspace-session';

// Pointer, native and command callbacks can all run before the next render.
// Publish the whole tab change together, including the input group.
export function useWorkspaceSession() {
  const [state, render] = useState(emptySession);
  const current = useRef(state);
  const publish = useCallback((next: WorkspaceSession) => {
    if (next === current.current) return;
    current.current = next;
    render(next);
  }, []);
  const read = useCallback(() => current.current, []);
  const setComparisonState = useCallback((action: SetStateAction<ComparisonState>) => {
    const previous = current.current;
    const next = typeof action === 'function' ? action(previous.comparison) : action;
    publish(updatePaneState(previous, next));
  }, [publish]);
  const updateTrails = useCallback((action: SetStateAction<Trails>) => {
    const previous = current.current;
    publish(withTrails(previous, typeof action === 'function' ? action(trailsOf(previous.views)) : action));
  }, [publish]);
  const views = state.views;
  const tabSession = useMemo(() => serializeTabs(views,state.waiting), [views,state.waiting]);
  const left = views?.left.id ?? 'left';
  const right = views?.right?.id ?? (left === 'left' ? 'right' : 'left');
  const viewIds = useMemo(() => ({ left, right }), [left, right]);
  return {
    read, publish, waiting:state.waiting, setComparisonState, viewIds, views, tabSession,
    trails: trailsOf(views), updateTrails, comparisonState: state.comparison,
    activeId: workspaceId(views), compareOpen: !!views?.right,
  };
}
