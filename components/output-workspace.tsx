import { isCompositionKey } from '@/lib/keyboard-composition';
import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {ChevronDown,ChevronRight} from 'lucide-react';
import {openTaskModal} from '@/lib/dialog-focus';
import type {ExportParameters} from '@/lib/export-snapshot';
import {paperDimensions} from '@/lib/document-export';
import {MaloIcon} from './malo-icon';
import './output-workspace.css';

type Text=(key:string)=>string;
type View='parameters'|'preview';

export function OutputWorkspace({t,kind,view,onView,onBack,onClose,busy,canCancel,label,preview,children,actions}:{
  t:Text;kind:ExportParameters['kind'];view:View;onView:(value:View)=>void;
  onBack?:()=>void;onClose:()=>void;busy:boolean;canCancel:boolean;label:string;
  preview:ReactNode;children:ReactNode;actions:ReactNode;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const node=dialog.current!;
    const cleanup=openTaskModal(node,false);
    node.querySelector<HTMLElement>('[data-output-back]')?.focus({preventScroll:true});
    return cleanup;
  },[]);
  return <dialog className="task-dialog export-dialog" ref={dialog} aria-label={t('导出文档')} data-format={kind} data-view={view}
    onCancel={event=>{event.preventDefault();event.stopPropagation();if(!busy || canCancel)onClose();}}>
    <header className="output-titlebar">
      <button type="button" data-output-back disabled={busy&&!canCancel}
        aria-label={t(canCancel?'取消准备':onBack?'返回文档，收起导出':'返回文档')}
        onClick={canCancel?onClose:onBack??onClose}>
        <MaloIcon name="back" size={17}/><span>{t(canCancel?'取消准备':'返回文档')}</span>
      </button>
      <strong>{t('导出')}</strong>
      <span className="output-range-summary" title={label}>{label}</span>
    </header>
    <div className="output-desk" data-word-tab={view}>
      <fieldset className="output-sections" aria-label={t('导出视图')}>
        <button type="button" aria-pressed={view==='parameters'} onClick={()=>onView('parameters')}>{t('参数')}</button>
        <button type="button" aria-pressed={view==='preview'} onClick={()=>onView('preview')}>{t('预览')}</button>
      </fieldset>
      <section className="output-preview">{preview}</section>
      <div className="task-dialog-body export-parameters">{children}</div>
      <footer className="output-actions">{actions}</footer>
    </div>
  </dialog>;
}

export function OutputField({label,children}:{label:string;children:ReactNode}){
  return <label className="output-field"><span>{label}</span><span>{children}<ChevronDown aria-hidden="true"/></span></label>;
}

type Paper=Pick<ExportParameters,'paper'|'landscape'|'margin'|'pageNumbers'|'headerFooter'|'fontSize'|'fileStem'|'footerText'>;
const margins=[12,20,25];
function NumberField({value,onValue,min,max,label,unit,disabled}:{
  value:number;onValue:(n:number)=>void;min:number;max:number;unit:string;label:string;disabled:boolean;
}){
  const [typed,setTyped]=useState<string>();
  const commit=()=>{
    if(typed?.trim() && Number.isFinite(Number(typed)))onValue(Math.min(max,Math.max(min,Number(typed))));
    setTyped(undefined);
  };
  return <span className="output-number"><input type="number" min={min} max={max} aria-label={label}
    disabled={disabled} value={typed??value} onChange={e=>setTyped(e.target.value)}
    onKeyDown={e=>{if(e.key==='Enter'&&!isCompositionKey(e.nativeEvent)){e.preventDefault();commit();}}}
    onBlur={commit}/>{unit}</span>;
}

export function OutputPageOptions({t,parameters:p,onChange,disabled,defaultName,children}:{
  t:Text;parameters:Paper;onChange:(updates:Partial<Paper>)=>void;disabled:boolean;defaultName:string;children?:ReactNode;
}){
  const [custom,setCustom]=useState(!margins.includes(p.margin));
  const [more,setMore]=useState(false);
  return <>
    <section className="output-group">
      <h3>{t('页面设置')}</h3>
      <OutputField label={t('纸张')}><select aria-label={t('纸张')} value={p.paper} disabled={disabled}
        onChange={e=>onChange({paper:e.target.value as Paper['paper']})}>
        <option>A4</option><option>A5</option><option>Letter</option>
      </select></OutputField>
      <div className="output-field"><span>{t('方向')}</span>
        <fieldset aria-label={t('方向')} className="output-direction">
          {[false,true].map(landscape=><button key={String(landscape)} type="button" disabled={disabled}
            aria-pressed={landscape===p.landscape} onClick={()=>onChange({landscape})}>
            <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" fill="none" aria-hidden="true">
              <path d={landscape?'M3 6h18v12H3zM7 10h9M7 14h5':'M6 3h12v18H6zM9 8h6M9 12h6M9 16h3'}/>
            </svg>{t(landscape?'横向':'纵向')}
          </button>)}
        </fieldset>
      </div>
      <OutputField label={t('页边距')}><select aria-label={t('页边距')} value={custom?'custom':p.margin} disabled={disabled}
        onChange={e=>{
          const next=e.target.value;
          setCustom(next==='custom');
          if(next!=='custom')onChange({margin:+next});
        }}>
        {margins.map((mm,i)=><option value={mm} key={mm}>{t(['窄','标准','宽'][i])}　{mm} mm</option>)}
        <option value="custom">{t('自定义')}</option>
      </select></OutputField>
      {custom&&<label className="output-field"><span>{t('四边统一')}</span>
        <NumberField value={p.margin} disabled={disabled} onValue={margin=>onChange({margin})} min={5} max={40} unit="mm" label={t('页边距（毫米）')}/>
      </label>}
      <label className="output-field"><span>{t('显示页码')}</span><input className="output-toggle" type="checkbox" role="switch"
        aria-checked={p.pageNumbers} checked={p.pageNumbers} disabled={disabled} onChange={e=>onChange({pageNumbers:e.target.checked})}/></label>
    </section>
    <section className="export-more">
      <button type="button" aria-expanded={more} onClick={()=>setMore(!more)}>
        {more?<ChevronDown aria-hidden="true"/>:<ChevronRight aria-hidden="true"/>}{t('更多设置')}
      </button>
      {more&&<>
        <OutputField label={t('输出字号')}>
          <select aria-label={t('输出字号')} disabled={disabled} value={p.fontSize??11} onChange={e=>onChange({fontSize:+e.target.value})}>
            {Array.from({length:17},(_,i)=><option value={8+i} key={i}>{8+i} pt</option>)}
          </select>
        </OutputField>
        <label className="output-field"><span>{t('文件名')}</span>
          <input disabled={disabled} value={p.fileStem??defaultName} maxLength={200} placeholder={defaultName}
            onChange={e=>onChange({fileStem:e.target.value.replace(/[<>:"/\\|?*]/g,'-')})}/>
        </label>
        <label className="output-field"><span>{t('页脚')}</span><input maxLength={24} disabled={disabled}
          value={p.footerText??''} onChange={e=>onChange({footerText:e.target.value})}/></label>
        <label className="output-field"><span>{t('显示文件名与应用页脚')}</span>
          <input className="output-toggle" type="checkbox" role="switch" disabled={disabled}
            aria-checked={p.headerFooter} checked={p.headerFooter} onChange={e=>onChange({headerFooter:e.target.checked})}/>
        </label>
        {children}
      </>}
    </section>
  </>;
}

export function OutputPaper({t,parameters:p,name}:{t:Text;parameters:Paper;name:string}){
  const dimensions=paperDimensions(p.paper);
  const width=p.landscape?dimensions.height:dimensions.width,height=p.landscape?dimensions.width:dimensions.height;
  return <div className="export-paper-preview" aria-label={t('纸张示意，非实际分页')}>
    <div className="output-illustration">
      <div className="export-paper-sheet" style={{aspectRatio:width+'/'+height,
        width:'min(80cqw, '+(82*width/height)+'cqh)',fontSize:(p.fontSize??11)*.105+'em'}} aria-hidden="true">
        <div style={{inset:(p.margin/height*100)+'% '+(p.margin/width*100)+'%'}}>
          <strong>{name}</strong>
          <i/><i/><i/><i/><i/><i/><i/><i/><i/><i/><i/><i/>
        </div>
        <small>{p.footerText}<span>{p.pageNumbers?'1':''}</span></small>
      </div>
    </div>
    <p>{t('纸张示意，非实际分页')}</p>
  </div>;
}
