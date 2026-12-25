import { isCompositionKey } from '@/lib/keyboard-composition';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {ChevronDown} from 'lucide-react';
import {openOriginalSource, type OriginalSource} from '@/lib/original-source';
import {MaloIcon} from './malo-icon';

type Translate = (key:string)=>string;
type Opened = {source:OriginalSource; width:number; height:number};
type Sheet = {page:number; width:number; height:number; scale:number; source:OriginalSource; t:Translate};

function SheetImage({source,page,width,height,scale,t}:Sheet) {
  const [image,setImage]=useState<string>();
  const [error,setError]=useState<{scale:number; attempt:number}>();
  const [attempt,retry]=useState(0);
  const failed=error?.scale===scale && error.attempt===attempt;
  useEffect(()=>{
    const controller=new AbortController();
    let url:string|undefined;
    void source.renderPage(page,{scale,signal:controller.signal}).then(rendered=>{
      if(controller.signal.aborted)return;
      url=URL.createObjectURL(rendered.blob);
      setImage(url);
    },()=>{if(!controller.signal.aborted)setError({scale,attempt});});
    return ()=>{
      controller.abort();
      if(url)URL.revokeObjectURL(url);
    };
  },[source,page,scale,attempt]);
  return <section className="output-white-sheet" data-sheet={page+1}
    aria-label={t('预览第')+' '+(page+1)+' '+t('页')}
    style={{width,height,top:22+page*(height+22)}}>
    {failed ? <button onClick={()=>retry(n=>n+1)}>{t('此页显示失败，重试')}</button> :
      image ? <img src={image} alt={t('第 {n} 页').replace('{n}', String(page+1))}/> : <span>{t('正在准备…')}</span>}
  </section>;
}

const steps=[50,68,84,100,112,128,150,175,200];
type Place={scroll:number;zoom:number};
// Store only the view coordinates across temporary format / parameter changes.
// Scroll frames do not propagate through the entire export dialog.
export function createPreviewPosition() {
  let position:Place={scroll:0,zoom:112};
  return { read:()=>position, save:(next:Place)=>{ position=next; } };
}
type PagesProps={opened:Opened;t:Translate;place:ReturnType<typeof createPreviewPosition>};

// One requested paper size and orientation per reflow output. Use the real
// PDF media box, including Chromium's rounding. Keep only nearby pages live.
function Pages({opened:{source,width:ptWidth,height:ptHeight},t,place}:PagesProps){
  const viewport=useRef<HTMLElement>(null);
  const [zoom,setZoom]=useState(()=>place.read().zoom);
  const [visible,setVisible]=useState(()=>({width:0,height:0,top:place.read().scroll}));
  const [input,setInput]=useState<string>();
  const {pageCount}=source;
  const base=ptWidth>ptHeight?608:552;
  const percent=zoom || Math.min(200,Math.max(25,Math.floor((visible.width-44)/base*100)));
  const width=Math.round(base*percent/100),height=Math.round(width*ptHeight/ptWidth);
  // The sheet may fit even though a fixed 22px margin on both sides
  // would introduce a horizontal scrollbar and shift its center.
  const stripWidth=width>visible.width ? width+44 : width;
  const step=height+22;
  const indexAt=(y:number)=>Math.max(0,Math.min(pageCount-1,Math.floor(y/step)));
  const page=indexAt(visible.top+Math.min(visible.height*.3,step*.4));
  const first=Math.max(0,indexAt(visible.top)-1);
  const last=Math.min(pageCount-1,indexAt(visible.top+visible.height)+1);
  const previous=useRef(0);
  useLayoutEffect(()=>{
    const node=viewport.current!;
    const before=previous.current;
    previous.current=step;
    if(before===step)return;
    const y=before?Math.max(0,(place.read().scroll-22)*step/before+22):place.read().scroll;
    if(node.clientHeight)node.scrollTop=y;
    place.save({zoom,scroll:y});
    setVisible(old=>({...old,top:y}));
  },[step,place,zoom]);
  useLayoutEffect(()=>{
    const node=viewport.current!;
    let frame=0,hidden=true;
    const read=()=>{
      frame=0;
      if(!node.clientWidth || !node.clientHeight){hidden=true;return;}
      if(hidden) { node.scrollTop=place.read().scroll;hidden=false; }
      place.save({...place.read(),scroll:node.scrollTop});
      const height=node.clientHeight,width=node.clientWidth,top=node.scrollTop;
      setVisible(old=>old.height===height&&old.width===width&&old.top===top ? old : {height,width,top});
    };
    const schedule=()=>{ if(!frame)frame=requestAnimationFrame(read); };
    const resize=new ResizeObserver(schedule);
    resize.observe(node);node.addEventListener('scroll',schedule,{passive:true});read();
    return ()=>{resize.disconnect();node.removeEventListener('scroll',schedule);cancelAnimationFrame(frame);};
  },[place]);
  const go=(n:number)=>{
    setInput(undefined);
    if(!Number.isFinite(n))return;
    const next=Math.max(0,Math.min(Math.round(n),pageCount-1));
    if(viewport.current)viewport.current.scrollTop=next*step;
  };
  const commit=()=>{if(input?.trim())go(Number(input)-1);else setInput(undefined);};
  const low=steps.findLast(value=>value<percent),high=steps.find(value=>value>percent);
  const changeZoom=(next:number)=>{place.save({...place.read(),zoom:next});setZoom(next);};
  const scale=Math.min(3,Math.max(1.5,devicePixelRatio||1))*width/ptWidth;
  return <div className="output-pages" data-page-count={pageCount}>
    <header>
      <strong>{t('分页预览')}</strong>
      <div className="output-turn">
        <button type="button" disabled={!page} aria-label={t('上一页')} onClick={()=>go(page-1)}><MaloIcon name="previousPage"/></button>
        <input aria-label={t('预览页码')} value={input ?? page+1} inputMode="numeric" onBlur={commit}
          onFocus={e=>e.currentTarget.select()} onChange={e=>setInput(e.target.value)}
          onKeyDown={e=>{
            if(isCompositionKey(e.nativeEvent))return;
            if(e.key==='Enter'){e.preventDefault();commit();}
            if(e.key==='Escape'&&input!==undefined){e.stopPropagation();e.preventDefault();setInput(undefined);}
          }}/>
        <span>/</span><span>{pageCount}</span>
        <button type="button" disabled={page===pageCount-1} aria-label={t('下一页')} onClick={()=>go(page+1)}><MaloIcon name="nextPage"/></button>
      </div>
      <div className="output-magnify">
        <button type="button" disabled={!low} aria-label={t('缩小预览')} onClick={()=>low&&changeZoom(low)}><MaloIcon name="zoomOut"/></button>
        <label>
          <select aria-label={t('预览缩放')} value={zoom} onChange={event=>changeZoom(+event.target.value)}>
            <option value={0}>{t('适宽')}</option>
            {steps.map(value=><option key={value} value={value}>{value}%</option>)}
          </select><ChevronDown aria-hidden="true"/>
        </label>
        <button type="button" disabled={!high} aria-label={t('放大预览')} onClick={()=>high&&changeZoom(high)}><MaloIcon name="zoomIn"/></button>
      </div>
    </header>
    <section ref={viewport} className="output-page-scroll" aria-label={t('分页预览')}>
      <div className="output-sheets" style={{width:stripWidth,height:pageCount*step+22}}>
        {!!visible.height && Array.from({length:last-first+1},(_,i)=>
          <SheetImage key={first+i} page={first+i} source={source} width={width} height={height} scale={scale} t={t}/>)}
      </div>
    </section>
  </div>;
}

export function PdfOutputPreview({bytes,taskId,t,place}:{bytes:Blob;taskId:string;t:Translate;place:PagesProps['place']}) {
  const [opened,setOpened]=useState<Opened>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let source:OriginalSource|undefined;
    const controller=new AbortController();
    void (async()=>{
      // The source dispatcher is shared with reading. The PDF engine and
      // its worker still load only when this preview actually opens.
      controller.signal.throwIfAborted();
      source=await openOriginalSource(bytes,{sourceId:taskId,name:'Malo.pdf',signal:controller.signal});
      if(controller.signal.aborted){await source.dispose();return;}
      if(source.kind!=='pdf' || !source.pageCount)throw new Error('preview-incomplete');
      const {width,height}=await source.geometry(0);
      if(!controller.signal.aborted)setOpened({source,width,height});
    })().catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>{controller.abort();void source?.dispose();};
  },[bytes,taskId]);
  if(failed)return <p className="output-preview-state" role="alert">{t('分页预览读取失败。请关闭预览后重试，仍可直接导出 PDF。')}</p>;
  return opened ? <Pages opened={opened} t={t} place={place}/> : <output className="output-preview-state">{t('正在生成分页预览…')}</output>;
}
