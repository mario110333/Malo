import { isCompositionKey } from '@/lib/keyboard-composition';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { NewCommentDraft } from '@/lib/annotation-workspace';
import { annotationText, resolveAnnotationRange, type Annotation, type TextAnchor } from '@/lib/annotations';
import { placeAtSelection, selectedArea } from '@/lib/selection-placement';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { MaloIcon } from './malo-icon';
import { useAnnotationAuthor, useAnnotationWorkspace } from './annotation-workspace';

type Translate=(key:string)=>string;
type Request={draft:NewCommentDraft;viewId:string;origin?:HTMLElement};
type NewComment = {
  start:(documentId:string, anchor:TextAnchor, trigger:HTMLElement)=>void;
  resume:(annotationId:string,viewId:string)=>void;
};
const Context=createContext<NewComment|null>(null);
export const useNewComment=()=>useContext(Context);

function findQuote({draft,viewId}:Request) {
  const owner=[...document.querySelectorAll<HTMLElement>('[data-find-document]')].find(item=>
    item.dataset.findDocument===draft.documentId && (item.dataset.viewId??'single')===viewId);
  const article=owner && [...owner.querySelectorAll<HTMLElement>('.reader-scroll :is(.ProseMirror,article.markdown-body)')]
    .find(item=>item.getClientRects().length && item.closest('[data-find-document]')===owner);
  return article ? resolveAnnotationRange(annotationText(article),draft.anchor) : null;
}

/** The composer is owned by the window, not by an ephemeral Selection. */
export function CommentProvider({children,t,submit}:{
  children:ReactNode;t:Translate;submit:(note:Annotation)=>void;
}) {
  const store=useAnnotationWorkspace();
  const author=useAnnotationAuthor();
  const [request,setRequest]=useState<Request|null>(null);
  const controller=useMemo<NewComment>(()=>({
    start(documentId,anchor,trigger) {
      const selection=window.getSelection()?.anchorNode;
      const pane=trigger.closest('.compare-pane')??selection?.parentElement?.closest('.compare-pane');
      const existing=store.readComments().find(row=>row.documentId===documentId &&
        row.anchor.start===anchor.start && row.anchor.fingerprint===anchor.fingerprint && row.anchor.quote===anchor.quote);
      setRequest({draft:existing??{annotationId:crypto.randomUUID(),documentId,anchor,reply:'',edit:null},
        viewId:pane?.getAttribute('data-view-id')??'single',origin:trigger});
    },
    resume(annotationId,viewId) {
      const draft=store.readComments().find(item=>item.annotationId===annotationId);
      if(!draft)return;
      const range=findQuote({draft,viewId});
      if(range && !selectedArea(range))range.startContainer.parentElement?.scrollIntoView({block:'center'});
      setRequest({draft,viewId});
    },
  }),[store]);
  const finish=(value:string,action:'post'|'hold'|'drop')=>{
    if(!request)return false;
    const {draft,origin}=request;
    if(action==='post'){
      if(!findQuote(request))return false;
      submit({documentId:draft.documentId,id:draft.annotationId,kind:'comment',noteOrigin:'human',note:value.trim(),color:'yellow',
        anchor:draft.anchor,createdAt:Date.now(),...(author && {author})});
    }
    store.compose({...draft,reply:value},action!=='hold');
    setRequest(null);
    if(origin)requestAnimationFrame(()=>{if(origin.isConnected)origin.focus({preventScroll:true});});
    return true;
  };
  return <Context value={controller}>{children}
    {request && <CommentComposer key={request.draft.annotationId} t={t} quote={request.draft.anchor.quote}
      initial={request.draft.reply} locate={()=>findQuote(request)} onEdit={reply=>store.compose({...request.draft,reply})}
      onFinish={finish} />}
  </Context>;
}

export function CommentComposer({t,quote,initial='',locate,onEdit,onFinish}:{
  t:Translate;quote:string;initial?:string;locate:()=>Range|null;
  onEdit?:(value:string)=>void;onFinish:(value:string,action:'post'|'hold'|'drop')=>boolean;
}) {
  const [value,setValue]=useState(initial);
  const [guard,setGuard]=useState(false);
  const [failed,setFailed]=useState(false);
  const area=useRef<HTMLTextAreaElement>(null);
  const capture=useRef(locate);
  const dismiss=()=>{if(value.trim())setGuard(true);else onFinish(value,'drop');};
  const post=()=>{if(value.trim()&&!onFinish(value,'post'))setFailed(true);};
  useEffect(()=>{
    const dialog=area.current?.closest('dialog');
    if(!dialog)return;
    let frame=0;
    const place=()=>{
      const range=capture.current();
      const rect=range&&selectedArea(range,window.getSelection()?.direction==='backward');
      if(rect)placeAtSelection(dialog,rect,true);
      else { dialog.style.left='';dialog.style.top='';dialog.style.maxWidth=''; }
    };
    const resize=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(place);};
    const observer=new ResizeObserver(resize);
    observer.observe(dialog);
    place();
    window.addEventListener('resize',resize);
    return ()=>{observer.disconnect();cancelAnimationFrame(frame);window.removeEventListener('resize',resize);};
  },[]);
  return createPortal(<>
    <DialogFrame className="comment-composer" title={<><MaloIcon name="comment"/>{t('添加批注')}</>}
      closeLabel={t('关闭')} initialFocus="textarea" onClose={dismiss}
      actions={<>
        {onEdit && value.trim() && <Button className="hold-comment" variant="ghost" onClick={()=>onFinish(value,'hold')}>{t('暂离')}</Button>}
        <Button variant="ghost" onClick={dismiss}>{t('取消')}</Button>
        <Button aria-label={t('提交批注')} disabled={!value.trim()} onClick={post}>{t('添加')}</Button>
      </>}>
      <blockquote>{quote}</blockquote>
      <textarea ref={area} aria-label={t('批注内容')} placeholder={t('写下批注…')} value={value}
        onChange={event=>{setValue(event.target.value);onEdit?.(event.target.value);}}
        onKeyDown={event=>{if(event.ctrlKey && event.key==='Enter' && !isCompositionKey(event.nativeEvent)){
          event.preventDefault();post();
        }}}/>
      {failed && <p role="alert">{t('无法确认原句，批注未提交。请保留内容，回原文重新选择。')}</p>}
    </DialogFrame>
    {guard && <DialogFrame title={t('放弃这条批注？')} closeLabel="" className="comment-guard"
      initialFocus=".keep-comment" dismissOnBackdrop={false} onClose={()=>setGuard(false)}
      actions={<>
        <Button variant="ghost" onClick={()=>onFinish(value,'drop')}>{t('放弃批注')}</Button>
        <Button className="keep-comment" onClick={()=>setGuard(false)}>{t('继续编辑')}</Button>
      </>}>
      {t('批注还没有添加。放弃后，刚写的内容将丢失。')}
    </DialogFrame>}
  </>,document.querySelector('.reader-shell')??document.body);
}
