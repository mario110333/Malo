import { isCompositionKey } from '@/lib/keyboard-composition';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Download, Folder, Laptop, PenLine, Save } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import type { ReaderDocument } from '@/lib/documents';
import type { FileSaveState } from '@/lib/save-recovery';

type Text = (key:string) => string;
type Props = {
  state?:FileSaveState; doc:ReaderDocument; native:boolean; stored:boolean; dirty:boolean; recent:boolean;
  hidden:boolean; t:Text; label:string; id:string;
};

function message({state,doc,native,stored,dirty,recent,t,label}:Props): [ReactNode,string,string?] {
  if (state?.activity === 'query')
    return [<MaloIcon key="state" name="busy"/>,t('正在核对保存结果'),t('本次核对不会重复写入文件。')];
  if (state?.activity === 'write') {
    const writing = doc.structured ? t('正在保存校订稿') :
      state.intent === 'write' ? t('正在写入原文件') : label;
    return [<MaloIcon key="state" name="busy"/>,writing,t('本次写入完成后才能再次保存。')];
  }
  if (recent && state?.notice === 'download') return [<Download key="state"/>,t('已请求下载副本'),t('请在下载记录中查看。原文件未更新。')];
  if (recent && state?.notice === 'cancel') return [<Laptop key="state"/>,t('已取消选址'),
    !doc.filePath && dirty && stored ? t('没有创建文件，草稿仍在本机。') : t('未更改保存位置。')];
  if (recent && state?.savedAt) {
    if (dirty) return [<PenLine key="state"/>,t(doc.structured ? '上一版校订稿已保存' : '上次修改已写回'),t('刚输入的内容仍需保存。')];
    if (doc.structured) return [<MaloIcon key="state" name="saved"/>,t('校订稿已保存到资料库'),t('原件未改动。')];
    if (state.intent === 'as') return [<Save key="state"/>,t('已另存为新文件'),t('后续保存将写入这个文件。')];
    return [<MaloIcon key="state" name="saved"/>,t(state.intent === 'create' ? '已保存到文件' : '已写回原文件')];
  }
  if (doc.structured) return [<PenLine key="state"/>,t('校订稿尚未保存'),stored
    ? t('工作稿已保留在本机。保存只更新资料库中的校订稿。') : t('草稿尚未完成保留')];
  if (!native) return [<Download key="state"/>,t('仅可下载副本'),t('当前环境无法写回原文件。下载后，原稿仍有未保存的修改。')];
  if (!doc.filePath) return [<Folder key="state"/>,t('首次保存需选择位置'),stored ? t('本机已有草稿，尚未创建文件。') : t('草稿尚未完成保留')];
  return [<Laptop key="state"/>,stored ? t('草稿已保留在本机') : t('草稿尚未完成保留'),t('原文件尚未更新。按 Ctrl + S 写回。')];
}

/** Non-modal feedback belongs to one live save button and never takes the caret. */
export function SaveDestination(props:Props) {
  const {state,doc,native,recent,hidden,t,id}=props;
  const [hover,setHover]=useState(false);
  const [dismissed,setDismissed]=useState<number>();
  const [host,setHost]=useState<HTMLElement|null>(null);
  const slot=useRef<HTMLSpanElement>(null);
  const card=useRef<HTMLDivElement>(null);
  const stamp=state?.noticeAt ?? state?.savedAt;
  const show=!hidden && (hover || !!state?.activity || (recent && dismissed!==stamp));
  useLayoutEffect(()=>{
    const button = slot.current?.closest<HTMLElement>('.save-control');
    if (!button || hidden) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel=()=>clearTimeout(timer);
    const start=()=>{
      cancel();
      timer=setTimeout(()=>{
        if (button.isConnected && button.matches(':hover')) setHover(true);
      },350);
    };
    const focus=(event:FocusEvent)=>{
      if (event.target instanceof Element && event.target.matches(':focus-visible')) setHover(true);
    };
    button.addEventListener('pointerenter',start);
    button.addEventListener('pointerleave',cancel);
    button.addEventListener('focusin',focus);
    return ()=>{
      cancel();
      button.removeEventListener('pointerenter',start);
      button.removeEventListener('pointerleave',cancel);
      button.removeEventListener('focusin',focus);
    };
  },[hidden]);
  useLayoutEffect(()=>{
    if (!show) return;
    const shell=slot.current?.closest<HTMLElement>('dialog[open],.reader-shell');
    if (shell) setHost(shell);
  },[show]);
  useLayoutEffect(()=>{
    const element=card.current;
    const target=slot.current?.closest<HTMLElement>('.save-control');
    if (!show || !element || !target) return;
    const edge=target.closest('footer') ?? target;
    const pane=target.closest('.compare-pane,.reading-stage');
    let frame=0;
    const place=()=>{
      frame=0;
      const bounds=edge.getBoundingClientRect();
      const box=target.getBoundingClientRect();
      // A recent save and the other pane's hovered destination can coexist.
      const column=pane?.classList.contains('compare-pane') ? pane.getBoundingClientRect() : null;
      const left=Math.max(10,(column?.left ?? 0)+6);
      const right=Math.min(innerWidth-10,(column?.right ?? innerWidth)-6);
      const width=Math.max(0,Math.min(308,right-left));
      element.style.width=width+'px';
      element.style.left=Math.max(left,Math.min(box.right-width-2,right-width))+'px';
      element.style.bottom=Math.max(8,innerHeight-bounds.top+8)+'px';
      element.style.maxHeight=Math.max(50,bounds.top-16)+'px';
    };
    const schedule=()=>{if (!frame) frame=requestAnimationFrame(place);};
    const observer=new ResizeObserver(schedule);
    for(const node of [edge,target,pane]) if(node)observer.observe(node);
    window.addEventListener('resize',schedule);
    place();
    const outside=(event:Event)=>{
      if(event.target instanceof Node && (element.contains(event.target) || target.contains(event.target)))return;
      setHover(false);
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.defaultPrevented || isCompositionKey(event) || event.key!=='Escape' ||
        document.querySelector('dialog[open],:popover-open'))return;
      if(!(document.activeElement && (target.contains(document.activeElement) || element.contains(document.activeElement))))return;
      event.preventDefault();event.stopPropagation();
      setHover(false);setDismissed(stamp);
      target.querySelector('button')?.focus({preventScroll:true});
    };
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside);
    document.addEventListener('keydown',escape,true);
    return ()=>{
      window.removeEventListener('resize',schedule);
      observer.disconnect();cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown',outside,true);
      document.removeEventListener('focusin',outside);
      document.removeEventListener('keydown',escape,true);
    };
  },[host,show,stamp]);
  if(!show || !host) return <span hidden ref={slot}/>;
  const [icon,title,body]=message(props);
  const path=(native && !doc.structured && doc.filePath) || doc.displayName || doc.name;
  return <>
    <span hidden ref={slot}/>
    {createPortal(<div id={id} className="save-destination" data-document={doc.id} ref={card}>
      <output aria-atomic="true">
        <strong>{icon}{title}</strong>
        {body && <p>{body}</p>}
        <small title={path}>{path.replace(/[\\/]/g,' / ')}</small>
      </output>
      {!state?.activity && <button type="button" aria-label={t('关闭提示')}
        onMouseDown={e=>e.preventDefault()}
        onClick={event=>{
          const trigger=slot.current?.closest('.save-control')?.querySelector('button');
          if(!event.detail) trigger?.focus({preventScroll:true});
          setDismissed(stamp);setHover(false);
        }}><MaloIcon name="close"/></button>}
    </div>,host)}
  </>;
}
