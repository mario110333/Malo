import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Chapter } from '@/lib/chapter-match';

// A common stride keeps both sets of line endpoints aligned at every zoom.
export const rowHeight = 46;
export function useChapterList(
  chapters: Chapter[],
  initial: number,
  height: number,
) {
  const list = useRef<HTMLDivElement>(null);
  const beforeSearch = useRef(0);
  const restoreScroll = useRef<number | null>(null);
  const pending = useRef<number | null>(initial);
  const focus = useRef<number | null>(null);
  const [scroll, setScroll] = useState(0);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState({ index: initial });
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const records = useMemo(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { title } of chapters) {
      if (seen.has(title)) duplicates.add(title);
      seen.add(title);
    }
    const depths: number[] = [];
    return chapters.map(({ title, parent }, index) => {
      const depth = depths[index] = parent === undefined ? 0 : depths[parent] + 1;
      return {
      parent, depth, branch: chapters[index + 1]?.parent === index,
      title,
      index,
      repeated: duplicates.has(title),
      search: (String(index + 1).padStart(2, '0') + '. ' + title).toLocaleLowerCase(),
    };
    });
  }, [chapters]);
  const key = query.trim().toLocaleLowerCase();
  const hits = useMemo(() => key ? records.filter(row => row.search.includes(key)) : records, [key, records]);
  const rows = useMemo(() => {
    if (key) {
      // Retain the path and the original ordinal without making an ancestor a hit.
      const visible = new Set<number>();
      for (const row of hits) {
        let index: number | undefined = row.index;
        while (index !== undefined && !visible.has(index)) {
          visible.add(index);
          index = records[index].parent;
        }
      }
      return records.filter(row => visible.has(row.index));
    }
    if (!collapsed.size) return records;
    let hiddenUnder = Infinity;
    return records.filter(row => {
      if (row.depth > hiddenUnder) return false;
      hiddenUnder = collapsed.has(row.index) ? row.depth : Infinity;
      return true;
    });
  }, [key, records, collapsed, hits]);
  function toggle(index: number) {
    if (key || !records[index]?.branch) return;
    setCollapsed(prev => {
      const next = new Set(prev);
      if (!next.delete(index)) next.add(index);
      return next;
    });
    focus.current = pending.current = index;
    setCursor({ index });
  }
  function search(value: string) {
    if (value === query) return;
    if (!query) beforeSearch.current = list.current?.scrollTop ?? 0;
    pending.current = null;
    setQuery(value);
    restoreScroll.current = value ? 0 : beforeSearch.current;
    setScroll(restoreScroll.current);
  }
  function show(index: number, moveFocus = false) {
    if (!records[index]) return;
    if (collapsed.size) setCollapsed(previous => {
      const next = new Set(previous);
      let parent = records[index].parent;
      while (parent !== undefined) {
        next.delete(parent);
        parent = records[parent].parent;
      }
      return next.size === previous.size ? previous : next;
    });
    pending.current = index;
    focus.current = moveFocus ? index : null;
    setCursor({ index });
  }
  const start = Math.max(0, Math.floor(scroll / rowHeight) - 1);
  const visible = rows.slice(start, start + Math.ceil(height / rowHeight) + 3);
  const positions = new Map(
    visible.map(({ index }, i) => [
      index,
      (start + i + 0.5) * rowHeight - scroll,
    ]),
  );
  const tab = visible.some((row) => row.index === cursor.index)
    ? cursor.index
    : visible[scroll ? 1 : 0]?.index;
  useLayoutEffect(() => {
    const el = list.current;
    // The first measurement determines whether the search row takes space.
    if (!height || !el?.clientHeight) return;
    let top = restoreScroll.current;
    restoreScroll.current = null;
    if (pending.current !== null) {
      const i =
        rows === records
          ? pending.current
          : rows.findIndex((row) => row.index === pending.current);
      pending.current = null;
      if (i >= 0) {
        const y = i * rowHeight;
        top =
          focus.current === null
            ? y - (el.clientHeight - rowHeight) / 2
            : Math.max(y + rowHeight - el.clientHeight, Math.min(scroll, y));
      }
    }
    if (top !== null) el.scrollTop = top;
    if (el.scrollTop !== scroll) setScroll(el.scrollTop);
    if (focus.current !== null) {
      const button = el.querySelector<HTMLButtonElement>(
        '[data-index="' + focus.current + '"]',
      );
      if (button) {
        focus.current = null;
        button.focus({ preventScroll: true });
      }
    }
  }, [height, rows, records, cursor, scroll]);

  return {
    list,
    query,
    search,
    collapsed, toggle, hits,
    rows,
    visible,
    start,
    tab,
    setCursor,
    setScroll,
    positions,
    filtered: (index: number) => !!key && !rows.some(row => row.index === index),
    show,
    move(i: number) {
      const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (row) show(row.index, true);
    },
  };
}
