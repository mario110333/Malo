import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import { editorBusy, editorValue } from '@/lib/editor-session';
import { createLibraryAnalysis } from '@/lib/space-library-analysis';
import { captureExcerpts, excerptCurrent, inspectExcerpts, type LibraryExcerpt } from '@/lib/library-evidence-lines';
import { AiMark } from './ai-mark';
import { AiWorkspaceService, useWorkspaceService } from './ai-workspace-service';
import { FloatingPanel } from './floating-panel';
import { MaloIcon } from './malo-icon';
import { Button } from './ui/button';
import './library-evidence-picker.css';

type Props = {
  documents: ReaderDocument[];
  panes: string[];
  t:(text:string)=>string;
  visible:boolean;
  onSetup:()=>void;
  onClose:()=>void;
  onPreview:(input:Awaited<ReturnType<typeof captureExcerpts>>)=>boolean;
};
const live=(id:string)=>editorBusy(id)?null:editorValue(id);

export function LibraryEvidencePicker({documents,panes,t,visible,onSetup,onClose,onPreview}:Props){
  const service=useWorkspaceService(visible);
  const [filter,setFilter]=useState(''),[count,setCount]=useState(80);
  const [items,setItems]=useState<LibraryExcerpt[]>([]),[notice,report]=useState(''),[pending,setPending]=useState(false);
  const job=useRef(0);
  useEffect(()=>()=>{job.current++},[]);
  const catalog=useMemo(()=>createLibraryAnalysis(documents,panes,t,live),[documents,panes,t]);
  const ids=useMemo(()=>new Map(documents.map(doc=>[doc.id,doc])),[documents]);
  const query=filter.trim().toLocaleLowerCase();
  const files=query?catalog.files.filter(file=>file.label.toLocaleLowerCase().includes(query)):catalog.files;
  const inspection=useMemo(()=>inspectExcerpts(items),[items]);
  const stale=items.some(item=>!excerptCurrent(item,ids.get(item.documentId),live(item.documentId)));
  const update=(next:LibraryExcerpt[])=>{report('');setItems(next)};
  const add=(id:string,title:string)=>{
    const doc=ids.get(id),value=live(id);
    if(!doc||value===null){report('请先完成当前输入。');return;}
    const text=value??doc.draft??doc.content;
    const from=1+(items.findLast(item=>item.documentId===id)?.to??0);
    update([...items,{documentId:id,text,draft:doc.draft!==undefined||text!==doc.content,version:doc.fileVersion,
      path:doc.filePath,generation:doc.association?.generation,title,from,to:from}]);
  };
  const prepare=async()=>{
    const key=++job.current;
    setPending(true);report('');
    try{
      const result=await captureExcerpts(items,id=>ids.get(id),live);
      if(key===job.current&&!onPreview(result))report('原文或授权已变，请重新选择。');
    }catch{
      if(key===job.current)report('请选择有效的片段，核对范围、来源版本与发送大小。');
    }finally{if(key===job.current)setPending(false)}
  };
  return <FloatingPanel open={visible} onClose={onClose} className="malo-evidence-picker" width={780}
    maxHeight={660} side="center" modalBelow={Infinity} title={<><AiMark/>{t('问所选资料')}</>} closeLabel={t('关闭选材')}>
    <div className="malo-evidence-sources">
      <section>
        <input type="search" aria-label={t('筛选可选文件')} placeholder={t('筛选可选文件')} value={filter}
          onChange={event=>{setFilter(event.target.value);setCount(80)}}/>
        <div>
          {files.slice(0,count).map(file=>{
            const id=catalog.documentId(file.id);
            if(!id)return null;
            return <label key={id} title={file.label}>
              <input type="checkbox" checked={items.some(item=>item.documentId===id)} disabled={pending}
                onChange={event=>event.target.checked?add(id,file.label):update(items.filter(item=>item.documentId!==id))}/>
              <span>{file.label}</span>
            </label>
          })}
          {!files.length&&<p>{t('没有匹配的文件')}</p>}
          {files.length>count&&<Button variant="ghost" onClick={()=>setCount(n=>n+80)}>{t('显示更多')}</Button>}
        </div>
        <small>{t('仅列已载入、可用的本地 Markdown。')}
          {documents.length>catalog.files.length&&' '+t('未覆盖')+' '+(documents.length-catalog.files.length)}</small>
      </section>
      <section aria-label={t('已选片段')}>
        {!items.length&&<p>{t('选择资料后，可从指定行取段。仅预览，尚未发送。')}</p>}
        {items.map((item,index)=>{
          const range=inspection.ranges[index];
          return <fieldset key={index} disabled={pending}>
            <legend>{item.title}{item.draft&&' · '+t('草稿')}</legend>
            <div>
              {(['from','to'] as const).map(field=><label key={field}>{t(field==='from'?'起始行':'结束行')}
                <input type="number" min={1} value={item[field]||''} onChange={event=>{
                  const n=Number(event.target.value);
                  update(items.map((value,i)=>i===index?{...item,[field]:n,...(field==='from'&&n>item.to?{to:n}:{})}:value));
                }}/></label>)}
              <button type="button" aria-label={t('移出此片段')} onClick={()=>update(items.filter((_,i)=>i!==index))}>
                <MaloIcon name="close"/></button>
            </div>
            {range.error?<output>{t(range.error)}</output>:<blockquote>{range.quote.length>12000?t('请缩小范围后预览。'):range.quote}</blockquote>}
            <Button variant="ghost" size="sm" onClick={()=>add(item.documentId,item.title)}>{t('再取一段')}</Button>
          </fieldset>
        })}
      </section>
    </div>
    <footer>
      <small>{inspection.count} {t('篇')} · {items.length} {t('段')} · {inspection.size} / 12,000</small>
      {(notice||stale||inspection.error)&&<output>{t(notice||(stale?'原文已变，请重新选取片段。':inspection.error))}</output>}
      {!service?.configured&&<AiWorkspaceService status={service} onSettings={onSetup} disabled={pending} t={t}/>}
      <Button disabled={!items.length||stale||!!inspection.error||pending} onClick={()=>void prepare()}>{t('发送预览')}</Button>
    </footer>
  </FloatingPanel>
}
