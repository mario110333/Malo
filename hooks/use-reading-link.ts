import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  matchChapters,
  type Chapter,
  type Correction,
} from '@/lib/chapter-match';
import { chapterTrack, otherSide, type LinkSide } from '@/lib/reading-link';
import { scrollFraction } from './use-comparison-viewport';

type Pane = RefObject<{ body: () => HTMLElement | null } | null>;
type Outline = { id: string; chapters: Chapter[] };
type Options = { focus: LinkSide; canFollow: () => boolean };
type Location = { side: LinkSide; index: number };
type Driver = { side: LinkSide; heading?: number };
const empty: Chapter[] = [];
const noChanges: Correction[] = [];

function article(view: HTMLElement) {
  return view.querySelector<HTMLElement>(
    '.ProseMirror, article:not(.visual-document)',
  );
}

function session(
  panes: Record<LinkSide, Pane>,
  start: Driver,
  canFollow: () => boolean,
  chapters: Record<LinkSide, Chapter[]>,
  matches: ReturnType<typeof matchChapters> | null,
  report: (where: Location) => void,
) {
  let frame = 0,
    driver = start.side,
    starting = true;
  let follower: { pane: HTMLElement; top: number } | undefined;
  let forcedIndex = start.heading;
  // A pane can replace its article with a live editor repeatedly.
  let cache = new WeakMap<HTMLElement, ReturnType<typeof chapterTrack>>();
  const watched = new WeakSet<HTMLElement>();
  let last: Location | undefined;
  const resize = new ResizeObserver(() => {
    if (!starting && canFollow()) schedule();
  });
  const invalidate = new MutationObserver(() => {
    cache = new WeakMap();
    if (canFollow()) schedule();
  });
  function watch(view: HTMLElement) {
    const root = article(view);
    if (!root) return null;
    if (!watched.has(root)) {
      watched.add(root);
      resize.observe(view);
      resize.observe(root);
      if (matches)
        invalidate.observe(root, {
          childList: true,
          subtree: true,
          attributeFilter: ['data-chapter-hidden'],
        });
    }
    return root;
  }
  function track(root: HTMLElement, side: LinkSide) {
    let result = cache.get(root);
    if (!result) {
      result = chapterTrack(root, chapters[side]);
      cache.set(root, result);
    }
    return result;
  }
  function align() {
    frame = 0;
    if (!canFollow()) return;
    const other = otherSide(driver);
    const from = panes[driver].current?.body(),
      to = panes[other].current?.body();
    if (!from?.clientHeight || !to?.clientHeight) return;
    const source = watch(from),
      dest = watch(to);
    if (!source || !dest) return;
    starting = false;
    let top: number | null;
    if (matches) {
      const here = track(source, driver)(from).current(forcedIndex);
      if (!here) return;
      if (!last || last.side !== driver || last.index !== here.index) {
        last = { side: driver, index: here.index };
        report(last);
      }
      const index = matches[driver][here.index];
      if (index < 0) return;
      top = track(dest, other)(to).target(index, here.fraction);
    } else {
      if (from.scrollHeight <= from.clientHeight) return;
      top = (to.scrollHeight - to.clientHeight) * scrollFraction(from);
    }
    if (top === null || Math.abs(top - to.scrollTop) < 0.01) return;
    to.scrollTop = top;
    follower = { pane: to, top: to.scrollTop };
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(align);
  }
  schedule();
  return {
    driver: (): Driver => ({ side: driver, heading: forcedIndex }),
    request(side: LinkSide) {
      if (!canFollow()) return;
      const view = panes[side].current?.body();
      if (
        view &&
        follower?.pane === view &&
        Math.abs(follower.top - view.scrollTop) < 0.51
      )
        return;
      if (!starting && driver !== side) {
        driver = side;
        forcedIndex = undefined;
      }
      schedule();
    },
    takeOver(side: LinkSide, navigate = false, heading?: number) {
      if (driver !== side) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      starting = false;
      driver = side;
      forcedIndex = heading;
      follower = undefined;
      if (navigate) schedule();
    },
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      invalidate.disconnect();
    },
  };
}

export function useReadingLink(
  left: Pane,
  right: Pane,
  leftId: string | undefined,
  rightId: string | undefined,
  progress: boolean,
  options: Options,
) {
  const current = useRef<ReturnType<typeof session> | null>(null);
  const latest = useRef(options);
  // An outline jump can choose a chapter even if the whole pane fits on
  // screen. Remember the latest input while linking is off, without scroll work.
  const gesture = useRef<Driver | null>(null);
  useLayoutEffect(() => {
    if (
      latest.current.focus !== options.focus &&
      gesture.current?.side !== options.focus
    )
      gesture.current = null;
    latest.current = options;
  });
  const [outlines, setOutlines] = useState<Partial<Record<LinkSide, Outline>>>(
    {},
  );
  const onOutline = useCallback(
    (side: LinkSide, id: string, chapters: Chapter[]) => {
      setOutlines((previous) => {
        const old = previous[side];
        if (
          old?.id === id &&
          old.chapters.length === chapters.length &&
          old.chapters.every(
            (c, i) =>
              c.key === chapters[i].key &&
              c.title === chapters[i].title &&
              c.index === chapters[i].index &&
              c.parent === chapters[i].parent,
          )
        )
          return previous;
        return { ...previous, [side]: { id, chapters } };
      });
    },
    [],
  );
  const a =
    outlines.left && outlines.left.id === leftId
      ? outlines.left.chapters
      : empty;
  const b =
    outlines.right && outlines.right.id === rightId
      ? outlines.right.chapters
      : empty;
  const chapters = useMemo(() => ({ left: a, right: b }), [a, b]);
  const available = !!(a.length && b.length);
  const [selection, setSelection] = useState({
    leftId,
    rightId,
    enabled: false,
    preferChapter: false,
    changes: [] as Correction[],
  });
  const [where, setWhere] = useState<Location>({
    side: options.focus,
    index: 0,
  });
  if (selection.leftId !== leftId || selection.rightId !== rightId) {
    const swapped =
      selection.leftId === rightId && selection.rightId === leftId;
    setSelection({
      leftId,
      rightId,
      enabled: swapped && selection.enabled,
      preferChapter: swapped && selection.preferChapter,
      changes: swapped
        ? selection.changes.map((c) => ({ left: c.right, right: c.left }))
        : [],
    });
    setWhere({ side: options.focus, index: 0 });
  }
  const byChapter = selection.enabled && !progress && available;
  const resolved = useMemo(
    () =>
      available && (byChapter || selection.changes.length)
        ? matchChapters(a, b, selection.changes)
        : null,
    [byChapter, available, a, b, selection.changes],
  );
  const matches = byChapter ? resolved : null;
  useLayoutEffect(() => {
    gesture.current = null;
  }, [leftId, rightId]);
  useLayoutEffect(() => {
    if ((!progress && !matches) || !leftId || !rightId) return;
    // Both panes report their positions on a mode switch. Keep the original
    // reader in charge through the first frame, before accepting scrolls.
    const sync = session(
      { left, right },
      gesture.current ?? { side: latest.current.focus },
      () => latest.current.canFollow(),
      chapters,
      matches,
      (next) =>
        setWhere((previous) =>
          previous.side === next.side && previous.index === next.index
            ? previous
            : next,
        ),
    );
    current.current = sync;
    return () => {
      current.current = null;
      sync.dispose();
    };
  }, [left, right, leftId, rightId, progress, matches, chapters]);
  function location(pane?: LinkSide): Location {
    const driver = current.current?.driver() ??
      gesture.current ?? {
        side: latest.current.focus,
      };
    const side = pane ?? driver.side;
    const heading = side === driver.side ? driver.heading : undefined;
    const view = (side === 'left' ? left : right).current?.body();
    const root = view && article(view);
    const here =
      root && chapterTrack(root, chapters[side])(view).current(heading);
    return { side, index: here?.index ?? 0 };
  }
  return {
    onOutline,
    byChapter,
    available,
    chapters,
    changes: resolved?.manual ?? noChanges,
    missing: matches?.[where.side][where.index] === -1,
    location,
    apply(changes: Correction[], origin: Location) {
      const heading = chapters[origin.side][origin.index]?.index;
      gesture.current = { side: origin.side, heading };
      setWhere(origin);
      setSelection((prev) => ({ ...prev, changes: changes.slice() }));
    },
    preferChapter: selection.preferChapter,
    selectMode: (mode: 'off' | 'chapter' | 'progress') =>
      setSelection((prev) => ({
        ...prev,
        enabled: mode === 'chapter',
        preferChapter: mode === 'off' ? prev.preferChapter : mode === 'chapter',
      })),
    follow(side: LinkSide) {
      current.current?.request(side);
    },
    navigate(side: LinkSide, heading?: number) {
      gesture.current = { side, heading };
      current.current?.takeOver(side, true, heading);
    },
    takeOver(target: EventTarget) {
      const side =
        target instanceof Element &&
        target.closest<HTMLElement>('.compare-pane')?.dataset.side;
      if (side === 'left' || side === 'right') {
        if (
          gesture.current?.side !== side ||
          gesture.current.heading !== undefined
        )
          gesture.current = { side };
        current.current?.takeOver(side);
      }
    },
  };
}
