import { isCompositionKey } from '@/lib/keyboard-composition';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, CircleCheck, Undo2 } from 'lucide-react';
import type { Annotation } from '@/lib/annotations';
import { noteRange } from '@/lib/annotation-markers';
import { captureAnchor, restoreAnchor } from '@/lib/reading-anchor';
import { MaloIcon } from './malo-icon';
import type { useAnnotationDraft } from './annotation-workspace';

type Props = {
  item: Annotation;
  t: (key:string)=>string;
  detail: { remove:()=>void; jump?:()=>void; seeAll?:()=>void; link:ReactNode };
  onChange: (patch:Partial<Annotation>)=>void;
  post:()=>void;
  reply:string;
  write: ReturnType<typeof useAnnotationDraft>[1];
  removeReply:(entry:NonNullable<Annotation['replies']>[number])=>void;
  cancelReply:()=>void;
  editLine:ReactNode;
  guard:ReactNode;
};

export function noteTime(createdAt:number) {
  const time=new Date(createdAt);
  return [time.getHours(),time.getMinutes()].map(value=>String(value).padStart(2,'0')).join(':');
}

export function ThreadView({item, t, detail, onChange, post, reply, write, removeReply, cancelReply, editLine, guard}:Props) {
  const [tools,setTools]=useState(false);
  const current=useRef<HTMLElement>(null);
  const more=useRef<HTMLButtonElement>(null);
  const {documentId,id}=item;

  // Opening details must not hide the citation, create a secondary editor
  // or move the other pane. Restore the line in view even after scrolling.
  useLayoutEffect(()=>{
    const scope=current.current?.closest('.compare-pane,.malo-paper');
    const view=[...scope?.querySelectorAll<HTMLElement>('.reader-scroll')??[]].find(node=>node.getClientRects().length);
    if (!view) return;
    const update=(on:boolean)=>{
      if(on===view.hasAttribute('data-thread'))return;
      const before=captureAnchor(view);
      view.toggleAttribute('data-thread',on);
      restoreAnchor(view,before);
    };
    update(view.clientWidth>=654);
    const size=new ResizeObserver(()=>update(view.clientWidth>=654));
    size.observe(view);
    const name='malo-current-thread';
    let last:Range|undefined;
    const refresh=()=>{
      const group=CSS.highlights.get(name)??new Highlight();
      if(last)group.delete(last);
      last=noteRange(view,documentId,id);
      if(last)group.add(last);
      if(group.size)CSS.highlights.set(name,group);else CSS.highlights.delete(name);
    };
    refresh();
    view.addEventListener('malo-annotation-ranges',refresh);
    return ()=>{
      size.disconnect();
      update(false);
      view.removeEventListener('malo-annotation-ranges',refresh);
      const group=CSS.highlights.get(name);
      if(group && last) {
        group.delete(last);
        if(!group.size)CSS.highlights.delete(name);
      }
    };
  },[documentId,id]);

  return <section ref={current} tabIndex={-1} data-annotation-id={id} className="thread-card"
    onKeyDownCapture={event=>{
      if(tools && event.key==='Escape' && !isCompositionKey(event.nativeEvent) && !event.defaultPrevented &&
          !(event.target as Element).closest('dialog:modal.comment-guard')) {
        event.stopPropagation();event.preventDefault();setTools(false);more.current?.focus();
      }
    }}>
    {guard}
    <header>
      <strong><MaloIcon name="comment"/>{t('批注')}</strong>
      <button type="button" aria-label={t(item.resolved?'重新打开批注':'解决批注')}
        onClick={()=>onChange({resolved:!item.resolved})}>
        {item.resolved?<Undo2/>:<CircleCheck/>}{t(item.resolved?'重开':'解决')}
      </button>
      <button type="button" aria-expanded={tools} aria-label={t('批注操作')} ref={more}
        onClick={()=>setTools(!tools)}><MaloIcon name="more"/></button>
    </header>
    {tools && <div className="thread-actions">
      {!editLine && <button onClick={()=>{write({edit:item.note});setTools(false);}}>{t('编辑批注')}</button>}
      {detail.seeAll && <button onClick={detail.seeAll}>{t('本篇批注')}</button>}
      <button onClick={detail.remove}>{t('删除批注')}</button>
    </div>}
    <button className="thread-quote" disabled={!detail.jump} onClick={detail.jump}>{item.anchor.quote}</button>
    {detail.link}
    <div className="thread-body">
      <small><bdi>{item.noteOrigin==='ai'?'AI':item.author || t('我')}</bdi>　{noteTime(item.createdAt)}{item.resolved && '　'+t('已解决')}</small>
      {editLine || <p>{item.note}</p>}
    </div>
    {item.replies?.map(entry=><div className="thread-reply" key={entry.id}>
      <small><bdi>{entry.author || t('我')}</bdi>　{noteTime(entry.createdAt)}</small>
      <p>{entry.text}</p>
      {tools && <button onClick={()=>removeReply(entry)}>{t('删除回复')}</button>}
    </div>)}
    {!item.resolved && <div className="thread-compose">
      <textarea aria-label={t('回复批注')} value={reply} placeholder={t('写回复…')}
        onChange={event=>write({reply:event.target.value})}
        onKeyDown={event=>{if(event.ctrlKey && event.key==='Enter' && !isCompositionKey(event.nativeEvent)) {event.preventDefault();post();}}}/>
      <button disabled={!reply.trim()} aria-label={t('提交回复')} onClick={post}><ArrowUp/></button>
    </div>}
    {!!reply && <button onClick={cancelReply}>{t('取消回复')}</button>}
    {(!!reply || editLine) && <small>{t('未提交的输入可在关闭窗口时保留在本机。')}</small>}
  </section>;
}
