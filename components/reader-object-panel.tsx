import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { objectInput, readOnlyObjectTarget } from '@/lib/ai-structured-source';
import { objectArt, objectPanelEvent, type ObjectPanel } from '@/lib/reader-object-tools';
import { positionMenu } from '@/lib/layer-motion';
import { writeClipboard } from '@/lib/structured-clipboard';
import { useOpenAiSelection } from './selection-ai';
import { DialogFrame } from './dialog-frame';
import { MaloIcon } from './malo-icon';
import { MenuItem, navigateCommandMenu } from './workspace-controls';

type Translate = (label:string) => string;

// The editor and both reading panes share a single menu and source viewer.
// Scope and anchor come from the object, independent of the active tab.
export function ReaderObjectPanel({ t }:{ t:Translate }) {
  const [target,setTarget] = useState<ObjectPanel | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const open = useOpenAiSelection();
  useEffect(()=>{
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<ObjectPanel>).detail;
      if (!detail?.anchor.isConnected || detail.anchor!==event.target) return;
      // The custom event comes from a native button. Transfer focus before
      // a following End or Enter can be delivered to the trigger again.
      if (detail.action==='menu') flushSync(()=>setTarget(detail));
      else setTarget(detail);
    };
    document.addEventListener(objectPanelEvent, receive);
    return () => document.removeEventListener(objectPanelEvent, receive);
  },[]);
  useLayoutEffect(()=>{
    if (!target || target.action!=='menu') return;
    const panel = menu.current!, {anchor} = target;
    const place = () => {
      if (!anchor.isConnected || !anchor.checkVisibility()) { setTarget(null); return; }
      if (panel.matches(':popover-open')) positionMenu(panel,anchor);
    };
    anchor.setAttribute('aria-expanded','true');
    panel.showPopover();
    place();
    panel.querySelector('button')?.focus({ preventScroll:true });
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(anchor);
    window.addEventListener('scroll',place,true);
    window.addEventListener('resize',place);
    return ()=>{
      window.removeEventListener('scroll',place,true);
      window.removeEventListener('resize',place);
      observer.disconnect();
      anchor.setAttribute('aria-expanded','false');
      if (panel.matches(':popover-open')) panel.hidePopover();
    };
  },[target]);
  const close = () => {
    setTarget(null);
    target?.anchor.focus({preventScroll:true});
  };
  const explain = () => {
    if (!target) return;
    const {anchor,source,documentId} = target;
    close();
    open?.(()=>{
      if (!source.isConnected || !anchor.isConnected) return null;
      const input = objectInput(source);
      return input && readOnlyObjectTarget(input,documentId,source);
    },anchor.id,undefined,{rect:anchor.getBoundingClientRect(),range:null});
  };
  return <>
    <span hidden id="malo-object-art">{objectArt.map(name=><MaloIcon key={name} name={name}/>)}</span>
    <div ref={menu} className="action-menu-popup malo-object-menu" data-align="end" data-gap="4"
      popover="auto" role="menu" tabIndex={-1} aria-label={t('更多操作')}
      onKeyDown={event=>navigateCommandMenu(event,close)}
      onToggle={e=>{if (target?.action==='menu' && !e.currentTarget.matches(':popover-open')) setTarget(null);}}>
      {target?.tableSource && <MenuItem onClick={()=>{
        target.anchor.focus({preventScroll:true});
        setTarget({...target,action:'source'});
      }}><MaloIcon name="sourceOptions"/>{t('查看表格源码')}</MenuItem>}
      <MenuItem onClick={explain}><MaloIcon name="selectionAI"/>{t('AI 解释')}</MenuItem>
    </div>
    {target && target.action!=='menu' && <SourceView target={target} t={t} close={close} explain={explain}/>}
  </>;
}

function SourceView({target,t,close,explain}:{target:ObjectPanel; t:Translate; close:()=>void; explain:()=>void}) {
  const [message,setMessage]=useState('');
  const formula = target.action==='formula';
  const [raw] = useState(()=>formula ?
    target.source.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? target.source.textContent ?? ''
    : target.tableSource?.() ?? '');
  const result = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if (!formula || !result.current) return;
    const body = target.source.cloneNode(true) as HTMLElement;
    body.removeAttribute('role');
    body.removeAttribute('tabindex');
    body.removeAttribute('id');
    body.removeAttribute('aria-label');
    result.current.replaceChildren(body);
  },[target,formula]);
  return <DialogFrame title={t(formula ? '公式源文' : '表格源码')} className="malo-object-source"
    closeLabel={t('关闭')} onClose={close}
    actions={<>
      {message && <output>{t(message)}</output>}
      <button type="button" onClick={explain}><MaloIcon name="selectionAI"/>{t('AI 解释')}</button>
    </>}>
    {formula && <div className="malo-formula-result" ref={result}/>}
    <div className="malo-object-line">{formula?'LaTeX':'Markdown'}
      <button type="button" aria-label={t(formula?'复制公式源文':'复制表格源码')} disabled={!raw}
        onClick={()=>void writeClipboard({plain:raw}).then(()=>setMessage('已复制'),()=>setMessage('复制失败，请手动选择文字。'))}>
        <MaloIcon name="objectCopy"/>
      </button>
    </div>
    <pre>{raw || t('请重新选择当前对象。')}</pre>
  </DialogFrame>;
}
