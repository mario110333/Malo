import type { LinkSide } from './local-links';
import { advance, type Trail, type Visit } from './reading-trail';

type Pane = Exclude<LinkSide, 'single'>;
export type ViewTarget = { side: LinkSide; documentId: string };

// Explicit commands must never fall back to the other copy of the same file.
export function resolveViewTarget(
  panes: Partial<Record<LinkSide, string | undefined>>,
  side: LinkSide,
  documentId?: string,
): ViewTarget | undefined {
  const current = panes[side];
  if (!current || (documentId !== undefined && current !== documentId)) return;
  return { side, documentId: current };
}

export function openViewSide(
  panes: Record<Pane, string>,
  requested: Pane,
  documentId: string,
  shared = false,
): Pane {
  const peer = requested === 'left' ? 'right' : 'left';
  if (shared || !documentId || panes[requested] === documentId) return requested;
  return panes[peer] === documentId ? peer : requested;
}

// In-memory transformations only. No draft, editor, persistence or mirror of
// ComparisonState. The caller supplies stable ids and the live document checks.
export type WorkspaceView = {
  viewId: string;
  place: Visit;
  zoom?: number;
  query?: string;
  // Preserve membership by id so returning to a pane can restore its visits
  // without copying tab contents or reviving tabs closed in the meantime.
  parked?: { side: Pane; members: string[]; trail: Trail };
};
export type WorkspaceGroup = {
  id: string;
  tabs: readonly WorkspaceView[];
  current: string;
  trail: Trail;
  replaced?: string;
};
type Group = WorkspaceGroup;
export type WorkspaceViews = {
  left: Group;
  right?: Group;
  inputGroup: string;
  ratio: number;
};

function point(view: WorkspaceView) {
  return { ...view.place, viewId: view.viewId };
}

function newGroup(id: string, tab: WorkspaceView): Group {
  return { id, tabs: [tab], current: tab.viewId, trail: { visits: [point(tab)], at: 0 } };
}

export function singleWorkspace(
  id: string,
  view: WorkspaceView,
  ratio: number,
): WorkspaceViews {
  return { left: newGroup(id, view), inputGroup: id, ratio };
}

function splitGroup(group: Group, id: string, view: WorkspaceView): [Group, Group] {
  if (!group.tabs.includes(view)) return [group, newGroup(id, view)];
  const { parked, ...tab } = view;
  const members = new Set(parked?.members ?? [view.viewId]);
  const move = (item: WorkspaceView) =>
    item.viewId !== group.current && members.has(item.viewId);
  const original = { ...group, tabs: group.tabs.filter((item) => !move(item)) };
  const added = newGroup(id, tab);
  if (parked) {
    added.tabs = group.tabs.filter(move).map((item) => item === view ? tab : item);
    added.trail = parked.trail;
  }
  return [original, added];
}

export function current(group: Group) {
  return group.tabs.find((tab) => tab.viewId === group.current)!;
}

function activate(group: Group, view: WorkspaceView): Group {
  if (group.current === view.viewId) return group;
  return {
    ...group,
    current: view.viewId,
    trail: advance(group.trail, point(current(group)), point(view)),
  };
}

export type ViewAction =
  | { type: 'local'; viewId: string; place?: Visit; query?: string; zoom?: number }
  | { type: 'activate'; viewId: string }
  | { type: 'move'; viewId: string; before?: string }
  | { type: 'compare'; from: string; groupId: string; side: Pane; view?: WorkspaceView; shared?: boolean }
  | { type: 'open'; from: string; view: WorkspaceView; replace?: boolean; shared?: boolean }
  | { type: 'undo-replace'; from: string }
  | { type: 'visit'; from: string; index: number }
  | { type: 'swap' }
  | { type: 'exit'; keep?: Pane }
  | { type: 'close'; viewId: string; nextViewId?: string };

type Checks = {
  inputReady: boolean;
  canCompare: (documentId: string) => boolean;
  isDirty: (documentId: string) => boolean;
};
type Change = {
  state: WorkspaceViews | null;
  blocked?: 'input' | 'unsaved' | 'choose-next' | 'unavailable';
};

export function changeWorkspace(
  state: WorkspaceViews,
  action: ViewAction,
  { inputReady, canCompare, isDirty }: Checks,
): Change {
  const { left, right, inputGroup, ratio } = state;
  const blocked = (reason: Change['blocked']): Change => ({ state, blocked: reason });
  const unavailable = () => blocked('unavailable');
  const update = (group: Group, focus = false): Change => ({
    state: {
      ...state,
      [group.id === left.id ? 'left' : 'right']: group,
      inputGroup: focus ? group.id : inputGroup,
    },
  });
  if (action.type === 'compare' && !action.view) return { state }; // cancelled
  if (!inputReady && action.type !== 'local' && action.type !== 'close')
    return blocked('input');
  if (action.type === 'swap') {
    return right ? { state: { ...state, left: right, right: left } } : unavailable();
  }
  if (action.type === 'exit') {
    if (!right) return unavailable();
    const keep = action.keep ? state[action.keep]! : inputGroup === left.id ? left : right;
    const other = keep === left ? right : left;
    const parked = { side: other === left ? 'left' as const : 'right' as const, members: other.tabs.map((tab) => tab.viewId), trail: other.trail };
    const tabs = [...left.tabs, ...right.tabs].map((tab) =>
      tab.viewId === other.current ? { ...tab, parked } : tab,
    );
    return {
      state: { left: { ...keep, tabs, replaced: undefined }, inputGroup: keep.id, ratio },
    };
  }

  const viewId = 'from' in action ? action.from : action.viewId;
  const contains = (tab: WorkspaceView) => tab.viewId === viewId;
  const group = left.tabs.some(contains) ? left : right;
  const tab = group?.tabs.find(contains);
  if (!group || !tab || ('from' in action && group.current !== viewId)) return unavailable();
  const peer = group === left ? right : left;
  const eligible = (view: WorkspaceView) => !right || canCompare(view.place.id);

  if (action.type === 'move') {
    if (tab.viewId === action.before) return { state };
    const tabs = group.tabs.filter((item) => item !== tab);
    const index = action.before === undefined ? tabs.length : tabs.findIndex((item) => item.viewId === action.before);
    if (index < 0) return unavailable();
    tabs.splice(index, 0, tab);
    return update({ ...group, tabs });
  }

  if (action.type === 'close') {
    const active = group.current === viewId;
    if (active && !inputReady) return blocked('input');
    const tabs = group.tabs.filter((item) => item !== tab);
    const same = (item: WorkspaceView) => item.place.id === tab.place.id;
    if (!tabs.some(same) && !peer?.tabs.some(same) && isDirty(tab.place.id))
      return blocked('unsaved');
    if (!tabs.length)
      return { state: peer ? { left: peer, inputGroup: peer.id, ratio } : null };
    const next = active ? tabs.find((item) => item.viewId === action.nextViewId) : current(group);
    if (!next) return blocked('choose-next'); // no implicit neighbour policy
    if (active && !eligible(next)) return unavailable();
    const changed = activate(group, next);
    return update({ ...changed, tabs, replaced: group.replaced === viewId ? undefined : group.replaced });
  }
  if (action.type === 'activate')
    return eligible(tab) ? update(activate(group, tab), true) : unavailable();

  if (action.type === 'local' || action.type === 'visit') {
    if (group.current !== viewId) return unavailable();
    if (action.type === 'local') {
      const { type: _type, viewId: _viewId, ...patch } = action;
      if (patch.place && patch.place.id !== tab.place.id) return unavailable();
      return update({
        ...group,
        tabs: group.tabs.map((item) => item === tab ? { ...item, ...patch } : item),
      });
    }
    const visit = group.trail.visits[action.index];
    if (!visit || !('viewId' in visit)) return unavailable();
    const next = group.tabs.find((item) =>
      item.viewId === visit.viewId && item.place.id === visit.id,
    );
    if (!next || !eligible(next)) return unavailable();
    return update({
      ...group,
      current: next.viewId,
      trail: advance(group.trail, point(tab), action.index),
      tabs: group.tabs.map((item) => item === next ? { ...item, place: visit } : item),
    });
  }
  if (action.type === 'undo-replace') {
    const previous = group.tabs.find((item) => item.viewId === group.replaced);
    if (!previous || !eligible(previous)) return unavailable();
    return update({ ...activate(group, previous), replaced: undefined });
  }

  const candidate = action.view;
  if (!candidate?.viewId || !candidate.place.id) return unavailable();
  const id = candidate.place.id;
  const same = (item: WorkspaceView) => item.place.id === id;
  const duplicate = (item: WorkspaceView) => item.viewId === candidate.viewId;
  const existing = group.tabs.find(same);
  if (action.type === 'compare') {
    if (right || !action.groupId || action.groupId === left.id ||
        !canCompare(tab.place.id) || !canCompare(id)) return unavailable();
    if (same(tab) && !action.shared) return { state };
    const selected = group.tabs.find((item) => item !== tab && same(item) && duplicate(item)) ??
      (same(tab) ? group.tabs.find((item) => same(item) && item !== tab) : existing);
    if (!selected && group.tabs.some(duplicate)) return unavailable();
    const [original, added] = splitGroup(group, action.groupId, selected ?? candidate);
    return {
      state: {
        left: action.side === 'left' ? added : original,
        right: action.side === 'right' ? added : original,
        inputGroup: added.id,
        ratio,
      },
    };
  }

  if (!eligible(candidate)) return unavailable();
  if (right && peer && !action.shared) {
    const requested = group === left ? 'left' : 'right';
    const side = openViewSide(
      { left: current(left).place.id, right: current(right).place.id }, requested, id,
    );
    if (requested !== side) return update(peer, true);
    const background = peer.tabs.find(same);
    if (!existing && background) {
      if (!action.replace) return update(activate(peer, background), true);
      // Explicit replacement owns one pane. Move the dormant tab and its
      // place, never switch the other group out from under an open editor.
      const destination = { ...activate(group, background), tabs: [...group.tabs, background], replaced: group.current };
      const retained = { ...peer, tabs: peer.tabs.filter(item => item !== background),
        replaced: peer.replaced === background.viewId ? undefined : peer.replaced };
      return { state: { ...state, [requested]: destination, [requested === 'left' ? 'right' : 'left']: retained, inputGroup: group.id } };
    }
  }
  if (same(tab)) return update(group, true);
  if (!existing && (group.tabs.some(duplicate) || peer?.tabs.some(duplicate))) return unavailable();
  const next = activate(group, existing ?? candidate);
  return update({
    ...next,
    tabs: existing ? group.tabs : [...group.tabs, candidate],
    replaced: action.replace && right ? group.current : group.replaced,
  }, true);
}
