import { useCallback, lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { ReaderStorage } from '@/lib/reader-storage';
import type { Annotation, AnnotationColor } from '@/lib/annotations';
import { libraryResourceIds } from '@/lib/library-resource-roots';
import { type SelectedHtmlResource } from '@/lib/html-intake';
import { reopenFormatReading, type StoredFormatReading } from '@/lib/format-reading-intake';
import type { EpubChapterReading, EpubReadingBook } from '@/lib/epub-reading';
import { htmlRangeOffsets, htmlTextRange, type HtmlReadingPosition } from '@/lib/html-reader-content';
import { htmlFormatIdentity, prepareHtmlResourceUpdate, prepareHtmlPortablePayload, type HtmlResourceUpdate, type HtmlAnnotationState, type HtmlPortablePayload } from '@/lib/html-library-reading';
import { useHtmlAnnotations } from '@/hooks/use-html-annotations';
import { createHtmlReadingBridge, type HtmlReadingBridge, type HtmlReadingSelection } from '@/lib/html-reading-bridge';
import { useWorkspaceFind } from './workspace-find-context';
import { findHighlightRules } from '@/lib/find-highlight';
import { formatReadingProblem } from '@/lib/format-reading-file';
import { HtmlReader } from './html-reader';
import { LoadingIndicator } from './loading-indicator';
import { SelectionBubble } from './workspace-controls';
import { MaloIcon } from './malo-icon';
import { SelectionCopyButton } from './selection-context';
import { SelectionAnnotations } from './selection-annotations';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import './html-library-workspace.css';

const DocxReader = lazy(() => import('./docx-reader').then(module => ({ default: module.DocxReader })));
const EpubReader = lazy(() => import('./epub-reader').then(module => ({ default: module.EpubReader })));

export type HtmlLibraryWorkspaceProps = {
  doc: ReaderDocument; storage: ReaderStorage; bodyStyle?: CSSProperties;
  onPosition: (position: HtmlReadingPosition) => void; t: (key: string) => string;
  annotations?: Annotation[];
  onAnnotationsChange?: Dispatch<SetStateAction<Annotation[]>>;
  onAnnotationState?: (state: HtmlAnnotationState | null) => void;
  revealAnnotation?:boolean;
  onReadingBridge?: (bridge: HtmlReadingBridge | null) => void;
  onQuestionSelection?: (selection: HtmlReadingSelection, anchorId: string) => void;
  onOpenDocxOriginal?: (original: Blob, name: string) => Promise<void>;
  /** Host checks expectedIdentity against its latest whole-library snapshot,
   * commits resources atomically, then publishes. It never replays an old UI copy. */
  onResourceCommit?: (update: HtmlResourceUpdate, signal: AbortSignal) => Promise<boolean>;
  /** Hands a fixed candidate to W's existing output task. W retains the
   * missing-resource consent gate; this reader never downloads or writes. */
  onPortable?: (payload: HtmlPortablePayload, signal: AbortSignal) => Promise<void>;
};

/** A new source/resource identity unmounts the prior session before loading. */
export function HtmlLibraryWorkspace(props: HtmlLibraryWorkspaceProps) {
  const source = props.doc.formatSource;
  const identity = source ? JSON.stringify({ ...source, position: undefined }) : '';
  return <HtmlLibrarySession key={JSON.stringify([props.doc.id, identity])} {...props} />;
}

function HtmlLibrarySession(props: HtmlLibraryWorkspaceProps) {
  const latest = useRef(props), host = useRef<HTMLDivElement>(null), find = useWorkspaceFind();
  const register = find?.register, refresh = find?.refresh;
  useLayoutEffect(() => { latest.current = props; });
  const [attempt,retry]=useState(0);
  const [opened, setOpened] = useState<StoredFormatReading>(), [error, setError] = useState('');
  const [epub, setEpub] = useState<{ book: EpubReadingBook; session: EpubChapterReading | null }>();
  const htmlSession = opened?.kind === 'html' ? opened.session : undefined;
  const session = htmlSession ?? (opened?.kind === 'docx' ? opened.reading.session : opened?.kind === 'epub' && epub?.book === opened.book ? epub.session ?? undefined : undefined);
  const coverage = props.t(opened?.kind === 'docx' ? 'DOCX 内容重排正文' : opened?.kind === 'epub' ? 'EPUB 当前章节正文（非全书）' : 'HTML 安全重排正文');
  const [docxMode, setDocxMode] = useState<'quick' | 'reflow'>(() => props.doc.formatSource?.position ? 'reflow' : 'quick');
  const [reveal, setReveal] = useState<{ chapterId: string; from: number; to: number; requestId: number }>();
  const request = useRef(0), operation = useRef<AbortController | null>(null);
  const bridge = useRef<HtmlReadingBridge | null>(null), questionId = useId();
  const [resourceOpen, setResourceOpen] = useState(false), [selected, setSelected] = useState<SelectedHtmlResource[]>([]);
  const [busy, setBusy] = useState(false), [actionError, setActionError] = useState('');
  const [color, setColor] = useState<AnnotationColor>('yellow');
  const revealDocxNote=!!props.revealAnnotation && opened?.kind==='docx';
  const [wasRevealing,setWasRevealing]=useState(false);
  if (wasRevealing!==revealDocxNote) {
    setWasRevealing(revealDocxNote);
    if(revealDocxNote)setDocxMode('reflow');
  }
  const [docxReady, setDocxReady] = useState(false);
  const ready = useCallback(() => setDocxReady(true), []);
  const packageVersion=props.doc.formatSource?.parserVersion;
  const annotatable=useMemo(()=>htmlSession ?? (docxReady && opened?.kind==='docx' && docxMode==='reflow' && packageVersion
    ? {...opened.reading.session,formatSource:{kind:'docx' as const,parserVersion:packageVersion}}:undefined),
    [htmlSession,opened,docxReady,docxMode,packageVersion]);
  const annotations = useHtmlAnnotations({ session: annotatable, documentId: props.doc.id, locked: !!props.doc.locked, host,
    annotations: props.annotations, onChange: props.onAnnotationsChange, onState: props.onAnnotationState,
    trackSelection: !!props.onReadingBridge || !!props.onQuestionSelection || !!props.onAnnotationsChange && !props.doc.locked,
    reveal: range => { if (annotatable) setReveal({ ...range, chapterId: annotatable.content.chapterId, requestId: ++request.current }); } });
  const readingSelection = useRef(annotations.selected);
  useLayoutEffect(() => { readingSelection.current = annotations.selected; });
  const bridgeEnabled = !!props.onReadingBridge || !!props.onQuestionSelection;
  useEffect(() => {
    if (!htmlSession || !bridgeEnabled) return;
    let current = true;
    const value = createHtmlReadingBridge({ documentId: props.doc.id, session: htmlSession,
      isCurrent: () => current && latest.current.doc.formatSource?.kind === 'html' && htmlFormatIdentity(latest.current.doc.formatSource) === htmlFormatIdentity(htmlSession.formatSource),
      selection: () => {
        const root = host.current?.querySelector<HTMLElement>('.html-reader-body'), selection = document.getSelection();
        const actual = root && selection?.rangeCount && !selection.isCollapsed ? htmlRangeOffsets(root, htmlSession.content, selection.getRangeAt(0)) : null;
        return actual ?? readingSelection.current?.value ?? null;
      },
      reveal: range => setReveal({ ...range, chapterId: htmlSession.content.chapterId, requestId: ++request.current }),
    });
    bridge.current = value; latest.current.onReadingBridge?.(value);
    return () => { current = false; if (bridge.current === value) bridge.current = null; latest.current.onReadingBridge?.(null); };
  }, [htmlSession, bridgeEnabled, props.doc.id]);
  useEffect(() => {
    const controller = new AbortController(), current = latest.current;
    if (!current.doc.formatSource) { setError(current.t('此格式的阅读入口尚未接入，原件仍保留在资料库。')); return; }
    const source = current.doc.formatSource, release = current.storage.protectResources(libraryResourceIds([current.doc]));
    let retained: StoredFormatReading | undefined;
    void current.storage.resourcesFor({ imported: [current.doc] }).then(resources => reopenFormatReading(source, resources, { name: current.doc.name, signal: controller.signal }))
      .then(value => { if (controller.signal.aborted) { if (value.kind === 'epub') value.book.dispose(); } else { retained = value; setOpened(value); } })
      .catch(error => { if (!controller.signal.aborted) setError(current.t(formatReadingProblem(error,source.source.byteLength))); });
    return () => { controller.abort(); operation.current?.abort(); if (retained?.kind === 'epub') retained.book.dispose(); release(); };
  }, [attempt]);
  useEffect(() => {
    if (!session || !register || !refresh) return;
    const key = `workspace-find-${props.doc.id}`, sheet = document.createElement('style');
    sheet.textContent = findHighlightRules(key);
    document.head.append(sheet);
    const article = () => host.current?.querySelector<HTMLElement>('.html-reader-body') ?? null;
    const view = () => host.current?.querySelector<HTMLElement>('.html-reader') ?? host.current?.querySelector<HTMLElement>('.docx-reader-frame') ?? null;
    const version = JSON.stringify([session.source.byteVersion, props.doc.formatSource?.parserVersion, session.content.chapterId]);
    const quick = () => !!host.current?.querySelector('[data-docx-mode="quick"]');
    const position = () => { const value = latest.current.doc.formatSource?.position; return value?.chapterId === session.content.chapterId ? value : undefined; };
    const dispose = register(props.doc.id, 'body', {
      view, coverage, text: () => session.content.text,
      anchor: () => position()?.utf16Offset ?? 0,
      chapters: () => session.content.headings.map(heading => ({ from: heading.from, title: heading.title })),
      capture: () => quick() ? null : ({ version, offset: position()?.utf16Offset ?? 0, quote: position()?.quote ?? '', top: view()?.scrollTop ?? 0 }),
      restore: location => { if (location.version !== version || !view() || quick()) return false; view()!.scrollTop = location.top; return true; },
      highlight: (matches, current) => {
        const root = article(); if (!root || !CSS.highlights) return;
        const ranges = matches.slice(0, 512).flatMap(match => { const range = htmlTextRange(root, session.content, match.from, match.to); return range ? [range] : []; });
        const selected = current && htmlTextRange(root, session.content, current.from, current.to);
        CSS.highlights.set(key, new Highlight(...ranges)); CSS.highlights.set(key + '-current', new Highlight(...(selected ? [selected] : [])));
      },
      reveal: match => setReveal({ chapterId: session.content.chapterId, from: match.from, to: match.to, requestId: ++request.current }),
    });
    refresh();
    return () => { dispose(); sheet.remove(); CSS.highlights?.delete(key); CSS.highlights?.delete(key + '-current'); };
  }, [session, register, refresh, props.doc.id, props.doc.formatSource?.parserVersion, coverage]);
  useEffect(() => { if (opened?.kind === 'docx') refresh?.(); }, [docxMode, opened?.kind, refresh]);

  const live = () => htmlSession && latest.current.doc.formatSource?.kind === 'html' && htmlFormatIdentity(latest.current.doc.formatSource) === htmlFormatIdentity(htmlSession.formatSource);
  const cancelAction = () => { operation.current?.abort(); operation.current = null; setBusy(false); setResourceOpen(false); setSelected([]); setActionError(''); };
  const saveResources = async () => {
    if (!htmlSession || !live() || latest.current.doc.locked || !latest.current.onResourceCommit || operation.current) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setActionError('');
    let release: (() => void) | undefined;
    try {
      const resources = await props.storage.resourcesFor({ imported: [latest.current.doc] });
      const update = await prepareHtmlResourceUpdate(htmlSession.formatSource, resources, selected, controller.signal);
      controller.signal.throwIfAborted(); if (!live() || latest.current.doc.locked) throw new Error('html-source-changed');
      release = props.storage.protectResources(update.resources.map(resource => resource.id));
      const saved = await latest.current.onResourceCommit(update, controller.signal);
      if (!saved) throw new Error('html-source-changed');
      if (!controller.signal.aborted) { setResourceOpen(false); setSelected([]); }
    } catch { if (!controller.signal.aborted) setActionError(props.t('图片未更新，原件和已保存资源仍保留。请检查图片或重新打开资料。')); }
    finally { release?.(); if (operation.current === controller) operation.current = null; if (!controller.signal.aborted) setBusy(false); }
  };
  const exportPortable = async () => {
    if (!htmlSession || !live() || !latest.current.onPortable || operation.current) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setActionError('');
    try {
      const payload = await prepareHtmlPortablePayload(props.doc.id, props.doc.name, htmlSession, { signal: controller.signal, allowMissingResources: true });
      controller.signal.throwIfAborted(); if (!live()) throw new Error('html-source-changed');
      await latest.current.onPortable(payload, controller.signal);
    } catch {
      if (!controller.signal.aborted) setActionError(props.t('便携HTML尚未交付，请重试。原件和批注仍保留。'));
    } finally { if (operation.current === controller) operation.current = null; if (!controller.signal.aborted) setBusy(false); }
  };
  const paths = htmlSession ? [...new Set(htmlSession.content.resources.flatMap(resource => resource.path ? [resource.path] : []))] : [];
  return <div ref={host} className="html-library-workspace">
    <div className="html-library-content">{error ? <p role="alert">{error}<Button variant="outline" onClick={()=>{setError('');retry(n=>n+1);}}>{props.t('重试原件')}</Button></p> : opened ? <Suspense fallback={<LoadingIndicator pending label={props.t('正在准备只读资料…')} scopeKey={props.doc.id} />}>
      {opened.kind === 'html' ? <HtmlReader t={props.t} session={opened.session} bodyStyle={props.bodyStyle} position={props.doc.formatSource?.position} reveal={reveal} onPosition={props.onPosition} onSelection={annotations.onSelection} />
        : opened.kind === 'docx' ? <DocxReader onReady={ready} reading={opened.reading} onSelection={annotations.onSelection}
          onFind={()=>{setDocxMode('reflow');find?.open(props.doc.id,'body');}} position={props.doc.formatSource?.position} reveal={reveal} bodyStyle={props.bodyStyle} onPosition={props.onPosition} mode={docxMode} onModeChange={setDocxMode} onOpenOriginal={props.onOpenDocxOriginal} t={props.t} />
        : <EpubReader book={opened.book} position={props.doc.formatSource?.position} bodyStyle={props.bodyStyle} onPosition={props.onPosition} reveal={reveal} t={props.t}
          onNavigate={() => setReveal(undefined)} onSession={value => setEpub(previous => previous?.book === opened.book && previous.session === value ? previous : { book: opened.book, session: value })} />}
    </Suspense> : <LoadingIndicator pending label={props.t('正在准备只读资料…')} scopeKey={props.doc.id} />}</div>
    {htmlSession && (props.onResourceCommit && paths.length > 0 || props.onPortable) && <div className="html-library-actions" data-reader-tool>
      {props.onResourceCommit && paths.length > 0 && <Button size="sm" variant="ghost" disabled={busy || props.doc.locked} onClick={() => { setResourceOpen(true); setActionError(''); }}>{props.t('补选HTML图片')}</Button>}
      {props.onPortable && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void exportPortable()}>{props.t('导出便携HTML')}</Button>}
      {busy && <output>{props.t('正在准备…')}</output>}{actionError && <p role="alert">{actionError}</p>}
    </div>}
    {annotatable && annotations.selected && (htmlSession && props.onQuestionSelection || !props.doc.locked && props.onAnnotationsChange && annotations.selected.anchor) && <SelectionBubble retainedRange={annotations.selected.range} className="annotation-toolbar" label={props.t('选中文字工具')}>
      <SelectionCopyButton key={props.doc.id} t={props.t} title={props.t('复制')} iconOnly
        copy={()=>navigator.clipboard.writeText(annotations.selected!.value.quote)}/>
      {!props.doc.locked && props.onAnnotationsChange && annotations.selected.anchor && <SelectionAnnotations anchor={annotations.selected.anchor} color={color} colors={[]} onColor={setColor} onHighlight={annotations.highlight} onComment={annotations.comment} canClear={annotations.coverage.any} appliedColor={annotations.coverage.color} t={props.t} />}
      {htmlSession && props.onQuestionSelection && <button id={questionId} aria-label={props.t('问这段')} title={props.t('问这段')} onMouseDown={event => event.preventDefault()} onClick={() => { const selection = bridge.current?.capture(); if (selection) latest.current.onQuestionSelection?.(selection, questionId); }}><MaloIcon name="selectionAI"/></button>}
    </SelectionBubble>}
    {!htmlSession && actionError && <p role="alert" className="html-reader-notice">{actionError}</p>}
    {resourceOpen && <DialogFrame title={props.t('补选HTML图片')} closeLabel={props.t('关闭')} onClose={cancelAction} busy={busy} className="html-resource-dialog" actions={<><Button variant="outline" onClick={cancelAction}>{props.t('取消')}</Button><Button disabled={busy || !selected.length} onClick={() => void saveResources()}>{props.t('保存图片')}</Button></>}>
      <p>{props.t('仅使用你为下列引用明确选择的图片，不读取其他文件或联网。')}</p>
      {paths.map(path => <label key={path}>{path}<input type="file" accept="image/png,image/jpeg,image/webp" aria-label={props.t('选择图片') + ' ' + path} disabled={busy} onChange={event => { const file = event.currentTarget.files?.[0]; if (file) setSelected(current => [...current.filter(item => item.path !== path), { path, bytes: file }]); }} /></label>)}
      {actionError && <p role="alert">{actionError}</p>}
    </DialogFrame>}
  </div>;
}
