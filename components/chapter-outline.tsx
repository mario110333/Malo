import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chapterHeadings } from '@/lib/chapter-match';
import { requestChapterCommand, type ChapterAction } from '@/lib/chapter-fold-state';
import { MaloIcon } from './malo-icon';
import { ActionMenu, MenuItem } from './workspace-controls';
import { ChapterFoldMarker } from './chapter-fold-marker';

type Heading = { id:string; title:string; level:number };
type Text = (label:string) => string;

const labels = {
  'collapse-all':'折叠全部章节', 'expand-all':'全部展开',
  'focus-current':'仅展开当前章节', 'restore-focus':'恢复聚焦前的折叠状态',
  'restore-navigation':'恢复其他临时展开',
  'copy-current':'复制当前章节（含下属小节）', 'export-current':'导出当前章节（含下属小节）',
};

export function ChapterMenu({t,run,disabled,structured}: {
  t:Text; run:(action:ChapterAction)=>void; disabled?:boolean; structured?:boolean;
}) {
  return <ActionMenu label={t('章节操作')} className="malo-chapter-menu" displayLabel=""
    icon={<MaloIcon name="more"/>} chevron={false} disabled={disabled}>
    {(Object.keys(labels) as ChapterAction[]).map(action=>
      <MenuItem key={action} disabled={structured && action==='copy-current'}
        reason={t('结构稿章节复制适配尚未开放；可通过Word导出保留对象。')}
        onClick={()=>run(action)}>{t(labels[action])}</MenuItem>)}
  </ActionMenu>;
}

function soleTitle(toc:Heading[]) {
  return toc.length > 1 && toc[0].level === 1 && toc.slice(1).every(item=>item.level > 1);
}

export function OutlineTitle({toc, name, label, text, comparison}: {
  toc:Heading[]; name:string; label:string; text:string; comparison?:boolean;
}) {
  const title = soleTitle(toc) ? toc[0].title : name;
  return <><span className="sr-only">{label} · {title}</span>
    <span aria-hidden="true">{comparison ? title : <><MaloIcon name="outline"/>{text}</>}</span></>;
}

function entries(toc:Heading[]) {
  const first = soleTitle(toc) ? 1 : 0;
  const chapters = new Map(chapterHeadings(toc).map((item,index)=>[item.index,String(index+1).padStart(2,'0')]));
  const ancestors:number[] = [];
  const rows = toc.map((item,ordinal)=>{
    while (ancestors.length && toc[ancestors.at(-1)!].level >= item.level) ancestors.pop();
    const row = { item, ordinal, number:chapters.get(ordinal), path:ancestors.slice(first) };
    ancestors.push(ordinal);
    return row;
  });
  return rows.slice(first);
}

export function ChapterOutline({toc,t,activeIndex,scope,open,prefix='',onJump}: {
  toc:Heading[];t:Text;activeIndex:number;scope:string;open:boolean;prefix?:string;onJump:(index:number)=>void;
}) {
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  const [filter,setFilter] = useState('');
  const [copied,setCopied] = useState<number>();
  const panel = useRef<HTMLDivElement>(null);
  const rows = useMemo(()=>used || open ? entries(toc) : [],[toc,open,used]);
  const matches = useMemo(()=>{
    const term = filter.trim().toLocaleLowerCase();
    if (!term) return rows;
    const keep = new Set<number>();
    for (const row of rows) {
      if (row.item.title.toLocaleLowerCase().includes(term)) {
        keep.add(row.ordinal);
        for (const p of row.path) keep.add(p);
      }
    }
    return rows.filter(row=>keep.has(row.ordinal));
  },[filter,rows]);
  useLayoutEffect(()=>{
    if (!open) return;
    const target = panel.current?.querySelector<HTMLElement>('[aria-current=location]');
    if (target) target.scrollIntoView({block:'nearest'});
  },[open,scope]);
  useEffect(()=>{
    if (!open) return;
    let timer = 0;
    const done = (event:Event)=>{
      const detail = (event as CustomEvent<{scope:string;ordinal:number}>).detail;
      if (detail.scope !== scope) return;
      setCopied(detail.ordinal);
      clearTimeout(timer);
      timer = window.setTimeout(()=>setCopied(undefined),1800);
    };
    window.addEventListener('malo-chapter-copied',done);
    return ()=>{window.removeEventListener('malo-chapter-copied',done);clearTimeout(timer);};
  },[open,scope]);
  if (!open && copied!==undefined) setCopied(undefined);
  if (!open && !used) return null;
  const active = Math.max(rows[0]?.ordinal ?? 0, activeIndex);
  return <div className="malo-outline" ref={panel}>
    <label>
      <MaloIcon name="search"/>
      <input type="search" value={filter} aria-label={t('筛选标题')} placeholder={t(prefix ? '筛选标题' : '搜索目录')}
        onChange={event=>setFilter(event.target.value)}
        onKeyDown={event=>{
          if (isCompositionKey(event.nativeEvent)) return;
          if (event.key === 'Escape' && filter) {
            event.preventDefault();event.stopPropagation();setFilter('');
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault();panel.current?.querySelector<HTMLButtonElement>('nav button')?.focus();
          }
        }}/>
    </label>
    <nav className="toc-list" aria-label={t('目录')}>
      {!matches.length && <output>{t(rows.length ? '没有匹配的标题' : '本文没有标题')}</output>}
      {matches.map(({item,ordinal,number,path})=>{
        const target = {ordinal,title:item.title,level:item.level};
        const rowLabel = t('本章操作') + ' · ' + item.title;
        const command = (action:ChapterAction)=>requestChapterCommand(scope,action,target);
        const id = prefix+item.id;
        return <div key={id} className="malo-outline-row" data-current={ordinal===active}>
          <button type="button" title={item.title} style={{paddingInlineStart:Math.min(path.length,4)*13+9}}
            aria-current={ordinal===active?'location':undefined} onClick={()=>onJump(ordinal)}>
            <small aria-hidden>{number}</small>
            <span>{item.title}</span><ChapterFoldMarker headingId={id} t={t}/>
          </button>
          {prefix && copied!==ordinal && <button type="button" className="malo-copy-heading"
            aria-label={t('复制本章')+' · '+item.title} title={t('复制当前章节（含下属小节）')}
            onClick={event=>{
              event.currentTarget.previousElementSibling?.closest('button')?.focus({preventScroll:true});
              command('copy-current');
            }}>
            <MaloIcon name="copy" size={15}/>{t('复制')}
          </button>}
          {copied===ordinal && <output>✓ {t('已复制')}</output>}
          <ActionMenu className="malo-heading-menu" label={rowLabel} icon={<MaloIcon name="more"/>}
            displayLabel="" chevron={false}>
            <MenuItem onClick={()=>command('copy-current')}><MaloIcon name="copy"/>{t('复制本章')}</MenuItem>
            <MenuItem onClick={()=>command('export-current')}>{t('导出本章')}</MenuItem>
            <MenuItem onClick={()=>command('focus-current')}>{t('聚焦本章')}</MenuItem>
            <MenuItem onClick={()=>{
              const button = document.getElementById(id)?.querySelector<HTMLButtonElement>('[data-chapter-fold]');
              button?.click();
            }}>{t('收起或展开本章')}</MenuItem>
          </ActionMenu>
        </div>;
      })}
    </nav>
  </div>;
}
