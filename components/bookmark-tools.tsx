import { useMemo, type Dispatch, type SetStateAction } from 'react';
import { Trash2 } from 'lucide-react';
import type { Mark } from '@/lib/reader-storage';
import { ActionMenu, MenuItem } from './workspace-controls';
import { MenuRows } from './caption-choices';
import { MaloIcon } from './malo-icon';
import { ToolButton } from './operation-hint';

type Text = (key: string) => string;
type HeadingNumbers = ReadonlyMap<string,number>;

function clock(mark: Mark) {
  const date = new Date(mark.createdAt);
  return [date.getHours(),date.getMinutes()].map(n => String(n).padStart(2,'0')).join(':');
}
function markTitle(mark: Mark) {
  return [mark.heading,mark.anchor?.quote,mark.note,new Date(mark.createdAt).toLocaleString()].filter(Boolean).join(' · ');
}
function MarkHead({mark,numbers,count,t}: {
  mark: Mark; numbers: HeadingNumbers; count?: number; t?: Text;
}) {
  const number = numbers.get(mark.heading);
  return <div className="mark-head">
    <MaloIcon name="bookmark" size={16}/>
    {!!number && <strong>{String(number).padStart(2,'0')}</strong>}
    <b>{mark.heading}</b>
    {count && t ? <span>{count} {t('个书签')}</span> : <time>{clock(mark)}</time>}
    {t && <button type="button" aria-label={t('关闭')} data-menu-dismiss data-menu-auxiliary>
      <MaloIcon name="close"/>
    </button>}
  </div>;
}
function MarkHint({mark,numbers}: {mark: Mark;numbers: HeadingNumbers}) {
  return <div className="mark-hint">
    <MarkHead mark={mark} numbers={numbers}/>
    <div>{mark.anchor?.quote || mark.note || mark.percent+'%'}</div>
  </div>;
}

export function BookmarksOnTrack({marks,width,onPick,current,numbers,t}: {
  marks:Mark[]; width:number; onPick:(mark:Mark)=>void; current?:Mark; numbers:HeadingNumbers; t:Text;
}) {
  const tick = Math.min(28,width);
  const groups = useMemo(() => {
    const clusters: {x:number; last:number; items:Mark[]}[] = [];
    const bound = width - tick;
    for (const mark of [...marks].sort((a,b) => a.percent - b.percent)) {
      const x = Math.max(0, Math.min(bound, width*mark.percent/100 - tick/2));
      const previous = clusters.at(-1);
      if (previous && (tick === 0 || x-previous.x < tick)) {
        previous.items.push(mark);
        previous.last=x;
      } else clusters.push({x,last:x,items:[mark]});
    }
    // Center a group on the bookmarks while keeping its hit area clear of its neighbors.
    return clusters.map(({x,last,items},index) => ({
      x:Math.min((x+last)/2,(clusters[index+1]?.x ?? width)-tick),
      items:items.sort((a,b)=>b.createdAt-a.createdAt),
    }));
  },[marks,width,tick]);
  return <div className="malo-mark-ticks" style={{'--tick-width':tick+'px'} as React.CSSProperties}>
    {groups.map(({x,items}) => {
      const first = items[0];
      const here = current && items.includes(current) ? current : undefined;
      return <div key={first.id} style={{left:x}} data-here={!!here}>
        {items.length === 1
          ? <ToolButton label={markTitle(first)} hint={<MarkHint mark={first} numbers={numbers}/>} onClick={()=>onPick(first)}>
              <MaloIcon name="tickMark"/>
            </ToolButton>
          : <ActionMenu chevron={false} className="mark-cluster" align="center" gap={8} label={t('展开相邻书签')+' · '+items.length} displayLabel={String(items.length)} icon={null}>
              <MenuRows className="mark-list">{() => <>
                <MarkHead mark={here ?? first} numbers={numbers} count={items.length} t={t}/>
                {items.map(mark => <MenuItem key={mark.id} aria-current={here === mark ? 'location' : undefined} onClick={() => onPick(mark)}>
                  <span>{mark.percent}%</span>
                  <span>{mark.anchor?.quote || mark.heading}{mark.note && <small>{mark.note}</small>}</span>
                  <time>{clock(mark)}</time>
                </MenuItem>)}
              </>}</MenuRows>
            </ActionMenu>}
      </div>;
    })}
  </div>;
}

export function BookmarkEditor({mark,numbers,label,setMarks,focus,t}: {
  mark:Mark; numbers:HeadingNumbers; label:string; setMarks:Dispatch<SetStateAction<Mark[]>>; focus:()=>void; t:Text;
}) {
  const matches = (item:Mark) => item.id===mark.id && item.documentId===mark.documentId;
  return <ActionMenu className="malo-mark-editor" align="center" gap={22} label={label} displayLabel="" chevron={false}
    hint={<MarkHint mark={mark} numbers={numbers}/>} icon={<MaloIcon name="bookmarked"/>}>
    <MarkHead mark={mark} numbers={numbers} t={t}/>
    <div data-keep-open className="malo-mark-note">
      {mark.anchor?.quote && <p>{mark.anchor.quote}</p>}
      <textarea key={mark.id} rows={1} aria-label={t('书签备注')} placeholder={t('给书签写一句备注…')}
        value={mark.note} onChange={e => {
          const note = e.target.value;
          setMarks(all => all.map(item => matches(item) ? {...item,note} : item));
        }}/>
    </div>
    <div className="mark-actions">
      <MenuItem label={t('删除书签')} onClick={() => {
        setMarks(all => all.filter(item => !matches(item)));
        requestAnimationFrame(focus);
      }}><Trash2 aria-hidden="true"/>{t('移除书签')}</MenuItem>
      <MenuItem onClick={focus}>{t('完成')}</MenuItem>
    </div>
  </ActionMenu>;
}
