import type { ReadingSelection } from './reading-selection';
import type { LinkSide } from './local-links';
import type { StoredReadingAnchor } from './reading-anchor';

export type Visit = {
  id: string;
  viewId?: string;
  // Only populated by an authorized link traversal, never by an ordinary tab switch.
  authorityId?: string;
  shared?: boolean;
  // A link borrowed the visible peer. Back restores both places without re-opening a second copy.
  returnPeer?: Omit<Visit,'returnPeer'>;
  selection?: ReadingSelection;
  top?: number;
  anchor?: StoredReadingAnchor;
  paragraph?: ReturnType<typeof rememberParagraph>;
  link?: {
    href: string;
    text: string;
    occurrence: number;
    total: number;
    y: number;
    context: string;
  };
};
export type Trail = { visits: Visit[]; at: number };
export type Trails = Partial<Record<LinkSide, Trail>>;

// Keep a small amount of context only for returning from the document space.
// Capture at most three paragraphs. The common case checks three, even in long books.
export function rememberParagraph(
  index: number,
  size: number,
  text: (index: number) => string | undefined,
) {
  return {
    index,
    size,
    current: text(index),
    before: index > 0 ? text(index - 1) : undefined,
    after: index + 1 < size ? text(index + 1) : undefined,
  };
}

export function locateParagraph(
  saved: ReturnType<typeof rememberParagraph>,
  size: number,
  text: (index: number) => string | undefined,
) {
  if (!saved.current) return;
  function matches(i: number) {
    if (text(i) !== saved.current) return -1;
    return (
      Number(i > 0 && !!saved.before && text(i - 1) === saved.before) +
      Number(i + 1 < size && !!saved.after && text(i + 1) === saved.after)
    );
  }
  const available = Number(!!saved.before) + Number(!!saved.after);
  if (size === saved.size && matches(saved.index) === available)
    return saved.index;
  if (!available) return;
  // No fuzzy recovery. A moved passage needs at least one adjacent witness,
  // and ties between otherwise plausible repeated passages remain unresolved.
  let winner: number | undefined,
    best = 0;
  for (let i = 0; i < size; i++) {
    const score = matches(i);
    if (score > best) {
      winner = i;
      best = score;
    } else if (score === best) winner = undefined;
  }
  return winner;
}

// Preserve the peer from before exploration. Never substitute a transient reader.
export function paneDestination(
  original: readonly (string | undefined)[],
  { side, id }: { side: 'left' | 'right'; id: string },
) {
  if (original.length === 2 && original.includes(id)) return [...original];
  const peer = original[side === 'left' ? 1 : 0];
  const other =
    peer && peer !== id
      ? peer
      : original.find((value) => value && value !== id);
  return !other ? [id] : side === 'left' ? [id, other] : [other, id];
}

// Store places only. Branching cannot discard drafts or undo state.
export function trailFor(previous: Trail | undefined, id: string): Trail {
  return previous?.visits[previous.at]?.id === id
    ? previous
    : { visits: [{ id }], at: 0 };
}
export function advance(
  previous: Trail | undefined,
  here: Visit,
  next: Visit | number,
): Trail {
  const { visits, at } = trailFor(previous, here.id);
  if (typeof next === 'number') {
    if (!Number.isInteger(next) || !visits[next]) return { visits, at };
    const updated = visits.slice();
    updated[at] = here;
    return { visits: updated, at: next };
  }
  const out = [...visits.slice(0, at), here, next].slice(-100);
  return { visits: out, at: out.length - 1 };
}
