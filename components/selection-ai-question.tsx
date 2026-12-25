import { useCloseActivity } from './close-activities';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { FloatingPanel } from './floating-panel';
import { Button } from './ui/button';
import { requestAiEvidence } from '@/lib/ai-service';
import { getAiModelName } from '@/lib/ai-providers';
import { AiRequestStatus, useAiRequestProgress } from './ai-request-status';
import { AiWorkspaceService, useWorkspaceService } from './ai-workspace-service';
import { AiMark } from './ai-mark';
import { SelectionAiDataPanel, type SelectionAiDataBindings } from './selection-ai-data';
import { ArrowUp, ChevronDown, NotebookPen } from 'lucide-react';
import { MaloIcon } from './malo-icon';
import { AnswerReferenceMarker } from './answer-reference-marker';
import { AnswerWithSources } from './evidence-answer';
import { SelectionAiEvidenceScope, type SelectionAiCitationTarget } from './selection-ai-citations';
import { EVIDENCE_LIMITS, evidenceAvailability, normalizeEvidenceSnapshot,
  type EvidenceSnapshot, type EvidenceVersion } from '@/lib/selection-ai-evidence';
import { createEvidenceQuestion, evidenceAnswerMarkdown, requestEvidenceAnswer, type EvidenceAnswer,
  type EvidenceQuestionRequest } from '@/lib/selection-ai-question';
import './selection-ai.css';
import './selection-ai-evidence.css';
import type { EvidenceCollectionBindings } from '@/lib/selection-ai-collection';

export type SelectionAiQuestionSession = { id: string; evidence: EvidenceSnapshot; anchorId?: string; originDocumentId?: string;
  initialQuestion?: string; initialAllowGeneralKnowledge?: boolean; prior?:{request:EvidenceQuestionRequest;answer:EvidenceAnswer} };
type Props = SelectionAiDataBindings & {
  session: SelectionAiQuestionSession;
  localSources?:readonly import('@/lib/library-evidence-session').LibraryEvidenceVersion[];
  open: boolean;
  scopeRef?: RefObject<HTMLElement | null>;
  t: (text: string) => string;
  currentVersion: (documentId: string) => EvidenceVersion | null;
  onLocate: (target: SelectionAiCitationTarget) => boolean | Promise<boolean>;
  onDismiss: () => void;
  onEnd?: () => void;
  onChooseMaterials?: () => void;
  onReturnFromCitation?: () => void;
  onSettings: (documentId: string) => void;
  /** Owner rechecks versions and performs its existing CAS/save barrier; never modify source text. */
  onSaveNote?: (input: { request: EvidenceQuestionRequest; answer: EvidenceAnswer; markdown: string }) => Promise<boolean>;
  transport?: (input: EvidenceQuestionRequest, signal: AbortSignal, onResponseStarted?: () => void) => Promise<string>;
  evidenceCollection?: EvidenceCollectionBindings;
};
const errorMessages: Record<string, string> = {
  'request-too-large':'发送内容过大，请缩小范围并保留问题。',
  'model-output-limit':'回答不完整，已停止接收，请缩小问题后重试。',
  'config-missing': '请先配置 AI 服务。',
  cancelled: '已停止接收结果。服务可能已处理请求，请确认后再发送。',
  timeout: '等待超时，服务的处理状态未知。重发可能产生额外费用。',
  'unknown-outcome': '连接中断，服务的处理状态未知。重发可能产生额外费用。',
  'invalid-evidence-answer': '回答含无效引用或格式，本次结果未采用。请核对服务后明确重试。',
  rejected: '服务拒绝请求，请检查凭据、模型或服务额度。',
  busy: '已有 AI 请求正在处理，请先结束该请求。',
};

/** A new session remounts the task and cancels its old owner; hide/reopen preserves the same result. */
export function SelectionAiQuestionPanel(props: Props) {
  return <QuestionToolsSession key={props.session.id} {...props} />;
}
function QuestionToolsSession(props: Props) {
  const [mode, setMode] = useState<'extract-fields' | 'suggest-metadata' | null>(null);
  type Tool={task:'extract-fields'|'suggest-metadata';evidence:EvidenceSnapshot};
  const [visited,setVisited]=useState<Tool[]>([]);
  const openData = (task:Tool['task'],evidence:EvidenceSnapshot) => {
    setVisited(previous=>previous.some(value=>value.task===task)?previous:[...previous,{task,evidence}]);
    setMode(task);
  };
  const material = props.session.evidence.materials[0];
  const metadataReady = props.session.evidence.materials.length === 1 && !!props.originalMetadata && !!props.currentMetadata && !!props.onApplyMetadata
    && props.originalMetadata.documentId === material.documentId && props.originalMetadata.revision === material.revision;
  return <>
    {props.onReturnFromCitation && <Button variant="ghost" className="ai-citation-return" onClick={props.onReturnFromCitation}>
      <MaloIcon name="back" size={15}/>{props.t('回到回答')}
    </Button>}
    <QuestionSession {...props} evidenceCollection={visited.length?undefined:props.evidenceCollection} open={props.open && mode === null} frozen={!!visited.length} onExtract={scope => openData('extract-fields',scope)}
      onMetadata={metadataReady ? scope => openData('suggest-metadata',scope) : undefined} />
    {visited.map(({task,evidence}) => <SelectionAiDataPanel key={task} {...props} evidence={evidence} mode={task} open={props.open && mode === task}
      anchorId={props.session.anchorId} onBack={() => setMode(null)}
      onConfigure={() => props.onSettings(props.session.originDocumentId ?? material.documentId)} />)}
  </>;
}
function QuestionSession({ session, localSources, open, scopeRef, t, currentVersion, onLocate, onDismiss, onSettings, onSaveNote, transport, evidenceCollection,
  onChooseMaterials, onEnd, onReturnFromCitation, frozen, onExtract, onMetadata }: Props & {
    frozen:boolean; onExtract:(scope:EvidenceSnapshot)=>void;onMetadata?:(scope:EvidenceSnapshot)=>void }) {
  const [evidence] = useState(() => createEvidenceQuestion('准备问题', session.evidence).evidence);
  const [selected,check]=useState(()=>new Set(evidence.fragments.map(item=>item.id)));
  const scope=useMemo(()=>{
    if(!selected.size)return null;
    const fragments=evidence.fragments.filter(item=>selected.has(item.id));
    const materials=evidence.materials.filter(item=>fragments.some(f=>f.documentId===item.documentId));
    return normalizeEvidenceSnapshot({schema:1,materials,fragments});
  },[evidence,selected]);
  const [preview,setPreview]=useState(true), [followUp,setFollowUp]=useState('');
  const returnCitation=useRef<number|null>(null);
  const [citation,setCitation]=useState<{n:number;quote:string}>(),[endConfirm,setEndConfirm]=useState(false);
  const service=useWorkspaceService(open && !transport);
  const readiness=transport?'ready':service===undefined?'checking':service===null?'unavailable':service.configured?'ready':'missing';
  const [question, setQuestion] = useState(session.initialQuestion??''), [allowGeneral, setAllowGeneral] = useState(session.initialAllowGeneralKnowledge??false);
  const [phase, setPhase] = useState<'idle' | 'requesting' | 'complete' | 'failed' | 'cancelled'>('idle');
  const { progress, startProgress } = useAiRequestProgress();
  const [answer, setAnswer] = useState<EvidenceAnswer | null>(session.prior?.answer??null), [request, setRequest] = useState<EvidenceQuestionRequest | null>(session.prior?.request??null);
  const [attempt, setAttempt] = useState<EvidenceQuestionRequest | null>(null);
  const [notice, setNotice] = useState(''), [saving, setSaving] = useState(false);
  useCloseActivity(phase==='requesting',t('资料问答'),t('关闭后停止接收，服务端可能仍在处理。'),session.originDocumentId);
  useCloseActivity(saving,t('保存笔记'),t('正在提交'),session.originDocumentId,true);
  const job = useRef<AbortController | null>(null), generation = useRef(0), mounted = useRef(true);
  const resultElement = useRef<HTMLDivElement>(null);
  const questionElement = useRef<HTMLTextAreaElement>(null);
  const questionId = useId();
  const scroll=useRef(0);
  const lastService=useRef<string|undefined>(undefined);
  const configuration=service?.config;
  useEffect(()=>{
    if(!configuration)return;
    const key=JSON.stringify([configuration.providerId,configuration.endpoint,configuration.model]);
    if(lastService.current&&lastService.current!==key) {
      setPreview(true);
      setNotice('服务或模型已变化，请重新核对发送范围。');
    }
    lastService.current=key;
  },[configuration]);
  useLayoutEffect(()=>{
    const target=resultElement.current?.parentElement;
    if(!open||!target||preview)return;
    target.scrollTop=scroll.current;
    if(returnCitation.current!==null&&!onReturnFromCitation) {
      const key=resultElement.current?.querySelector<HTMLElement>('[data-evidence-number="'+returnCitation.current+'"]');
      key?.focus({preventScroll:true});
      returnCitation.current=null;
    }
  },[open,citation,preview,onReturnFromCitation]);
  useEffect(() => {
    mounted.current = true;
    const dispose = () => { generation.current++; job.current?.abort(); job.current = null; };
    window.addEventListener('pagehide', dispose);
    return () => { mounted.current = false; dispose(); window.removeEventListener('pagehide', dispose); };
  }, []);
  const cancel = () => {
    if (!job.current) return;
    generation.current++; job.current.abort(); job.current = null;
    setPhase('cancelled'); setNotice(errorMessages.cancelled);
  };
  const run = async (retry?: EvidenceQuestionRequest) => {
    if (readiness !== 'ready' || job.current || saving || evidenceCollection?.pending) return;
    if(!retry&&(!scope||!question.trim()))return;
    const next = retry ?? createEvidenceQuestion(question, scope!, allowGeneral);
    if (next.evidence.materials.some(material => evidenceAvailability(material, currentVersion(material.documentId)) !== 'current')) {
      setNotice('资料版本已变化或缺失，请从原资料重新准备片段。'); return;
    }
    const controller = new AbortController(), id = ++generation.current;
    job.current = controller; setAttempt(next); setNotice(''); setPhase('requesting');
    const receiving = startProgress(service?.config ? getAiModelName(service.config) : undefined);
    try {
      const send: NonNullable<Props['transport']> = transport ?? requestAiEvidence;
      const result = await requestEvidenceAnswer(next, controller.signal, (input, signal) => send(input, signal, receiving));
      if (id !== generation.current || controller.signal.aborted || !mounted.current) return;
      scroll.current=0;returnCitation.current=null;setCitation(undefined);setRequest(next);setAnswer(result);setPhase('complete');
      setPreview(false);setFollowUp('');
    } catch (error) {
      if (id !== generation.current || controller.signal.aborted || !mounted.current) return;
      const code = error instanceof Error && 'code' in error ? String(error.code) : error instanceof Error ? error.message : '';
      setPhase('failed'); setNotice(errorMessages[code] ?? '请求未完成，请检查服务后再试。');
    } finally { if (job.current === controller) job.current = null; }
  };
  const working=phase==='requesting',disabled=working||saving||!!evidenceCollection?.pending;
  const invalid=(snapshot:EvidenceSnapshot|null)=>snapshot?.materials.some(item=>evidenceAvailability(item,currentVersion(item.documentId))!=='current');
  const stale=invalid(scope),resultStale=invalid(request?.evidence??null);
  const configure = () => onSettings(session.originDocumentId ?? evidence.materials[0].documentId);
  const count=scope?.fragments.length??0;
  const summary=(snapshot:EvidenceSnapshot|null)=>[snapshot?.materials.length??0,t('篇'),'·',snapshot?.fragments.length??0,t('段')].join(' ');
  const goPreview=(follow=false)=>{
    scroll.current=resultElement.current?.parentElement?.scrollTop??0;
    if(follow)setQuestion(followUp);
    requestAnimationFrame(()=>{questionElement.current?.focus({preventScroll:true});if(!follow)questionElement.current?.select();});
    if(!follow&&request)setQuestion(request.question);
    setNotice('');setPreview(true);
  };
  const goAnswer=()=>{
    if(request){setQuestion(request.question);setAllowGeneral(request.allowGeneralKnowledge);setAttempt(request);}
    setPhase('complete');setPreview(false);setNotice('');
  };
  const prior=answer&&request?{answer,request}:undefined;
  const beginAdd=(library:boolean)=>{
    if(!evidenceCollection?.request({question,allowGeneralKnowledge:allowGeneral,prior})){
      setNotice('无法添加资料，请核对当前范围和阅读状态。');
    }else if(library)onChooseMaterials?.();
  };
  const locate=async(target:SelectionAiCitationTarget,n:number)=>{
    scroll.current=resultElement.current?.parentElement?.scrollTop??0;
    try{
      if(await onLocate(target)){
        setNotice('');returnCitation.current=n;setCitation({n,quote:target.quote});return true;
      }
    }catch{/* A version can disappear while another tab is opening. */}
    setNotice('原位置无法可靠定位，原句仍保留。');return false;
  };
  return <>
    {citation&&onReturnFromCitation&&<AnswerReferenceMarker number={citation.n} quote={citation.quote}/>}
    <FloatingPanel open={open} onClose={onDismiss} title={<><AiMark/>{t('问所选资料')}</>}
    headerActions={<>
      <button className="malo-answer-count" type="button" aria-label={t('检查或调整所选资料')+' · '+summary(preview?scope:request?.evidence??null)}
        aria-expanded={preview} disabled={working||!answer} onClick={()=>preview?goAnswer():goPreview()}>
        {summary(preview?scope:request?.evidence??null)}{answer&&<ChevronDown size={14}/>}
      </button>
      <button type="button" className="malo-answer-hide" aria-label={t('收起问答')} onClick={onDismiss}><MaloIcon name="minimize"/></button>
    </>}
    anchorId={session.anchorId} scopeRef={scopeRef} width={480} maxHeight={760} modalBelow={600} placement="document-side"
    className="selection-ai-panel selection-ai-question-panel malo-question" closeLabel={t('关闭 AI 结果')}>
    <div className="ai-content">
      {preview&&<>
        <div className="malo-preview-title"><strong>{t('发送预览')}</strong>
          <small>{scope?.fragments.reduce((total,item)=>total+item.quote.length,0)??0} / 12,000</small></div>
        <SelectionAiEvidenceScope evidence={evidence} t={t} selected={selected}
          onToggle={disabled||frozen?undefined:id=>check(before=>{
            const next=new Set(before);if(!next.delete(id))next.add(id);return next;
          })}
          onRemove={evidence.fragments.length > 1 && evidenceCollection?.remove && !disabled && !attempt && selected.size===evidence.fragments.length
            ? (documentId,fragmentId) => {
              if (!evidenceCollection.remove?.(documentId, {question, allowGeneralKnowledge: allowGeneral, prior}, fragmentId)) setNotice('无法移出资料，请核对当前范围。');
            }:undefined} />
        {evidenceCollection&&!working&&<div className="ai-action-row">
          {evidenceCollection.pending?<><output>{t('请选择新的片段，取消会保留当前范围。')}</output>
            <Button variant="outline" onClick={evidenceCollection.cancel}>{t('取消添加资料')}</Button></>:<>
            <Button variant="ghost" disabled={stale||saving||selected.size!==evidence.fragments.length||count>=EVIDENCE_LIMITS.fragments}
              onClick={()=>beginAdd(false)}>{t('添加片段')}</Button>
            {onChooseMaterials&&<Button variant="ghost" disabled={stale||saving||selected.size!==evidence.fragments.length||count>=EVIDENCE_LIMITS.fragments}
              onClick={()=>beginAdd(true)}>{t('从资料库添加')}</Button>}
          </>}
        </div>}
        <label className="ai-general-option"><input type="checkbox" checked={allowGeneral} disabled={disabled}
          onChange={event => setAllowGeneral(event.target.checked)} />{t('允许单列一般知识（不作为资料依据）')}</label>
        <div className="ai-action-row">
          <Button variant="outline" disabled={disabled||!scope} onClick={()=>scope&&onExtract(scope)}>{t('提取字段与表格')}</Button>
          {onMetadata&&<Button variant="outline" disabled={disabled||!scope} onClick={()=>scope&&onMetadata(scope)}>{t('整理资料信息')}</Button>}
        </div>
        {onEnd&&<div className="ai-action-row">
          {endConfirm?<><Button variant="ghost" onClick={()=>setEndConfirm(false)}>{t('取消')}</Button>
            <Button variant="outline" disabled={disabled} onClick={onEnd}>{t('结束问答并清除本次结果')}</Button></>:
            <Button variant="ghost" disabled={disabled} onClick={()=>setEndConfirm(true)}>{t('结束问答')}</Button>}
        </div>}
      </>}
      {answer&&request&&<div className="ai-question-answer" hidden={preview} data-result="" ref={resultElement} aria-label={t('资料问答结果')}>
        <AnswerWithSources answer={answer} localSources={localSources} question={request.question} currentVersion={currentVersion} current={citation?.n} onLocate={locate} t={t}
          actions={<div className="malo-answer-actions">
            <Button variant="ghost" onClick={async () => {
              try { await navigator.clipboard.writeText(evidenceAnswerMarkdown(request.question, answer, currentVersion)); setNotice('已复制。'); }
              catch { setNotice('复制失败，请手动复制结果。'); }
            }}><MaloIcon name="copy" size={15}/>{t('复制含出处回答')}</Button>
            {onSaveNote && <Button variant="ghost" disabled={resultStale || saving} onClick={() => {
          if (request.evidence.materials.some(material => evidenceAvailability(material, currentVersion(material.documentId)) !== 'current')) {
            setNotice('资料版本已变化或缺失，请从原资料重新准备片段。'); return;
          }
          setSaving(true);
          void onSaveNote({ request, answer, markdown: evidenceAnswerMarkdown(request.question, answer, currentVersion) })
            .then(ok => { if (mounted.current) setNotice(ok ? '已保存为待核笔记；原文保持不变。' : '保存未完成，结果仍保留。'); })
            .catch(() => { if (mounted.current) setNotice('保存未完成，结果仍保留。'); })
            .finally(() => { if (mounted.current) setSaving(false); });
        }}><NotebookPen size={15}/>{t('存为待核笔记')}</Button>}
          </div>}/>
      </div>}
    </div>
    <div className="ai-footer">
      {preview&&answer&&!working&&<Button aria-description={request?.question} title={request?.question} variant="ghost" onClick={goAnswer}>{t('返回上次结果')}</Button>}
      {open && working && progress && <AiRequestStatus {...progress} task={t('资料问答')} t={t} />}
      {notice&&<output className="ai-status">{t(notice)}</output>}
      {(preview?stale:resultStale)&&<output className="ai-status">{t('资料版本已变化或缺失，请从原资料重新准备片段。')}</output>}
      {preview&&!working&&<small>{t(readiness==='missing'?'配置后即可使用，当前内容尚未发送。':readiness==='unavailable'?'无法读取 AI 配置':'仅发送勾选的文字和问题，不含图片。')}</small>}
      <div className="malo-answer-compose">
        <textarea ref={questionElement} id={questionId} value={preview?question:followUp} maxLength={2000} rows={2}
          aria-label={t(preview?'问题':'继续追问')} placeholder={t(preview?'想了解什么？':'继续追问…')} disabled={disabled}
          onChange={event=>preview?setQuestion(event.target.value):setFollowUp(event.target.value)}/>
        <div>
          {!transport&&<AiWorkspaceService status={service} onSettings={configure} disabled={saving||working} t={t}/>}
          {working?<Button variant="outline" onClick={cancel}>{t('取消请求')}</Button>:
            preview?<Button disabled={readiness!=='ready'||!scope||!question.trim()||stale||disabled} onClick={()=>void run()}>
              {t('发送 {n} 段').replace('{n}',String(count))}</Button>:
            <button type="button" className="malo-answer-next" aria-label={t('预览追问和材料')} disabled={!followUp.trim()||disabled} onClick={()=>goPreview(true)}>
              <ArrowUp size={17}/></button>}
        </div>
      </div>
      {readiness==='ready'&&(phase==='failed'||phase==='cancelled')&&attempt&&<Button variant="outline" disabled={invalid(attempt.evidence)||saving}
        onClick={()=>void run(attempt)}>{t('确认重新发送原问题与片段')}</Button>}
      {readiness==='ready'&&(notice===errorMessages.rejected||notice===errorMessages['config-missing'])&&
        <Button variant="ghost" onClick={configure}>{t('检查 AI 配置')}</Button>}
    </div>
  </FloatingPanel></>;
}
