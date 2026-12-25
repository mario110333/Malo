import type { Position } from './reader-storage';
type Pane = 'left' | 'right';
export type ComparisonState = {
  left: string;
  right: string;
  focus: 'left' | 'right';
  ratio: number;
  sync: boolean;
  zooms?: Record<string, number>;
  positions: Record<string, Position>;
  paired?: { id: string; positions: Partial<Record<Pane, Position>> };
};
export const DEFAULT_COMPARISON: ComparisonState = {
  left: '',
  right: '',
  focus: 'left',
  ratio: 50,
  sync: false,
  positions: {},
};
export function namespaceDocument(html: string, prefix: string) {
  return html
    .replace(/\bid="([^"]*)"/g, (_, id: string) => `id="${prefix}-${id}"`)
    .replace(
      /\bhref="#([^"]*)"/g,
      (whole, id: string) => id.startsWith('malo-evidence/') ? whole : `href="#${prefix}-${id}"`,
    );
}

export function sideForDocument(
  state: ComparisonState,
  id: string,
  preferred?: Pane,
) {
  const side = preferred ?? state.focus;
  if (state[side] === id) return side;
  const peer = side === 'left' ? 'right' : 'left';
  return state[peer] === id ? peer : undefined;
}

export function panePosition(state: ComparisonState, side: Pane) {
  const id = state[side];
  return (
    (state.paired?.id === id ? state.paired.positions[side] : undefined) ??
    state.positions[id]
  );
}

export function swapPanes(state: ComparisonState): ComparisonState {
  const pair = state.paired;
  return {
    ...state,
    left: state.right,
    right: state.left,
    focus: state.focus === 'left' ? 'right' : 'left',
    paired: pair && {
      id: pair.id,
      positions: { left: pair.positions.right, right: pair.positions.left },
    },
  };
}

// Keep the library keyed by real document id. At most one document needs
// two positions, and neither an inactive view nor a late event may replace
// the focused view's place in the library.
export function withPanePosition(
  state: ComparisonState,
  side: Pane,
  id: string,
  value: Position,
): ComparisonState {
  if (state[side] !== id) return state;
  const same = state.left === state.right;
  const positions =
    same && side !== state.focus
      ? state.positions
      : { ...state.positions, [id]: value };
  if (same || state.paired?.id === id) {
    const before =
      state.paired?.id === id
        ? state.paired.positions
        : state.positions[id]
          ? { left: state.positions[id], right: state.positions[id] }
          : {};
    return {
      ...state,
      positions,
      paired: { id, positions: { ...before, [side]: value } },
    };
  }
  return { ...state, positions };
}
