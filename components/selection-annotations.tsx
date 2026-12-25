import { useRef, useState } from 'react';
import { Eraser } from 'lucide-react';
import { AnnotationColorPicker } from './annotation-color-picker';
import { MaloIcon } from './malo-icon';
import { CommentComposer, useNewComment } from './comment-composer';
import { annotationColorValue, type AnnotationColor, type CustomAnnotationColor, type TextAnchor } from '@/lib/annotations';

export function SelectionAnnotations({
  color, colors, onColor, onHighlight, onComment, t, onUndo, canClear, appliedColor, undoLabel, anchor, documentId,
}: {
  canClear:boolean; appliedColor:AnnotationColor|null; undoLabel?:string; onUndo?:()=>void;
  color:AnnotationColor; colors:CustomAnnotationColor[]; onColor:(color:AnnotationColor)=>void;
  onHighlight:(color:AnnotationColor|null,mode?:'toggle'|'set')=>void;
  anchor:TextAnchor; documentId?:string; onComment?:(text:string)=>void; t:(key:string)=>string;
}) {
  const comments=useNewComment();
  const [standalone,setStandalone]=useState(false);
  const selected=useRef<Range|null>(null);
  const covered=appliedColor===color;
  const label=t(covered?'取消高亮':'高亮选中文字');
  return <>
    <div className="highlight-split">
      <button title={label} aria-label={label} aria-pressed={covered} onMouseDown={event=>event.preventDefault()}
        onClick={()=>onHighlight(color,'toggle')}>
        <span className="selection-pen"><MaloIcon name="highlight"/><i style={{background:annotationColorValue(color)}}/></span>
        <span className="highlight-label"><span>{t(covered?'取消高亮':'高亮')}</span>
          <span aria-hidden="true">{t(covered?'高亮':'取消高亮')}</span></span>
      </button>
      <AnnotationColorPicker label="选择高亮颜色" value={color} custom={colors} t={t}
        onChange={next=>{if(next!==color)onColor(next);onHighlight(next,'set');}}>
        <button role="menuitem" disabled={!canClear} title={t(canClear?'清除选中文字高亮':'所选文字没有高亮')}
          onMouseDown={event=>event.preventDefault()} onClick={()=>onHighlight(null)}><Eraser />{t('清除高亮')}</button>
        {undoLabel && onUndo && <button role="menuitem" onMouseDown={event=>event.preventDefault()}
          onClick={onUndo}><MaloIcon name="undo"/>{t(undoLabel)}</button>}
      </AnnotationColorPicker>
    </div>
    <button title={t('添加批注')} onMouseDown={event=>event.preventDefault()} onClick={event=>{
      if(comments&&documentId){comments.start(documentId,anchor,event.currentTarget);return;}
      const range=window.getSelection();
      selected.current=range?.rangeCount?range.getRangeAt(0).cloneRange():null;
      setStandalone(true);
    }}><MaloIcon name="comment"/>{t('批注')}</button>
    {standalone && <CommentComposer t={t} quote={anchor.quote} locate={()=>selected.current}
      onFinish={(value,action)=>{
        if(action==='post'){
          if(!onComment || !selected.current?.commonAncestorContainer.isConnected)return false;
          onComment(value.trim());
        }
        setStandalone(false);return true;
      }}/>}
  </>;
}
