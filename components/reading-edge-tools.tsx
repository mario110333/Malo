import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Dispatch, type SetStateAction } from 'react';
import { chapterHeadings, type Chapter } from '@/lib/chapter-match';
import type { Mark } from '@/lib/reader-storage';
import { ActionMenu, MenuItem } from './workspace-controls';
import { ToolButton } from './operation-hint';
import { MaloIcon } from './malo-icon';
import { isNativeEntranceCovered } from '@/lib/startup-feedback';
import { FindHere } from './workspace-find';
import { BookmarksOnTrack, BookmarkEditor } from './bookmark-tools';

type Heading = { id: string; title: string; level: number };
type Text = (key:string) => string;
type Zoom = { zoom: number; onZoom: (delta:number|null)=>void; t: Text };
type Side = 'single'|'left'|'right';

export function ChapterRail({
  toc, chapters: supplied, activeId, onJump, label, onOutline, outlineId, panelId, open, title,
}: {
  toc: Heading[];
  chapters?: Chapter[];
  activeId?: string;
  onJump: (id: string) => void;
  label: string;
  title:string;
  outlineId: string;
  panelId:string;
  open:boolean;
  onOutline: () => void;
}) {
  const chapters = useMemo(() => supplied ?? chapterHeadings(toc), [supplied, toc]);
  const activeIndex = toc.findIndex((h) => h.id === activeId);
  const activeChapter = Math.max(0,chapters.findLastIndex((h) => h.index <= activeIndex));
  const start = Math.max(0, Math.min(chapters.length - 5, activeChapter - 2));
  const visible = chapters.slice(start, start + 5);
  const compactStart = Math.max(0, Math.min(chapters.length - 3, activeChapter - 1));
  return <nav className="chapter-rail" aria-label={label} data-reader-tool>
    <button type="button" id={outlineId} className="reading-chapter" title={title}
      aria-label={title} aria-expanded={open} aria-controls={panelId} onClick={onOutline}>
      <MaloIcon name="outline"/>
    </button>
    {!!visible.length && <div className="chapter-rail-sections">
      {visible.map((h, index) => (
        <button type="button" key={h.key} title={h.title} aria-label={`${start + index + 1}. ${h.title}`}
          data-neighbor={start + index >= compactStart && start + index < compactStart + 3}
          aria-current={start + index === activeChapter ? 'location' : undefined}
          onClick={() => onJump(toc[h.index].id)}>
          <span className="chapter-rail-number">{String(start + index + 1).padStart(2, '0')}</span>
        </button>
      ))}
    </div>}
  </nav>;
}

// The progress bar reads the scroller, independently of document persistence.
// A short document or a hidden preview does not get an artificial track.
function useVisibleRange(footer: React.RefObject<HTMLElement|null>, source: boolean, id:string) {
  const [range, setRange] = useState({top:0,extent:0});
  const liveView = useRef<HTMLElement | undefined>(undefined);
  useLayoutEffect(() => {
    const host = footer.current?.closest('.compare-pane,.reading-stage');
    if (!host) return;
    let frame = 0, scroller:HTMLElement|undefined, refreshTargets = true, checkSource = false;
    let endMarker:Element|undefined, measureTail=true, trailingSpace=0;
    const selector = source ? '.cm-scroller,.reader-scroll' : '.reader-scroll';
    const read = () => {
      frame = 0;
      // Scroll samples only read the current viewport. Rebind on editor or
      // article replacement, including a mode change inside the same pane.
      if (refreshTargets || checkSource || !scroller?.isConnected || !scroller.clientHeight) {
        checkSource = false;
        const visible = Array.from(host.querySelectorAll<HTMLElement>(selector))
          .find(view => view.clientHeight > 0);
        if (refreshTargets || visible !== scroller) {
          refreshTargets = false;
          resize.disconnect();
          resize.observe(host);
          liveView.current = scroller = visible;
          endMarker = undefined;
          measureTail = true;
          if (scroller) {
            resize.observe(scroller);
            for (const child of scroller.querySelectorAll('.cm-content,.markdown-body,.reading-end-marker,.ProseMirror')) {
              resize.observe(child);
              if (child.classList.contains('reading-end-marker')) endMarker = child;
            }
          }
        }
      }
      const top = scroller?.scrollTop ?? 0;
      // Ignore whitespace after the end marker only when the whole document
      // fits. Keep the real scroll range for long documents and End/Home.
      if (measureTail) {
        measureTail = false;
        trailingSpace = scroller && endMarker?.clientHeight
          ? parseFloat(getComputedStyle(scroller).paddingBottom) + parseFloat(getComputedStyle(endMarker).marginBottom)
          : 0;
      }
      const overflow = scroller ? scroller.scrollHeight-scroller.clientHeight : 0;
      const extent = overflow > trailingSpace + 1 ? overflow : 0;
      setRange(prior => prior.top === top && prior.extent === extent ? prior : {top,extent});
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(read); };
    const resize = new ResizeObserver(entries => {
      measureTail = true;
      if (source && entries.some(e => e.target === host)) checkSource = true;
      schedule();
    });
    const content = new MutationObserver(records => {
      if (records.some(r => (r.target as Element).matches('.reading-stage,.compare-body,.document-panels,.visual-editor,.reader-scroll,.editor-workspace,.source-editor-body,.markdown-editor,.compare-source-layout,.cm-editor'))) {
        refreshTargets = true;
        schedule();
      }
    });
    content.observe(host, {subtree:true,childList:true});
    if (isNativeEntranceCovered()) schedule();
    else read();
    host.addEventListener('scroll',schedule,{capture:true,passive:true});
    return () => {
      liveView.current = undefined;
      resize.disconnect();
      content.disconnect();
      cancelAnimationFrame(frame);
      host.removeEventListener('scroll',schedule,true);
    };
  },[footer,source,id]);
  const readPercent = () => {
    const view = liveView.current;
    if (!view?.clientHeight) return undefined;
    const extent = view.scrollHeight - view.clientHeight;
    return extent > 0 ? 100 * view.scrollTop / extent : undefined;
  };
  return {...range,readPercent};
}

function ProgressTrack({ title, percent, readPercent, onProgress, onLocate, marks, current, numbers, t }: {
  readPercent:()=>number|undefined;
  title:string; percent:number; onProgress:(n:number)=>void; onLocate:(mark:Mark)=>void;
  marks:Mark[]; current?:Mark; numbers:ReadonlyMap<string,number>; t:Text;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [dragging,setDragging] = useState<number|null>(null);
  const shown = dragging ?? percent;
  useEffect(() => {
    if (!marks.length || !rail.current) return;
    const observer = new ResizeObserver(entries => setWidth(entries[0].contentRect.width));
    observer.observe(rail.current);
    return () => observer.disconnect();
  },[marks.length]);
  return <>
    <div className="malo-progress" ref={rail} data-marked={!!marks.length}>
      {dragging !== null && <output className="progress-place">{title} · {Math.round(shown)}%</output>}
      {!!marks.length && <BookmarksOnTrack current={current} numbers={numbers} marks={marks} width={width} onPick={onLocate} t={t}/>}
      <input className="reading-progress-track" type="range" min={0} max={100} step={0.1} value={shown}
        style={{'--reading-progress':shown+'%'} as React.CSSProperties} aria-label={t('阅读进度')}
        aria-valuetext={title+' · '+Math.round(shown)+'%'}
        onPointerDown={event => {event.currentTarget.setPointerCapture(event.pointerId);setDragging(shown);}}
        onLostPointerCapture={() => setDragging(null)} onPointerUp={()=>setDragging(null)} onPointerCancel={()=>setDragging(null)}
        onKeyDown={event => {
          if (isCompositionKey(event.nativeEvent)) return;
          if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          const forward = event.key === 'ArrowRight' || event.key === 'ArrowUp';
          // Consecutive keys can beat the rAF that updates the rendered value.
          const position = readPercent() ?? percent;
          onProgress(Math.max(0,Math.min(100,Math.round(position)+(forward?1:-1))));
        }}
        // A controlled range can emit change again with the previous value
        // before the next scroll sample. Only consume the live input event.
        onInput={event => {
          const value = event.currentTarget.valueAsNumber;
          if (dragging !== null) setDragging(value);
          onProgress(value);
        }}/>
    </div>
    <output className="reading-progress-value" aria-live="off">{Math.round(shown)}%</output>
  </>;
}

export function ReadingZoom({ zoom, onZoom, t }: Zoom) {
  return <fieldset className="reading-zoom" aria-label={t('文档显示大小')}>
    <ToolButton label={t('缩小文档')} disabled={zoom <= 50} onClick={() => onZoom(-10)}><MaloIcon name="zoomOut"/></ToolButton>
    <ToolButton className="reading-zoom-reset" label={t('重置显示大小')} onClick={() => onZoom(null)}>{Math.round(zoom)}%</ToolButton>
    <ToolButton label={t('放大文档')} disabled={zoom >= 200} onClick={() => onZoom(10)}><MaloIcon name="zoomIn"/></ToolButton>
  </fieldset>;
}

export function ReadingBar({title,id,toc,side = 'single',source = false, marks, setMarks, onBookmark, onLocate, bookmarkReason, bookmarkReceipt,
  save, ai, zoom, onZoom, t, onProgress}: Zoom & {
    id:string;
    toc:Heading[];
    side?:Side;
    source?:boolean;
    marks:Mark[];
    setMarks:Dispatch<SetStateAction<Mark[]>>;
    onBookmark:()=>void;
    bookmarkReason?:string;
  bookmarkReceipt?:string;
    onLocate:(mark:Mark)=>void;
    onProgress:(value:number)=>void;
    title:string;
    save?:ReactNode;
    ai?:ReactNode;
  }) {
  const footer = useRef<HTMLElement>(null);
  const {top,extent,readPercent} = useVisibleRange(footer,source,id);
  const here = useMemo(() => marks.filter(mark => mark.documentId === id),[marks,id]);
  const hasMarks = here.length > 0;
  const numbers = useMemo(() => {
    const labels = new Map<string,number>();
    if (hasMarks) chapterHeadings(toc).forEach(({title},index) => {
      labels.set(title,labels.has(title) ? 0 : index+1);
    });
    return labels;
  },[hasMarks,toc]);
  const existing = here.find(mark => Math.abs(mark.scrollTop - top) < 2);
  const adding = useRef<string | null>(null);
  const focusBookmark = () => footer.current?.querySelector<HTMLButtonElement>('.malo-here button')?.focus({preventScroll:true});
  useLayoutEffect(() => {
    // Keyboard activation replaces the focused button. Pointer and shortcut
    // actions leave focus where it was, including in the other pane's editor.
    if (existing && adding.current === id && document.activeElement === document.body) focusBookmark();
    adding.current = null;
  }, [id, existing]);
  const key = side === 'single' ? 'document-aux' : 'compare-aux-'+side;
  const markLabel = existing ? t('管理此处书签') : t('添加书签');
  return <footer className={'reading-status-bar malo-edges' + (side !== 'single' ? ' compare-status-bar' : '')}
    ref={footer} data-reader-tool data-has-progress={extent > 1}>
    <div className="malo-bottom-actions">
      <FindHere side={side} id={id} t={t}/>
      {ai}
    </div>
    <div className="reading-progress-control">
      {extent > 1 && <ProgressTrack title={title} percent={Math.min(100,Math.max(0,top/extent*100))}
        marks={here} numbers={numbers} current={existing} readPercent={readPercent} onProgress={onProgress} onLocate={onLocate} t={t}/>}
      <div id={key+'-bookmarks'} className="malo-here">
        {existing ? <BookmarkEditor mark={existing} numbers={numbers} label={markLabel} setMarks={setMarks} t={t}
          focus={focusBookmark}/>
          : <ToolButton label={markLabel} onClick={event => {
            adding.current = !bookmarkReason && document.activeElement === event.currentTarget ? id : null;
            onBookmark();
          }} aria-disabled={!!bookmarkReason}
          title={bookmarkReason} aria-describedby={bookmarkReason ? key+'-bookmark-reason' : undefined}>
          <MaloIcon name="bookmark"/>
        </ToolButton>}
        {bookmarkReceipt && <output className="malo-mark-receipt">
          <MaloIcon name="saved" size={15}/><span>{bookmarkReceipt}</span>
        </output>}
        {bookmarkReason && <span hidden id={key+'-bookmark-reason'}>{bookmarkReason}</span>}
      </div>
    </div>
    <div className="malo-bottom-end">
      <ReadingZoom zoom={zoom} onZoom={onZoom} t={t}/>
      <ActionMenu className="malo-zoom-menu" label={t('文档显示大小')} displayLabel={Math.round(zoom)+'%'} icon={null} chevron={false}>
        <MenuItem disabled={zoom<=50} onClick={() => onZoom(-10)}><MaloIcon name="zoomOut"/>{t('缩小文档')}</MenuItem>
        <MenuItem onClick={() => onZoom(null)}>{t('重置显示大小')} · 100%</MenuItem>
        <MenuItem disabled={zoom>=200} onClick={() => onZoom(10)}><MaloIcon name="zoomIn"/>{t('放大文档')}</MenuItem>
      </ActionMenu>
      <div className="malo-save-slot">{save}</div>
    </div>
  </footer>;
}

export function ReadingEnd({ t }: { t: Text }) {
  return <footer className="reading-end-marker" data-reader-tool>
    <span>{t('本篇已读完')}</span>
  </footer>;
}
