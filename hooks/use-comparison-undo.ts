import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { panePosition, type ComparisonState } from '@/lib/comparison';
import type { Position } from '@/lib/reader-storage';

type Side = 'left' | 'right';
type Place = { position?: Position; sourceLine?: number };
export type Replacement = Place & { from: string; to: string; name: string; shared: boolean; token: number };

function valid(state: ComparisonState, ids: string[], side: Side, record: Replacement) {
  // Only undoing an explicit pair may restore a second view of the peer.
  return state[side] === record.to && (record.shared || state[side === 'left' ? 'right' : 'left'] !== record.from) &&
    ids.includes(record.from) && ids.includes(record.to);
}

export function useComparisonUndo(state: ComparisonState, ids: string[]) {
  const [records, setRecords] = useState<Partial<Record<Side, Replacement>>>({});
  const latest = useRef({ state, ids, records });
  useLayoutEffect(() => { latest.current = { state, ids, records }; });
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setRecords(previous => {
        let next = previous;
        for (const side of ['left', 'right'] as const) {
          const record = previous[side];
          if (record && !valid(state, ids, side, record)) {
            if (next === previous) next = { ...previous };
            delete next[side];
          }
        }
        return next;
      });
    });
    return () => { active = false; };
  }, [state, ids]);

  return {
    records,
    restore: (saved: typeof records) => setRecords(saved),
    clear: () => setRecords({}),
    swap: () => setRecords(previous => ({ left: previous.right, right: previous.left })),
    record: (side: Side, to: string, name: string, place?: Place) => setRecords(previous => ({
      ...previous,
      [side]: { from: state[side], to, name, position: place?.position ?? panePosition(state, side),
        sourceLine: place?.sourceLine, shared: state.left === state.right, token: performance.now() },
    })),
    // Revalidate after document loading and editor hand-off. A later visit
    // to the same pair of files does not revive an old undo button.
    canRestore: (side: Side, record: Replacement) => {
      const live = latest.current;
      return live.records[side] === record && valid(live.state, live.ids, side, record);
    },
  };
}
