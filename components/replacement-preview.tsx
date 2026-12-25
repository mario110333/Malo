import { useState } from 'react';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { MaloIcon } from './malo-icon';

export type ReplacementRow = { label:string; value:string; from:number; to:number; insert:string };
const size=8;

export function ReplacementPreview({title,description,reason,count,read,onApply,onClose,t}:{
  title:string;description:string;reason:string;count:number;read:(index:number)=>ReplacementRow;
  onApply:(include:(at:number)=>boolean)=>boolean;onClose:()=>void;t:(key:string)=>string;
}){
  const [page,setPage]=useState(0);
  const [exceptions,setExceptions]=useState<Set<number>>(()=>new Set());
  const [all,setAll]=useState(true);
  const include=(at:number)=>all!==exceptions.has(at);
  const [error,setError]=useState('');
  const pages=Math.ceil(count/size), selected=all ? count-exceptions.size : exceptions.size;
  const summary=reason||error;
  const choose=(at:number,included:boolean)=>{
    const next=new Set(exceptions);
    if(included===all)next.delete(at);else next.add(at);
    setExceptions(next);
  };
  return <DialogFrame title={title} className="structured-replacement-dialog malo-replacements"
    closeLabel={t('关闭')} initialFocus="[data-replacement-cancel]" onClose={onClose}
    actions={<>
      <Button variant="ghost" data-replacement-cancel onClick={onClose}>{t('取消')}</Button>
      <Button disabled={!!summary||!selected} title={summary||undefined} onClick={()=>{
        if(!onApply(include))setError(t('替换未应用，当前稿件仍保留。请关闭后重新查找。'));
      }}>{t('确认替换')} ({selected})</Button>
    </>}>
    <p>{description}</p>
    <div className="replacement-summary">
      <span>{t('匹配数量')} {count} · {t('已选')} {selected}</span>
      <button disabled={count===selected} onClick={()=>{setAll(true);setExceptions(new Set());}}>{t('全选')}</button>
      <button disabled={!selected} onClick={()=>{setAll(false);setExceptions(new Set());}}>{t('清空选择')}</button>
    </div>
    {summary&&<p role="alert">{summary}</p>}
    <div className="structured-replacement-list">
      {Array.from({length:Math.min(count-page*size,size)},(_,index)=>{
        const at=page*size+index;
        const {label,value,from,to,insert}=read(at);
        const prefix=(from>52?'…':'')+value.slice(Math.max(0,from-52),from);
        const suffix=value.slice(to,to+52)+(to+52<value.length?'…':'');
        const before=value.slice(from,Math.min(to,from+2000))+(to-from>2000?'…':'');
        const after=insert.slice(0,2000)+(insert.length>2000?'…':'');
        return <label key={at} className="replacement-entry">
          <input type="checkbox" aria-label={t('替换第')+' '+(at+1)+' '+t('处')}
            checked={include(at)} onChange={event=>choose(at,event.target.checked)}/>
          <span>{label}</span>
          <span className="replacement-pair">
            <span><small>{t('改前')}</small><code>{prefix}<del>{before}</del>{suffix}</code></span>
            <span><small>{t('改后')}</small><code>{prefix}<ins>{after}</ins>{suffix}</code></span>
          </span>
        </label>;
      })}
    </div>
    {pages>1&&<nav aria-label={t('替换预览分页')}>
      <button disabled={!page} onClick={()=>setPage(page-1)}><MaloIcon name="previousPage"/>{t('上一页')}</button>
      <span>{page+1}/{pages}</span>
      <button disabled={page+1>=pages} onClick={()=>setPage(page+1)}>{t('下一页')}<MaloIcon name="nextPage"/></button>
    </nav>}
  </DialogFrame>;
}
