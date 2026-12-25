import { useCloseActivity } from './close-activities';
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { FloatingPanel } from './floating-panel';
import { Button } from './ui/button';
import { requestAiEvidenceData } from '@/lib/ai-service';
import { getAiModelName } from '@/lib/ai-providers';
import { AiRequestStatus, useAiRequestProgress } from './ai-request-status';
import { AiWorkspaceService, useWorkspaceService } from './ai-workspace-service';
import { AiMark } from './ai-mark';
import { SelectionAiCitations, SelectionAiEvidenceScope, type SelectionAiCitationTarget } from './selection-ai-citations';
import { evidenceAvailability, type EvidenceSnapshot, type EvidenceVersion } from '@/lib/selection-ai-evidence';
import { createEvidenceDataRequest, type EvidenceDataRequest } from '@/lib/selection-ai-question';
import { buildReviewedExtraction, extractionCellKey, extractionFieldKey, requestEvidenceExtraction,
  type ExtractedValue, type ExtractionSnapshot } from '@/lib/selection-ai-extraction';
import { prepareMetadataApproval, requestMetadataSuggestions, type MetadataSnapshot, type MetadataSuggestions } from '@/lib/selection-ai-metadata';
import type { ReviewedCsvFileInput, ReviewedCsvFileResult } from '@/lib/selection-ai-file-output';

export type SelectionAiDataBindings = {
  originalMetadata?: MetadataSnapshot;
  currentMetadata?: (documentId: string) => MetadataSnapshot | null;
  /** Recheck expectedRevision/expectedMetadata/locked in the existing library transaction, then await its barrier. */
  onApplyMetadata?: (approval: ReturnType<typeof prepareMetadataApproval>) => Promise<boolean>;
  onReviewedExtraction?: (input: { request: EvidenceDataRequest; output: ReturnType<typeof buildReviewedExtraction> }) => Promise<boolean>;
  onExportExtractionCsv?: (input: ReviewedCsvFileInput) => Promise<ReviewedCsvFileResult>;
  dataTransport?: (input: EvidenceDataRequest, signal: AbortSignal, onResponseStarted?: () => void) => Promise<string>;
};
type Props = SelectionAiDataBindings & {
  mode: EvidenceDataRequest['task']; open: boolean; evidence: EvidenceSnapshot; anchorId?: string;
  scopeRef?: RefObject<HTMLElement | null>; t: (text: string) => string;
  currentVersion: (documentId: string) => EvidenceVersion | null;
  onLocate: (target: SelectionAiCitationTarget) => boolean | Promise<boolean>;
  onDismiss: () => void; onBack: () => void; onConfigure: () => void;
};
type ReviewUnit = { key: string; label: string; context?: string; candidates: readonly ExtractedValue[] };
const failures: Record<string, string> = {
  'config-missing': '请先配置 AI 服务。',
  'unknown-outcome': '连接中断，服务的处理状态未知。重发可能产生额外费用。',
  timeout: '等待超时，服务的处理状态未知。重发可能产生额外费用。',
  rejected: '服务拒绝请求，请检查凭据、模型或服务额度。',
  'invalid-extraction-response': '提取结果含无效值、单位或引用，未采用本次结果。',
  'invalid-metadata-response': '元数据建议含无效引用或日期，未采用本次结果。',
};
export function SelectionAiDataPanel({ mode, open, evidence, anchorId, scopeRef, t, currentVersion, onLocate,
  onDismiss, onBack, onConfigure, originalMetadata, currentMetadata, onApplyMetadata, onReviewedExtraction, onExportExtractionCsv, dataTransport }: Props) {
  const [original] = useState(() => originalMetadata ? structuredClone(originalMetadata) : null);
  const service=useWorkspaceService(open && !dataTransport);
  const readiness=dataTransport?'ready':service===undefined?'checking':service===null?'unavailable':service.configured?'ready':'missing';
  const [question, setQuestion] = useState(mode === 'suggest-metadata' ? t('建议本篇显示名、标签和资料中明确的日期。') : '');
  const [phase, setPhase] = useState<'idle' | 'requesting' | 'complete' | 'failed' | 'cancelled'>('idle');
  const { progress, startProgress } = useAiRequestProgress();
  const [request, setRequest] = useState<EvidenceDataRequest | null>(null);
  const [attempt, setAttempt] = useState<EvidenceDataRequest | null>(null);
  const [scope, setScope] = useState<'selected' | 'review'>('selected');
  const [extraction, setExtraction] = useState<ExtractionSnapshot | null>(null);
  const [metadata, setMetadata] = useState<MetadataSuggestions | null>(null);
  const [decisions, setDecisions] = useState<Record<string, number>>({}), [selected, setSelected] = useState<string[]>([]);
  const [page, setPage] = useState(0), [notice, setNotice] = useState(''), [saving, setSaving] = useState(false), [applied, setApplied] = useState(false);
  const job = useRef<AbortController | null>(null), generation = useRef(0), mounted = useRef(true);
  const fileJob = useRef<{ controller: AbortController; native: boolean } | null>(null);
  const [filePhase, setFilePhase] = useState<'idle' | 'preparing' | 'native' | 'unconfirmed'>('idle');
  useCloseActivity(phase==='requesting',t('整理资料信息'),t('关闭后停止接收，服务端可能仍在处理。'));
  useCloseActivity(saving || filePhase==='native',t('整理资料信息'),t('正在提交'),undefined,true);
  const [filePaths, setFilePaths] = useState<{outputPath?:string|null;recoveryPath?:string|null}|null>(null);
  const nativeCsv=!!(window as Window&{chrome?:{webview?:unknown}}).chrome?.webview;
  const result = useRef<HTMLDivElement>(null), inputId = useId(), radioId = useId();
  useLayoutEffect(() => { if (phase === 'complete') result.current?.scrollIntoView({ block: 'start' }); }, [phase]);
  useEffect(() => {
    mounted.current = true;
    const dispose = () => { generation.current++; job.current?.abort(); job.current = null; if(!fileJob.current?.native)fileJob.current?.controller.abort(); };
    window.addEventListener('pagehide', dispose);
    return () => { mounted.current = false; dispose(); window.removeEventListener('pagehide', dispose); };
  }, []);
  useEffect(()=>{if(!open&&!fileJob.current?.native)fileJob.current?.controller.abort();},[open]);
  const stale = evidence.materials.some(material => evidenceAvailability(material, currentVersion(material.documentId)) !== 'current');
  const isCurrent = () => evidence.materials.every(material => evidenceAvailability(material, currentVersion(material.documentId)) === 'current');
  const cancel = () => {
    if (!job.current) return;
    generation.current++; job.current.abort(); job.current = null; setPhase('cancelled');
    setNotice('已停止接收结果。服务可能已处理请求，请确认后再发送。');
  };
  const cancelFile = () => {
    if(!fileJob.current||fileJob.current.native)return;
    fileJob.current.controller.abort();fileJob.current=null;setFilePhase('idle');setSaving(false);setNotice('已取消 CSV 准备，结果与所选项仍保留。');
  };
  const run = async (retry?: EvidenceDataRequest) => {
    if (readiness !== 'ready' || job.current || saving) return;
    if (!isCurrent()) { setNotice('资料版本已变化或缺失，请从原资料重新准备片段。'); return; }
    const next = retry ?? createEvidenceDataRequest(mode, question, evidence);
    if (mode === 'suggest-metadata' && !original) return;
    const controller = new AbortController(), id = ++generation.current;
    job.current = controller; setAttempt(next); setNotice(''); setPhase('requesting');
    const receiving = startProgress(service?.config ? getAiModelName(service.config) : undefined);
    const transport: NonNullable<Props['dataTransport']> = dataTransport ?? requestAiEvidenceData;
    const send = (input: EvidenceDataRequest, signal: AbortSignal) => transport(input, signal, receiving);
    try {
      if (mode === 'extract-fields') {
        const value = await requestEvidenceExtraction(next, controller.signal, send);
        if (id !== generation.current || controller.signal.aborted || !mounted.current) return;
        setExtraction(value);
      } else {
        const value = await requestMetadataSuggestions(original!, next, controller.signal, send);
        if (id !== generation.current || controller.signal.aborted || !mounted.current) return;
        setMetadata(value);
      }
      setRequest(next); setDecisions({}); setSelected([]); setScope('selected');
      setApplied(false); setPage(0); setPhase('complete');
    } catch (error) {
      if (id !== generation.current || controller.signal.aborted || !mounted.current) return;
      const code = error instanceof Error && 'code' in error ? String(error.code) : error instanceof Error ? error.message : '';
      setNotice(failures[code] ?? '请求未完成，请检查服务后再试。'); setPhase('failed');
    } finally { if (job.current === controller) job.current = null; }
  };
  const units: ReviewUnit[] = extraction ? [
    ...extraction.fields.map(field => ({ key: extractionFieldKey(field.id), label: field.label, candidates: field.candidates })),
    ...extraction.tables.flatMap(table => table.rows.flatMap(row => row.cells.map(cell => ({
      key: extractionCellKey(table.id, row.id, cell.columnId),
      label: `${table.columns.find(column => column.id === cell.columnId)!.headerPath.join(' / ')} · ${row.id}`,
      context: `${table.title} · ${table.range}`, candidates: cell.candidates,
    })))),
  ] : [];
  const checked = Object.entries(decisions).map(([key, candidateIndex]) => ({ key, candidateIndex }));
  const build = () => buildReviewedExtraction(extraction!, checked, currentVersion, scope);
  const conflicts = units.filter(item => item.candidates.length > 1).length;
  let accepted = 0, excluded = 0;
  for (const item of units) {
    const chosen = decisions[item.key];
    if (chosen !== undefined && item.candidates[chosen].value !== null) accepted++;
    excluded += chosen === undefined ? item.candidates.length : scope === 'selected'
      ? item.candidates.length - 1 : item.candidates.filter(candidate => candidate.blocked).length;
  }
  const copy = async (format: 'markdown' | 'csv') => {
    try { const output = build(); await navigator.clipboard.writeText(output[format]); setNotice('已复制已核对结果；尚未保存为文件。'); }
    catch { setNotice('复制未完成；请检查所选项和来源版本。'); }
  };
  const exportCsv = async () => {
    if(!extraction||!request||saving||fileJob.current||filePhase==='unconfirmed')return;
    let output:ReturnType<typeof buildReviewedExtraction>;
    try{output=build();}catch{setNotice('资料版本已变化或缺失，请从原资料重新准备片段。');return;}
    const active={controller:new AbortController(),native:false};fileJob.current=active;setSaving(true);setFilePhase('preparing');setNotice('');setFilePaths(null);
    try{
      const save=onExportExtractionCsv??(await import('@/lib/selection-ai-file-output')).downloadReviewedCsv;
      const outcome=await save({request,csv:output.csv,checkedCount:output.checkedCount,signal:active.controller.signal,
        current:()=>mounted.current&&fileJob.current===active&&isCurrent(),
        onNativeStart:()=>{active.native=true;if(mounted.current)setFilePhase('native');}});
      if(!mounted.current||fileJob.current!==active)return;
      if(typeof outcome==='object'){
        setFilePaths(outcome);setFilePhase('unconfirmed');setNotice('CSV 保存需要核对，请检查目标与恢复副本；结果仍保留，未再次写入。');return;
      }
      setNotice(outcome==='download-started'?'CSV 已交给浏览器下载；请在浏览器中确认或取消，结果仍保留。'
        :outcome==='saved'?'CSV 文件已保存，原资料与所选结果仍保留。':'已取消 CSV 保存，结果与所选项仍保留。');
    }catch(error){
      if(!mounted.current||fileJob.current!==active)return;
      if(error&&typeof error==='object'&&'outcome' in error&&error.outcome==='unknown'){
        setFilePhase('unconfirmed');setNotice('CSV 保存结果尚未确认，请先核对目标文件；结果仍保留，未再次写入。');
      }else setNotice(active.controller.signal.aborted?'已取消 CSV 准备，结果与所选项仍保留。'
        :error instanceof Error&&error.message==='extraction-evidence-stale'?'资料版本已变化或缺失，请从原资料重新准备片段。'
        :error instanceof Error&&error.message==='csv-native-unavailable'?'当前宿主尚不支持 CSV 文件保存，可先复制 CSV。'
        :nativeCsv?'CSV 未写入目标，结果与所选项仍保留；可重试。':'CSV 下载未开始，结果与所选项仍保留；可重试。');
    }finally{if(fileJob.current===active){fileJob.current=null;if(mounted.current){setSaving(false);setFilePhase(previous=>previous==='unconfirmed'?previous:'idle');}}}
  };
  const liveMetadata = original ? currentMetadata?.(original.documentId) : null;
  const metadataStale = !!original && (!liveMetadata || liveMetadata.documentId !== original.documentId || liveMetadata.revision !== original.revision
    || liveMetadata.displayName !== original.displayName || liveMetadata.documentDate !== original.documentDate
    || JSON.stringify(liveMetadata.tags ?? []) !== JSON.stringify(original.tags ?? []));
  const saveMetadata = async () => {
    if (!metadata || !original || !currentMetadata || !onApplyMetadata || saving || applied) return;
    const current = currentMetadata(original.documentId);
    if (!current) { setNotice('资料版本已变化或缺失，请从原资料重新准备片段。'); return; }
    try {
      const approval = prepareMetadataApproval(metadata, selected, current, currentVersion);
      setSaving(true);
      const ok = await onApplyMetadata(approval);
      if (!mounted.current) return;
      if (ok) { setApplied(true); setNotice('已采纳所选库字段；磁盘文件名保持不变。'); }
      else setNotice('采纳未完成，原值与建议仍保留。');
    } catch { if (mounted.current) setNotice('采纳未完成，原值与建议仍保留。'); }
    finally { if (mounted.current) setSaving(false); }
  };
  const citations = (items: readonly { fragmentId: string; quote: string }[]) => <SelectionAiCitations evidence={evidence}
    citations={items} currentVersion={currentVersion} onLocate={onLocate} onNotice={setNotice} t={t} />;
  return <FloatingPanel open={open} onClose={() => { cancelFile(); onDismiss(); }} title={<><AiMark/> {t(mode === 'extract-fields' ? '字段与表格提取' : '元数据建议')}</>}
    subtitle={evidence.materials.map(material => material.title).join(' · ')} anchorId={anchorId} scopeRef={scopeRef}
    width={480} maxHeight={650} modalBelow={600} adjustable={{move:t('移动工作区（方向键微调）'),resize:t('调整工作区大小（方向键微调）')}} className="selection-ai-panel selection-ai-data-panel" closeLabel={t('关闭 AI 结果')}>
    <div className="ai-content">
      {!dataTransport && <AiWorkspaceService status={service} onSettings={onConfigure} disabled={saving||phase==='requesting'} t={t}/>}
      <SelectionAiEvidenceScope evidence={evidence} t={t} />
      <label htmlFor={inputId}>{t(mode === 'extract-fields' ? '提取哪些字段或表格' : '元数据建议要求')}</label>
      <textarea id={inputId} maxLength={2000} rows={3} value={question} disabled={phase === 'requesting' || saving} onChange={event => setQuestion(event.target.value)} />
      {(stale || (metadataStale && !applied)) && <output>{t('资料版本已变化或缺失，请从原资料重新准备片段。')}</output>}
      {request && phase !== 'requesting' && (attempt !== request || question.trim() !== request.question) &&
        <div className="ai-action-row">
          <p className="ai-scope ai-original-source">{t('上次要求')}{t('：')}{request.question}</p>
          <Button variant="outline" disabled={saving} onClick={() => {
            setQuestion(request.question); setAttempt(request); setNotice(''); setPhase('complete');
          }}>{t('返回上次结果')}</Button>
        </div>}
      {phase !== 'requesting' && (extraction || metadata) && <div ref={result} className="ai-data-review">
        {extraction && <>
          <p>{t('已人工核对')}{t('：')}{checked.length}/{units.length}</p>
          {units.length > 0 && <fieldset className="ai-evidence-options" aria-label={t('输出范围')}>
            {(['selected','review'] as const).map(choice =>
              <Button key={choice} size="sm" variant={scope===choice?'default':'outline'} disabled={saving}
                aria-pressed={scope===choice} onClick={() => setScope(choice)}>
                {t(choice==='selected'?'仅选定值':'完整复核记录')}
              </Button>)}
            <p aria-live="polite">{t('有效值')} {accepted} · {t('缺项')} {checked.length-accepted} · {t('冲突项')} {conflicts} · {t('排除候选')} {excluded}</p>
            {scope==='review' && <p>{t('包含已核项目的未选候选，请勿直接求和。')}</p>}
          </fieldset>}
          {!units.length && <output>{t('本次没有可提取的字段或表格。')}</output>}
          {units.slice(page * 20, page * 20 + 20).map(unit => <section className="ai-data-card" key={unit.key}>
            <h3>{unit.label}</h3>{unit.context && <p>{unit.context}</p>}
            {unit.candidates.map((candidate, index) => <div key={index}>
              <label className="ai-data-choice"><input type="radio" name={`${radioId}-${unit.key}`} checked={decisions[unit.key] === index} disabled={candidate.blocked || stale || saving}
                onChange={() => setDecisions(previous => ({ ...previous, [unit.key]: index }))} />
                <span>{candidate.value === null ? `${t('缺项')}${t('：')}${candidate.missingReason}` : `${candidate.value}${candidate.unit ? ` ${candidate.unit}` : ''}`}
                  {unit.candidates.length > 1 && ` · ${t('冲突候选，需核对')}`}</span></label>
              {candidate.blocked && <p className="ai-review-warning">{t('原文无法支持这个值或单位，已排除。请核对原句后重新提取。')}</p>}
              {citations(candidate.citations)}
            </div>)}
            {decisions[unit.key] !== undefined && <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDecisions(previous => {
              const next = { ...previous }; delete next[unit.key]; return next;
            })}>{t('取消此项核对')}</Button>}
          </section>)}
          {units.length > 20 && <div className="ai-action-row"><Button variant="outline" disabled={page === 0} onClick={() => setPage(value => value - 1)}>{t('上一组')}</Button>
            <span>{page + 1}/{Math.ceil(units.length / 20)}</span><Button variant="outline" disabled={(page + 1) * 20 >= units.length} onClick={() => setPage(value => value + 1)}>{t('下一组')}</Button></div>}
        </>}
        {metadata && <>
          <p>{t('仅更新勾选的字段')}</p>
          {!metadata.proposals.length && <output>{t('本次没有可用的元数据建议。')}</output>}
          {metadata.proposals.map(proposal => <section className="ai-data-card" key={proposal.id}>
            <h3>{t(proposal.field === 'displayName' ? '资料显示名' : proposal.field === 'tags' ? '标签' : '日期建议')}</h3>
            <p>{t('原值')}{t('：')}{proposal.field === 'displayName' ? original?.displayName ?? t('未设置')
              : proposal.field === 'tags' ? original?.tags?.join(t('、')) || t('无标签') : original?.documentDate ?? t('未设置')}</p>
            <p>{t('建议值')}{t('：')}{Array.isArray(proposal.value) ? proposal.value.join(t('、')) : proposal.value ?? t('未知，不猜测')}</p>
            {citations(proposal.citations)}
            {proposal.value !== null && <label className="ai-data-choice"><input type="checkbox" checked={selected.includes(proposal.id)} disabled={stale || metadataStale || saving || applied || !!liveMetadata?.locked}
                onChange={event => setSelected(previous => event.target.checked
                  ? [...previous.filter(id => metadata.proposals.find(item => item.id === id)?.field !== proposal.field), proposal.id]
                  : previous.filter(id => id !== proposal.id))} />{t('采纳此项建议')}</label>}
          </section>)}
        </>}
      </div>}
    </div>
    <div className="ai-footer">
      {open && phase === 'requesting' && progress && <AiRequestStatus {...progress} task={t(mode === 'extract-fields' ? '字段与表格提取' : '元数据建议')} t={t} />}
      {notice && <output className="ai-status">{t(notice)}</output>}
      {filePaths?.outputPath&&<output className="ai-status">{t('CSV 目标文件')}{t('：')}{filePaths.outputPath}</output>}
      {filePaths?.recoveryPath&&<output className="ai-status">{t('CSV 恢复副本')}{t('：')}{filePaths.recoveryPath}</output>}
      {filePhase==='preparing'&&<Button variant="outline" onClick={cancelFile}>{t('取消 CSV 准备')}</Button>}
      {filePhase==='native'&&<output className="ai-status">{t('请在系统窗口中确认或取消 CSV 保存。')}</output>}
      {phase === 'requesting' ? <Button variant="outline" onClick={cancel}>{t('取消请求')}</Button>
        : readiness === 'missing' || readiness === 'unavailable'
          ? <p className="ai-status">{t(readiness==='missing'?'配置后即可使用，当前内容尚未发送。':'无法读取 AI 配置')}</p>
          : <Button disabled={readiness !== 'ready' || !question.trim() || stale || saving || (mode === 'suggest-metadata' && (metadataStale || applied))}
            onClick={() => void run()}>{t(mode === 'extract-fields' ? '发送片段并提取' : '获取元数据建议')}</Button>}
      {readiness === 'ready' && (phase === 'failed' || phase === 'cancelled') && attempt && <Button variant="outline" disabled={stale || saving || (mode === 'suggest-metadata' && (metadataStale || applied))} onClick={() => void run(attempt)}>{t('确认重新发送原问题与片段')}</Button>}
      {extraction && phase !== 'requesting' && <>
        {nativeCsv&&!onExportExtractionCsv&&<output className="ai-status">{t('当前宿主尚不支持 CSV 文件保存，可先复制 CSV。')}</output>}
        <Button variant="outline" disabled={!checked.length||stale||saving||filePhase==='unconfirmed'||nativeCsv&&!onExportExtractionCsv} onClick={()=>void exportCsv()}>{t(nativeCsv?'导出已核对 CSV':'下载已核对 CSV')}</Button>
        <Button variant="outline" disabled={!checked.length || stale || saving} onClick={() => void copy('csv')}>{t('复制已核对 CSV')}</Button>
        <Button variant="outline" disabled={!checked.length || stale || saving} onClick={() => void copy('markdown')}>{t('复制已核对 MD')}</Button>
        {onReviewedExtraction && request && <Button variant="outline" disabled={!checked.length || stale || saving} onClick={() => {
          let output: ReturnType<typeof buildReviewedExtraction>;
          try { output = build(); } catch { setNotice('资料版本已变化或缺失，请从原资料重新准备片段。'); return; }
          setSaving(true);
          void onReviewedExtraction({ request, output }).then(ok => { if (mounted.current) setNotice(ok ? '已保存核对笔记；原文保持不变。' : '保存未完成，结果仍保留。'); })
            .catch(() => { if (mounted.current) setNotice('保存未完成，结果仍保留。'); }).finally(() => { if (mounted.current) setSaving(false); });
        }}>{t('保存已核对笔记')}</Button>}
      </>}
      {metadata && phase !== 'requesting' && onApplyMetadata && <Button disabled={!selected.length || stale || metadataStale || saving || applied || !!liveMetadata?.locked}
        onClick={() => void saveMetadata()}>{t('采纳所选库字段')}</Button>}
      {readiness === 'ready' && (notice === failures.rejected || notice === failures['config-missing']) &&
        <Button variant="ghost" onClick={onConfigure}>{t('检查 AI 配置')}</Button>}
      <Button variant="ghost" onClick={() => { cancel(); cancelFile(); onBack(); }}>{t(phase === 'requesting' ? '取消请求并返回资料问答' : '返回资料问答')}</Button>
    </div>
  </FloatingPanel>;
}
