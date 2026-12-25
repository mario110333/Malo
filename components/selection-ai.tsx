import { useCloseActivity } from './close-activities';
import { TaskProvider, useLocalTasks, useTitleTask, type WorkspaceTask } from './workspace-tasks';
import { MaloIcon } from './malo-icon';
import {
  createContext,
  useCallback,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Sparkles,
  Clock3,
  CircleCheck,
  CircleAlert,
  X,
  BookOpen,
  Languages,
  ListCollapse,
  Feather,
  PenLine,
  SlidersHorizontal,
  Columns2,
  MessageCircleQuestion,
  WandSparkles,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { DocumentSummaryLocation } from './document-summary-location';
import { FloatingPanel } from './floating-panel';
import { Button } from './ui/button';
import {
  AiWorkspaceService,
  useWorkspaceService,
} from './ai-workspace-service';
import { AiRequestStatus, useAiRequestProgress } from './ai-request-status';
import { getAiModelName } from '@/lib/ai-providers';
import type { ReaderDocument } from '@/lib/documents';
import { imageServiceIdentity, prepareDocumentImages, type DocumentImageChoices } from '@/lib/ai-document-images';
import { prepareDocumentContent } from '@/lib/ai-document-content';
import { AiTextChanges } from './ai-text-changes';
import { StructuredAiScope } from './structured-ai-scope';
import type { AiReviewProps } from './ai-document-review';
import { getAiTools, AI_TOOLS_CHANGED, type AiToolId } from '@/lib/ai-tools';
import {
  captureAiSelection,
  type AiSelectionTarget,
  type AiUndo,
} from '@/lib/ai-selection';
import { requestAiSelection, type AiAction } from '@/lib/ai-service';
import {
  originalReadingNoteMarkdown,
  type OriginalAiEvidenceActions,
} from '@/lib/selection-ai-original';
import {
  selectionAiSourceLabel,
  selectionAiSourceVersion,
} from './selection-ai-citations';
import './selection-ai.css';
import './ai-workspace.css';
const AiMarkdown = lazy(() =>
  import('./ai-markdown').then((module) => ({ default: module.AiMarkdown })),
);
const DocumentImageScope = lazy(()=>import('./document-image-scope').then(m=>({default:m.DocumentImageScope})));
type Summary = { source:string; text:string; coverage?:string[]; hidden?:boolean; collapsed?:boolean };
const Summaries = createContext<{items:ReadonlyMap<string,Summary>; hide:(id:string)=>void; collapse:(id:string, collapsed:boolean)=>void}>({items:new Map(),hide:()=>{},collapse:()=>{}});
function ImageCoverage({entries,t}:{entries?:string[];t:(s:string)=>string}){
  if(!entries?.length)return null;
  return <details className="ai-image-coverage"><summary>{t('本次图片处理')} · {entries.length}</summary><ul>{entries.map(entry=><li key={entry}>{entry}</li>)}</ul></details>;
}
export function AiDocumentSummary({id,source,t}:{id:string;source:string;t:(s:string)=>string}) {
  const summaries=useContext(Summaries),summary=summaries.items.get(id);
  if (!summary || summary.hidden || summary.source!==source) return null;
  return <DocumentSummaryLocation key={id}><aside className="ai-document-summary" aria-label={t('全文概括')} data-reader-tool>
    <details open={!summary.collapsed} onToggle={event=>{
      if (event.target===event.currentTarget) summaries.collapse(id,!event.currentTarget.open);
    }}><summary><MaloIcon name="selectionAI"/>{t('全文概括')}</summary>
      <Suspense fallback={<p>{summary.text}</p>}><AiMarkdown text={summary.text}/></Suspense>
      <ImageCoverage entries={summary.coverage} t={t}/>
    </details>
    <Button variant="ghost" size="icon-sm" aria-label={t('关闭全文概括')} onClick={()=>summaries.hide(id)}><X size={16}/></Button>
  </aside></DocumentSummaryLocation>;
}
const icons = {
  explain: BookOpen,
  translate: Languages,
  summarize: ListCollapse,
  polish: Feather,
  rewrite: PenLine,
};

const shortLabels: Record<AiAction, string> = {
  explain: '解释',
  translate: '翻译',
  summarize: '概括',
  polish: '润色',
  rewrite: '重写',
};
const documentLabels: Record<AiAction,string> = {
  explain:'解释全文', translate:'翻译全文', summarize:'概括全文', polish:'润色全文', rewrite:'重写全文',
};
function InputPreview({
  target,value,onChange,
  t,
}: {
  target: AiSelectionTarget;
  value?:string;
  onChange?:(text:string)=>void;
  t: (value: string) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="ai-input-preview"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        {t(target.wholeDocument ? '全文' : '选中原文')} ·{' '}
        {(value??target.documentImages?.text??target.text).length.toLocaleString()} {t('字符')}
      </summary>
      {expanded && <div className="malo-ai-text-preview">
        {onChange?<><small>{t('可删去不准备发送的内容，不改原稿。')}</small>
          <textarea rows={5} aria-label={t('本次发送的文字')} maxLength={12000}
            value={value??target.text} onChange={event=>onChange(event.target.value)}/>
          {value!==undefined&&<Button variant="ghost" size="sm" onClick={()=>onChange(target.text)}>{t('还原选区')}</Button>}
        </>:<pre>{value??target.documentImages?.text??target.text}</pre>}
      </div>}
    </details>
  );
}
type State = {
  target: AiSelectionTarget;
  anchorId: string;
  originSide?: 'left' | 'right';
  originViewId?: string;
  action: AiToolId | null;
  anchorRect: DOMRect | undefined;
  selectionRect?: DOMRect;
  actionLabel: string;
  onQuestion?: () => void;
  structureQuestion?: string;
  askDocument?: boolean;
  adjustedText?: string;
  skipped?: boolean;
  reviewedService?: string;
  phase: 'idle' | 'requesting' | 'complete' | 'failed' | 'cancelled';
  result: string;
  imageChoices?: DocumentImageChoices;
  coverage?: string[];
  errorCode?: string;
  error: string;
  undo?: AiUndo;
  adopted?: boolean;
  noteSaved?: boolean;
  unread?: boolean;
  captureDocument?: () => AiSelectionTarget | null;
  confirmImages?: boolean;
  priorResult?: State;
};
const selectionTask = Symbol('selection');
type TaskKey = string | typeof selectionTask;
type Side = 'left' | 'right';
type DocumentPanes = Record<Side,string>;
function currentPane(id:string,panes?:DocumentPanes,original?:Side):Side|undefined {
  if (!panes) return undefined;
  if (original && panes[original]===id) return original;
  if (panes.left===id) return 'left';
  if (panes.right===id) return 'right';
}
const documentButtonId = (id:string,side?:Side) => 'malo-document-ai-'+(side??'single')+'-'+encodeURIComponent(id);
const Context = createContext<{
  open: (
    capture: () => AiSelectionTarget | null,
    anchorId: string,
    onQuestion?: () => void,
    pointerOrigin?: {rect:DOMRect;range:Range|null},
    documentId?:string,
  ) => void;
  documentTask: (id:string) => State | undefined;
  visibleSide?:Side;
  visibleDocument?:string;
  hide:()=>void;
} | null>(null);
const errors: Record<string, string> = {
  busy: '已有 AI 请求正在处理，请先结束该请求。',
  'config-missing': '请先配置 AI 服务。',
  cancelled: '已停止接收结果。服务可能已处理请求，请确认后再发送。',
  timeout: '等待超时，服务的处理状态未知。重发可能产生额外费用。',
  'unknown-outcome': '连接中断，服务的处理状态未知。重发可能产生额外费用。',
  rejected: '服务拒绝请求，请检查凭据、模型或服务额度。',
  'response-invalid': '服务未返回完整文字，正文保持原样。',
  'response-too-large': '可见回复超过本次接收字数，已收到的内容保留。',
  'model-output-limit':'模型达到本次输出长度限制，回复尚未完成。',
  'stream-byte-limit':'服务返回的数据超过本次接收容量，回复尚未完成。',
  'response-byte-limit':'服务返回的数据超过本次接收容量，回复尚未完成。',
  'document-structure-changed':'结果未完整保留原文的段落、对象或表格数据。可复制已收到的文字。',
  'invalid-endpoint': '服务地址无效，请在设置中检查。',
};
export function useOpenAiSelection() { return useContext(Context)?.open; }
export function SelectionAiProvider({
  children,
  t,
  title,
  onSettings,
  settingsOpen,
  documents,
  comparison,
  viewIds,
  originalEvidence,
  report,
  applyParagraph,
  renderReview,
  returnTasks = [],evidenceVisible,onWorkspaceOpen,
}: {
  returnTasks?: WorkspaceTask[];
  evidenceVisible?: boolean;
  onWorkspaceOpen?:()=>void;
  children: ReactNode;
  t: (text: string) => string;
  title: (id: string) => string;
  onSettings: (documentId: string, page?:'管理工具', side?: Side) => void;
  settingsOpen: boolean;
  documents: readonly ReaderDocument[];
  comparison?: DocumentPanes;
  viewIds?: DocumentPanes;
  originalEvidence?: OriginalAiEvidenceActions;
  report?: (message: string) => void;
  applyParagraph?: AiReviewProps['apply'];
  renderReview?: (props: AiReviewProps) => ReactNode;
}) {
  const [tasks,setTasks] = useState<Map<TaskKey,State>>(()=>new Map());
  const [activeKey,setActiveKey] = useState<TaskKey>(selectionTask);
  const state=tasks.get(activeKey)??null;
  const updateTask=useCallback((key:TaskKey,update:State|((old:State|null)=>State|null))=>{
    setTasks(previous=>{
      const old=previous.get(key)??null;
      const next=typeof update==='function'?update(old):update;
      if(old===next)return previous;
      const result=new Map(previous);
      if(next)result.set(key,next);else result.delete(key);
      return result;
    });
  },[]);
  const setState=(update:State|((old:State|null)=>State|null))=>updateTask(activeKey,update);
  const [open,setOpen]=useState<false|'result'>(false);
  const [message,setMessage]=useState<{key:TaskKey;text:string;brief?:boolean}|null>(null);
  const notice=message?.key===activeKey?message.text:'';
  const setNotice=(text:string,brief=false)=>setMessage(text?{key:activeKey,text,brief}:null);
  const copyResult = async (text:string, brief=false) => {
    try { await navigator.clipboard.writeText(text); setNotice(t('已复制。'),brief); }
    catch { setNotice(t('复制失败，请手动复制结果。')); }
  };
  useEffect(()=>{
    if(!message?.brief)return;
    const timer=window.setTimeout(()=>setMessage(value=>value===message?null:value),3200);
    return ()=>window.clearTimeout(timer);
  },[message]);
  const [review,setReview]=useState<'closed'|'reading'|'returned'>('closed');
  const [summaries,setSummaries]=useState<Map<string,Summary>>(()=>new Map());
  const documentExists=(id:string)=>documents.some(doc=>doc.id===id);
  const retainedSummaries=useMemo(()=>{
    if (!summaries.size) return summaries;
    const retained=new Map<string,Summary>();
    for (const doc of documents) {
      const summary=summaries.get(doc.id);
      if (summary && summary.source===(doc.draft??doc.content)) retained.set(doc.id,summary);
    }
    return retained.size===summaries.size ? summaries : retained;
  },[documents,summaries]);
  if (retainedSummaries!==summaries) setSummaries(retainedSummaries);
  const setSummaryHidden=(id:string,hidden:boolean)=>setSummaries(previous=>{
    const value=previous.get(id);
    return value ? new Map(previous).set(id,{...value,hidden}) : previous;
  });
  const job = useRef<{ key:TaskKey; id:number; abort:AbortController; partial:()=>string; previous?:State }|null>(null);
  const presented=useRef<TaskKey|null>(null);
  const visibleKey=(open&&!settingsOpen||review==='reading')?activeKey:null;
  useLayoutEffect(()=>{presented.current=visibleKey;},[visibleKey]);
  const documentIds=useMemo(()=>new Set(documents.map(doc=>doc.id)),[documents]);
  const retainedTasks=useMemo(()=>{
    let retained=tasks;
    for(const [key,task] of tasks){
      const emptyDocumentTask=task.target.wholeDocument && task.phase==='idle' && !task.action && !task.structureQuestion && !task.imageChoices;
      const stale=key!==activeKey && task.phase!=='requesting' && (!documentIds.has(task.target.documentId)||emptyDocumentTask);
      const read=key===visibleKey&&task.unread;
      if(!stale&&!read)continue;
      if(retained===tasks)retained=new Map(tasks);
      if(stale)retained.delete(key);else retained.set(key,{...task,unread:false});
    }
    return retained;
  },[tasks,activeKey,documentIds,visibleKey]);
  if(retainedTasks!==tasks)setTasks(retainedTasks);
  const hideWorkspace=useCallback(()=>setOpen(false),[]);
  const showWorkspace=()=>{onWorkspaceOpen?.();setMessage(null);setOpen('result');};
  if (evidenceVisible && open) setOpen(false);
  const {progress,startProgress}=useAiRequestProgress();
  const originRange=useRef<Range|null>(null);
  const targetSnapshot=state?.target;
  useLayoutEffect(()=>{
    if(!open) {originRange.current=null;return;}
    if(!originRange.current || !targetSnapshot || !window.CSS?.highlights || typeof Highlight==='undefined')return;
    const range=originRange.current;
    if(range.commonAncestorContainer.isConnected) CSS.highlights.set('malo-ai-origin',new Highlight(range));
    return ()=>{CSS.highlights.delete('malo-ai-origin');};
  },[open,targetSnapshot]);
  const [savingNote, setSavingNote] = useState(false),
    noteSaving = useRef(false);
  const requesting = [...tasks.values()].find(task=>task.phase==='requesting');
  useCloseActivity(!!requesting, t('等待回答'), t('关闭后停止接收，服务端可能仍在处理。'), requesting?.target.documentId);
  useCloseActivity(savingNote,t('保存笔记'),t('正在提交'),state?.target.documentId,true);
  useEffect(() => {
    if (!open || settingsOpen) return;
    let readingSurface: Element | null = null;
    let frame = 0;
    const selector = 'article.markdown-body,.visual-document,article.html-reader-body';
    const finish = (surface: Element | null) => {
      if (!surface) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const selection = window.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        if (!surface.contains(range.commonAncestorContainer)) return;
        const original = originRange.current;
        if (original && original.startContainer === range.startContainer && original.startOffset === range.startOffset &&
          original.endContainer === range.endContainer && original.endOffset === range.endOffset) return;
        hideWorkspace();
      });
    };
    const start = (event: PointerEvent) => {
      readingSurface = event.button === 0 && event.target instanceof Element ? event.target.closest(selector) : null;
    };
    const end = () => { finish(readingSurface); readingSurface = null; };
    const cancel = () => { readingSurface = null; };
    const key = (event: KeyboardEvent) => {
      if (event.shiftKey && /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(event.key) && event.target instanceof Element)
        finish(event.target.closest(selector));
    };
    document.addEventListener('pointerdown', start, true);
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('keyup', key, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', start, true);
      document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('keyup', key, true);
    };
  }, [open, settingsOpen, hideWorkspace]);
  const status = useWorkspaceService(!!open && !settingsOpen);
  const ready = !!status?.configured;
  const serviceKey=status?.config?imageServiceIdentity(status.config):undefined;
  const lastService=useRef<string>(undefined);
  useEffect(()=>{
    if(!serviceKey)return;
    if(lastService.current&&lastService.current!==serviceKey){
      setMessage({key:activeKey,text:t('服务或模型已变化，请重新核对发送范围。')});
      setTasks(previous=>{
        const next=new Map(previous);
        const held=previous.get(activeKey);
        if(held?.confirmImages)next.set(activeKey,{...held,confirmImages:false});
        return next;
      });
    }
    lastService.current=serviceKey;
  },[serviceKey,activeKey,t]);
  const [tools, setTools] = useState(getAiTools);
  useEffect(() => {
    const refresh = () => setTools(getAiTools());
    window.addEventListener(AI_TOOLS_CHANGED, refresh);
    return () => window.removeEventListener(AI_TOOLS_CHANGED, refresh);
  }, []);
  const [, refreshValidation] = useState(0);
  useEffect(() => {
    const refresh = () => refreshValidation((value) => value + 1);
    window.addEventListener('malo-ai-target-released', refresh);
    return () => window.removeEventListener('malo-ai-target-released', refresh);
  }, []);
  useEffect(() => {
    if (!open || !state?.result) return;
    const refresh = () => refreshValidation((value) => value + 1);
    document.addEventListener('compositionstart', refresh, true);
    document.addEventListener('compositionend', refresh, true);
    window.addEventListener('malo-editor-commands', refresh);
    return () => {
      document.removeEventListener('compositionstart', refresh, true);
      document.removeEventListener('compositionend', refresh, true);
      window.removeEventListener('malo-editor-commands', refresh);
    };
  }, [open, state?.result]);
  const latest = useRef(state),
    generation = useRef(0);
  const resultElement = useRef<HTMLDivElement>(null);
  const contentElement=useRef<HTMLDivElement>(null);
  const readOffsets=useRef(new WeakMap<AiSelectionTarget,number>());
  useLayoutEffect(() => {
    if (!open || settingsOpen || state?.phase!=='complete')return;
    const offset=readOffsets.current.get(state.target);
    const content=contentElement.current;
    if(offset!==undefined && content)content.scrollTop=offset;
    else resultElement.current?.scrollIntoView({block:'nearest'});
  }, [open,settingsOpen,state?.phase,state?.target]);
  const originScope=state?.target.scope;
  const preferredSide=state?.originViewId && viewIds
    ? viewIds.left===state.originViewId ? 'left' : 'right'
    : state?.originSide;
  const originSide=state ? currentPane(state.target.documentId,comparison,preferredSide) : undefined;
  const fullOrigin=originSide==='left'?'全文 · 左侧':originSide==='right'?'全文 · 右侧':'全文';
  const singleScope=originScope??null;
  const viewId=originSide && viewIds?.[originSide];
  const scope=useMemo(()=>({current:originSide ? document.querySelector<HTMLElement>(
    viewId ? `.compare-pane[data-view-id="${CSS.escape(viewId)}"]` : `.compare-pane[data-side="${originSide}"]`
  ) : singleScope}),[viewId,originSide,singleScope]);
  const wholeStage=useMemo(()=>({current:open && state?.target.wholeDocument?document.querySelector<HTMLElement>('.reading-stage'):null}),[state?.target.wholeDocument,open]);
  const panelAnchor=state?.target.wholeDocument?documentButtonId(state.target.documentId,originSide):state?.anchorId;
  useLayoutEffect(() => {
    latest.current = state;
  }, [state]);
  const cancel = () => {
    if(job.current?.key!==activeKey)return;
    const partial = job.current?.partial();
    const retained = job.current?.previous;
    generation.current++;
    job.current?.abort.abort();
    job.current = null;
    setState((previous) =>
      previous?.phase === 'requesting'
        ? retained && retained.action === previous.action ? {...retained,error:errors.cancelled} : { ...previous, priorResult:retained, phase: 'cancelled', result: partial ?? previous.result, error: errors.cancelled }
        : previous,
    );
  };
  useEffect(
    () => () => {
      generation.current++;
      job.current?.abort.abort();
      job.current = null;
    },
    [],
  );
  useEffect(() => {
    const close = () => {
      generation.current++;
      job.current?.abort.abort();
      job.current = null;
    };
    window.addEventListener('pagehide', close);
    return () => window.removeEventListener('pagehide', close);
  }, []);
  const run = async (action: AiToolId, compact = false, caption?:string, confirmImages=false) => {
    const held = latest.current;
    if (
      !held ||
      !ready ||
      job.current ||
      noteSaving.current ||
      !documentExists(held.target.documentId)
    )
      return;
    let current:State = {...held,action,actionLabel:caption??held.actionLabel,askDocument:!caption&&held.askDocument};
    if(held.adjustedText!==undefined&&!held.adjustedText.trim()){setNotice(t('请先保留要发送的文字。'));return;}
    if (current.target.wholeDocument) {
      if (current.target.reason()) {
        try {
          const target=current.captureDocument?.();
          if (!target || target.documentId!==current.target.documentId) {
            setNotice(t('无法读取这篇文档的最新正文。'));return;
          }
          current={...current,target,imageChoices:undefined,confirmImages:false};
          setState({...current,phase:'idle',priorResult:held.phase==='complete'?held:held.priorResult,result:'',error:''});
          setNotice(t('正文已变化，请核对新的发送范围。'));return;
        } catch (error) {
          setNotice(t(error instanceof Error?error.message:'无法读取这篇文档的最新正文。'));return;
        }
      }
      const figures=current.target.documentImages?.images;
      const needsChoice=!!figures?.length;
      if(needsChoice && !(confirmImages && current.confirmImages && current.reviewedService===serviceKey && current.action===held.action)) {
        const priorResult=held.phase==='complete' ? held : held.priorResult;
        setState({...current,priorResult,confirmImages:true,reviewedService:serviceKey,phase:'idle',error:'',result:'',coverage:[],undo:undefined,adopted:false,noteSaved:false});
        setNotice('');return;
      }
    }
    if (
      current.target.evidence &&
      originalEvidence &&
      !originalEvidence.current(current.target.evidence)
    ) {
      setNotice(t('原件来源版本已过期或缺失，原句与结果仍保留。'));
      return;
    }
    const id = ++generation.current,
      abort = new AbortController();
    const responseStarted = startProgress(status?.config ? getAiModelName(status.config) : undefined);
    let raw='', coverage:string[]=[];
    let render=(value:string,_partial:boolean)=>value;
    const previous=held.target.wholeDocument && held.phase==='complete' ? held : held.priorResult;
    current={...current,priorResult:undefined,skipped:false};
    job.current={id,key:activeKey,abort,previous,partial:()=>render(raw,true)};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush=()=>{
      timer=undefined;
      const text=render(raw,true);
      if (generation.current===id && !abort.signal.aborted) setState(previous=>
        previous?.phase==='requesting' ? {...previous,result:text} : previous);
    };
    setReview('closed');
    setNotice('');
    readOffsets.current.delete(current.target);
    setState({
      ...current,
      action,
      coverage:[], errorCode:undefined,confirmImages:false,
      actionLabel: current.actionLabel,
      phase: 'requesting',
      result: '',
      error: '',
      adopted: false,
      undo: undefined,
      noteSaved: false,
    });
    try {
      if (abort.signal.aborted) return;
      const tool=tools.find(item=>item.id===action);
      if(!tool)throw new Error('invalid-tool');
      const capture=current.target.documentImages;
      const plan=current.target.wholeDocument ? prepareDocumentContent(capture?.text ?? current.target.text,tool,!!current.target.documentMarkdown) : undefined;
      const config=status?.config;
      const choices:DocumentImageChoices=Object.fromEntries((capture?.images??[]).map(image=>[image.id,current.imageChoices?.[image.id]??{mode:'omit'}]));
      const media=capture?.images.length && config ? await prepareDocumentImages(capture,action,config,choices,abort.signal,t,tool.prompt).catch((error:Error)=>{throw Object.assign(error,{code:'image-preparation'});}) : undefined;
      if(abort.signal.aborted || id!==generation.current)return;
      if(current.target.wholeDocument && current.target.reason())throw Object.assign(new Error('source-changed'),{code:'source-changed'});
      coverage=media?.coverage??[];
      if(coverage.length)setState(prev=>prev?{...prev,coverage}:prev);
      render=(value,partial)=>{const restored=plan?.restore(value,partial)??value;if(!capture)return restored;
        try {return capture.restore(restored,partial);} catch(error){throw Object.assign(error instanceof Error?error:new Error(),{code:'document-structure-changed'});}};
      const notes=media?.notes.map(n=>JSON.stringify({image:n.id,line:n.line,text:n.text})).join('\n');
      const requestSource=plan?.text??current.adjustedText??current.target.text;
      const answer = await requestAiSelection(
        {
          action,
          structure: current.target.structure?.kind,
          question: action === 'explain' && (current.askDocument||!current.target.wholeDocument) ? current.structureQuestion : undefined,
          text: notes ? requestSource+'\n\n[图片范围、图注及已核对的识别文字。供理解上文，无需复述此清单]\n'+notes : requestSource,
          documentInstruction: plan?.instruction,
          documentImageInput: media?.images.length && config ? {config,images:media.images,tryUnknown:media.tryUnknown} : undefined,
          compact,
          scope: current.target.wholeDocument ? 'document' : 'selection',
        },
        abort.signal,
        responseStarted,
        delta => {
          if (job.current?.id !== id || abort.signal.aborted) return;
          raw += delta;
          if (!timer) timer = setTimeout(flush,100);
        },
      );
      if (generation.current !== id || abort.signal.aborted) return;
      raw=answer;
      if(plan && (!plan.matches(answer) || (capture && ['translate','rewrite','polish'].includes(action) && !capture.matches(plan.restore(answer),action==='rewrite'))))
        throw Object.assign(new Error('document-structure-changed'),{code:'document-structure-changed'});
      const result=render(answer,false);
      if (action==='summarize' && current.target.wholeDocument && !current.target.reason()) {
        setSummaries(previous=>new Map(previous).set(current.target.documentId,{source:current.target.text,text:result,coverage}));
      }
      const unread=presented.current!==activeKey;
      setState(previous=>previous?{...previous,phase:'complete',result,unread}:previous);
      if(unread)report?.(title(current.target.documentId)+' · '+t('AI 结果已就绪'));
    } catch (error) {
      if (generation.current !== id || abort.signal.aborted) return;
      const code =
        error instanceof Error && 'code' in error
          ? String(error.code)
          : 'unknown-outcome';
      const unread=presented.current!==activeKey;
      const errorText = code==='image-preparation' && error instanceof Error ? error.message :
        errors[code] ?? (code==='source-changed' ? '准备期间正文发生变化，请用最新正文重试。' : '请求未完成，请检查服务后再试。');
      setState(previous && previous.action===action && code!=='image-preparation' ? {...previous,unread,error:errorText} : {
        ...current,
        priorResult:previous,
        action,
        phase: 'failed',
        unread,
        result: render(raw,true),
        coverage, errorCode:code,
        error: errorText,
      });
      if(unread)report?.(title(current.target.documentId)+' · '+t('AI 请求未完成'));
    } finally {
      clearTimeout(timer);
      if (job.current?.id === id) job.current = null;
    }
  };
  const context = {
    open: (
      capture: () => AiSelectionTarget | null,
      anchorId: string,
      onQuestion?: () => void,
      pointerOrigin?: {rect:DOMRect;range:Range|null},
      documentId?:string,
    ) => {
      if(noteSaving.current)return;
      const anchor=document.getElementById(anchorId);
      const buttonRect=pointerOrigin?.rect??anchor?.getBoundingClientRect();
      if(documentId){
        const held=tasks.get(documentId);
        if(held && (held.phase!=='idle'||!held.target.reason())){
          const side=anchor?.closest<HTMLElement>('.compare-pane')?.dataset.side as Side|undefined;
          updateTask(documentId,previous=>previous?{...previous,anchorId,anchorRect:buttonRect,captureDocument:capture,originSide:side,originViewId:side && viewIds?.[side]}:previous);
          setReview('closed');setActiveKey(documentId);showWorkspace();return;
        }
      }else if(job.current?.key===selectionTask){
        setActiveKey(selectionTask);showWorkspace();
        setMessage({key:selectionTask,text:t('请先取消当前请求，再处理新选区。')});return;
      }
      const selection=window.getSelection();
      const range=pointerOrigin ? pointerOrigin.range : (selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null);
      let target;
      try {
        target = capture();
      } catch (error) {
        report?.(
          t(
            error instanceof Error
              ? error.message
              : '请重新选中文字后打开 AI。',
          ),
        );
        return;
      }
      if (!target) {
        report?.(t('请重新选中文字后打开 AI。'));
        return;
      }
      originRange.current=!target.wholeDocument && range && (!target.scope || target.scope.contains(range.commonAncestorContainer)) ? range : null;
      const key=target.wholeDocument?target.documentId:selectionTask;
      setReview('closed');setActiveKey(key);
      updateTask(key,{
        target,captureDocument:target.wholeDocument?capture:undefined,
        originSide:target.scope?.closest<HTMLElement>('.compare-pane')?.dataset.side as 'left'|'right'|undefined,
        originViewId:target.scope?.closest<HTMLElement>('.compare-pane')?.dataset.viewId,
        anchorId,
        anchorRect:buttonRect?.width ? buttonRect : range?.getBoundingClientRect(),
        selectionRect:originRange.current?.getBoundingClientRect(),
        action: null,
        actionLabel: '',
        onQuestion,
        phase: 'idle',
        result: '',
        error: '',
      });
      showWorkspace();
    },
    documentTask:(id:string)=>tasks.get(id),
    visibleDocument:open && state?.target.wholeDocument?state.target.documentId:undefined,
    visibleSide:originSide,
    hide:hideWorkspace,
  };
  const busyTask=Array.from(tasks).find(([key,task])=>key!==activeKey&&task.phase==='requesting')?.[1];
  const original = state?.target.evidence;
  const originalCurrent = !!original && !!originalEvidence?.current(original);
  const reason = state
    ? !documentExists(state.target.documentId)
      ? '原资料已关闭或移除，结果仍可复制。'
      : original && originalEvidence
        ? originalCurrent
          ? '原件文字仅支持辅助与引用笔记；修改请到校订稿。'
          : null
        : state.adopted
          ? (state.undo?.reason() ?? null)
          : state.target.reason()
    : null;
  const saveOriginalNote = async () => {
    const held = latest.current,
      evidence = held?.target.evidence;
    if (
      !held ||
      !evidence ||
      !originalEvidence ||
      noteSaving.current ||
      !originalEvidence.current(evidence)
    )
      return;
    noteSaving.current = true;
    setSavingNote(true);
    let ok = false;
    try {
      ok = await originalEvidence.saveNote({
        evidence,
        markdown: originalReadingNoteMarkdown(
          evidence,
          held.actionLabel,
          held.result,
        ),
      });
    } catch {
      /* Keep the fixed result available for an explicit retry. */
    } finally {
      noteSaving.current = false;
      setSavingNote(false);
    }
    if (
      latest.current?.target !== held.target ||
      latest.current.result !== held.result
    )
      return;
    if (ok)
      setState((previous) =>
        previous?.target === held.target
          ? { ...previous, noteSaved: true }
          : previous,
      );
    setNotice(
      t(
        ok
          ? '已保存带出处笔记；原件与稿件保持不变。'
          : '保存未完成，原件、稿件与结果仍保留。',
      ),
    );
  };
  const suggestion = state?.action === 'polish' || state?.action === 'rewrite';
  const target=state?.target, result=state?.result;
  const replacementReason = useMemo(
    () =>
      suggestion && result
        ? (target?.replacementReason?.(result) ?? null)
        : null,
    [suggestion, target, result],
  );
  const approve = (insert: boolean) => {
    if (!state || state.phase !== 'complete' || state.adopted || state.skipped || state.adjustedText!==undefined || reason) return;
    if (!insert && replacementReason) {
      setNotice(t(replacementReason));
      return;
    }
    if (!insert && state.result === state.target.text) {
      setNotice(t('建议与原文相同，无需替换。'));
      return;
    }
    const undo = insert
      ? state.target.insert?.(state.result)
      : state.target.replace?.(state.result);
    if (!undo) {
      setNotice(t('目标已变化或操作不适用，稿件保持原样。'));
      return;
    }
    setState({ ...state, adopted: true, undo });
    setNotice(t('已采纳到原稿，尚未保存。可一次撤销本次修改。'),true);
  };
  const resumeAnswer=(key:TaskKey,item:State)=>{
    if (noteSaving.current || tasks.get(key)?.target !== item.target) return;
    setReview('closed');
    setActiveKey(key);
    showWorkspace();
  };
  const background = Array.from(tasks).flatMap<WorkspaceTask>(([key,item]) => {
    if (key === visibleKey || item.phase === 'idle' && !item.structureQuestion && !item.confirmImages ||
        !documentIds.has(item.target.documentId) && item.phase !== 'requesting') return [];
    const id = item.target.documentId;
    const side = item.originViewId && viewIds
      ? (viewIds.left === item.originViewId ? 'left' : viewIds.right === item.originViewId ? 'right' : item.originSide) : item.originSide;
    const label = t(side === 'left' ? '左栏' : side === 'right' ? '右栏' : '本篇');
    const scopeLabel = t(item.target.wholeDocument ? '全文' : '选区');
    return [{
      key:'ai:'+(key === selectionTask ? 'selection:' : 'document:')+id,
      kind:'answer', documentId:id, side, name:t('返回回答'),
      description:scopeLabel + ' · ' + (item.actionLabel || t('AI 工作区')),
      rowTitle:item.askDocument && item.target.wholeDocument ? t('全文问答') : undefined,
      badge:item.unread && item.phase==='complete' ? t('未读') : undefined,
      origin:label + ' · ' + title(id),
      state:t(item.phase==='requesting' ? '等待回答' : item.phase==='failed' ? '未完成' :
        item.phase==='cancelled' ? '已停止' : item.phase==='idle' ? '待确认' : item.unread ? '新回答' : '已完成'),
      attention:item.phase === 'failed' ? 'error' : item.phase === 'requesting' ? 'busy' : item.unread ? 'fresh' : undefined,
      resume:()=>resumeAnswer(key,item),
    }];
  });
  return (
    <Context value={context}>
      <Summaries value={{items:summaries,hide:id=>setSummaryHidden(id,true),collapse:(id,collapsed)=>setSummaries(previous=>{
        const value=previous.get(id);
        return value && !!value.collapsed!==collapsed ? new Map(previous).set(id,{...value,collapsed}) : previous;
      })}}><TaskProvider tasks={[...background,...returnTasks]}>{children}</TaskProvider></Summaries>
      {review!=='closed' && state?.target.wholeDocument && state.result && renderReview && createPortal(renderReview({
        open:review==='reading', onClose:()=>{setReview('returned');showWorkspace();},onExit:()=>{setReview('closed');hideWorkspace();},operation:state.actionLabel,
        sessionKey:state.target,documentId:state.target.documentId, originSide, name:title(state.target.documentId), source:state.target.text, result:state.result,
        localPreview:state.target.documentImages?.localPreview, complete:state.phase==='complete', suggestion, apply:applyParagraph??(()=>false), t,
      }),document.querySelector('.reader-shell')??document.body)}
      {document.querySelector('.reader-shell') &&
        createPortal(
          <FloatingPanel
            open={!!open && !settingsOpen}
            onClose={hideWorkspace}
            title={
              <>
                <MaloIcon name="ai" /> {t(state?.target.wholeDocument?'全文 AI':'AI 工作区')}
              </>
            }
            headerActions={state?.target.wholeDocument?<button type="button" className="malo-answer-hide" aria-label={t('收起全文 AI')} onClick={hideWorkspace}><MaloIcon name="minimize"/></button>:undefined}
            subtitle={
              state
                ? `${title(state.target.documentId)} · ${t(state.target.wholeDocument?fullOrigin:state.target.origin)}`
                : undefined
            }
            anchorId={panelAnchor}
            anchorSnapshot={state?.target.wholeDocument?undefined:state?.selectionRect?.width ? state.selectionRect : state?.anchorRect}
            placement={state?.target.wholeDocument ? 'document-side' : state?.selectionRect?.width ? 'avoid-selection' : 'vertical'}
            scopeRef={state?.target.wholeDocument?wholeStage:scope}
            width={510}
            maxHeight={680}
            modalBelow={600}
            className={'selection-ai-panel ai-workspace-panel'+(state?.target.wholeDocument?' ai-document-sidebar':'')}
            adjustable={state?.target.wholeDocument?undefined:{
              move: t('移动工作区（方向键微调）'),
              resize: t('调整工作区大小（方向键微调）'),
            }}
            closeLabel={t('关闭 AI 结果')}
          >
            {state && (
              <>
                <div className="ai-workspace-bar">
                    <AiWorkspaceService
                      status={status}
                      t={t}
                      disabled={savingNote || state.phase === 'requesting'}
                      onSettings={() => onSettings(state.target.documentId,undefined,originSide)}
                    />
                    <button
                      type="button"
                      className="ai-manage-tools"
                      disabled={savingNote || state.phase === 'requesting'}
                      onClick={() => onSettings(state.target.documentId,'管理工具',originSide)}
                      aria-label={t('管理 AI 工具')}
                      title={t('管理 AI 工具')}
                    >
                      <SlidersHorizontal size={17} />
                    </button>
                  </div>
                <div className="ai-content" key={state.target.documentId} ref={contentElement} onScroll={event=>{
                  if (open && !settingsOpen && state.phase==='complete')readOffsets.current.set(state.target,event.currentTarget.scrollTop);
                }}>
                  {state.target.structure && <StructuredAiScope target={state.target} t={t} disabled={state.phase==='requesting'} onChange={next=>{
                    const scope = next.structure;
                    const clearAction = scope?.kind==='table' && (scope.rowHeaders || scope.columnHeaders) && (state.action==='polish' || state.action==='rewrite');
                    setState({...state,target:next,action:clearAction?null:state.action,actionLabel:clearAction?'':state.actionLabel,phase:'idle',result:'',error:'',undo:undefined,adopted:false});setNotice('');
                  }}/>}
                  {state.target.wholeDocument&&<div className="malo-document-scope">
                    {t('当前工作稿')} · {t(fullOrigin)} · {t(state.target.documentImages?.images.length?'图片需逐项选择':'不含图片')}
                  </div>}
                  <InputPreview key={state.anchorId+state.target.documentId} target={state.target} t={t} value={state.adjustedText}
                    onChange={state.phase==='idle'&&!state.target.wholeDocument&&!state.target.evidence&&!state.target.structure?
                      value=>setState({...state,adjustedText:value===state.target.text?undefined:value}):undefined}/>
                  {state.adjustedText!==undefined&&<p className="ai-status">{t('本次文字已调整，结果仅供参考。')}</p>}
                  {original && originalEvidence && (
                    <>
                      <details className="ai-original-source">
                        <summary>
                          {selectionAiSourceLabel(
                            original.materials[0],
                            original.fragments[0]?.location,
                            t,
                          )}
                        </summary>
                        <p>
                          {selectionAiSourceVersion(
                            original.materials[0],
                            original.fragments[0]?.location,
                            t,
                          )}
                        </p>
                      </details>
                      {!originalCurrent && (
                        <p className="ai-status">
                          {t('原件来源版本已过期或缺失，原句与结果仍保留。')}
                        </p>
                      )}
                      <div className="ai-action-row">
                        <Button
                          variant="outline"
                          disabled={
                            !originalCurrent ||
                            state.phase === 'requesting' ||
                            savingNote
                          }
                          onClick={() => {
                            if (
                              originalEvidence.question(
                                original,
                                state.anchorId,
                              )
                            )
                              setOpen(false);
                            else
                              setNotice(
                                t('无法准备本次原件选区，请回原页重新选择。'),
                              );
                          }}
                        >
                          <MessageCircleQuestion size={15} />{' '}
                          {t('按所选原文问答')}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={!originalCurrent || savingNote}
                          onClick={() => {
                            void originalEvidence
                              .locate(original)
                              .then((ok) => {
                                if (ok) setOpen(false);
                                else
                                  setNotice(
                                    t('原位置无法可靠定位，原句仍保留。'),
                                  );
                              })
                              .catch(() =>
                                setNotice(
                                  t('原位置无法可靠定位，原句仍保留。'),
                                ),
                              );
                          }}
                        >
                          {t('回到所选原页')}
                        </Button>
                      </div>
                    </>
                  )}
                  {state.phase !== 'requesting' && <fieldset
                    className="ai-tool-grid"
                    aria-label={t('AI 操作')}
                  >
                    {tools.map((tool) => {
                      const builtin = Object.hasOwn(icons, tool.id);
                      const Icon = builtin
                        ? icons[tool.id as AiAction]
                        : WandSparkles;
                      const structure=state.target.structure;
                      const limited=structure && !(structure.kind==='table' && structure.part==='cell-text' && !structure.rowHeaders && !structure.columnHeaders);
                      if (structure && ['code','formula','mermaid'].includes(structure.kind) && tool.id==='translate') return null;
                      if (limited && (tool.id==='polish'||tool.id==='rewrite')) return null;
                      const explain=structure ? ({table:'说明表格内容',code:'解释代码',formula:'说明公式',mermaid:'说明流程',mixed:'解释选中内容'} as const)[structure.kind] : null;
                      const caption=state.target.wholeDocument && builtin ? documentLabels[tool.id as AiAction] :
                        tool.id==='explain' && explain ? explain : builtin ? shortLabels[tool.id as AiAction] : tool.label;
                      const name = builtin ? t(caption) : caption;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          aria-pressed={state.action === tool.id&&!state.askDocument}
                          disabled={
                            !ready || savingNote || (state.target.wholeDocument && (!!busyTask || (state.action===tool.id && !state.askDocument && (state.phase==='complete' || state.confirmImages)))) ||
                            (!!original && !originalCurrent)
                          }
                          onClick={() => {
                            if(state.target.wholeDocument && ready) {
                              void run(tool.id,false,caption);
                              return;
                            }
                            if (state.action === tool.id) return;
                            setState({
                              ...state,
                              coverage:[],errorCode:undefined,imageChoices:undefined,action: tool.id,skipped:false,
                              actionLabel: caption,
                              phase: 'idle',
                              result: '',
                              error: '',
                              undo: undefined,
                              adopted: false,
                              noteSaved: false,
                            });
                            setNotice('');
                          }}
                        >
                          <Icon size={19} strokeWidth={1.65} />
                          <span>{name}</span>
                        </button>
                      );
                    })}
                    {state.target.wholeDocument&&<button type="button" aria-pressed={!!state.askDocument}
                      disabled={!ready||savingNote||!!busyTask} onClick={()=>{
                        setState({...state,action:'explain',actionLabel:'提问',askDocument:true,phase:'idle',confirmImages:false,
                          result:'',error:'',priorResult:state.phase==='complete'?state:state.priorResult});
                        setNotice('');
                      }}><MessageCircleQuestion size={18}/>{t('提问')}</button>}
                    {state.onQuestion && (
                      <button
                        type="button"
                        disabled={savingNote}
                        onClick={() => {
                          state.onQuestion?.();
                          setOpen(false);
                        }}
                      >
                        <MessageCircleQuestion size={19} />
                        {t('问这段')}
                      </button>
                    )}
                  </fieldset>}
                  {state.target.documentImages?.images.length && (state.phase==='idle' || state.phase==='failed' && state.errorCode==='image-preparation') ? <Suspense fallback={null}><DocumentImageScope
                    capture={state.target.documentImages} action={state.action??'summarize'} prompt={tools.find(tool=>tool.id===state.action)?.prompt} config={status?.config??null}
                    choices={state.imageChoices??{}} onChange={imageChoices=>setState({...state,imageChoices})} t={t}
                    needsChoice={state.confirmImages || state.errorCode==='image-preparation'}/></Suspense> : null}
                  <ImageCoverage entries={state.coverage} t={t}/>
                  {state.phase==='idle' && (!state.target.wholeDocument||state.askDocument) && state.action==='explain' &&
                    <input className="ai-structure-question" type="text" maxLength={500} value={state.structureQuestion ?? ''}
                      aria-label={t(state.askDocument?'就全文提问':'就所选内容提问')} placeholder={t('想了解哪一点？（可选）')}
                      onChange={event=>setState({...state,structureQuestion:event.target.value})}/>}
                  {open && state.phase === 'requesting' && progress && (
                    <AiRequestStatus {...progress} task={t(state.actionLabel)} t={t} />
                  )}
                  {state.result && <div className="ai-result-heading"><strong>{t(state.actionLabel)}</strong>
                    {state.target.wholeDocument && reason && state.phase==='complete' && <span className="ai-result-version">{t(reason)}</span>}
                    {state.target.wholeDocument && state.action==='summarize' && summaries.get(state.target.documentId)?.hidden && <Button variant="outline" onClick={()=>setSummaryHidden(state.target.documentId,false)}>{t('在正文显示概括')}</Button>}
                    {state.target.wholeDocument && (state.phase==='complete' || state.phase==='requesting') && (suggestion || state.action==='translate') && <Button variant="outline"
                      onClick={()=>{hideWorkspace();setReview('reading');}}><Columns2 size={15}/>{t(suggestion?'对照修改':'对照阅读')}</Button>}
                  </div>}
                  {state.target.wholeDocument && state.result && state.phase==='complete' && reason && ready && state.action && documentExists(state.target.documentId) &&
                    <Button className="ai-refresh-document" variant="outline" disabled={!!busyTask} onClick={()=>{if(state.action)void run(state.action);}}>
                      {t(({explain:'用最新正文解释',translate:'用最新正文翻译',summarize:'用最新正文概括',polish:'用最新正文润色',rewrite:'用最新正文重写'} as Record<string,string>)[state.action]??'用最新正文重新生成')}
                    </Button>}
                  {state.error && (
                    <p role="alert" className="ai-status">
                      {t(state.error)}
                    </p>
                  )}
                  {state.result && (
                    <div
                      className="ai-result"
                      ref={resultElement}
                      aria-label={t(suggestion ? '建议稿' : 'AI 阅读结果')}
                    >
                      <Suspense fallback={null}>
                        <AiMarkdown text={state.result} localPreview={state.target.documentImages?.localPreview} />
                      </Suspense>
                    </div>
                  )}
                  {suggestion && !state.target.wholeDocument && state.phase === 'complete' && state.result && (
                    <AiTextChanges
                      before={state.target.text}
                      after={state.result}
                      t={t}
                    />
                  )}
                  {suggestion &&
                    ((!state.target.wholeDocument && reason) || replacementReason) &&
                    state.result && (
                      <output className="ai-status">
                        {t(reason || replacementReason!)}
                      </output>
                    )}
                </div>
                <div className="ai-footer">
                  {notice && <output className="ai-status">{notice}</output>}
                  {status===null&&<span className="ai-scope">{t('无法读取 AI 配置')}</span>}
                  {status && !ready && (
                    <span className="ai-scope">
                      {t('配置后即可使用，当前内容尚未发送。')}
                    </span>
                  )}
                  {busyTask && ready && state.phase!=='complete' && <output className="ai-status">{title(busyTask.target.documentId)} · {t('完成当前请求后可发送。')}</output>}
                  {state.action && state.phase === 'idle' && ready && (!state.target.wholeDocument || state.confirmImages || state.askDocument) && (
                    <Button
                      disabled={
                        savingNote || !!busyTask || (state.askDocument&&!state.structureQuestion?.trim()) ||
                        !documentExists(state.target.documentId) ||
                        !tools.some((tool) => tool.id === state.action) ||
                        (!!original && !originalCurrent)
                      }
                      onClick={() => {if(state.action)void run(state.action,false,undefined,true);}}
                    >
                      {state.target.wholeDocument ? t(state.confirmImages?'按此图片范围继续':'发送全文与问题') : t('发送选区')+' · '+t(state.actionLabel)}
                    </Button>
                  )}
                  {state.priorResult && <Button variant="ghost" onClick={()=>{
                    if(state.priorResult)setState(state.priorResult);
                  }}>{t('返回上次结果')}</Button>}
                  {state.phase === 'requesting' && (
                    <>
                      <Button onClick={() => {
                        hideWorkspace();
                        requestAnimationFrame(() => {
                          const trigger=panelAnchor?document.getElementById(panelAnchor):null;
                          if(trigger?.getClientRects().length)trigger.focus({preventScroll:true});
                        });
                      }}>{t('继续阅读')}</Button>
                      <Button variant="outline" onClick={cancel}>{t('取消请求')}</Button>
                    </>
                  )}
                  {ready && state.phase==='failed' && state.action && ['model-output-limit','stream-byte-limit','response-byte-limit','response-too-large'].includes(state.errorCode??'') && <Button disabled={!!busyTask} onClick={()=>{if(state.action)void run(state.action,true);}}>{t('请求精简回复')}</Button>}
                  {ready &&
                    (state.phase === 'failed' ||
                      state.phase === 'cancelled') && (
                      <Button
                        variant="outline" disabled={!!busyTask}
                        onClick={() => {if(state.action)void run(state.action);}}
                      >
                        {t(
                          state.target.wholeDocument
                            ? '确认重新发送全文'
                            : '确认重新发送原选区',
                        )}
                      </Button>
                    )}
                  {(state.phase==='failed' || state.phase==='cancelled') && state.result && <Button variant="outline" onClick={()=>void copyResult(state.result)}>{t('复制已收到的文字')}</Button>}
                  {state.phase === 'complete' && (
                    <>
                      {original && originalEvidence && (
                        <Button
                          variant="outline"
                          disabled={
                            !originalCurrent || !!state.noteSaved || savingNote
                          }
                          onClick={() => void saveOriginalNote()}
                        >
                          {t(
                            state.noteSaved
                              ? '带出处笔记已保存'
                              : savingNote
                                ? '正在保存带出处笔记…'
                                : '保存带出处笔记',
                          )}
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        onClick={() => void copyResult(state.result,true)}
                      >
                        {t('复制结果')}
                      </Button>
                      {state.target.saveDraft && (
                        <Button
                          disabled={savingNote || !!state.noteSaved}
                          onClick={async () => {
                            if (noteSaving.current || !state.target.saveDraft)
                              return;
                            noteSaving.current = true;
                            setSavingNote(true);
                            try {
                              const ok = await state.target.saveDraft(
                                state.result,
                              );
                              if (ok)
                                setState((s) =>
                                  s?.target === state.target
                                    ? { ...s, noteSaved: true }
                                    : s,
                                );
                              setNotice(
                                t(
                                  ok
                                    ? '结果已保存到资料库。'
                                    : '保存未完成，结果仍保留。',
                                ),
                              );
                            } catch {
                              setNotice(t('保存未完成，结果仍保留。'));
                            } finally {
                              noteSaving.current = false;
                              setSavingNote(false);
                            }
                          }}
                        >
                          {t(state.noteSaved ? '已保存副本' : '保存为独立副本')}
                        </Button>
                      )}
                      {suggestion &&
                        !state.adopted &&
                        !original &&
                        state.adjustedText===undefined&&!state.skipped&&(state.target.replace || state.target.insert) && (
                          <>
                            <Button
                              disabled={
                                !!reason ||
                                !!replacementReason ||
                                !state.target.replace ||
                                state.result === state.target.text
                              }
                              onClick={() => approve(false)}
                              title={
                                replacementReason
                                  ? t(replacementReason)
                                  : undefined
                              }
                            >
                              {t('审批并替换原选区')}
                            </Button>
                            <Button
                              variant="outline"
                              disabled={!!reason || !state.target.insert}
                              title={t(
                                state.target.insert
                                  ? '插入到发起选区所在文字块之后。'
                                  : '此范围没有可靠的新段落位置，请复制结果或在正文中重新选择。',
                              )}
                              onClick={() => approve(true)}
                            >
                              {t('插入原段落之后')}
                            </Button>
                            <Button variant="ghost" onClick={()=>setState({...state,skipped:true})}>{t('排除')}</Button>
                          </>
                        )}
                      {state.skipped&&<Button variant="ghost" onClick={()=>setState({...state,skipped:false})}>{t('恢复建议')}</Button>}
                      {state.adopted && state.undo && (
                        <Button
                          variant="outline"
                          disabled={!!reason}
                          onClick={() => {
                            if (state.undo?.undo()) {
                              setState({ ...state, undo: undefined });
                              setNotice(t('本次修改已撤销。'),true);
                            } else
                              setNotice(t('无法直接撤销，请使用文档撤销。'));
                          }}
                        >
                          {t('撤销本次采纳')}
                        </Button>
                      )}
                      {state.target.saveNote && (
                        <Button
                          variant="outline"
                          disabled={state.noteSaved}
                          onClick={() => {
                            if (state.noteSaved || latest.current !== state) return;
                            if (
                              state.target.saveNote?.(
                                `AI ${state.actionLabel}\n\n${state.result}`,
                              )
                            ) {
                              // A second activation can arrive before React disables the button.
                              const saved = { ...state, noteSaved: true };
                              latest.current = saved;
                              setState(saved);
                              setNotice(t('已保存为带原句引用的批注。'),true);
                            } else
                              setNotice(
                                t('原范围已变化，结果可复制；请重新核对引用。'),
                              );
                          }}
                        >
                          {t(state.noteSaved ? '批注已保存' : '保存为批注')}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </FloatingPanel>,
          document.querySelector('.reader-shell')!,
        )}
    </Context>
  );
}
export function AiSelectionButton({
  documentId,
  capture,
  t,
  onQuestion,
}: {
  documentId: string;
  capture?: () => AiSelectionTarget | null;
  t: (text: string) => string;
  onQuestion?: (anchorId: string) => void;
}) {
  const context = useContext(Context),
    id = useId();
  const pointerOrigin=useRef<{rect:DOMRect;range:Range|null}|undefined>(undefined);
  if (!context) return null;
  const getTarget = capture ?? (() => captureAiSelection(documentId));
  return (
    <button
      id={id}
      type="button"
      title={t('选区 AI')}
      aria-label={t('选区 AI')}
      onPointerDown={event=>{
        const selection=window.getSelection();
        pointerOrigin.current={rect:event.currentTarget.getBoundingClientRect(),range:selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null};
      }}
      onPointerCancel={()=>{pointerOrigin.current=undefined;}}
      onMouseDown={(event) => event.preventDefault()}
      onClick={event=>{
        context.open(
          getTarget,
          id,
          onQuestion ? () => onQuestion(id) : undefined,
          event.detail ? pointerOrigin.current : undefined,
        );
        pointerOrigin.current=undefined;
      }}
    >
      <MaloIcon name="selectionAI" />
    </button>
  );
}
export function AiDocumentButton({
  capture,side,
  documentId,
  t,
}: {
  capture: () => AiSelectionTarget | null;
  side?:Side;
  documentId: string;
  t: (value: string) => string;
}) {
  const context=useContext(Context),id=documentButtonId(documentId,side);
  const task=context?.documentTask(documentId);
  const waiting=task?.phase==='requesting',failed=task?.phase==='failed'&&!!task.unread,unread=!!task?.unread;
  const visible=context?.visibleDocument===documentId && context.visibleSide===side;
  const local = useLocalTasks().find(task => task.key==='ai:document:'+documentId && task.side===side);
  const label=!visible && local ? local.name : t(visible?'收起全文 AI':waiting?'查看 AI 进度':failed?'查看 AI 请求':unread?'查看 AI 结果':'全文 AI');
  const inTitle=useTitleTask('ai:document:'+documentId);
  const Icon=waiting?Clock3:failed?CircleAlert:unread?CircleCheck:Sparkles;
  return (
    <button
      id={id}
      type="button"
      className="ai-document-trigger"
      data-ai-document={documentId}
      title={label}
      aria-label={label}
      aria-expanded={visible}
      data-local-return={!!local}
      onClick={() => visible ? context?.hide() : local ? local.resume() : context?.open(capture,id,undefined,undefined,documentId)}
    >
      {local ? <MaloIcon name="returnAI"/> : inTitle || Icon === Sparkles ? <MaloIcon name="ai"/> : <Icon size={16} aria-hidden="true" />}
      <span>{inTitle?t('全文 AI'):label}</span>
    </button>
  );
}
