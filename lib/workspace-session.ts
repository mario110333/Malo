import { DEFAULT_COMPARISON, swapPanes, type ComparisonState } from './comparison';
import type { ReaderDocument } from './documents';
import type { Trail, Trails, Visit } from './reading-trail';
import {
  changeWorkspace, current, singleWorkspace, type ViewAction, type WorkspaceGroup,
  type WorkspaceView, type WorkspaceViews,
} from './workspace-views';

type Side = 'left' | 'right';
type StoredGroup = { tabs: { id: string; zoom?: number }[]; current: number };
export type TabSession = { left: StoredGroup; right?: StoredGroup } | null;
export type WorkspaceSession = {
  views: WorkspaceViews | null;
  // No implicit substitute when neither previously active document survives.
  waiting?: readonly WorkspaceView[];
  // Projection for the read/write controllers. When undivided, remembers the
  // last pair for an explicit resume. Never drives an implicit split.
  comparison: ComparisonState;
};
export const emptySession: WorkspaceSession = { views: null, comparison: DEFAULT_COMPARISON };
export const comparable = (doc?: ReaderDocument): doc is ReaderDocument =>
  !!doc && !doc.structured && !doc.formatSource;

export function groupFor(views: WorkspaceViews, side?: Side) {
  return views.right && (side ? side === 'right' : views.right.id === views.inputGroup)
    ? views.right : views.left;
}

export function workspaceId(views: WorkspaceViews | null) {
  return views ? current(groupFor(views)).place.id : '';
}

export function serializeTabs(views: WorkspaceViews | null, waiting?: readonly WorkspaceView[]): TabSession {
  if (!views) return waiting?.length
    ? { left:{ tabs:waiting.map(tab=>({id:tab.place.id, zoom:tab.zoom})), current:-1 } }
    : null;
  const encode = (group: WorkspaceGroup): StoredGroup => ({
    tabs: group.tabs.map(({ place, zoom }) => ({ id: place.id, zoom })),
    current: group.tabs.findIndex(tab => tab.viewId === group.current),
  });
  return { left: encode(views.left), right: views.right && encode(views.right) };
}

export function project(views: WorkspaceViews | null, comparison: ComparisonState): WorkspaceSession {
  if (!views?.right) return { views, comparison };
  const left = current(views.left).place.id;
  const right = current(views.right).place.id;
  const focus = views.inputGroup === views.right.id ? 'right' : 'left';
  const ratio = views.ratio;
  if (left === comparison.left && right === comparison.right && focus === comparison.focus && ratio === comparison.ratio)
    return { views, comparison };
  return { views, comparison: { ...comparison, left, right, focus, ratio } };
}

// Only store document references and view preferences. No text, selection,
// authorization, pending tasks or undo commands cross a process boundary.
export function recoverSession(
  saved: { tabSession?: TabSession; activeId?: string; comparison?: ComparisonState },
  documents: ReaderDocument[],
) {
  const byId = new Map(documents.map(doc => [doc.id, doc]));
  const comparison = saved.comparison ?? DEFAULT_COMPARISON;
  let missing = false;
  const waiting: Record<Side,WorkspaceView[]> = {left:[],right:[]};
  const decode = (group: StoredGroup | undefined, side: Side): WorkspaceGroup | undefined => {
    if (!group || !Array.isArray(group.tabs) || !Number.isInteger(group.current)) {
      if (group !== undefined) missing = true;
      return;
    }
    const tabs: WorkspaceView[] = [];
    let selected: WorkspaceView | undefined;
    group.tabs.forEach((entry, i) => {
      const doc = entry && byId.get(entry.id);
      if (!doc) {
        missing = true;
        return;
      }
      const zoom = entry.zoom;
      const tab = {
        viewId: side + '-' + i,
        place: { id: doc.id },
        zoom: typeof zoom === 'number' && zoom >= 50 && zoom <= 200 ? zoom : undefined,
      };
      tabs.push(tab);
      if (group.current === i && !doc.unloaded) selected = tab;
    });
    if (!selected) {
      if (group.current !== -1) missing = true;
      waiting[side] = tabs;
      return;
    }
    return { ...singleWorkspace(side, selected, comparison.ratio).left, tabs };
  };
  if (saved.tabSession === undefined) {
    const id = saved.activeId ?? documents.find(doc => !doc.libraryHidden && !doc.unloaded)?.id;
    const active = id && byId.get(id);
    const views = active && !active.unloaded
      ? singleWorkspace('left', { viewId: 'left-0', place: { id: active.id } }, comparison.ratio) : null;
    return { session: { views, comparison }, missing: !!id && !views };
  }
  if (saved.tabSession === null) return { session: { views: null, comparison }, missing: false };
  let left = decode(saved.tabSession.left, 'left');
  let right = decode(saved.tabSession.right, 'right');
  if (!left && right) { left = right; right = undefined; missing = true; }
  if (!left) return { session: { views: null, comparison, waiting:[...waiting.left,...waiting.right] },
    missing: missing || saved.tabSession.left?.current !== -1 };
  if (waiting.left.length || waiting.right.length) {
    left = { ...left, tabs:[...waiting.left,...left.tabs,...waiting.right] };
  }
  if (right && (!comparable(byId.get(current(left).place.id)) || !comparable(byId.get(current(right).place.id)))) {
    // A file may have become a non-text source between sessions.
    const keep = comparison.focus === 'left' ? left : right;
    left = { ...keep, tabs: [...left.tabs, ...right.tabs] };
    right = undefined;
    missing = true;
  }
  const views = { left, right, ratio: comparison.ratio, inputGroup: right && comparison.focus === 'right' ? right.id : left.id };
  return { session: project(views, comparison), missing };
}

export function updatePaneState(state: WorkspaceSession, comparison: ComparisonState) {
  const { views } = state;
  if (comparison === state.comparison) return state;
  if (!views) return { ...state, comparison }; // keep still-selectable background tabs
  const inputGroup = groupFor(views, comparison.focus).id;
  const updated = inputGroup === views.inputGroup && views.ratio === comparison.ratio
    ? views : { ...views, inputGroup, ratio: comparison.ratio };
  return project(updated, comparison);
}

export function changeSession(
  state: WorkspaceSession, action: ViewAction, canCompare: (id: string) => boolean,
  isDirty: (id: string) => boolean = () => false,
) {
  if (!state.views) return;
  const result = changeWorkspace(state.views, action, { inputReady: true, canCompare, isDirty });
  if (result.blocked) return;
  return project(result.state, action.type === 'swap' ? swapPanes(state.comparison) : state.comparison);
}

export function capturePlaces(state: WorkspaceSession, places: Visit[]): WorkspaceSession {
  const { views } = state;
  if (!views) return state;
  const save = (group: WorkspaceGroup, place?: Visit) => {
    const tab = current(group);
    if (!place || tab.place.id !== place.id || place.top === undefined) return group;
    return { ...group, tabs: group.tabs.map(item => item === tab ? {
      ...item, place: { ...place, viewId: tab.viewId, shared: !!views.right && current(views.left).place.id === current(views.right).place.id },
    } : item) };
  };
  return { ...state, views: { ...views, left: save(views.left, places[0]), right: views.right && save(views.right, places[1]) } };
}

export function trailsOf(views: WorkspaceViews | null): Trails {
  if (!views) return {};
  return views.right ? { left: views.left.trail, right: views.right.trail } : { single: views.left.trail };
}

export function withTrails(state: WorkspaceSession, trails: Trails) {
  const { views } = state;
  if (!views) return state;
  const update = (group: WorkspaceGroup, trail?: Trail) => {
    const view = current(group);
    const place = { ...view.place, viewId: view.viewId };
    if (trail && trail.visits[trail.at]?.id !== place.id) return group;
    return { ...group, trail: trail ?? { visits: [place], at: 0 } };
  };
  return { ...state, views: {
    ...views,
    left: update(views.left, views.right ? trails.left : trails.single),
    right: views.right && update(views.right, trails.right),
  } };
}

type OpenOptions = {
  side?: Side | 'single';
  shared?: boolean;
  viewId?: string;
  replace?: boolean;
  keepFocus?: boolean;
};

export function openInSession(
  state: WorkspaceSession, id: string, options: OpenOptions, canCompare: (id: string) => boolean,
): WorkspaceSession | undefined {
  if (!id) return;
  const candidate = { place: { id }, viewId: options.viewId ?? crypto.randomUUID() };
  if (!state.views) {
    const { waiting, comparison } = state;
    const match = waiting?.find(item=>item.place.id === id && (!options.viewId || options.viewId === item.viewId));
    if (options.viewId && !match) return;
    const restored = singleWorkspace('left', match ?? candidate, comparison.ratio);
    if (waiting?.length) restored.left.tabs = match ? waiting : [...waiting,candidate];
    return project(restored,comparison);
  }
  if (options.side === 'single' && state.views.right) {
    const merged = changeSession(state, { type: 'exit' }, canCompare);
    return merged && openInSession(merged, id, { ...options, side: undefined }, canCompare);
  }
  const views = state.views;
  const side = options.side === 'single' ? undefined : options.side;
  const group = groupFor(views, side);
  const from = group.current;
  if (side && !views.right) {
    if (!options.shared && current(group).place.id === id) return state;
    const changed = changeSession(state, {
      type: 'compare', from, side, groupId: group.id === 'left' ? 'right' : 'left',
      view: candidate, shared: options.shared,
    }, canCompare);
    if (!changed?.views?.right) return;
    const split = options.keepFocus ? { ...changed.views, inputGroup: views.inputGroup } : changed.views;
    return project(split, { ...changed.comparison, sync: false });
  }
  if (options.viewId) {
    const target = group.tabs.find(tab => tab.viewId === options.viewId && tab.place.id === id);
    if (!target) return;
    return changeSession(state, { type: 'activate', viewId: options.viewId }, canCompare);
  }
  const next = changeSession(state, {
    type: 'open', from, view: candidate, shared: options.shared, replace: options.replace,
  }, canCompare);
  if (next?.views?.right && options.shared && next.comparison.left === next.comparison.right)
    return { ...next, comparison: { ...next.comparison, sync: false } };
  return next;
}

export function openPair(
  state: WorkspaceSession, left: string, right: string, focus: Side, canCompare: (id: string) => boolean,
) {
  if (!canCompare(left) || !canCompare(right)) return;
  if (state.views?.right && left !== right &&
      (state.comparison.left === right || state.comparison.right === left))
    state = changeSession(state, { type: 'swap' }, canCompare)!;
  // Reattach the parked group before entering its document. Selecting the
  // parked tab inside the survivor first would merge the two visit cursors.
  const single = !state.views?.right && state.views?.left;
  const attachLeft = single && (left !== right
    ? current(single).place.id === right || single.tabs.some(tab => tab.parked && tab.place.id === left)
    : single.tabs.some(tab => tab.parked?.side === 'left' && tab.place.id === left && tab !== current(single)));
  let next = openInSession(state, attachLeft ? right : left, { side: state.views?.right ? 'left' : undefined, shared: true }, canCompare);
  if (next) next = openInSession(next, attachLeft ? left : right, { side: attachLeft ? 'left' : 'right', shared: true }, canCompare);
  if (!next?.views?.right) return;
  return project({ ...next.views, inputGroup: groupFor(next.views, focus).id }, next.comparison);
}

// Called only after a library removal has committed. Never rebuild hidden
// tabs from the full library or change an unrelated group's visit cursor.
export function pruneSession(state: WorkspaceSession, remaining: Set<string>, fallback: string) {
  const { views, comparison } = state;
  const keep = (visit: Visit) => remaining.has(visit.id);
  const pruneTrail = (trail:Trail) => ({
    visits: trail.visits.filter(keep),
    at: trail.visits.slice(0,trail.at).filter(keep).length,
  });
  const clean = (items:readonly WorkspaceView[] = []) => {
    const tabs = items.filter(tab=>keep(tab.place));
    const keys = new Set(tabs.map(tab=>tab.viewId));
    return tabs.map(tab=>tab.parked ? { ...tab, parked:{
      ...tab.parked,
      trail:pruneTrail(tab.parked.trail),
      members:tab.parked.members.filter(id=>keys.has(id)),
    }} : tab);
  };
  if (!views) return { ...state, waiting: clean(state.waiting) };
  const left = clean(views.left.tabs);
  const right = clean(views.right?.tabs);
  const restore = (group:WorkspaceGroup|undefined,tabs:WorkspaceView[]) => {
    if (!group || !tabs.some(tab=>tab.viewId===group.current)) return;
    return { ...group,tabs,trail:pruneTrail(group.trail),
      replaced:tabs.some(tab=>tab.viewId===group.replaced) ? group.replaced : undefined };
  };
  const a = restore(views.left,left), b = restore(views.right,right);
  if (a && b) return project({...views,left:a,right:b},comparison);
  const all = [...left,...right];
  const active = a ?? b;
  if (active) return project({left:{...active,tabs:all},inputGroup:active.id,ratio:views.ratio},comparison);
  if (!fallback || !remaining.has(fallback)) return { views:null, comparison, waiting:all };
  const next = all.find(tab=>tab.place.id===fallback);
  const result = singleWorkspace('left',next ?? {viewId:crypto.randomUUID(),place:{id:fallback}},views.ratio);
  result.left.tabs = next ? all : [...all,...result.left.tabs];
  return project(result,comparison);
}


// A read-only inspection temporarily displays a single surface. Restore only
// live view IDs, never closed tabs, removed documents or old draft contents.
export function afterInspection(saved:WorkspaceSession, live:WorkspaceSession, remaining:Set<string>, dismiss?:string) {
  const original = saved.views;
  if (!original?.right || !live.views || live.views.right) return;
  const currentTabs = live.views.left.tabs;
  const exists = (id:string) => currentTabs.some(tab=>tab.viewId===id && remaining.has(tab.place.id));
  if (!exists(original.left.current) || !exists(original.right.current)) return;
  const clean = pruneSession(saved,remaining,'').views;
  if (!clean?.right) return;
  const previous = new Set([...clean.left.tabs,...clean.right.tabs].map(tab=>tab.viewId));
  const added = currentTabs.filter(tab => !previous.has(tab.viewId) && remaining.has(tab.place.id) && tab.viewId!==dismiss);
  const restore = (group:WorkspaceGroup) => ({
    ...group, tabs: [...group.tabs.filter(tab=>exists(tab.viewId)), ...group.id===clean.inputGroup?added:[]],
    replaced:group.replaced && exists(group.replaced) ? group.replaced : undefined,
  });
  return project({...clean,left:restore(clean.left),right:restore(clean.right)},saved.comparison);
}
