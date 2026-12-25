import {useEffect,useRef,useState} from 'react';
import {Undo2} from 'lucide-react';
import type {Replacement} from '@/hooks/use-comparison-undo';
export function ReplacementNotice({record,onUndo,t}:{record:Replacement;onUndo:()=>void;t:(key:string)=>string}){
 const [expired,setExpired]=useState(false),[hover,setHover]=useState(false),[focus,setFocus]=useState(false);const remaining=useRef(15000);
 useEffect(()=>{if(expired||hover||focus)return;const started=performance.now();const timer=setTimeout(()=>setExpired(true),remaining.current);return()=>{clearTimeout(timer);remaining.current=Math.max(0,remaining.current-(performance.now()-started));};},[expired,hover,focus]);
 if(expired)return null;
 return <div className="pane-replacement" onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)} onFocusCapture={()=>setFocus(true)} onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget))setFocus(false);}}>
  <output title={record.name}>{t('已替换文档')}</output><button onClick={onUndo} title={t('撤销替换')+' · '+record.name}><Undo2/>{t('撤销替换')}</button>
 </div>;
}
