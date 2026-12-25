import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { Pencil } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { type Chapter, type matchChapters } from '@/lib/chapter-match';
import { otherSide, type LinkSide } from '@/lib/reading-link';
import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  pairFrom,
  useChapterDrag,
  type Endpoint,
  type Pair,
} from './chapter-drag';
import { rowHeight, useChapterList } from './use-chapter-list';

type Props = {
  chapters: Record<LinkSide, Chapter[]>;
  names: Record<LinkSide, string>;
  activeSide: LinkSide;
  initialRows: Pair;
  selected: Endpoint | null;
  recent: Pair | null;
  matches: ReturnType<typeof matchChapters>;
  t: (key: string) => string;
  onSelect: (item: Endpoint | null) => void;
  onPair: (pair: Pair) => void;
  onUnlink: (item: Endpoint) => void;
  conflict: (pair: Pair) => string;
  ref: Ref<{ clearSearch: () => boolean }>;
};
const sides = ['left', 'right'] as const;
const curve = (a: number, b: number, from = 0, to = 100) => {
  const bend = (to - from) * 0.46;
  return `M${from} ${a} C${from + bend} ${a} ${to - bend} ${b} ${to} ${b}`;
};

export function ChapterBoard({
  chapters,
  names,
  activeSide,
  initialRows,
  matches,
  selected,
  recent,
  t,
  onSelect,
  onPair,
  onUnlink,
  conflict,
  ref,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const total = Math.max(chapters.left.length, chapters.right.length);
  const preferred = rowHeight * (1 + Math.min(8, Math.max(4, total))) + 4;
  const manual = useMemo(() => ({
    left: new Set(matches.manual.map(item => item.left)),
    right: new Set(matches.manual.map(item => item.right)),
  }), [matches]);
  const [space, setSpace] = useState(0);
  const [hover, setHover] = useState<Endpoint | null>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSpace(entry.contentRect.height),
    );
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const available = space || preferred;
  const left = useChapterList(chapters.left, initialRows.left, space);
  const right = useChapterList(chapters.right, initialRows.right, space);
  const columns = { left, right };
  const height = Math.max(1, available - rowHeight - 4);
  useImperativeHandle(ref, () => ({
    clearSearch() {
      if (!left.query && !right.query) return false;
      left.search('');
      right.search('');
      return true;
    },
  }));
  const { drag, begin, ignoreClick } = useChapterDrag(onPair, () => {
    onSelect(null);
    setHover(null);
  });
  const active = drag?.start ?? selected;
  const opposite = active ? otherSide(active.side) : null;
  const destination = drag
    ? drag.target
    : hover?.side === opposite
      ? hover.index
      : null;
  const preview =
    active && destination !== null ? pairFrom(active, destination) : null;
  const partner = (p: Endpoint) => matches[p.side][p.index];
  const linked = (p: Endpoint) =>
    partner(p) >= 0 ? pairFrom(p, partner(p)) : null;
  const hot = active ?? hover;
  const highlight = preview ?? (drag ? null : hot ? linked(hot) : recent);
  const extra = selected ? linked(selected) : null;
  const visible = (side: LinkSide, index: number) => {
    const y = columns[side].positions.get(index);
    return y !== undefined && y > 0 && y < height;
  };
  const outside =
    extra && (!visible('left', extra.left) || !visible('right', extra.right));
  const clearLeft = outside && left.filtered(extra.left);
  const clearRight = outside && right.filtered(extra.right);
  const focus = (item: Endpoint) => {
    if (selected && selected.side !== item.side)
      onPair(pairFrom(selected, item.index));
    else onSelect(selected?.index === item.index ? null : item);
  };
  function header(side: LinkSide) {
    return (
      <div key={side} className="chapter-filename" title={names[side]}>
        <MaloIcon name="file" />
        <strong>{names[side]}</strong>
      </div>
    );
  }
  function search(side: LinkSide) {
    const col = columns[side];
    return (
      <label key={side} className="chapter-search">
        <MaloIcon name="search" />
        <input
          type="search"
          placeholder={t(side === 'left' ? '搜索左栏章节' : '搜索右栏章节')}
          aria-label={
            t(side === 'left' ? '左栏' : '右栏') + ' · ' + t('搜索章节')
          }
          value={col.query}
          onChange={(e) => col.search(e.target.value)}
          onKeyDown={(e) => {
            if (isCompositionKey(e.nativeEvent)) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              col.move(e.key === 'ArrowDown' ? 0 : col.rows.length - 1);
            } else if (e.key === 'Enter' && col.hits.length === 1) {
              e.preventDefault();
              focus({ side, index: col.hits[0].index });
            } else if (e.key === 'Escape' && col.query) {
              e.preventDefault();
              col.search('');
            }
          }}
        />
      </label>
    );
  }
  function renderList(side: LinkSide) {
    const col = columns[side];
    return (
      <section
        key={side}
        ref={col.list}
        className="chapter-list"
        data-side={side}
        aria-label={t(side === 'left' ? '左栏' : '右栏') + ' · ' + names[side]}
        onScroll={(e) => {
          col.setScroll(e.currentTarget.scrollTop);
          if (hover?.side === side) setHover(null);
        }}
      >
        {!col.rows.length && <p>{t('没有找到章节')}</p>}
        <div style={{ height: col.rows.length * rowHeight }}>
          {col.visible.map(({ title, index, repeated, parent, depth, branch }, k) => {
            const pos = col.start + k;
            const item = { side, index };
            const current = activeSide === side && initialRows[side] === index;
            const pressed = active?.side === side && active.index === index;
            const target = preview?.[side] === index && !pressed;
            const peer = chapters[otherSide(side)][partner(item)];
            const ordinal = repeated
              ? t('目录第 {n} 项').replace('{n}', String(index + 1))
              : '';
            const relation = peer
              ? t('已对应「{name}」').replace('{name}', () => peer.title)
              : t('未匹配');
            const expanded = branch && (col.query.trim() || !col.collapsed.has(index));
            const label = [title, ordinal, relation, peer && t(manual[side].has(chapters[side][index].key) ? '手动' : '自动'),
              parent !== undefined && chapters[side][parent].title]
              .filter(Boolean)
              .join(' · ');
            return (
              <div className="chapter-row" key={index}
                style={{ top: pos * rowHeight, height: rowHeight }}
                data-child={depth || undefined}
                data-linked={!!peer || undefined}
                data-target={target || undefined}
                data-lit={pressed || highlight?.[side] === index || undefined}>
              {branch ? <button type="button" className="chapter-toggle" tabIndex={-1}
                aria-label={t(expanded ? '折叠子章节' : '展开子章节') + ' · ' + title}
                aria-expanded={!!expanded} disabled={!!col.query.trim()}
                onClick={() => col.toggle(index)}>
                <MaloIcon name={expanded ? 'folderOpen' : 'folderNext'} />
              </button> : <i className="chapter-branch" aria-hidden="true" />}
              <button
                type="button"
                data-index={index}
                aria-expanded={branch ? !!expanded : undefined}
                aria-pressed={pressed}
                aria-current={current || undefined}
                aria-label={label}
                title={label}
                tabIndex={col.tab === index ? 0 : -1}
                onPointerEnter={(e) => {
                  if (!drag && e.pointerType !== 'touch') setHover(item);
                }}
                onPointerLeave={() => {
                  if (selected && selected.side !== side) setHover(null);
                }}
                onPointerDown={(e) => begin(e, item)}
                onClick={(e) => {
                  if (!e.detail || !ignoreClick.current) focus(item);
                }}
                onFocus={(e) => {
                  col.setCursor({ index });
                  if (e.currentTarget.matches(':focus-visible')) setHover(item);
                }}
                onKeyDown={(e) => {
                  if (isCompositionKey(e.nativeEvent)) return;
                  if (e.key === 'Delete' && peer && !drag) {
                    e.preventDefault();
                    onUnlink(item);
                    return;
                  }
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    if (branch && !col.query.trim() && (e.key === 'ArrowLeft') === !!expanded)
                      col.toggle(index);
                    else if (e.key === 'ArrowLeft' && parent !== undefined) col.show(parent, true);
                    else if (e.key === 'ArrowRight' && expanded && col.rows[pos+1]?.parent === index)
                      col.move(pos + 1);
                    return;
                  }
                  const next = {
                    ArrowDown: pos + 1,
                    ArrowUp: pos - 1,
                    Home: 0,
                    End: col.rows.length - 1,
                  };
                  if (Object.hasOwn(next, e.key)) {
                    e.preventDefault();
                    col.move(next[e.key as keyof typeof next]);
                  }
                }}
              >
                <span className="chapter-number">{String(index + 1).padStart(2,'0')}</span>
                <span className="chapter-title">{title}</span>
                {!peer && <small>{t('未配对')}</small>}
              </button>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  const wires = [];
  const captions = [];
  for (const [i, y] of left.positions) {
    const j = matches.left[i],
      land = right.positions.get(j);
    if (land === undefined || !visible('left', i) || !visible('right', j))
      continue;
    const lit = highlight?.left === i && highlight.right === j;
    const isManual = manual.left.has(chapters.left[i].key);
    captions.push(<span key={i} aria-hidden="true" data-lit={lit || undefined}
      data-crossed={Math.abs(y-land) >= rowHeight - 1 || undefined}
      style={{top: (y + land) / 2}}>
      {isManual && <Pencil size={11} />}{t(isManual ? '手动' : '自动')}
    </span>);
    wires.push(
      <path
        key={i}
        d={curve(y, land)}
        data-manual={isManual || undefined}
        data-left={i}
        data-right={j}
        data-lit={lit || undefined}
        data-faded={(!lit && !!(hot || drag)) || undefined}
      />,
    );
  }
  const startY = active && columns[active.side].positions.get(active.index);
  const endY =
    opposite && destination !== null
      ? columns[opposite].positions.get(destination)
      : undefined;
  const end = endY ?? drag?.y;
  const tip = endY === undefined ? drag?.x : undefined;
  const notice = preview && conflict(preview);
  return (
    <>
      <div className="chapter-grid chapter-files">{sides.map(header)}</div>
      <div
        className="chapter-viewport"
        style={{ height: preferred }}
        ref={container}
      >
        <div className="chapter-grid chapter-searches">
          {sides.map(search)}
        </div>
        <div
          className="chapter-grid chapter-board"
          data-drag={!!drag || undefined}
          onPointerLeave={() => setHover(null)}
        >
          {sides.map(renderList)}
          <div className="chapter-cables">
            <svg
              viewBox={'0 0 100 ' + height}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {wires}
              {startY != null && end != null && (
                <path
                  className="chapter-preview"
                  d={
                    active?.side === 'left'
                      ? curve(startY, end, 0, tip)
                      : curve(end, startY, tip, 100)
                  }
                />
              )}
            </svg>
            {captions}
          </div>
        </div>
      </div>
      {notice ? (
        <output className="chapter-preview-message" title={notice}>
          {notice}
        </output>
      ) : (
        outside &&
        selected && (
          <button
            type="button"
            className="chapter-locate"
            onClick={() => {
              if (clearLeft) left.search('');
              if (clearRight) right.search('');
              left.show(extra.left, selected.side === 'left');
              right.show(extra.right, selected.side === 'right');
            }}
          >
            {t(
              clearLeft && clearRight
                ? '清除两栏筛选并定位'
                : clearLeft
                  ? '清除左栏筛选并定位'
                  : clearRight
                    ? '清除右栏筛选并定位'
                    : '定位对应章',
            )}{' '}
            · {chapters[otherSide(selected.side)][partner(selected)].title}
          </button>
        )
      )}
    </>
  );
}
