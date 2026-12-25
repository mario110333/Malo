import { isCompositionKey } from '@/lib/keyboard-composition';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Undo2, Send, Pencil, Search, ListChecks } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { ThreadView } from './thread-view';
import { DialogFrame } from './dialog-frame';
import type { AnnotationNavigation, AnnotationOption } from '@/hooks/use-annotations';
import type { Annotation, TextAnchor, CustomAnnotationColor } from '@/lib/annotations';
import { filterAnnotations, type AnnotationFilter } from '@/lib/annotation-workspace';
import { useAnnotationAuthor, useAnnotationCollection, useAnnotationDraft, useAnnotationView } from './annotation-workspace';
import { AnnotationColorPicker } from './annotation-color-picker';
import { DeleteIconButton } from './delete-icon-button';
import { Button } from './ui/button';
import '@/app/annotation-workflow.css';
const AnnotationCollection = lazy(() => import('./selection-ai-annotation-collection').then(module => ({ default: module.SelectionAiAnnotationCollection })));

export function AnnotationPanel({ thread, onSeeAll, documentId, items, custom = [], unresolved, onChange, onJump, onRelink, focusItem, onExcerpt, t }: {
  thread?: boolean; onSeeAll?:()=>void;
  documentId: string; custom?: CustomAnnotationColor[]; items: Annotation[]; unresolved: Set<string>;
  onChange: (id: string, changes: Partial<Annotation> | null) => void; onJump?: (id: string) => void;
  onRelink?: AnnotationNavigation['relink']; focusItem?: {id:string}|null; onExcerpt?: (ids: string[]) => void; t: (key: string) => string;
}) {
  const [view, setView] = useAnnotationView(documentId);
  const collection = useAnnotationCollection();
  const [collectionView, setCollectionView] = useState<{ documentId: string; open: boolean } | null>(null);
  const collectionOpen = collectionView?.documentId === documentId && collectionView.open;
  const owned = useMemo(() => items.filter(item => item.documentId === documentId), [items, documentId]);
  const visible = useMemo(() => filterAnnotations(owned, view.query, view.status, unresolved), [owned, view.query, view.status, unresolved]);
  // Editing or resolving a note can move it outside the filter without changing the query.
  const selected = visible.filter(item => view.selected.includes(item.id)).map(item => item.id);
  useEffect(() => {
    if (selected.length !== view.selected.length) setView({ selected });
  }, [selected, view.selected, setView]);
  const root=useRef<HTMLDivElement>(null);
  const [remove,setRemove]=useState<Annotation|null>(null);
  useEffect(()=>{
    if(!focusItem)return;
    const frame=requestAnimationFrame(()=>{
      const card=[...root.current?.querySelectorAll<HTMLElement>('[data-annotation-id]')??[]]
        .find(card=>card.dataset.annotationId===focusItem.id);
      card?.scrollIntoView({block:'nearest'});
      card?.focus({preventScroll:true});
    });
    return ()=>cancelAnimationFrame(frame);
  },[focusItem]);
  const focused=thread && owned.find(entry=>entry.id===focusItem?.id && entry.kind==='comment');
  const confirmation=remove&&remove.documentId===documentId && <DeleteAnnotation item={remove} t={t}
      onCancel={()=>setRemove(null)} onConfirm={()=>{if(owned.includes(remove))onChange(remove.id,null);setRemove(null);}}/>;
  if(focused) return <div className="annotation-panel thread-detail" ref={root}>
    {confirmation}
    <CommentThread key={focused.id} item={focused} onChange={changes=>onChange(focused.id,changes)} t={t}
      detail={{remove:()=>setRemove(focused),seeAll:onSeeAll, jump:!onJump || unresolved.has(focused.id) ? undefined : ()=>onJump(focused.id),
        link:<AnnotationLink item={focused} unresolved={unresolved.has(focused.id)} review={onRelink} t={t}
        change={changes=>onChange(focused.id,changes)}/>}} />
  </div>;
  return <div className="annotation-panel" ref={root}>
    {confirmation}
    {collection && <div className="annotation-list-tools"><Button variant="ghost" size="sm" aria-expanded={collectionOpen}
      onClick={() => setCollectionView({ documentId, open: !collectionOpen })}>{t(collectionOpen ? '返回本篇批注' : '整理已提交批注')}</Button></div>}
    {collection && collectionView?.documentId === documentId && <div hidden={!collectionOpen}>
      <Suspense fallback={<output>{t('正在准备批注整理…')}</output>}><AnnotationCollection documentId={documentId} t={t} /></Suspense>
    </div>}
    <div hidden={collectionOpen}>
    {!!owned.length && <div className="annotation-list-tools">
      <Button variant="ghost" size="sm" aria-expanded={view.filtering} onClick={() => setView({ filtering: !view.filtering })}><Search />{t('筛选批注')}</Button>
      {onExcerpt && <Button variant="ghost" size="sm" aria-pressed={view.selecting} onClick={() => setView({ selecting: !view.selecting, selected: [] })}><ListChecks />{t(view.selecting ? '取消选择' : '选择摘录')}</Button>}
    </div>}
    {view.filtering && <div className="annotation-filters">
      <input type="search" aria-label={t('筛选本篇批注')} placeholder={t('原句、笔记、已提交回复')} value={view.query} onChange={event => setView({ query: event.target.value, selected: [] })} />
      <select aria-label={t('批注状态')} value={view.status} onChange={event => setView({ status: event.target.value as AnnotationFilter, selected: [] })}>
        {([['all', '全部状态'], ['open', '未解决'], ['unlinked', '待关联'], ['resolved', '已解决']] as const).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
      {(view.query || view.status !== 'all') && <Button variant="ghost" size="sm" onClick={() => setView({ query: '', status: 'all', selected: [] })}>{t('清除筛选')}</Button>}
      <small>{t('仅筛选本篇已提交的原句、笔记和回复')}</small>
    </div>}
    {view.selecting && <div className="annotation-excerpt-actions">
      <label><input type="checkbox" aria-label={t('选择当前结果')} checked={!!visible.length && visible.every(item => selected.includes(item.id))} disabled={!visible.length} onChange={event => setView({ selected: event.target.checked ? visible.map(item => item.id) : [] })} />{t('选择当前结果')}</label>
      <Button size="sm" variant="outline" disabled={!selected.length} onClick={() => onExcerpt?.(selected)}>{t('导出所选')} ({selected.length})</Button>
      <small>{t('调整筛选会清空选择；未提交文字不进入摘录')}</small>
    </div>}
    {!owned.length ? <p className="annotation-help">{t('选择正文添加高亮；代码、公式和图表暂不支持批注。')}</p> : !visible.length && <output className="annotation-help">{t('没有符合条件的批注')}</output>}
    {visible.map(item => <section className="annotation-card" tabIndex={-1} data-current={focusItem?.id===item.id||undefined} key={item.id} data-annotation-id={item.id}>
      <div className="annotation-card-heading">{view.selecting ? <label className="annotation-select"><input type="checkbox" aria-label={t('选择摘录') + ' ' + item.anchor.quote.slice(0, 40)} checked={selected.includes(item.id)} onChange={event => setView({ selected: event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id) })} />{t('原文引用')}</label> : <span className="annotation-section-label">{t('原文引用')}</span>}<DeleteIconButton label={t(item.kind === 'highlight' ? '删除高亮' : '删除批注')} onClick={() => setRemove(item)} /></div>
      <button className="annotation-quote" title={t(onJump ? '定位引用' : '返回正文后可定位引用')} disabled={!onJump || unresolved.has(item.id)} onClick={() => onJump?.(item.id)}>{item.anchor.quote}</button>
      <AnnotationLink item={item} unresolved={unresolved.has(item.id)} review={onRelink} t={t}
        change={changes=>onChange(item.id,changes)}/>
      {item.kind === 'comment' ? <CommentThread item={item} onChange={changes => onChange(item.id, changes)} t={t} /> : <div className="annotation-highlight-tools">
        {item.kind !== 'highlight' && <label className="annotation-note-label">{t('批注笔记')}<textarea aria-label={t('批注笔记')} placeholder={t('批注笔记')} value={item.note} onChange={event => onChange(item.id, { note: event.target.value })} /></label>}
        <AnnotationColorPicker label="高亮颜色" value={item.color} custom={custom} t={t} onChange={color => onChange(item.id, { color })} />
      </div>}
    </section>)}
    </div>
  </div>;
}

type Detail = { remove:()=>void; jump?:()=>void; seeAll?:()=>void; link:React.ReactNode };
function CommentThread({ item, onChange, t, detail }: { item: Annotation; onChange: (changes: Partial<Annotation>) => void; t: (key: string) => string; detail?: Detail }) {
  const [{ reply, edit }, write] = useAnnotationDraft(item.documentId, item.id);
  const author = useAnnotationAuthor();
  const [discard,setDiscard]=useState<{label:string;text:string;apply:()=>void}|null>(null);
  const post = () => {
    if (!reply.trim()) return;
    onChange({ replies: [...(item.replies ?? []), { id: crypto.randomUUID(), text: reply.trim(), createdAt: Date.now(), ...(author && {author}) }] });
    write({ reply: '' });
  };
  const guard=discard && <AnnotationGuard t={t} title={discard.label+'？'} message={discard.text} confirm={discard.label}
      onCancel={()=>setDiscard(null)} onConfirm={()=>{discard.apply();setDiscard(null);}}/>;
  const cancelReply=()=>setDiscard({label:'放弃回复',text:reply,apply:()=>write({reply:''})});
  const removeReply=(entry:NonNullable<Annotation['replies']>[number])=>setDiscard({label:'删除回复',text:entry.text,apply:()=>onChange({replies:item.replies!.filter(reply=>reply.id!==entry.id)})});
  const editLine=edit !== null && <>
    <textarea aria-label={t('编辑批注')} value={edit} onChange={event => write({ edit: event.target.value })} />
    <div className="comment-actions"><button disabled={!edit.trim()} onClick={() => { onChange({ note: edit.trim() }); write({ edit: null }); }}>{t('保存')}</button>
      <button onClick={() => edit===item.note ? write({edit:null}) : setDiscard({label:'放弃修改',text:edit,apply:()=>write({edit:null})})}>{t('取消')}</button></div>
  </>;
  if(detail) return <ThreadView {...{item,t,detail,onChange,post,reply,write,removeReply,cancelReply,editLine,guard}}/>;
  return <div className={'comment-thread ' + (item.resolved ? 'resolved' : '')}>
    {guard}
    <span className="annotation-section-label">{t('批注内容')}{item.noteOrigin !== 'ai' && item.author && <> · <bdi style={{overflowWrap:'anywhere'}}>{item.author}</bdi></>}</span>
    {edit === null ? <p className="comment-content">{item.note}</p> : editLine}
    <div className="comment-actions">
      {edit === null && <button title={t('编辑批注')} aria-label={t('编辑批注')} onClick={() => write({ edit: item.note })}><Pencil size={16} /></button>}
      <button onClick={() => onChange({ resolved: !item.resolved })}>{item.resolved ? <Undo2 size={16} /> : <Check size={16} />} {t(item.resolved ? '重新打开批注' : '解决批注')}</button>
      {item.resolved && <small>✓ {t('已解决')}</small>}
    </div>
    {!!item.replies?.length && <div className="comment-replies"><span className="annotation-section-label">{t('批注回复')}</span>{item.replies.map(entry => <div className="comment-reply" key={entry.id}><p>{entry.author && <><small><bdi>{entry.author}</bdi></small><br/></>}{entry.text}</p><DeleteIconButton label={t('删除回复')} onClick={()=>removeReply(entry)} /></div>)}</div>}
    {!item.resolved && <div className="comment-reply-composer"><label className="annotation-note-label">{t('回复批注')}<textarea aria-label={t('回复批注')} placeholder={t('回复批注')} value={reply} onChange={event => write({ reply: event.target.value })} onKeyDown={event => { if (event.ctrlKey && event.key === 'Enter' && !isCompositionKey(event.nativeEvent)) { event.preventDefault(); post(); } }} /></label><div className="comment-actions"><button disabled={!reply.trim()} onClick={post}><Send size={16} /> {t('提交回复')}</button>{!!reply && <button onClick={cancelReply}>{t('取消回复')}</button>}</div></div>}
    {(!!reply || edit !== null) && <small className="annotation-draft-hint">{t('未提交的输入可在关闭窗口时保留在本机。')}</small>}
  </div>;
}

type GuardActions = {onCancel:()=>void; onConfirm:()=>void; t:(key:string)=>string};

function DeleteAnnotation({ item, onCancel, onConfirm, t }: GuardActions & {item:Annotation}) {
  const [{reply,edit}] = useAnnotationDraft(item.documentId,item.id);
  const mark = item.kind === 'highlight';
  const extra = !!item.replies?.length || !!reply || edit !== null;
  return <DialogFrame title={t(mark?'删除高亮？':'删除这条批注？')} closeLabel="" className="comment-guard delete-annotation"
    headerActions={<p className="annotation-excerpt">
      <MaloIcon name={mark?'highlight':'annotation'} size={16}/><span>{item.note || item.anchor.quote}</span>
    </p>}
    dismissOnBackdrop={false} initialFocus=".keep-comment" onClose={onCancel}
    actions={<><Button className="keep-comment" variant="ghost" onClick={onCancel}>{t('取消')}</Button>
      <Button className="confirm-delete" variant="destructive" aria-label={t(mark?'确认删除高亮':'确认删除批注')}
        onClick={onConfirm}>{t(mark?'删除高亮':'删除批注')}</Button>
    </>}>
    <p>{t(mark?'原文保留，高亮删除后无法恢复。':'原文会保留，批注删除后无法恢复。')}</p>
    {extra && <small>{t('关联的笔记、回复和未提交输入也会移除。')}</small>}
  </DialogFrame>;
}

function AnnotationGuard({ title, message, confirm, onCancel, onConfirm, t }:
  GuardActions & {title:string;message:string;confirm:string}) {
  return <DialogFrame title={t(title)} closeLabel="" className="comment-guard" dismissOnBackdrop={false}
    initialFocus=".keep-comment" onClose={onCancel} actions={<>
      <Button variant="ghost" onClick={onConfirm}>{t(confirm)}</Button>
      <Button className="keep-comment" onClick={onCancel}>{t('取消')}</Button>
    </>}>{message}</DialogFrame>;
}

function AnnotationLink({item,unresolved,review,change,t}:{
  item:Annotation;unresolved:boolean;review?:AnnotationNavigation['relink'];
  change:(patch:Partial<Annotation>)=>void;t:(key:string)=>string;
}) {
  const [choices,setChoices]=useState<AnnotationOption[]|null>(null);
  const [next,setNext]=useState<AnnotationOption|null>(null);
  const [undo,setUndo]=useState<{from:TextAnchor;to:TextAnchor}|null>(null);
  const [error,setError]=useState('');
  const choose=(fromSelection:boolean)=>{
    const list=review?.(item.id,fromSelection)??[];
    setError(list.length?'':t(fromSelection?'请先在这篇文档中选取新的原句。':'没有相同原句。请手动选取一段文字。'));
    if(fromSelection)setNext(list[0]??null);
    else setChoices(list);
  };
  return <>
    {unresolved&&<output className="annotation-warning">{t('待重新关联：原文已变化或存在多处匹配。')}</output>}
    {unresolved&&review&&<div className="annotation-relink">
      <button onClick={()=>choices?.length?setChoices(null):choose(false)}>{t(choices?.length?'收起候选':'查看候选')}</button>
      <button onMouseDown={event=>event.preventDefault()} onClick={()=>choose(true)}>{t('用当前选区重新关联')}</button>
      {choices?.map((option,index)=><button key={option.anchor.start} onClick={()=>setNext(option)} className="annotation-candidate">
        {index+1} · {option.anchor.prefix.slice(-28)}<mark>{option.anchor.quote}</mark>{option.anchor.suffix.slice(0,28)}
      </button>)}
      {error&&<p role="alert">{error}</p>}
    </div>}
    {next&&<DialogFrame className="comment-guard" title={t('重新关联原句')} closeLabel="" initialFocus=".keep-comment"
      dismissOnBackdrop={false} onClose={()=>setNext(null)} actions={<>
        <Button variant="outline" className="keep-comment" onClick={()=>setNext(null)}>{t('取消')}</Button>
        <Button onClick={()=>{
          if(next.apply()){setUndo({from:item.anchor,to:next.anchor});setChoices(null);setError('');}
          else setError(t('原文已变化，请重新选择。'));
          setNext(null);
        }}>{t('确认关联')}</Button>
      </>}>
      <small>{t('原文引用')}</small><p>{item.anchor.quote}</p>
      <small>{t('新的原句')}</small><p>{next.anchor.prefix.slice(-28)}<mark>{next.anchor.quote}</mark>{next.anchor.suffix.slice(0,28)}</p>
    </DialogFrame>}
    {undo && item.anchor===undo.to && <button onClick={()=>{change({anchor:undo.from});setUndo(null);}}>{t('撤销关联')}</button>}
  </>;
}
