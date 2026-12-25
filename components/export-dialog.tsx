import { exportProblem } from '@/lib/document-diagnostic-labels';
import { useCloseActivity } from './close-activities';
import type { ExportResourceIssue } from '@/lib/export-resource-issue';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { Annotation } from '@/lib/annotations';
import type { Mark } from '@/lib/reader-storage';
import {
  NativeFileError,
  requestNativeFile,
  type FileBridge,
} from '@/lib/native-files';
import {
  downloadExport,
  exportExcerpts,
  portableHtml,
} from '@/lib/document-export';
import { ToolButton } from './operation-hint';
import { Button } from './ui/button';
import { OutputWorkspace, OutputPageOptions, OutputPaper, OutputField } from './output-workspace';
import { PdfOutputPreview, createPreviewPosition } from './pdf-output-preview';
import { previewPdf } from '@/lib/pdf-output-preview';
import type { OutputRange } from '@/hooks/use-export-task';
import { MaloIcon } from './malo-icon';
import { outputChapters } from '@/lib/chapter-excerpt';
import { readOnlyDocumentSource } from '@/lib/document-association';
import { linkedImagesCurrent } from '@/lib/export-linked-image';
import { MissingExportResources } from '@/lib/document-export';
import { Download, Info } from 'lucide-react';
import type { DocxArtifact } from '@/lib/document-docx';
import type { BinaryArtifact } from '@/lib/binary-output';
import type { OutputFormat } from '@/lib/native-output-contract';
import { NativeOutputError } from '@/lib/native-output';
import { DocxPreview } from './docx-preview';

import { ExportSnapshotBuilder, exportResourceContext, exportSourceContent, type ExportSnapshot, type ExportContext, type ExportParameters } from '@/lib/export-snapshot';
import type { DraftResource } from '@/lib/structured-draft-store';
import { structuredExportSummary } from '@/lib/structured-export';
export type { ExportParameters } from '@/lib/export-snapshot';

type BinaryExport = { format: 'docx'; artifact: DocxArtifact; snapshot: ExportSnapshot } | { format: 'epub'; artifact: BinaryArtifact; snapshot: ExportSnapshot };

function downloadBinary(artifact: BinaryArtifact, name: string, format: OutputFormat) {
  const url = URL.createObjectURL(artifact.bytes);
  const link = document.createElement('a');
  link.href = url; link.download = name.replace(/\.[^.]+$/, '') + '.' + format; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportDialog({
  doc,
  annotations,
  marks,
  bridge,
  occupiedPaths,
  onClose,
  onSuspend,
  suspended,
  onRepair,
  initialParameters,
  t,
  side,
  scopeDescription,
  preparationError,
  context,
  sourceDocument,
  onRefresh, onRange, retainedSelection, selectionExpired, sourceLabel, pendingNotes,
  structuredResources,
  onSuccess,
  prepareHtmlSource,
}: {
  doc: ReaderDocument;
  annotations: Annotation[];
  marks: Mark[];
  bridge?: FileBridge;
  occupiedPaths: string[];
  onClose: () => void;
  onSuspend?: (parameters:ExportParameters, failed:boolean|'stale') => void;
  suspended?: boolean;
  onRepair: (parameters: ExportParameters, issues: ExportResourceIssue[]) => void;
  initialParameters?: ExportParameters;
  t: (key: string) => string;
  side?: string;
  scopeDescription?: string;
  preparationError?: string;
  context?: ExportContext;
  sourceDocument?: ReaderDocument;
  retainedSelection?: boolean;
  selectionExpired?: boolean;
  sourceLabel?: string;
  pendingNotes?:boolean;
  onRange?: (parameters:ExportParameters,range:OutputRange,signal:AbortSignal)=>Promise<boolean>;
  onRefresh?: (parameters: ExportParameters, signal: AbortSignal) => Promise<boolean>;
  structuredResources?: readonly DraftResource[];
  onSuccess?: (parameters: ExportParameters) => void | Promise<void>;
  prepareHtmlSource?: import('@/lib/document-export').PrepareHtmlSource;
}) {
  const originalSource = 'formatSource' in doc ? doc.formatSource : undefined;
  const originalHtml = !!originalSource && typeof originalSource === 'object' && 'kind' in originalSource && originalSource.kind === 'html';
  const controller = useRef<AbortController | null>(null);
  const occupiedPathsRef = useRef(occupiedPaths);
  useLayoutEffect(() => { occupiedPathsRef.current = occupiedPaths; }, [occupiedPaths]);
  const lastPreview = useRef(false);
  const [resourcesChanged,setResourcesChanged]=useState(false);
  const [prepared, setPrepared] = useState<ExportSnapshot | null>(null);
  const [binary, setBinary] = useState<BinaryExport | null>(null);
  const word = binary?.format === 'docx' ? binary : null;
  const [wordPreview, setWordPreview] = useState<'new' | 'ready' | 'failed'>('new');
  const [previewEpoch, setPreviewEpoch] = useState(0);
  const [wordTab, setWordTab] = useState<'parameters' | 'preview'>('parameters');
  const [acceptUnpreviewed, setAcceptUnpreviewed] = useState(false);
  const [fontSize, setFontSize] = useState(initialParameters?.fontSize ?? 12);
  const [footerText,setFooterText]=useState(initialParameters?.footerText ?? '');
  const [fileStem,setFileStem]=useState(initialParameters?.fileStem);
  const [pdf,setPdf]=useState<{key:string;bytes:Blob;epoch:number}>();
  const [place]=useState(createPreviewPosition);
  const [excerptScope,setExcerptScope]=useState(initialParameters?.kind==='excerpts' || !!initialParameters?.excerptScope || initialParameters?.annotationIds!==undefined);
  const [selectChapter,setSelectChapter]=useState(false);
  const [conversionIssues, setConversionIssues] = useState<ExportResourceIssue[]>([]);
  const [htmlTables, setHtmlTables] = useState(initialParameters?.structuredTables === 'html');
  const [kind, setKind] = useState<ExportParameters['kind']>(
    initialParameters?.kind==='pdf' && !bridge ? 'html' :
    originalHtml && initialParameters?.kind !== 'pdf' && initialParameters?.kind !== 'excerpts'
      ? 'html' : initialParameters?.kind ?? (doc.structured ? 'docx' : bridge ? 'pdf' : 'html'),
  );
  const [paper, setPaper] = useState<ExportParameters['paper']>(initialParameters?.paper ?? 'A4');
  const [margin, setMargin] = useState(initialParameters?.margin ?? 20),
    [landscape, setLandscape] = useState(initialParameters?.landscape ?? false);
  const [pageNumbers, setPageNumbers] = useState(initialParameters?.pageNumbers ?? true),
    [headerFooter, setHeaderFooter] = useState(initialParameters?.headerFooter ?? false);
  // This task owns its selection, including while another format is active.
  const [annotationIds] = useState(() => initialParameters?.annotationIds === undefined ? undefined : [...initialParameters.annotationIds]);
  const [failed,setFailed] = useState(false);
  const [missing, setMissing] = useState<ExportResourceIssue[]>([]);
  const [phase, setPhase] = useState<'idle' | 'preparing' | 'preview' | 'native'>('idle');
  const [completed,setCompleted]=useState(false);
  const [message, setMessage] = useState(''),
    [destination, setDestination] = useState('');
  const resultElement = useRef<HTMLOutputElement>(null);
  useLayoutEffect(() => {
    const result = resultElement.current;
    const body = result?.closest<HTMLElement>('.task-dialog-body');
    if (!message || !result || !body || phase!=='idle') return;
    const content = result.getBoundingClientRect(), viewport = body.getBoundingClientRect();
    const delta = content.bottom > viewport.bottom ? content.bottom - viewport.bottom : content.top < viewport.top ? content.top - viewport.top : 0;
    if (delta) body.scrollTop += delta;
  }, [message,phase]);
  const [recoveryPath, setRecoveryPath] = useState('');
  const [outputReviewRequired, setOutputReviewRequired] = useState(false);
  const busy = phase !== 'idle',
    paged = kind === 'pdf', wordMode = kind === 'docx', epubMode = kind === 'epub', binaryMode = wordMode || epubMode;
  useCloseActivity(!suspended && busy,t('导出文档'), t('正在提交'),doc.id,true,phase==='native');
  const [snapshot] = useState(() => structuredClone({
    doc: { ...doc, filePath: context?.sourcePath ?? doc.filePath },
    annotations: annotationIds === undefined ? annotations.filter(item => item.documentId === doc.id)
      : annotationIds.flatMap(id => annotations.filter(item => item.documentId === doc.id && item.id === id)),
    marks: annotationIds === undefined ? marks.filter(item => item.documentId === doc.id) : [],
    context: context ?? { taskId: crypto.randomUUID(), documentId: doc.id, side: 'single' as const, scope: { kind: 'document' as const }, sourceContent: doc.draft ?? doc.content, sourcePath: doc.filePath, sourceByteVersion: doc.fileVersion },
  }));
  const parameters: ExportParameters = { kind, paper, margin, landscape, pageNumbers, headerFooter,
    ...(htmlTables && kind === 'markdown' && snapshot.doc.structured ? { structuredTables: 'html' as const } : {}),
    ...(wordMode || paged ? { fontSize, ...(footerText ? {footerText}:{}), ...(fileStem?.trim() ? {fileStem:fileStem.trim()}:{}) } : {}),
    ...(excerptScope ? {excerptScope:true} : {}),
    ...(annotationIds === undefined ? {} : { annotationIds: [...annotationIds] }) };
  const matches = (candidate: ExportSnapshot | null) => !!candidate && candidate.input.language === t('导出文档') &&
    (['kind', 'paper', 'margin', 'landscape', 'pageNumbers', 'headerFooter', 'fontSize', 'footerText', 'excerptScope', 'structuredTables'] as const).every(key => candidate.input.parameters[key] === parameters[key]) &&
    JSON.stringify(candidate.input.parameters.annotationIds) === JSON.stringify(annotationIds);
  const activeSnapshot = binaryMode ? binary?.format === kind ? binary.snapshot : null : prepared;
  const sourceChanged = useMemo(() => !!context && (!sourceDocument ||
    exportSourceContent(sourceDocument) !== snapshot.context.sourceContent ||
    sourceDocument.filePath !== snapshot.context.sourcePath || sourceDocument.fileVersion !== snapshot.context.sourceByteVersion ||
    (snapshot.context.resourceContext !== undefined && exportResourceContext(sourceDocument) !== snapshot.context.resourceContext) ||
    (!scopeDescription && sourceDocument.name !== snapshot.doc.name)), [context, sourceDocument, snapshot, scopeDescription]);
  const selectionUnavailable = annotationIds !== undefined && (!annotationIds.length || new Set(annotationIds).size !== annotationIds.length ||
    annotationIds.some(id => typeof id !== 'string' || !id || annotations.filter(item => item.documentId === doc.id && item.id === id).length !== 1));
  const notesChanged = useMemo(() => excerptScope && (
    (annotationIds !== undefined && (selectionUnavailable || JSON.stringify(initialParameters?.annotationIds) !== JSON.stringify(annotationIds))) ||
    JSON.stringify(annotationIds === undefined ? annotations.filter(item => item.documentId === doc.id)
      : annotationIds.flatMap(id => annotations.filter(item => item.documentId === doc.id && item.id === id))) !== JSON.stringify(snapshot.annotations) ||
    (annotationIds === undefined && JSON.stringify(marks.filter(item => item.documentId === doc.id)) !== JSON.stringify(snapshot.marks))
  ), [excerptScope, annotations, marks, doc.id, snapshot, annotationIds, selectionUnavailable, initialParameters?.annotationIds]);
  const collection = snapshot.context.scope.kind==='annotations';
  const selectedText = snapshot.context.scope.kind === 'selection';
  const reviewReferences = snapshot.context.scope.kind === 'selection' && !!snapshot.context.scope.definitions;
  const [approvedSelection, approveSelection] = useState<string>();
  const needsApproval = reviewReferences && approvedSelection !== snapshot.context.taskId;
  const stale = resourcesChanged || sourceChanged || notesChanged || (selectedText && !!selectionExpired);
  const excerptData=useMemo(()=> excerptScope ? exportExcerpts(snapshot.doc,snapshot.annotations,snapshot.marks,t) : '',[excerptScope,snapshot,t]);
  const material=useMemo(()=>{
    if(!excerptScope || kind==='excerpts')return snapshot;
    // Notes travel as literal text. Never render a quoted image URL as a live
    // resource, inherit the document's asset root or fall back to the body.
    const text:ReaderDocument={id:doc.id,name:snapshot.doc.name.replace(/\.[^.]+$/,'')+'-'+t('批注摘录')+'.txt',
      origin:'本地导入',fileKind:'text',content:excerptData,addedAt:snapshot.doc.addedAt};
    return {...snapshot,doc:text};
  },[excerptData,doc.id,excerptScope,kind,snapshot,t]);
  const suggested=parameters.fileStem ? parameters.fileStem+'.pdf' : material.doc.name;
  const pdfVisible=!!pdf && !stale && paged && matches(prepared) && pdf.key===prepared?.key;
  const currentChapter=!excerptScope && snapshot.context.scope.kind==='chapter' ? snapshot.context.scope.ordinal : undefined;
  const showChapters=selectChapter || (currentChapter!==undefined && !!onRange && !stale);
  const chapters=useMemo(()=>{
    if (!showChapters || !sourceDocument || stale) return [];
    const structured=sourceDocument.structured;
    if(structured) {
      const draft=structured.working??structured.saved;
      const structuredContent=JSON.stringify(draft?.content);
      return draft?.content.blocks.filter(block=>block.kind==='heading').map((block,ordinal)=>({
        ordinal,headingId:block.id,title:block.text,level:block.level,structuredContent
      }))??[];
    }
    return outputChapters(snapshot.context.sourceContent);
  },[showChapters,sourceDocument,stale,snapshot]);
  const staleRef = useRef(stale);
  useLayoutEffect(() => { staleRef.current = stale; }, [stale]);
  useEffect(() => () => { controller.current?.abort(); }, []);
  const successMessage = async (fixed: ExportSnapshot, message: string) => {
    if (!bridge) return message;
    try { await onSuccess?.(fixed.input.parameters); return message; }
    catch { return t('导出完成，但输出参数未能写入资料库。'); }
  };
  const run = async (previewOnly = false, allowMissing?: boolean) => {
    if (controller.current || outputReviewRequired || needsApproval && !previewOnly) return;
    if (originalHtml && !['html', 'pdf', 'excerpts'].includes(kind)) { setMessage(t('HTML原件当前支持HTML、PDF和批注摘录，请选择可用格式。')); return; }
    if (staleRef.current) { setMessage(t('稿件或来源已变化，请重新准备后导出。')); return; }
    lastPreview.current = previewOnly;
    const abort = new AbortController();
    controller.current = abort;
    if (paged && !bridge) {
      controller.current = null;
      return;
    }
    setCompleted(false);setFailed(false); setMissing([]); setConversionIssues([]);
    setPhase('preparing');
    setMessage(t('正在准备导出…'));
    setDestination('');
    setRecoveryPath('');
    let builder: ExportSnapshotBuilder | undefined;
    const assetSource=readOnlyDocumentSource(sourceDocument??snapshot.doc).filePath;
    try {
      if (bridge && activeSnapshot && matches(activeSnapshot)) {
        if (!await linkedImagesCurrent(activeSnapshot,assetSource,bridge,abort.signal)) {
          setResourcesChanged(true);setFailed(true);setMessage('');setWordTab('parameters');return;
        }
        abort.signal.throwIfAborted();
        if(staleRef.current)throw new Error('export-source-stale');
      }
      if (binaryMode) {
        const ignoreMissing = wordMode ? allowMissing ?? binary?.snapshot.input.parameters.ignoreMissing ?? false : false;
        const fixed = binary && binary.format === kind && matches(binary.snapshot) && binary.snapshot.input.parameters.ignoreMissing === ignoreMissing ? binary : await (async () => {
          builder = new ExportSnapshotBuilder({ ...material, parameters: { ...parameters, ignoreMissing }, language: t('导出文档') });
          const preparation = { assetSource, signal: abort.signal, onProgress: (message: string) => setMessage(t(message)), structuredResources,
              onResource: (resourceKind, source, bytes) => builder!.captureResource(resourceKind, source, bytes),
              onMissingResource: (resourceKind, source) => builder!.captureMissing(resourceKind, source) } satisfies import('@/lib/document-export').ExportPreparation;
          const generated = wordMode ? { format: 'docx' as const, artifact: await (await import('@/lib/document-docx')).generateDocx(builder.input.doc,
            { paper, margin, landscape, pageNumbers, headerFooter, footerText, fontSize, ignoreMissing }, bridge, preparation) }
            : { format: 'epub' as const, artifact: await (await import('@/lib/document-epub')).generateEpub(builder.input.doc, preparation) };
          const sealed = await builder.seal(generated.format.toUpperCase() + ':' + generated.artifact.byteVersion);
          abort.signal.throwIfAborted(); if (staleRef.current) throw new Error('export-source-stale');
          const result = { ...generated, snapshot: sealed }; setBinary(result);
          if (wordMode) { setWordPreview('new'); setAcceptUnpreviewed(false); }
          return result;
        })();
        abort.signal.throwIfAborted(); if (staleRef.current) throw new Error('export-source-stale');
        if (previewOnly) { setPreviewEpoch(value => value + 1); setWordPreview('new'); setAcceptUnpreviewed(false); setWordTab('preview'); setMessage('DOCX已生成，正在读取实际产物…'); return; }
        if (bridge) {
          setPhase('native'); setMessage(t('请在系统窗口中继续，可在该窗口取消。'));
          const { saveBinaryOutput } = await import('@/lib/binary-output');
          const result = await saveBinaryOutput(bridge, fixed.artifact, fixed.snapshot, () => occupiedPathsRef.current, abort.signal, () => !staleRef.current, fixed.format, parameters.fileStem);
          setDestination(result.outputPath ?? ''); setRecoveryPath(result.recoveryPath ?? '');
          if (result.phase !== 'terminal' || result.outcome !== 'committed') {
            setFailed(result.code !== 'cancelled');
            if (result.outcome !== 'not-committed' || result.phase !== 'terminal') setOutputReviewRequired(true);
            setMessage(result.code === 'cancelled' ? t('已取消导出') : result.outcome === 'not-committed' ? t('未写入目标，已生成产物仍保留。') + (result.code ?? '') : '无法确认完整写入，请先核对目标与恢复副本。');
            return;
          }
        } else {
          downloadBinary(fixed.artifact, suggested, fixed.format);
        }
        setWordTab('parameters');setCompleted(true);setMessage(await successMessage(fixed.snapshot, t(bridge ? '导出完成，原文件和草稿保持原状。' : '已交给浏览器下载，请在下载列表核对保存结果。')));
        return;
      }
      let fixed = matches(prepared) ? prepared : null;
      const ignoreMissing = allowMissing ?? fixed?.input.parameters.ignoreMissing ?? false;
      if (fixed?.input.parameters.ignoreMissing !== ignoreMissing) fixed = null;
      if (!fixed) {
        builder = new ExportSnapshotBuilder({ ...material, parameters: { ...parameters, ignoreMissing }, language: t('导出文档') });
        const owned = builder.input;
        const content =
        kind === 'markdown'
          ? owned.doc.structured
            ? await (await import('@/lib/structured-export')).structuredExportBody(owned.doc, 'markdown', structuredResources ?? [],
              { signal: abort.signal, onResource: (resourceKind, source, bytes) => builder!.captureResource(resourceKind, source, bytes) }, htmlTables)
            : (owned.doc.draft ?? owned.doc.content)
          : kind === 'excerpts'
            ? exportExcerpts(
                owned.doc,
                owned.annotations,
                owned.marks,
                t,
              )
            : await portableHtml(
                owned.doc,
                {
                  paper,
                  margin,
                  ignoreMissing,
                  landscape,
                  pageNumbers,
                  headerFooter, ...(paged ? {fontSize, footerText} : {}),
                },
                t,
                bridge,
                { signal: abort.signal, onProgress: setMessage, paged, assetSource, structuredResources, prepareHtmlSource, scope: owned.context.scope,
                  onResource: (resourceKind, source, bytes) => builder!.captureResource(resourceKind, source, bytes),
                  onMissingResource: (resourceKind, source) => builder!.captureMissing(resourceKind, source),
                },
              );
        fixed = await builder.seal(content);
        abort.signal.throwIfAborted();
        if (staleRef.current) throw new Error('export-source-stale');
        setPrepared(fixed);
      }
      const content = fixed.content;
      abort.signal.throwIfAborted();
      if (staleRef.current) throw new Error('export-source-stale');
      if (bridge) {
        if (previewOnly) {
          setPhase('preview');
          setMessage(t('正在生成分页预览…'));
          const bytes=await previewPdf(bridge,{path:fixed.input.context.sourcePath,content,name:suggested,paper,margin,landscape},abort.signal);
          abort.signal.throwIfAborted();
          if(staleRef.current)throw new Error('export-source-stale');
          place.save({scroll:0,zoom:place.read().zoom});
          setPdf(previous=>({key:fixed.key,bytes,epoch:(previous?.epoch??0)+1}));setMessage('');setWordTab('preview');return;
        }
        setPhase('native');
        setMessage(t('请在系统窗口中继续，可在该窗口取消。'));
        const result = await requestNativeFile(bridge, {
          operation: kind === 'pdf'
              ? 'export-pdf'
              : kind === 'excerpts'
                ? 'export-excerpts'
                : kind === 'markdown'
                  ? 'export-markdown'
                  : 'export-html',
          path: fixed.input.context.sourcePath,
          content,
          name: suggested,
          occupiedPaths: [...new Set([...occupiedPathsRef.current,
            ...(snapshot.doc.sourceLinks??[]).flatMap(link=>link.path?[link.path]:[]),
            ...(snapshot.doc.association?.draftSource?.filePath?[snapshot.doc.association.draftSource.filePath]:[]),
          ])],
          paper,
          margin,
          landscape,
        });
        setDestination(result.filePath ?? '');
      } else
        downloadExport(
          content,
          suggested.replace(/\.[^.]+$/, '') +
            (kind === 'excerpts'
              ? '-excerpts.md'
              : kind === 'markdown'
                ? '.md'
                : '.html'),
          kind === 'html'
            ? 'text/html;charset=utf-8'
            : 'text/markdown;charset=utf-8',
        );
      setWordTab('parameters');setCompleted(true);
      setMessage(await successMessage(fixed, t(bridge ? '导出完成，原文件和草稿保持原状。' : '已交给浏览器下载，请在下载列表核对保存结果。')));
    } catch (error) {
      setWordTab('parameters');
      setFailed(!abort.signal.aborted && !(error instanceof NativeFileError && error.code === 'cancelled'));
      if (previewOnly && paged && !abort.signal.aborted &&
        (error instanceof NativeFileError && error.code==='preview-size' || error instanceof Error && error.message==='preview-incomplete')) {
        setMessage(t('分页预览无法完整载入，请重试或直接导出 PDF。'));return;
      }
      if (error instanceof NativeOutputError && error.outcome === 'unknown') { setOutputReviewRequired(true); setMessage(t('无法确认文件是否已写入，请先核对目标；当前输出观察仍受关闭保护。')); return; }
      if (error instanceof NativeOutputError && error.code === 'output-unsupported-format') { setMessage(t('当前桌面未提供此格式的安全保存。已生成产物保留，可选择其他格式。')); return; }
      if (wordMode && error instanceof Error && error.name === 'DocxFormulaError') {
        const formulaError = error as Error & { formula: string; line?: number; issue?: ExportResourceIssue };
        setConversionIssues([formulaError.issue ?? { source: 'malo-formula:' + formulaError.formula, locations: formulaError.line ? [{ line: formulaError.line, kind: 'formula' }] : [] }]);
      }
      if (wordMode && error instanceof Error && error.name === 'StructuredDocxError') setConversionIssues([(error as Error & { issue: ExportResourceIssue }).issue]);
      if (error instanceof Error && error.name === 'StructuredExportError') setConversionIssues([(error as Error & { issue: ExportResourceIssue }).issue]);
      if (error instanceof Error && error.name === 'EpubExportError') setConversionIssues((error as Error & { issues: ExportResourceIssue[] }).issues);
      if (error instanceof MissingExportResources) setMissing(error.issues);
      if (
        !(error instanceof NativeFileError && error.outputOutcome) && (
          abort.signal.aborted ||
          (error instanceof NativeFileError && error.code === 'cancelled')
        )
      )
        setMessage(t('已取消导出'));
      else if (error instanceof NativeFileError && error.outputOutcome) {
        setDestination(error.outputPath ?? '');
        setRecoveryPath(error.recoveryPath ?? '');
        const review = error.outputOutcome !== 'not-committed';
        setOutputReviewRequired(review);
        setMessage(t(
          error.code === 'export-new-name'
            ? '尚未确认全部本机来源，请换一个新文件名导出；已有文件未修改。'
            : error.code === 'export-location-unsupported'
              ? '请选择普通本机文件夹，并避开 Malo 的资料与程序目录。已有文件未修改。'
            : error.outputOutcome === 'committed-with-recovery'
            ? '导出已写入，但目标在提交时又被修改；竞争版本已留在恢复副本。请先核对目标与副本。'
            : error.outputOutcome === 'committed-unverified'
              ? '导出已写入，但恢复副本未能完成校验。请先核对目标与副本。'
              : error.outputOutcome === 'unknown'
                ? '无法确认导出是否已写入。请先核对目标文件与可用副本，再决定是否重新导出。'
                : '目标文件已变化或受保护，本次未覆盖。已生成的导出文件已保留，可核对后重新选择目标。',
        ));
      } else if (error instanceof Error && error.message === 'export-source-stale') setMessage(t('稿件或来源已变化，请重新准备后导出。'));
      else if (error instanceof Error && ['export-resource-byte-limit', 'export-resource-count-limit', 'export-content-limit'].includes(error.message)) setMessage(t('输出内容或资源超出本次容量，请缩小范围后重试。'));
      else
        setMessage(
          t('导出失败，可重试；原文件未修改。') +
            ' ' +
            (error instanceof Error ? exportProblem(error, t) : ''),
        );
    } finally {
      builder?.dispose();
      if (controller.current === abort) controller.current = null;
      setPhase('idle');
    }
  };
  const refresh = async () => {
    if (!onRefresh || controller.current || outputReviewRequired) return;
    const abort = new AbortController(); controller.current = abort; setPhase('preparing');
    try {
      const refreshed = await onRefresh(parameters, abort.signal);
      if (!refreshed && !abort.signal.aborted) setMessage(t('重新准备未完成，请检查来源或重新选择章节。'));
    } catch { if (!abort.signal.aborted) setMessage(t('重新准备未完成，请检查来源或重新选择章节。'));
    } finally { if (controller.current === abort) controller.current = null; setPhase('idle'); }
  };
  const action =
    wordMode ? '导出 Word' : epubMode ? '导出 EPUB' : kind === 'pdf'
      ? '导出 PDF'
      : kind === 'markdown'
        ? '导出 Markdown'
        : kind === 'excerpts'
          ? '导出摘录'
          : '导出 HTML';
  const reveal = async (path: string) => {
    if (!bridge || !path) return;
    try {
      await requestNativeFile(bridge, {
        operation: 'show-file',
        path,
      });
    } catch {
      setMessage(t('无法打开所在位置'));
    }
  };
  const epubSourceUnsupported = !!material.doc.structured || !!material.doc.formatSource;
  const unsupportedOriginalHtml = originalHtml && !['html', 'pdf', 'excerpts'].includes(kind);
  const unsupported = paged && !bridge || epubMode && epubSourceUnsupported || unsupportedOriginalHtml;
  const structuredSummary = useMemo(() => structuredExportSummary(snapshot.doc), [snapshot.doc]);
  const tableChoiceRequired = !excerptScope && !!snapshot.doc.structured && kind === 'markdown' && structuredSummary.tables > 0 && !htmlTables;
  const emptyExcerpts =
    excerptScope &&
    !snapshot.annotations.length &&
    !snapshot.marks.length;

  const excerpt=excerptScope || collection;
  const range=collection || excerptScope ? 'annotations' : snapshot.context.scope.kind;
  const scopeTitle=t(excerpt ? '批注摘录' : selectedText ? '所选段落' : range==='chapter' ? '本章及下级' : '全文');
  const unsaved=!excerpt && (snapshot.context.containsUnsavedChanges ??
    (snapshot.doc.draft!==undefined && snapshot.doc.draft!==snapshot.doc.content));
  const inactive=busy || outputReviewRequired;
  const canCancel=phase==='preparing' || phase==='preview';
  const readyWord=word && matches(word.snapshot) && !stale;
  const blockOutput=inactive || needsApproval || unsupported || tableChoiceRequired || emptyExcerpts ||
    stale || selectChapter || wordMode && (!readyWord || wordPreview!=='ready' && !(wordPreview==='failed' && acceptUnpreviewed));
  const caption=sourceDocument?.name ?? snapshot.doc.name;
  const fileName=snapshot.doc.name.replace(/\.[^.]+$/,'');
  const displayPath=sourceLabel ? sourceLabel+' / '+caption : snapshot.doc.filePath || caption;
  const amount=useMemo(()=>{
    if(excerpt)return snapshot.context.scope.kind==='annotations'?snapshot.context.scope.count:snapshot.annotations.length+snapshot.marks.length;
    if(!paged || snapshot.doc.structured || snapshot.doc.formatSource || snapshot.doc.fileKind==='text')return;
    const source=snapshot.doc.draft??snapshot.doc.content;
    if(source.length>128*1024 || source.includes('```'))return;
    // Only report rows for one unambiguous pipe table. Never infer page count.
    const blocks=source.split(/(?:\r?\n){2,}/).filter(s=>s.trim().startsWith('|'));
    if(blocks.length!==1)return;
    const rows=blocks[0].trim().split(/\r?\n/);
    if(rows.length>2 && /^\|[-| :]+\|\s*$/.test(rows[1]) && rows.every(row=>/^\s*\|.*\|\s*$/.test(row)))return rows.length-2;
  },[paged,excerpt,snapshot]);
  const label=(side ?? t('本篇'))+'　·　'+scopeTitle+(amount!==undefined?' · '+amount+' '+t('条'):'');
  const resetReceipt=()=>{
    setFailed(false);setCompleted(false);setMessage('');setDestination('');setRecoveryPath('');
    setMissing([]);setConversionIssues([]);
  };
  const changeKind=(newKind:ExportParameters['kind'])=>{
    if(inactive)return;
    setKind(newKind);setWordTab('parameters');setPdf(undefined);resetReceipt();
  };
  const updateParameters=(next:Partial<ExportParameters>)=>{
    if(inactive)return;
    if(next.paper!==undefined)setPaper(next.paper);
    if(next.landscape!==undefined)setLandscape(next.landscape);
    if(next.margin!==undefined)setMargin(next.margin);
    if(next.fontSize!==undefined)setFontSize(next.fontSize);
    if(next.headerFooter!==undefined)setHeaderFooter(next.headerFooter);
    if(next.footerText!==undefined)setFooterText(next.footerText);
    if(next.pageNumbers!==undefined)setPageNumbers(next.pageNumbers);
    if(next.fileStem!==undefined)setFileStem(next.fileStem);
    else setPdf(undefined);
    resetReceipt();
  };
  const changeSource=async (next:OutputRange, notes=false)=>{
    if(inactive || !onRange || controller.current)return;
    const abort=new AbortController();controller.current=abort;setPhase('preparing');
    const clean:ExportParameters={...parameters,annotationIds:undefined,structuredTables:undefined,excerptScope:notes?true:undefined,
      fileStem:undefined,kind:notes && kind==='markdown' ? 'excerpts' : !notes && kind==='excerpts' ? originalHtml?'html':'markdown':kind};
    try {
      const changed=await onRange(clean,next,abort.signal);
      if(!changed && !abort.signal.aborted)setMessage(t(next==='selection'?'选区或原稿已变化，请重新选中文字后导出。':'范围已变化，请回到文档重新选择。'));
    } finally {
      if(controller.current===abort)controller.current=null;
      setPhase('idle');
    }
  };
  const changeScope=(value:string)=>{
    if(inactive || value===range && !selectChapter)return;
    setSelectChapter(false);
    if(value===range)return;
    if(value==='chapter'){setSelectChapter(true);return;}
    if(value==='selection'){void changeSource('selection');return;}
    if(snapshot.context.scope.kind!=='document'){void changeSource('document',value==='annotations');return;}
    const notes=value==='annotations';
    setExcerptScope(notes);
    changeKind(notes && kind==='markdown'?'excerpts':!notes&&kind==='excerpts'?originalHtml?'html':'markdown':kind);
  };
  const returnToDocument=onSuspend && !completed && !outputReviewRequired ? ()=>{
    if(!controller.current)onSuspend(parameters,stale ? 'stale' : failed || !!preparationError || wordPreview==='failed');
  }:undefined;
  if(suspended)return null;
  const refreshControl=onRefresh && !(selectedText && (sourceChanged || selectionExpired)) && (stale || matches(activeSnapshot)) &&
    <Button className="output-refresh" variant="ghost" disabled={inactive} onClick={()=>void refresh()}>{t('重新准备当前稿与资源')}</Button>;
  const formatActions=<>
    {paged ? <Button variant="outline" disabled={inactive || unsupported || stale || emptyExcerpts || selectChapter}
      onClick={()=>{
        if(pdfVisible){setPdf(undefined);setWordTab('parameters');}
        else void run(true);
      }}><MaloIcon name="preview"/>{t(pdfVisible?'关闭预览':'分页预览')}</Button> :
      wordMode ? <Button variant="outline" disabled={inactive || unsupported || stale || emptyExcerpts || selectChapter}
        onClick={()=>void run(true)}>{t('更新预览')}</Button> :
        <Button variant="outline" disabled={inactive} onClick={onClose}>{t('取消')}</Button>}
    <Button className="output-commit" disabled={blockOutput} onClick={()=>void run()}>
      <Download aria-hidden="true"/>{t(action)}
    </Button>
  </>;
  const preview=pdfVisible && pdf ?
    <PdfOutputPreview key={pdf.epoch} bytes={pdf.bytes} taskId={snapshot.context.taskId} t={t} place={place}/> :
    phase==='preview' ? <output className="output-preview-state">{t('正在生成分页预览…')}</output> :
    wordMode && readyWord && word ? <div className="export-word-preview-column">
      <DocxPreview t={t} key={previewEpoch} artifact={word.artifact} stale={false} onStatus={success=>{
        setWordPreview(success?'ready':'failed');
        setMessage(t(success?'实际DOCX已读取，保存将使用同一产物。':'预览失败，DOCX仍保留，可重试或明确接受后导出。'));
        if(!success)setWordTab('parameters');
      }}/>
    </div> :
    paged || wordMode ? <OutputPaper t={t} name={snapshot.doc.name} parameters={parameters}/> :
    <section className="output-source-copy">
      <h3>{caption}</h3><p>{t('范围摘示，实际内容以导出文件为准')}</p>
      <pre>{(excerptScope ? excerptData : snapshot.doc.draft ?? snapshot.doc.content).slice(0,12000)}</pre>
    </section>;
  return <OutputWorkspace t={t} kind={kind} label={label} view={wordTab} onView={setWordTab} onBack={returnToDocument}
    busy={inactive} canCancel={canCancel} onClose={canCancel ? ()=>controller.current?.abort() : onClose}
    preview={preview} actions={formatActions}>
    <section className="output-group">
      <h3>{t('导出内容')}</h3>
      <div className="export-document" data-export-task={snapshot.context.taskId}
        data-export-snapshot={matches(activeSnapshot) && !stale ? activeSnapshot?.key : undefined}
        data-export-state={stale ? 'stale' : matches(activeSnapshot) ? 'prepared' : 'new'}>
        <strong title={snapshot.doc.filePath ?? displayPath}><MaloIcon name="file" size={17}/>
          <span>{side && side+' · '}{displayPath}</span>
        </strong>
        {unsaved ? <span className="output-dirty">{t('含未保存修改')}</span> :
          !excerpt && !snapshot.doc.formatSource && <span className="output-clean">{t('无未保存修改')}</span>}
        {scopeDescription && <small>{snapshot.context.scope.kind==='chapter' && snapshot.context.scope.title+' · '}{scopeDescription}</small>}
        {annotationIds && <small>{t('所选批注')} {annotationIds.length} · {t('仅含已提交内容')}</small>}
        {collection && <small>{t('批注摘录')} · {amount} · {t('仅含已提交内容')}</small>}
      </div>
      <OutputField label={t('范围')}>
        <select aria-label={t('导出范围')} value={selectChapter?'chapter':range} disabled={inactive || collection || !!annotationIds}
          onChange={e=>changeScope(e.target.value)}>
          {!collection && !annotationIds && <>
            <option value="document">{t('全文')}</option>
            {!originalHtml && snapshot.doc.fileKind!=='text' && <option value="chapter">{t('本章及下级')}</option>}
            {!originalHtml && !snapshot.doc.structured && <option disabled={!selectedText&&!retainedSelection} value="selection">
              {t(selectedText||retainedSelection?'所选段落':'所选段落（请从选区进入）')}</option>}
          </>}
          <option value="annotations">{t('已提交批注摘录')}</option>
        </select>
      </OutputField>
      {showChapters && (chapters.length ? <OutputField label={t('章节')}>
        <select aria-label={t('选择章节')} value={currentChapter ?? ''} disabled={inactive} onChange={e=>{
          const selected=chapters[Number(e.target.value)];
          if(selected && selected.ordinal!==currentChapter)void changeSource(selected);
        }}>
          <option value="" disabled>{t('选择章节')}</option>
          {chapters.map(chapter=><option key={chapter.ordinal} value={chapter.ordinal}>{chapter.ordinal+1} · {chapter.title}</option>)}
        </select>
      </OutputField> : <p className="output-help">{t('没有可用章节，请重新选择范围。')}</p>)}
      <OutputField label={t('格式')}>
        <select aria-label={t('导出格式')} value={kind} disabled={inactive} onChange={e=>changeKind(e.target.value as ExportParameters['kind'])}>
          {bridge && <option value="pdf">PDF</option>}
          {!originalHtml && <option value="docx">Word</option>}
          <option value="html">{t('离线 HTML')}</option>
          {excerptScope ? <option value="excerpts">Markdown</option> : !originalHtml && <option value="markdown">Markdown</option>}
          {!originalHtml && !epubSourceUnsupported && <option value="epub">EPUB</option>}
        </select>
      </OutputField>
      {(!bridge || unsupported) && <p className="output-help">{t(unsupported && epubMode?'此EPUB出口仅支持TXT与Markdown，请选择其他可用格式。':'请使用桌面版导出 PDF')}</p>}
      {excerpt && pendingNotes && <p className="output-help">{t('未提交的输入不进入摘录。')}</p>}
      {stale && <div className="export-range-note" role="alert">
        <Info aria-hidden="true"/><p>{t(resourcesChanged ? '图片已变化或无法读取，请重新准备当前稿与资源。' : collection ? '批注或出处已变化，请重新查询后选择；原记录仍保留。' : selectedText ? '选区或原稿已变化，请重新选中文字后导出。' : '稿件或来源已变化，请重新准备后导出。')}</p>
      </div>}
      {reviewReferences && <div className="export-selection-review">
        <details open>
          <summary>{t('选区引用了其他行，核对以下完整内容后再导出。')}</summary>
          <pre>{snapshot.doc.content}</pre>
        </details>
        <label className="check-setting"><input type="checkbox" checked={!needsApproval} disabled={busy || stale}
          onChange={event => approveSelection(event.target.checked ? snapshot.context.taskId : undefined)} />{t('包含这些引用定义')}</label>
      </div>}
      {emptyExcerpts && <p className="output-help export-format-note">{t(annotationIds===undefined?'当前文档没有可导出的批注或书签。':'所选批注已失效，请重新选择后导出。')}</p>}
    </section>
    {(paged||wordMode)&&<OutputPageOptions t={t} disabled={inactive} parameters={parameters} onChange={updateParameters} defaultName={fileName}>
      {pdfVisible && !stale && refreshControl}
    </OutputPageOptions>}
    <div className="output-details">
      {initialParameters && !collection && !excerptScope && !pdfVisible && <p className="output-help">{t('导出参数已恢复，将按当前稿件重新生成。')}</p>}
      {wordMode&&<p className="output-help">{t('更新预览将生成并读取实际 DOCX。常用公式和表格可编辑，图形为图片，字体与分页以办公软件为准。')}</p>}
      {wordMode && readyWord && wordPreview==='failed' && <label className="check-setting">
        <input type="checkbox" checked={acceptUnpreviewed} onChange={e=>setAcceptUnpreviewed(e.target.checked)}/>{t('接受未预览状态，仍然导出这份DOCX')}
      </label>}
      {kind === 'html' && (
        <p className="output-help export-format-note">
          {t('适合离线阅读，包含可读取的图片与字体。')}
        </p>
      )}
      {epubMode && !epubSourceUnsupported && <p className="output-help export-format-note">{t('TXT与核心Markdown生成EPUB，字体和分页由阅读器决定；不兼容的图片、公式、图表、对齐样式及链接会明确报出。')}</p>}
      {kind === 'markdown' && (
        <p className="output-help export-format-note">
          {t(material.doc.structured ? '结构稿文字按字面输出，公式保留LaTeX源，图片嵌入文件；阅读器须支持公式及数据图片。' : 'Markdown 副本不改变当前文件路径；相对图片仍引用原位置。')}
        </p>
      )}
      {!!material.doc.structured && kind === 'markdown' && structuredSummary.tables > 0 && <label className="check-setting"><input type="checkbox" checked={htmlTables} disabled={inactive} onChange={event => setHtmlTables(event.target.checked)} />{t('本次使用内嵌HTML保留表格跨度与嵌套；部分Markdown阅读器不支持。')}</label>}
      {snapshot.doc.structured && !excerpt && <>
        <p className="output-help">{t('输出当前校订稿的重排文档，不复刻原件版面；导出不改变库内保存状态。')}</p>
        <p className="output-help">{t('原页可检索 PDF 尚未完成逐页验证，暂不提供。')}</p>
        {structuredSummary.unreviewed>0 && <p className="output-help" data-structured-review-note>{t('本次产物含未核对对象，请按原件检查；导出不标记为已核对。')} {structuredSummary.unreviewed}</p>}
      </>}
      {matches(activeSnapshot) && !stale && !pdfVisible && <p className="output-help">{t('正文与资源已固定；再次导出沿用本次内容。')}</p>}
      {(!pdfVisible || stale) && refreshControl}
      {message && (
        <output ref={resultElement} aria-live="polite" className="export-result">
          {message}
        </output>
      )}
      {preparationError && <p role="alert">{preparationError}</p>}
      {(preparationError || conversionIssues.length > 0 || missing.length > 0) && (
        <div className="missing-resources">
          {missing.length > 0 && <ul>
            {missing.map((resource) => (
              <li key={resource.source + ':' + (resource.structured?.blockId ?? '')}>{resource.source || t('图片地址为空')}</li>
            ))}
          </ul>}
          <Button variant="outline" disabled={busy || outputReviewRequired} onClick={() => onRepair(parameters, missing.length ? missing : conversionIssues)}>
            {t('返回修复')}
          </Button>
          {missing.length > 0 && !snapshot.doc.structured && <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run(lastPreview.current, true)}
          >
            {t('使用占位提示继续')}
          </Button>}
        </div>
      )}
      {[{ path: destination, label: '目标文件' }, { path: recoveryPath, label: '保留副本' }].filter((item) => item.path).map((item) => (
        <div className="export-destination" key={item.label}>
          <span>{recoveryPath ? t(item.label) + t('：') : ''}{item.path}</span>
          <ToolButton label={t(item.label) + ' · ' + t('打开所在文件夹')} onClick={() => void reveal(item.path)}>
            {t('打开所在文件夹')}
          </ToolButton>
        </div>
      ))}
      {outputReviewRequired && (
        <Button variant="outline" onClick={() => setOutputReviewRequired(false)}>
          {t('已核对目标与副本，允许再次导出')}
        </Button>
      )}
    </div>
  </OutputWorkspace>;
}
