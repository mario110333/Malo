import { useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore } from 'react';
import type { Annotation } from '@/lib/annotations';
import type { ReaderDocument } from '@/lib/documents';
import type { Mark } from '@/lib/reader-storage';
import { documentSourceLabels } from '@/lib/document-source';
import { useAnnotationWorkspace } from './annotation-workspace';
import { useNewComment } from './comment-composer';
import { CircleCheck } from 'lucide-react';
import { noteTime } from './thread-view';
import { noteHeadings } from '@/lib/annotation-markers';
import { MaloIcon } from './malo-icon';

type Text = (key: string) => string;
type Item = {
  kind: 'annotations' | 'bookmarks';
  side?:'left'|'right';
  resume?:(annotationId:string,viewId:string)=>void;
  id: string;
  documentId: string;
};
export type NoteRequest = Item & { viewId: string; details: boolean };

// Wait for the correct reader and its ranges, including delayed large markdown.
// Never retain a jump that can unexpectedly fire on a later visit.
export function useLocateNote(request: NoteRequest | null | undefined, viewId: string, documentId: string,
  ready: boolean, go: (item: NoteRequest) => void, finish?: () => void) {
  const locate = useEffectEvent(go);
  const done = useEffectEvent(() => finish?.());
  useEffect(() => {
    if (!request || request.viewId !== viewId || request.documentId !== documentId) return;
    let frame = 0;
    const cancel = () => { cancelAnimationFrame(frame); done(); };
    if (ready) frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { if(request.resume)request.resume(request.id,viewId);else locate(request); done(); });
    });
    window.addEventListener('wheel',cancel, { once:true, passive:true });
    window.addEventListener('pointerdown',cancel, { once:true });
    window.addEventListener('keydown',cancel, { once:true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('wheel',cancel);
      window.removeEventListener('pointerdown',cancel);
      window.removeEventListener('keydown',cancel);
    };
  }, [request, ready, viewId, documentId]);
}

export function LibraryNotes({ isVisible, docs, marks, annotations, t, current, side, onOpen, onReturn, onChange, onCollapse, activeThread }: {
  isVisible: boolean;
  docs: ReaderDocument[];
  marks: Mark[];
  annotations: Annotation[];
  t: Text;
  current?: string;
  side?:'left'|'right';
  onOpen: (item: Item, details: boolean) => void;
  onReturn: () => void;
  onCollapse: () => void;
  activeThread?: string;
  onChange: (mark: Mark, note: string | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [here]=useState(current);
  const [origin]=useState(side);
  const [chosen,setSelected]=useState<string[]>([]);
  const [choose,setChoose]=useState(false);
  const [status,setStatus]=useState('all');
  const store=useAnnotationWorkspace();
  const controller=useNewComment();
  const starts=useSyncExternalStore(store.subscribeComments,store.readComments);
  const [scope,setScope]=useState<'all'|'here'|'selected'>(()=>
    here && !starts.some(item=>item.documentId!==here && item.reply.trim()) ? 'here' : 'all');
  const [filter, setFilter] = useState<Item['kind']>(() => starts.some(item=>item.reply.trim())
    || annotations.some(r=>r.documentId===here) || !marks.length ? 'annotations' : 'bookmarks');
  const [headings,setHeadings]=useState<Map<string,string>>(new Map());
  const [picked,setPicked]=useState('');
  useEffect(()=>{
    if (!isVisible) return;
    function update() {
      const reader=origin ? '.compare-pane[data-side="'+origin+'"] ' : '.reading-stage ';
      const view=[...document.querySelectorAll<HTMLElement>(reader+'.reader-scroll')].find(el=>el.getClientRects().length);
      setHeadings(view && here && here===current ? noteHeadings(view,here) : new Map());
    }
    update();
    document.addEventListener('malo-annotation-ranges',update);
    return ()=>document.removeEventListener('malo-annotation-ranges',update);
  },[isVisible,here,current,origin]);
  const open=(item:Item,details:boolean,where=origin)=>{
    setPicked(item.id);
    onOpen({...item,side:side?where:undefined},details);
  };
  const [editing, setEditing] = useState('');
  const [limit, setLimit] = useState(60);
  const [remove, setRemove] = useState('');
  const byId = useMemo(() => new Map(docs.map(doc => [doc.id,doc])), [docs]);
  const sources = useMemo(() => documentSourceLabels(docs, t), [docs,t]);
  const rows = useMemo(() => [
    ...starts.filter(item=>item.reply.trim()).map(item=>({id:item.annotationId,documentId:item.documentId,
      createdAt:Number.MAX_SAFE_INTEGER,kind:'annotations' as const,mark:null,text:item.anchor.quote,note:item.reply,
      pending:true,detail:t('未提交的批注')})),
    ...marks.map(mark => ({ ...mark, kind: 'bookmarks' as const, mark, text: mark.anchor?.quote || mark.heading, detail: mark.percent+'%' })),
    ...annotations.map(note => ({ ...note, kind: 'annotations' as const, mark: null, text: note.anchor.quote,
      detail: t(note.kind === 'comment' ? note.resolved ? '已解决' : '批注' : '高亮') })),
  ].sort((a,b) => b.createdAt-a.createdAt), [marks, annotations,starts,t]);
  const key = query.trim().normalize('NFKC').toLocaleLowerCase();
  const withNotes = useMemo(()=>new Set(rows.map(row=>row.documentId)),[rows]);
  const selected = useMemo(() => chosen.filter(id => byId.has(id) && withNotes.has(id)),
    [chosen, byId, withNotes]);
  const matches=(text?:string)=>text?.normalize('NFKC').toLocaleLowerCase().includes(key);
  const visible = rows.filter(row => {
    if (row.kind !== filter || scope === 'here' && here !== row.documentId ||
      scope === 'selected' && !selected.includes(row.documentId)) return false;
    if(filter==='annotations' && status!=='all' && (row.kind==='bookmarks'||!('anchor' in row) || (status==='resolved')!==!!row.resolved))return false;
    const doc = byId.get(row.documentId);
    return !key || [doc?.name, doc?.displayName, row.note, row.text, row.mark?.heading, headings.get(row.id), sources.get(row.documentId)].some(matches) ||
      'replies' in row && row.replies?.some(item=>matches(item.text));
  });
  return <section className="malo-notes" hidden={!isVisible}>
    <div className="panel-head">
      <strong>{t('书签与批注')}</strong>
      <button type="button" title={t('返回资料库')} aria-label={t('返回资料库')} onClick={onReturn}><MaloIcon name="library" /> <span>{t('资料库')}</span></button>
      <button id={isVisible?'library-trigger':undefined} aria-controls="document-library" aria-expanded="true" aria-label={t('收起左侧文档库')} onClick={onCollapse}><MaloIcon name="collapse"/></button>
    </div>
    <fieldset className="note-kinds" aria-label={t('类型')}>
      {(['bookmarks','annotations'] as const).map(kind=><button type="button" key={kind} aria-pressed={filter===kind}
        onClick={()=>{setFilter(kind);setLimit(60);}}>
        <MaloIcon name={kind==='bookmarks'?'bookmark':'comment'}/>{t(kind==='bookmarks'?'书签':'批注')}
      </button>)}
    </fieldset>
    <div className="library-search">
      <MaloIcon name="search"/>
      <input aria-label={t('搜索书签与批注')} placeholder={t('搜索原句、笔记和回复')} value={query} onChange={e=>setQuery(e.target.value)}/>
    </div>
    <div className="notes-filter">
      <select aria-label={t('文档范围')} value={scope} onChange={event=>{
        setScope(event.target.value as typeof scope);setChoose(event.target.value==='selected');
      }}>
        <option value="all">{t('全部文档')}</option><option value="here" disabled={!here}>{t('本篇')}</option>
        <option value="selected">{t('所选')} · {selected.length}</option>
      </select>

      {filter==='annotations' && <select value={status} aria-label={t('批注状态')} onChange={event=>setStatus(event.target.value)}>
        <option value="all">{t('全部状态')}</option><option value="open">{t('未解决')}</option><option value="resolved">{t('已解决')}</option>
      </select>}
      <output>{t('{n} 条').replace('{n}',String(visible.length))}</output>
    </div>
    {scope==='selected'&&<button aria-expanded={choose} onClick={()=>setChoose(!choose)}>{t(choose?'完成':'选择文档')}</button>}
    {choose&&<div className="note-sources">
      {docs.filter(doc=>withNotes.has(doc.id)).map(doc=><label key={doc.id} title={sources.get(doc.id)}>
        <input type="checkbox" checked={selected.includes(doc.id)} onChange={event=>{
          setSelected(event.target.checked?[...selected,doc.id]:selected.filter(id=>id!==doc.id));
        }}/> {doc.displayName || doc.name} <small>{sources.get(doc.id)}</small></label>)}
    </div>}
    <div className="notes-list">
      {!visible.length && <p>{t(query ? '没有找到匹配项' : '暂无书签与批注')}</p>}
      {visible.slice(0,limit).map(row => {
        const doc = byId.get(row.documentId);
        const pending='pending' in row;
        const item=pending?{...row,resume:controller?.resume}:row;
        const solved='resolved' in row && row.resolved;
        const heading=row.mark?.heading || headings.get(row.id);
        const isActive=(activeThread || picked)===row.id;
        const label=t(row.mark?'定位书签':pending?'继续编辑':'查看批注');
        return <div key={row.documentId + '/' + row.kind + '/' + row.id} data-selected={isActive||undefined}>
          <button className="note-row" disabled={!doc} title={[doc?.filePath || doc?.name,row.detail,row.text].join(' · ')}
            aria-label={label} aria-current={isActive||undefined} aria-describedby={'note-'+row.id}
            onClick={() => open(item,!row.mark)}>
            <span className="note-origin">
              {solved ? <CircleCheck size={14} aria-hidden/> : <MaloIcon name={row.mark?'bookmarked':'comment'}/>}
              <span>{!doc ? t('未找到文档') : pending ? row.detail :
                scope==='here' ? heading || row.detail : doc.displayName || doc.name}</span>
              {!pending && <time>{noteTime(row.createdAt)}</time>}
            </span>
            {scope!=='here' && <small>{sources.get(row.documentId)}</small>}
            <span id={'note-'+row.id}>{row.text}</span>
            {(row.note || solved) && <small>{solved && t('已解决')+'　'}{row.note}</small>}
            {'replies' in row && row.replies?.filter(reply=>key&&matches(reply.text)).map(reply=><small key={reply.id}>{t('回复')} · {reply.text}</small>)}
          </button>
          {row.mark ? <>
            <button onClick={() => setEditing(editing === row.id ? '' : row.id)}>{t('备注')}</button>
            <button onClick={() => setRemove(row.id)}>{t('删除书签')}</button>
            {editing === row.id && <textarea aria-label={t('书签备注')} value={row.note} onChange={e => onChange(row.mark!,e.target.value)} />}
            {remove === row.id && <div>
              <button onClick={() => setRemove('')}>{t('取消')}</button>
              <button onClick={() => { setRemove(''); onChange(row.mark!,null); }}>{t('确认删除')}</button>
            </div>}
          </> : null}
          {side && origin && !doc?.structured && !doc?.formatSource && <button disabled={!doc} onClick={()=>open(item,false,origin==='left'?'right':'left')}>{t(origin==='left'?'在右栏定位':'在左栏定位')}</button>}
        </div>;
      })}
      {visible.length > limit && <button onClick={() => setLimit(n => n + 60)}>{t('显示更多')}</button>}
    </div>
  </section>;
}
