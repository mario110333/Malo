/* eslint-disable jsx-a11y/no-noninteractive-element-to-interactive-role, jsx-a11y/prefer-tag-over-role -- Rendered Markdown is the keyboard entry to the single rich-text engine. */
import { isDarkTheme } from '@/lib/themes';
import { documentAssetRoot } from '@/lib/document-association';
import { useReaderChapterFolds } from '@/hooks/use-reader-chapter-folds';
import { useChapterViewState } from '@/hooks/use-chapter-view-state';
import { ChapterMenu, ChapterOutline, OutlineTitle } from './chapter-outline';
import { chapterScope, requestChapterCommand, revealFoldedElement, chapterReadingPercent } from '@/lib/chapter-fold-state';
import { captureEditorSnapshot, revealEditorLine, type EditorKind } from '@/lib/editor-session';
import { useComparisonSession, type ComparisonActions, type PaneActions } from '@/hooks/use-comparison-session';
export type { ComparisonActions } from '@/hooks/use-comparison-session';
import './chapter-folds.css';
import { createPortal } from 'react-dom';
import { useBodyFindTarget } from './workspace-find';
import type { TocItem } from '@/lib/markdown';
import { BodyFormatStandby } from './document-quick-access';
import { MarkdownFormatReview } from './markdown-format-review';
import { useBodyActivation, type BodyActivationRequest } from '@/hooks/use-body-activation';
import { useEditorModeController } from '@/hooks/use-editor-mode-controller';
import { LoadingIndicator } from './loading-indicator';
import { EditorCommandRow } from './editor-command-row';
import {
  Suspense,
  useLayoutEffect,
  useCallback,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type Ref,
  type ReactNode,
  type SetStateAction,
} from 'react';

import { ReplacementNotice } from './replacement-notice';
import type { Replacement } from '@/hooks/use-comparison-undo';
import type { ReaderDocument } from '@/lib/documents';
import { type ComparisonState, namespaceDocument } from '@/lib/comparison';
import type { Position, Mark } from '@/lib/reader-storage';
import { nativeWeight, type Settings } from '@/lib/settings';
import { type AnnotationColor, type Annotation } from '@/lib/annotations';
import {
  previewBlocks,
  revealCitation,
  type ReadingCitation,
  visiblePreviewLine,
  scrollPreviewToLine,
} from '@/lib/preview-lines';
import { cancelReadingNavigation, deferReadingResume, scrollReadingTarget } from '@/lib/reading-navigation';
import { isFocusingReadingSelection } from '@/lib/reading-selection';
import { useMarkdownPreview } from '@/hooks/use-markdown-preview';
import { textDocumentFormat } from '@/lib/document-text-kind';
import { useDiagrams } from '@/hooks/use-diagrams';
import { useReaderTools } from '@/hooks/use-reader-tools';
import { DocumentResourceNotice } from './document-resource-notice';
import { useAnnotations, type AnnotationNavigation } from '@/hooks/use-annotations';
import {
  canMeasureReadingViewport,
  captureAnchor,
  loadAnchor,
  restoreAnchor,
  storeAnchor,
} from '@/lib/reading-anchor';
import { MediaViewer, type ReaderMedia } from './media-viewer';
import { SelectionAnnotations } from './selection-annotations';
import { SelectionMore } from './reading-selection-format';
import { ReadingSelectionFallback } from './reading-selection-fallback';
import { readOnlyDocumentSource } from '@/lib/document-association';
import { SelectionCopyButton, SelectionExportButton } from './selection-context';
import { copyReadingSelection, selectedMarkdown } from '@/lib/structured-clipboard';
import { AiDocumentSummary, AiSelectionButton } from './selection-ai';
import { DualDocumentColumns } from './dual-document-columns';
import { ReadingLinkToolbar } from './reading-link-toolbar';
import { chapterLine, type LinkSide } from '@/lib/reading-link';
import { chapterHeadings, type Chapter } from '@/lib/chapter-match';
import type { ComponentPropsWithoutRef } from 'react';
import type { AiReviewProps } from './ai-document-review';
import { lazy } from 'react';
const AiReview = lazy(()=>import('./ai-document-review').then(m=>({default:m.AiDocumentReview})));
import { captureReadingAiTarget } from '@/lib/ai-reading-target';
import { AnnotationPanel } from './annotation-panel';
import { DeleteIconButton } from './delete-icon-button';
import { Bookmark } from 'lucide-react';
import {
  SelectionBubble,
  SplitDivider } from './workspace-controls';
import type { TextAnchor } from '@/lib/annotations';

import {
  captureEditingViewport,
  restoreEditingViewport,
  stabilizeEditingViewport,
  type EditingViewport,
} from '@/lib/editing-viewport';
import {
  MarkdownEditor, VisualEditor, loadVisualEditor,
} from './prepared-editors';
import type { EditorActions } from './markdown-editor';
import { chooseChapter } from '@/lib/reading-motion';
import { SourceControls, SourcePreviewHeader, ReturnToBody } from './source-controls';
import { useSourcePreview } from '@/hooks/use-source-preview';
import { useSourceSelection } from '@/hooks/use-source-selection';
import { FloatingPanel } from './floating-panel';
import { OperationHint } from './operation-hint';
import { useLocateNote, type NoteRequest } from './library-notes';
import { useCaretHeading } from '@/hooks/use-caret-heading';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import { ChapterRail, ReadingBar, ReadingEnd } from './reading-edge-tools';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { useEditorWarmup } from '@/hooks/use-editor-warmup';
type Shared = {
  holdStartup?: () => (() => void) | undefined;
  noteRequest?: NoteRequest|null;
  onNoteLocated?: () => void;
  onNoteCitation?: (href: string, view: HTMLElement, side: LinkSide, id: string) => void;
  onFeedback: (message: string) => void;
  onFoldNotice: (message: string) => void;
  onSaveChanges: (doc: ReaderDocument) => void;
  nativeSave: boolean;
  onAnnotationExcerpt?: (doc: ReaderDocument, ids: string[]) => void;
  fileBusy?: boolean;
  editorRowTarget?: HTMLElement | null;
  sourceReturnTarget?: HTMLElement | null;
  renderFileNotice?: (doc: ReaderDocument) => ReactNode;
  renderSave?: (doc:ReaderDocument,side:'left'|'right')=>ReactNode;
  renderDocumentAi?: (doc: ReaderDocument,side:'left'|'right') => ReactNode;
  onInsertImage?: (documentId: string, file?: File) => Promise<string | null>;
  replacements: Partial<Record<'left' | 'right', Replacement>>;
  onUndoReplacement: (side: 'left' | 'right') => void;
  navigation?: {
    documentId: string;
    side?: 'left' | 'right';
    citation?: ReadingCitation;
    fragment?: string;
    line?: number;
    token: number;
    recordReturn?: boolean;
  } | null;
  onResume: () => void;
  resumeAt?: { documentId: string; line: number; token: number; viewId?: string } | null;
  onHighlightColor: (color: AnnotationColor) => void;
  docs: ReaderDocument[];
  settings: Settings;
  onSettings?: (patch: Partial<Settings>) => void;
  onSourceZoom: (delta: number | null) => void;
  annotations: Annotation[];
  marks: Mark[];
  setAnnotations: Dispatch<SetStateAction<Annotation[]>>;
  setMarks: Dispatch<SetStateAction<Mark[]>>;
  t: (key: string) => string;
  onDocumentChange: (id: string, value: string) => void;
  onProgress: (id: string, position: Position) => void;
};
type PaneProps = Shared & {
  ref: Ref<PaneActions>;
  viewId: string;
  editView: EditorKind | 'read';
  peerEditing: boolean;
  onStartEdit: (receiving?: Promise<void>) => Promise<boolean>;
  onEnterEdit: (mode: EditorKind) => void;
  onEditMode: (mode: EditorKind | 'read') => void;
  side: 'left' | 'right';
  doc: ReaderDocument;
  active: boolean;
  position?: Position;
  onFocusPane: () => void;
  onOutlineReady: (side:LinkSide,id:string,chapters:Chapter[])=>void;
  onNavigate: (side:LinkSide,heading?:number)=>void;
  progressLinked: boolean;
  onPosition: (position: Position) => void;
  onZoom: (delta: number | null) => void;
};

function paneAnchor(view: HTMLElement) {
  return { text: captureAnchor(view), top: view.scrollTop };
}

function stillAtAnchor(view: HTMLElement, top: number) {
  // A taller viewport can clamp the scroll position at the end of a file.
  const maximum = Math.max(0, view.scrollHeight - view.clientHeight);
  return Math.abs(view.scrollTop - Math.min(top, maximum)) <= 0.5;
}

// In React 19.2.6 a forwardRef pane keeps the initial useEffectEvent callbacks,
// so a sidebar jump misses bookmarks created after the pane mounted.
function ComparePane(
  {
    ref,
    noteRequest, onNoteLocated, onNoteCitation,
    onAnnotationExcerpt,
    onFeedback,
    onFoldNotice,
    onSaveChanges,
    nativeSave,
    onInsertImage,
    viewId,
    side,
    doc,
    active,
    position,
    docs,
    settings,
    onSettings,
    onSourceZoom,
    annotations,
    marks,
    setAnnotations,
    setMarks,
    t,
    onFocusPane,
    onOutlineReady,
    onNavigate,
    progressLinked,
    onPosition,
    onZoom,
    onDocumentChange,
    onHighlightColor,
    editView,
    peerEditing,
    onStartEdit,
    onEnterEdit,
    onEditMode,
    holdStartup,
    resumeAt,
    navigation,
    onResume,
    replacements,
    onUndoReplacement,
    renderFileNotice,
    renderSave,
    renderDocumentAi,
    fileBusy,
    editorRowTarget,
    sourceReturnTarget,
  }: PaneProps,
) {
  'use no memo'; // The scroll root is shared by reader and editor DOM.
  const editing = editView !== 'read';
  const [sourcePreviewOpen, setSourcePreviewOpen] = useState(false);
  const [sourceEntryLine, setSourceEntryLine] = useState(1);
  const [customSourceRatio, setSourceRatio] = useState<number>();
  const [sourceTab, setSourceTab] = useState<'source' | 'preview'>('source');
  const [sourceCompact, setSourceCompact] = useState(false);
  const [sourceNarrow, setSourceNarrow] = useState(false);
  const sourceStacked = settings.sourceLayout === 'rows' || settings.sourceLayout === 'auto' && sourceNarrow;
  const sourceRatio = customSourceRatio ?? (sourceStacked ? 46 : 50);
  const sourceLayout = useRef<HTMLDivElement>(null);
  const sourcePreviewRef = useRef<HTMLDivElement>(null);
  const sourceActions = useRef<EditorActions>(null);
  const paneElement = useRef<HTMLElement>(null);
  const aiDocument = useRef(doc);
  useLayoutEffect(()=>{aiDocument.current=doc;},[doc]);
  type PanelKind = 'toc' | 'annotations' | 'bookmarks';
  const [panelState, setPanelState] = useState<{ kind: PanelKind | null; open: boolean }>({kind:null,open:false});
  const panelTab = panelState.open ? panelState.kind : null;
  const outlineAnchor = `compare-progress-outline-${side}`;
  // Closing a utility must not unmount its unfinished reply or comment edit.
  const setPanelTab = useCallback((next: PanelKind | null | ((value: PanelKind | null) => PanelKind | null)) => {
    setPanelState(previous => {
      const kind = typeof next === 'function' ? next(previous.open ? previous.kind : null) : next;
      return kind === null ? {kind:previous.kind,open:false} : {kind,open:true};
    });
  }, []);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(
    null,
  );
  const [entryViewport, setEntryViewport] = useState<EditingViewport>();
  const [selectionRequest, setSelectionRequest] = useState<(BodyActivationRequest & { documentId: string; background?: boolean }) | null>(null);
  const exitViewport = useRef<EditingViewport | null>(null);
  const sourceExitLine = useRef<{ documentId: string; line: number } | null>(null);
  const sourceReturnTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    exitViewport.current = null;
    sourceExitLine.current = null;
    clearTimeout(sourceReturnTimer.current);
  }, [doc.id]);
  const restoredDocument = useRef('');
  const resizeAnchor = useRef<ReturnType<typeof paneAnchor> | null>(null);
  const readingSize = useRef({ width: 0, height: 0, until: 0 });
  const progressTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const latestProgress = useRef<(preserveAnchor?: boolean) => void>(() => {});
  useEffect(() => () => clearTimeout(progressTimer.current), [doc.id, editing]);
  const readingContent = useRef<HTMLDivElement>(null);
  const plainText = textDocumentFormat(doc) === 'text';
  useEditorWarmup(!editing && !plainText ? (doc.draft ?? doc.content) : null);
  const editorController = useEditorModeController({
    scope: viewId + ':' + doc.id, documentId: doc.id, documentIds: docs.map(item => item.id),
    value: doc.draft ?? doc.content, mode: editView, unavailable: doc.unloaded,
    locked: doc.locked, t, onError: message => setError(message), onValue: onDocumentChange, acquire: onStartEdit,
    peerEditing,
    beforeEnter: (to, entry) => {
      if (reader.current) {
        setEntryViewport(entry?.resume?.viewport ?? captureEditingViewport(reader.current, 0.5));
        if (to === 'source') setSourceEntryLine(entry?.resume?.scroll ? 0 : visiblePreviewLine(reader.current, previewBlocks(reader.current)));
      }
      setSelectionRequest(to === 'visual' ? { ...entry?.activation, documentId: doc.id, anchor: entry?.anchor,
        background: entry?.resume?.background, token: entry?.activation?.token ?? Date.now() } : null);
    },
    // Mounting a deferred editor consumes its buffered input. Focus may
    // already have moved elsewhere and is owned by the pane event handlers.
    onEnter: onEnterEdit,
    beforeSwitch: from => { if (from === 'visual' && reader.current) setEntryViewport(captureEditingViewport(reader.current, 0.5)); },
    onSwitch: (to, result) => {
      setSelectionRequest(null);
      if (to === 'source') setSourceEntryLine(result.sourceLine);
      else if (result.targetViewport) setEntryViewport(result.targetViewport);
      onEditMode(to);
    },
    onRollback: onEditMode,
    onExit: (from, snapshot) => {
      sourceExitLine.current = from === 'source' ? { documentId: doc.id, line: Math.max(1, snapshot.sourceLine ?? sourceActions.current?.visibleLine() ?? sourceEntryLine) } : null;
      if (reader.current) { exitViewport.current = from === 'source' ? null : captureEditingViewport(reader.current, 0.5); restoredDocument.current = doc.id; }
      onEditMode('read'); setSourcePreviewOpen(false);
    },
  });
  const editorTask = editorController.task;
  const startEdit = (anchor?: TextAnchor, view: 'visual' | 'source' = 'visual', activation?: BodyActivationRequest) => editorController.enter(view, { anchor, activation });
  const cancelReadingClick = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cancelReadingClick.current?.(), [doc.id, doc.locked, side]);
  // Only a first, empty click across panes is ambiguous. Keep the article
  // selectable while the editor loads and its real input buffer is focused.
  function confirmReadingClick(target: HTMLElement, point?: BodyActivationRequest['point']) {
    if (target instanceof HTMLTextAreaElement && (!point || target.value)) {
      activationRef.current.onFocusPane();
      return true;
    }
    return new Promise<boolean>(resolve => {
      const controller = new AbortController();
      const options = { signal: controller.signal };
      const original = target.style.cssText;
      if (point) {
        const caret = document.caretPositionFromPoint?.(point.x, point.y)?.getClientRect();
        // Show the insertion point without intercepting the next pointer event.
        Object.assign(target.style, {
          left: (caret?.left ?? point.x) + 'px', top: (caret?.top ?? point.y - 10) + 'px',
          height: (caret?.height || 20) + 'px', background: 'var(--foreground)',
          zIndex: '10', opacity: '1', pointerEvents: 'none', outline: 'none', overflow: 'hidden',
        });
      }
      const finish = (accept: boolean) => {
        clearTimeout(timer);
        controller.abort();
        cancelReadingClick.current = null;
        if (point) target.style.cssText = original;
        if (accept) activationRef.current.onFocusPane();
        resolve(accept);
      };
      const confirm = () => finish(document.activeElement === target && (!!point || !!window.getSelection()?.isCollapsed));
      const cancel = () => finish(false);
      const timer = setTimeout(confirm, 200);
      cancelReadingClick.current = cancel;
      target.addEventListener('blur', cancel, options);
      for (const event of ['keydown', 'compositionstart', 'input'])
        target.addEventListener(event, confirm, options);
    });
  }
  const { isPending: bodyActivationPending, ...bodyActivation } = useBodyActivation({
    contextKey: doc.id, enabled: !editing && !doc.locked && !doc.unloaded, prepare: loadVisualEditor,
    confirmEntry: active ? undefined : confirmReadingClick,
    activate: request => startEdit(request.anchor, 'visual', request),
    onError: () => setError(t('编辑器加载失败，输入已暂存。点击正文重试，也可复制暂存文字。')),
  });
  const activationRef = useRef({ ...bodyActivation, onFocusPane });
  useLayoutEffect(() => { activationRef.current = { ...bodyActivation, onFocusPane }; });
  const formatBody = editorController.format;
  const switchEditView = editorController.switchView;
  const enterEditView = (view: 'visual' | 'source') => { void editorController.enter(view); };
  const finishEdit = editorController.exit;
  const reader = useRef<HTMLDivElement>(null);
  // A pane survives replacement and swap. Dispatch to its committed view.
  const zoomPane = useRef(onZoom);
  useLayoutEffect(() => { zoomPane.current = onZoom; }, [onZoom]);
  useEffect(() => {
    const root = paneElement.current;
    if (!root) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || !event.deltaY) return;
      if (!(event.target instanceof Element) || !event.target.closest('.reader-scroll')) return;
      event.preventDefault();
      zoomPane.current(event.deltaY < 0 ? 10 : -10);
    };
    root.addEventListener('wheel', wheel, { passive: false });
    return () => root.removeEventListener('wheel', wheel);
  }, []);

  const [media, setMedia] = useState<ReaderMedia | null>(null);
  const [readingHeading, setActiveHeading] = useState('');
  const [error, setError] = useState('');
  const followed = useRef(0);
  const [visualOutline,setVisualOutline] = useState<{id:string;toc:TocItem[]}|null>(null);
  const sourceEnabled = editView === 'source' && sourcePreviewOpen;
  const needsPreview = !editing || sourceEnabled
    || panelTab === 'toc';
  const preview = useMarkdownPreview(
    doc.draft ?? doc.content,
    doc.id,
    documentAssetRoot(doc),
    sourceEnabled,
    !needsPreview,
    plainText,
  );

  const toc = editView === 'visual' && visualOutline?.id === doc.id ? visualOutline.toc : preview.result.toc;
  const activeHeading = useCaretHeading(reader,editView === 'source' ? '' : doc.id,
    toc,editView === 'visual',`cmp-${viewId}-`) ?? readingHeading;
  const activeTocIndex = toc.findIndex(entry => `cmp-${viewId}-${entry.id}` === activeHeading);
  const chapters = useMemo(() => chapterHeadings(toc), [toc]);
  const sections = useMemo(() => chapterHeadings(toc, true), [toc]);
  const ready = editing ? editView === 'visual' && visualOutline?.id === doc.id : !preview.pending;
  useLayoutEffect(() => {
    if (ready) onOutlineReady(side,doc.id,sections);
  }, [ready,onOutlineReady,side,doc.id,sections]);
  useChapterViewState(doc.id, editView === 'source' ? `compare:${viewId}:preview` : `compare:${viewId}:body`);
  const html = useMemo(
    () => namespaceDocument(preview.result.html, `cmp-${viewId}`),
    [preview.result.html, viewId],
  );
  useReaderChapterFolds(reader, doc.id, html, !editing, `compare:${viewId}:body`, t, doc.draft ?? doc.content, !preview.pending && !preview.error, onFoldNotice);
  useReaderChapterFolds(sourcePreviewRef, doc.id, html, sourceEnabled, `compare:${viewId}:preview`, t, doc.draft ?? doc.content, !preview.pending && !preview.error, onFoldNotice);
  const sourceSync = useSourcePreview(
    sourcePreviewRef, sourceActions, sourceEnabled && !sourceCompact,
    !preview.pending && !preview.error, html, doc.id,
    settings.sourceSync, settings.sourceViewport,
  );
  const sourceSelection = useSourceSelection(
    sourcePreviewRef, sourceActions, doc.draft ?? doc.content, html,
    sourceEnabled && !preview.pending && !preview.error,
    settings.sourceAutoReveal, doc.id, sourceSync.beforeReveal,
  );
  useBodyFindTarget(editView === 'source' ? sourcePreviewRef : reader,doc.id,editView === 'visual' ? doc.draft??doc.content : html,editView !== 'source' || sourcePreviewOpen,()=>sourceSync.beforeReveal('reader'));
  const enterForFind = editorController.enter;
  useEffect(() => {
    function reveal(event: Event) {
      const { documentId, object, side: requestedSide } = (event as CustomEvent<{ documentId: string; object: string; side?: string }>).detail;
      if (documentId !== doc.id || (requestedSide && requestedSide !== side)) return;
      if (event.type === 'workspace-find-navigation') {
        sourceSync.beforeReveal(object === 'source' ? 'editor' : 'reader');
      } else if (object === 'source' && editView !== 'source') {
        void enterForFind('source');
        return;
      }
      if (editView !== 'source') return;
      setSourceTab(object === 'source' ? 'source' : 'preview');
      if (object === 'body') setSourcePreviewOpen(true);
    }
    document.addEventListener('workspace-find-navigation', reveal);
    document.addEventListener('workspace-find-object', reveal);
    return () => {
      document.removeEventListener('workspace-find-navigation', reveal);
      document.removeEventListener('workspace-find-object', reveal);
    };
  }, [doc.id, side, editView, sourceSync, enterForFind]);
  useEffect(() => {
    const element = sourceLayout.current;
    if (!element || editView !== 'source') return;
    const measure = () => {
      const width = element.clientWidth;
      const compact = width < 315 || element.clientHeight < 280 || (width < 580 && settings.sourceLayout === 'columns');
      setSourceNarrow(width < 580);
      setSourceCompact(previous => previous === compact ? previous : compact);
    };
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; measure(); });
    });
    observer.observe(element);
    measure();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [editView, settings.sourceLayout]);
  useEffect(() => {
    const root = editView === 'source' ? sourcePreviewRef.current : reader.current;
    if (!root) return;
    let frame = 0;
    let cached:HTMLElement[] | undefined;
    const update = () => {
      frame = 0;
      const headings = cached ??= [
        ...root.querySelectorAll<HTMLElement>(
          editView === 'visual'
            ? '.ProseMirror h1,.ProseMirror h2,.ProseMirror h3,.ProseMirror h4,.ProseMirror h5,.ProseMirror h6'
            : 'h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]',
        ),
      ];
      const headingId = (index: number) =>
        editView === 'visual'
          ? `cmp-${viewId}-${toc[index]?.id ?? ''}`
          : (headings[index]?.id ?? '');
      let id = headingId(0);
      const top = root.getBoundingClientRect().top + chapterLine;
      for (const [index, heading] of headings.entries()) {
        if (heading.closest('[data-chapter-hidden="true"]')) continue;
        // Reading groups above the viewport already have a usable outer box.
        // Measuring their headings would force hidden text to reflow on every resize.
        const groupBox = heading.closest('.reading-chunk')?.getBoundingClientRect();
        if (groupBox && groupBox.bottom <= top) { id = headingId(index); continue; }
        if (groupBox && groupBox.top > top) break;
        if (heading.getBoundingClientRect().top <= top) id = headingId(index);
        else break;
      }
      setActiveHeading(id);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = new MutationObserver(records => {
      if (records.some(change => [...change.addedNodes,...change.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE))) {
        cached = undefined;
        schedule();
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    update();
    root.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      root.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [html, editView, sourcePreviewOpen, viewId, toc]);
  useLayoutEffect(() => {
    if (
      !editing &&
      !preview.pending &&
      exitViewport.current &&
      reader.current
    ) {
      restoreEditingViewport(reader.current, exitViewport.current);
    }
  }, [editing, html, preview.pending]);
  useLayoutEffect(() => {
    const target = sourceExitLine.current;
    const view = reader.current;
    if (editing || preview.pending || preview.error || !view || target?.documentId !== doc.id) return;
    const blocks = previewBlocks(view);
    if (!blocks.length) return;
    sourceExitLine.current = null;
    restoredDocument.current = doc.id;
    scrollPreviewToLine(view, blocks, target.line, undefined, true);
    clearTimeout(sourceReturnTimer.current);
    sourceReturnTimer.current = setTimeout(() => {
      if (reader.current !== view || restoredDocument.current !== doc.id) return;
      resizeAnchor.current = paneAnchor(view);
      latestProgress.current();
    }, 100);
  }, [editing, html, preview.pending, preview.error, doc.id]);
  useDiagrams(
    readingContent,
    editing ? '' : html,
    isDarkTheme(settings.theme),
    t,
    !editing && !preview.pending && !preview.error,
  );
  const imageResources = useReaderTools(readingContent, editing ? '' : html, t, setMedia, !editing && !preview.pending && !preview.error, doc.id, !doc.locked, doc.draft ?? doc.content);
  useDiagrams(sourcePreviewRef, sourceEnabled ? html : '', isDarkTheme(settings.theme), t, sourceEnabled && !preview.pending && !preview.error);
  const sourceImageResources = useReaderTools(sourcePreviewRef, sourceEnabled ? html : '', t, setMedia, sourceEnabled && !preview.pending && !preview.error, doc.id, false, doc.draft ?? doc.content);
  useEffect(() => {
    if (editing || preview.pending || !exitViewport.current || !reader.current)
      return;
    const saved = exitViewport.current;
    exitViewport.current = null;
    return stabilizeEditingViewport(reader.current, saved);
  }, [editing, html, preview.pending]);
  const [activeThread,setActiveThread]=useState<{id:string}|null>(null);
  const thread=panelState.kind==='annotations' && !!activeThread && annotations.some(item=>
    item.id===activeThread.id && item.documentId===doc.id && item.kind==='comment');
  function openThread(id:string) {setActiveThread({id});setPanelTab('annotations');}
  const annotation = useAnnotations(
    reader,
    `${editing}:${html}`,
    doc.id,
    annotations,
    `cmp-${viewId}`,
    setAnnotations, !editing, openThread,t('查看批注'), undefined,
    preview.pending || preview.error ? undefined : doc.draft ?? doc.content,
  );
  // A live editor owns the actual text nodes. Its ranges must also serve
  // library jumps and the thread card, including after leaving source view.
  const [visualNavigation, setVisualNavigation] = useState<AnnotationNavigation | null>(null);
  const noteNavigation = editView === 'visual'
    ? visualNavigation?.documentId === doc.id ? visualNavigation : null
    : annotation;
  const latestRestore = useRef<(action: 'resume' | 'interrupt') => void>(() => {});
  function restore(action: 'resume' | 'interrupt') {
    const view = reader.current;
    if (!view || preview.pending || editing) return;
    if (action === 'interrupt') {
      restoredDocument.current = doc.id;
      resizeAnchor.current = null;
      if (resumeAt?.documentId === doc.id && (!resumeAt.viewId || resumeAt.viewId === viewId)) onResume();
      return;
    }
    if (restoredDocument.current === doc.id) return;
    restoredDocument.current = doc.id;
    if (resumeAt?.documentId === doc.id && (!resumeAt.viewId || resumeAt.viewId === viewId)) {
      scrollPreviewToLine(view, previewBlocks(view), resumeAt.line, undefined, true);
      resizeAnchor.current = paneAnchor(view);
      onResume();
      return;
    }
    const previous = settings.resumeReading ? position : undefined;
    const saved = loadAnchor(view, previous?.anchor);
    if (saved) restoreAnchor(view, saved);
    else view.scrollTo({ top: previous?.scrollTop ?? 0, behavior: 'instant' });
    resizeAnchor.current = paneAnchor(view);
    latestProgress.current();
  }
  // The preview worker can finish after the pane mounts. Keep the timer
  // tied to the document, but always use the latest committed preview.
  useLayoutEffect(() => {
    latestRestore.current = restore;
  });
  useEffect(() => {
    const view = reader.current;
    if (!view || editing) return;
    let width = view.clientWidth,
      height = view.clientHeight;
    readingSize.current = { width, height, until: 0 };
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame) return;
      // Restoring the beginning of a document can change --anchor-space and
      // therefore this root's content box. Write it outside RO delivery.
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (width === view.clientWidth && height === view.clientHeight) return;
        width = view.clientWidth;
        height = view.clientHeight;
        readingSize.current = { width, height, until: performance.now() + 180 };
        if (!canMeasureReadingViewport(view)) return;
        // A search, link or direct scroll can land between layout and this
        // frame. Keep that new position through this and the next resize.
        const saved = resizeAnchor.current;
        if (saved && stillAtAnchor(view, saved.top)) {
          restoreAnchor(view, saved.text);
          saved.top = view.scrollTop;
        } else {
          resizeAnchor.current = paneAnchor(view);
        }
        latestProgress.current(true);
      });
    });
    observer.observe(view);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [doc.id, editing]);
  useLayoutEffect(() => {
    const view = reader.current;
    if (!view || editing || preview.pending || restoredDocument.current === doc.id) return;
    // Keep the initial cover through this pane's scheduled position restore.
    // A long preview still uses its own loading state and never holds its peer.
    const release = holdStartup?.();
    const finish = (action: 'resume' | 'interrupt') => {
      try { latestRestore.current(action); }
      finally { release?.(); }
    };
    const cancel = deferReadingResume(view, 30, () => finish('resume'), () => finish('interrupt'));
    return () => { cancel(); release?.(); };
  }, [doc.id, preview.pending, editing, holdStartup]);
  useEffect(() => {
    if (
      !navigation ||
      navigation.documentId !== doc.id ||
      (navigation.side && navigation.side !== side) ||
      preview.pending ||
      followed.current === navigation.token
    )
      return;
    followed.current = navigation.token;
    // Explicit navigation owns the new document's viewport; a delayed resume
    // must not restore its previous position after the linked fragment lands.
    restoredDocument.current = doc.id;
    if (navigation.line !== undefined) {
      if (navigation.citation && reader.current) {
        if (revealCitation(reader.current, navigation.line, navigation.citation)) return;
        if (navigation.citation.href || navigation.citation.passage) onFeedback(t('未能确认具体引用，已打开所在段落。'));
      }
      if (reader.current)
        scrollPreviewToLine(
          reader.current,
          previewBlocks(reader.current),
          navigation.line,
          undefined,
          true,
          undefined,
          navigation.recordReturn,
        );
      return;
    }
    let id = navigation.fragment ?? '';
    try {
      id = decodeURIComponent(id);
    } catch {
      /* Keep literal fragment. */
    }
    const target = reader.current?.querySelector<HTMLElement>(
      `#${CSS.escape(`cmp-${viewId}-${id}`)}`,
    );
    if (target && reader.current) scrollReadingTarget(reader.current, target, 'center', navigation.recordReturn);
    else onFeedback(t('找不到链接指向的段落。'));
  }, [navigation, doc.id, doc.draft, doc.content, side, viewId, html, preview.pending, editing, t, onFeedback]);
  useLayoutEffect(() => {
    const views = [reader.current, sourcePreviewRef.current];
    for (const view of views) if (view) cancelReadingNavigation(view);
    return () => { for (const view of views) if (view) cancelReadingNavigation(view); };
  }, [doc.id, editing, html]);
  function measurePosition(view: HTMLDivElement, preserveAnchor: boolean): Position {
    // Reflow can move a different character onto the first visible line. Keep
    // the original reading anchor until an actual scroll changes it.
    const stored = resizeAnchor.current;
    const currentAnchor = preserveAnchor && !editing && stored && stillAtAnchor(view, stored.top)
      ? stored.text ?? captureAnchor(view)
      : captureAnchor(view);
    if (!editing) resizeAnchor.current = { text: currentAnchor, top: view.scrollTop };
    const percentage = Math.round(view.scrollTop / Math.max(1, view.scrollHeight - view.clientHeight) * 100);
    return {
      scrollTop: view.scrollTop,
      percent: progressLinked ? percentage : chapterReadingPercent(view, percentage),
      updatedAt: Date.now(),
      anchor: storeAnchor(view, currentAnchor),
    };
  }
  function locateMark(mark: Mark) {
    if (doc.id !== mark.documentId) return;
    if (editView === 'source') {
      if (mark.sourceLine === undefined) onFeedback(t('书签缺少精确位置，已定位到附近。'));
      sourceActions.current?.scrollToLine(mark.sourceLine ?? Math.max(1,Math.round(mark.percent / 100 * ((doc.draft ?? doc.content).split('\n').length-1)) + 1));
    } else if (reader.current) {
      restore('interrupt');
      const exact = loadAnchor(reader.current,mark.anchor);
      if (exact) { restoreAnchor(reader.current,exact);return; }
      if (mark.anchor) onFeedback(t('原文已变化，已定位到书签附近。'));
      else if (mark.sourceLine === undefined) onFeedback(t('书签缺少精确位置，已定位到附近。'));
      if (mark.sourceLine !== undefined && editing) revealEditorLine(doc.id, mark.sourceLine);
      else if (mark.sourceLine !== undefined) scrollPreviewToLine(reader.current, previewBlocks(reader.current), mark.sourceLine, undefined, true);
      else reader.current.scrollTo({top:mark.scrollTop,behavior:'instant'});
    }
  }
  useLocateNote(noteRequest,viewId,doc.id,
    (editing || !preview.pending) && (noteRequest?.kind !== 'annotations' || !!noteNavigation), request => {
    if (request.kind === 'bookmarks') {
      const mark = marks.find(value => value.id === request.id && value.documentId === doc.id);
      if (mark) locateMark(mark);
    } else {
      if (request.details || noteNavigation?.unresolved.has(request.id)) openThread(request.id);
      noteNavigation?.jump(request.id);
    }
  },onNoteLocated);
  const bookmarkReason = !editing && preview.error
    ? t('预览生成失败，原文和草稿仍保留。')
    : doc.unloaded || (!editing && preview.pending) ? t('正在生成预览…') : '';
  const {message:markReceipt, show:confirmBookmark, clear:clearReceipt} = useTransientNotice(1800);
  useLayoutEffect(() => { clearReceipt(); }, [doc.id,clearReceipt]);
  const bookmark = () => {
    if (bookmarkReason) { onFeedback(bookmarkReason); return; }
    const inSource = editView === 'source';
    const view = inSource ? sourceActions.current?.scroller() : reader.current;
    if (!view) { onFeedback(t('正在生成预览…')); return; }
    const sourceLine = inSource ? sourceActions.current?.visibleLine() : editing ? captureEditorSnapshot('visual', doc.id)?.sourceLine : visiblePreviewLine(view, previewBlocks(view));
    const top = view.scrollTop;
    const here = (mark: Mark) => mark.documentId === doc.id && Math.abs(mark.scrollTop - top) < 2;
    if (marks.some(here)) { onFeedback(t('此处已有书签。')); return; }
    const markPercent = Math.round(top / Math.max(1,view.scrollHeight-view.clientHeight)*100);
    const markAnchor = inSource ? undefined : storeAnchor(view,captureAnchor(view));
    setMarks((existing) => existing.some(here) ? existing : [
      ...existing,
      {
        id: crypto.randomUUID(),
        documentId: doc.id,
        heading: toc[activeTocIndex]?.title ?? doc.name,
        anchor: markAnchor,
        scrollTop: top,
        percent: markPercent,
        sourceLine: sourceLine === undefined ? undefined : Math.max(1, Math.round(sourceLine)),
        note: '',
        createdAt: Date.now(),
      },
    ]);
    confirmBookmark(t('已加书签')+' · '+(toc[activeTocIndex]?.title ?? doc.name));
  };
  useImperativeHandle(ref, () => ({
    editing,
    pending: editorController.pending || bodyActivationPending,
    readingPosition: () => {
      const view = reader.current;
      if (!view || !view.clientHeight || doc.unloaded || preview.pending || preview.error ||
          (!editing && restoredDocument.current !== doc.id)) return position;
      return measurePosition(view, true);
    },
    sourceLine: () =>
      editView === 'source' ? sourceActions.current?.visibleLine() ?? 1 : reader.current
        ? visiblePreviewLine(reader.current, previewBlocks(reader.current))
        : 1,
    resume: (kind, place) => editorController.enter(kind, { resume: place }),
    edit: () => enterEditView('visual'),
    source: () => editorController.enter('source'),
    finish: finishEdit,
    format: editorController.format,
    bookmark,
    body: () => editing
      ? (editView === 'visual' ? reader.current : null)
      : (!preview.pending && restoredDocument.current === doc.id ? reader.current : null),
  }));
  const clickLink = (event: React.MouseEvent, root = reader.current) => {
    if (event.defaultPrevented || !event.isTrusted) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
    const href = link?.getAttribute('href') ?? '';
    if (!href.startsWith('#')) return;
    event.preventDefault();
    if (href.startsWith('#malo-evidence/') && root && root === reader.current && onNoteCitation) {
      onNoteCitation(href, root, side, doc.id);
      return;
    }
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch { /* Keep literal fragment. */ }
    if (!id) return;
    const target = root?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (target && root) scrollReadingTarget(root, target, 'center');
    else onFeedback(t('找不到链接指向的段落。'));
  };
  // Preserve DOM text nodes while outline/selection state changes; rewriting innerHTML destroys native selections.
  // eslint-disable-next-line react/react-compiler
  const longDocument = (doc.draft ?? doc.content).length > 100000;
  // A fresh innerHTML object remounts text nodes even when only the column's
  // type or zoom changed. Keep live ranges, folds and object handles intact.
  const markup = useMemo(()=>({ __html:html }),[html]);
  const article = useMemo(
    () => (
      <article
        role="textbox"
        aria-readonly={sourceEnabled || !!doc.locked}
        data-empty-hint={!html && !doc.unloaded && !doc.locked ? t('空文件，点击此处开始输入') : undefined}
        data-plain-text={plainText ? '' : undefined}
        tabIndex={0}
        aria-label={t(sourceEnabled ? '只读预览' : '正文')}
        onFocus={event => activationRef.current.onFocus(event)}
        onKeyUp={event => activationRef.current.onKeyUp(event)}
        onPointerDown={() => activationRef.current.onPointerDown()}
        onPointerUp={event => activationRef.current.onPointerUp(event)}
        onKeyDown={event => activationRef.current.onKeyDown(event)}
        className={`markdown-body${longDocument ? ' long-document' : ''}`}
        lang="und"
        style={{
          maxWidth: settings.width,
          fontSize: settings.fontSize,
          lineHeight: settings.lineHeight / 100,
          fontWeight: nativeWeight(settings.font) ? 400 : settings.fontWeight,
          zoom: settings.zoom / 100,
        }}
        dangerouslySetInnerHTML={markup}
      />
    ),
    [
      markup,
      html,
      sourceEnabled,
      t,
      doc.locked,
      doc.unloaded,
      longDocument,
      plainText,
      settings.width,
      settings.fontSize,
      settings.lineHeight,
      settings.font,
      settings.fontWeight,
      settings.zoom,
    ],
  );
  function recordPosition(preserveAnchor = false) {
    if (!editing && restoredDocument.current !== doc.id) return;

    const view = reader.current;
    if (
      !view ||
      (!editing && preview.pending) ||
      !canMeasureReadingViewport(view)
    )
      return;
    const size = readingSize.current;
    if (
      !editing &&
      size.width &&
      (size.width !== view.clientWidth || size.height !== view.clientHeight)
    ) {
      // Scrollbars can change client size without a content-box ResizeObserver notification.
      size.width = view.clientWidth;
      size.height = view.clientHeight;
      size.until = performance.now() + 180;
    }
    if (!editing && performance.now() < size.until) {
      clearTimeout(progressTimer.current);
      progressTimer.current = setTimeout(
        () => latestProgress.current(true),
        Math.max(0, size.until - performance.now()) + 30,
      );
      return;
    }
    onPosition(measurePosition(view, preserveAnchor));
  }
  useLayoutEffect(() => {
    latestProgress.current = recordPosition;
  });
  useEffect(() => {
    if (!preview.pending) latestProgress.current();
  }, [preview.pending, editing, progressLinked]);
  const outlineScope = chapterScope(doc.id, `compare:${viewId}:${editView === 'source' ? 'source' : 'body'}`);
  const jumpOutline = (index: number) => {
    const item = toc[index];
    if (!item) return;
    const id = `cmp-${viewId}-${item.id}`;

                if (editView === 'source') {
                  const parsed = new DOMParser().parseFromString(html, 'text/html');
                  const heading = parsed.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')[index];
                  sourceActions.current?.scrollToLine(Number(heading?.dataset.sourceLine ?? 1));
                  return;
                }
                const target = editView === 'visual'
                  ? reader.current?.querySelectorAll<HTMLElement>('.ProseMirror h1,.ProseMirror h2,.ProseMirror h3,.ProseMirror h4,.ProseMirror h5,.ProseMirror h6')[index]
                  : reader.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
                if (!target) return;
                onNavigate(side,index);
                revealFoldedElement(target);
                if (editing) target.scrollIntoView({block:'start'});
                else if (reader.current) scrollReadingTarget(reader.current,target,'start');

  };
  return (
    <section
      ref={paneElement}
      data-find-document={doc.id}
      data-link-document={doc.id}
      data-link-view="body"
      className={`compare-pane ${active ? 'active' : ''}`}
      data-side={side}
      data-view-id={viewId}
      style={{ [side === 'left' ? 'paddingRight' : 'paddingLeft']: 'var(--reading-divider-inset)' }}
      data-editing={editing}
      data-active={active}
      aria-label={t(side === 'left' ? '左侧文档' : '右侧文档')}
      onPointerDownCapture={event => {
        readingSize.current.until = 0;
        cancelReadingClick.current?.();
        if (readingContent.current?.contains(event.target as Node)) return;
        if (event.button === 0 && (event.target === event.currentTarget || (event.target as Element).closest('.compare-scroll, .cm-editor, select'))) onFocusPane();
      }}
      onKeyDownCapture={() => {
        readingSize.current.until = 0;
      }}
      onFocusCapture={event => {
        // A panel, outline or bookmark borrows keyboard focus only.
        if (event.target.matches('article.markdown-body') &&
            (event.target.matches(':active') || isFocusingReadingSelection(event.target))) return;
        if (event.target.closest('.compare-scroll, .cm-editor, select')) onFocusPane();
      }}
      onWheelCapture={() => {
        readingSize.current.until = 0;
      }}
    >
      {replacements[side] && <ReplacementNotice key={replacements[side].token}
        record={replacements[side]} onUndo={() => onUndoReplacement(side)} t={t}/>}
      {renderFileNotice?.(doc)}
      <DocumentResourceNotice resources={editing ? sourceImageResources : imageResources} t={t} />
      <MarkdownFormatReview active={active} ownsSource={editView === 'source'} key={doc.id} doc={doc} side={t(side === 'left' ? '左侧' : '右侧')} unavailable={fileBusy} onSave={onSaveChanges} nativeSave={nativeSave} onSource={() => editorController.enter('source')} t={t} />
      {!editing && active && editorRowTarget && settings.formatToolbarVisible && createPortal(<BodyFormatStandby format={annotation.selection?.format} markdown={!plainText} documentId={doc.id} locked={!!doc.locked} run={name => void formatBody(name, annotation.selection?.anchor)} t={t} />,editorRowTarget)}
      {active && editView === 'source' && sourceReturnTarget && createPortal(
        <ReturnToBody t={t} show={() => void switchEditView('visual')} />,sourceReturnTarget)}
      {editing && editorRowTarget && createPortal(<EditorCommandRow t={t} hidden={!active} onTarget={setToolbarTarget} controls={editing ? <>

          {editView === 'source' && <SourceControls settings={settings} split={sourcePreviewOpen}
            onSplit={() => { setSourcePreviewOpen(value => !value); setSourceTab('source'); }}
            onSettings={patch => onSettings?.(patch)}
            onZoom={onSourceZoom}
            t={t} />}
        </> : null} />, editorRowTarget)}
      {error && (
        <p role="alert">
          {error}
          <button onClick={() => setError('')}>{t('关闭')}</button>
        </p>
      )}
      {preview.error && (
        <button onClick={preview.retry}>
          {t('预览生成失败，原文和草稿仍保留。')} {t('重试')}
        </button>
      )}
      <div className="compare-body" data-edit-view={editView}>
        <LoadingIndicator pending={!!editorTask.pending || bodyActivationPending || preview.pending}
          label={editorTask.pending?.label ?? t(bodyActivationPending ? '正在准备正文编辑…' : '正在更新长文预览，可继续编辑…')}
          scopeKey={editorTask.pending ? `edit:${doc.id}:${editorTask.pending.token}` : `${doc.id}:${bodyActivationPending ? 'body' : 'preview'}`} />
        {/* Delegates clicks from native links, whose keyboard activation also emits click. */}
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
        <div className="read-viewport" hidden={editView === 'source'}><div
          ref={reader}
          className="reader-scroll compare-scroll"
          data-preview-pending={preview.pending?'':undefined}
          hidden={editView === 'source'}
          onClick={(event) => {
            if (!active && doc.locked && readingContent.current?.contains(event.target as Node) &&
                document.activeElement instanceof HTMLElement && document.activeElement.matches('article.markdown-body') &&
                window.getSelection()?.isCollapsed) void confirmReadingClick(document.activeElement);
            if (!editing) clickLink(event);
          }}
          onScroll={() => recordPosition()}
        >
          <AiDocumentSummary id={doc.id} source={doc.draft??doc.content} t={t}/><div ref={readingContent}>{!editing && article}</div>
          {editView === 'visual' && (
            <Suspense fallback={<LoadingIndicator pending label={t('正在准备正文编辑…')} scopeKey={`visual-mount:${doc.id}`} />}>
              <VisualEditor markdownEnabled={!plainText} foldContext={`compare:${viewId}:body`} outlinePrefix={`cmp-${viewId}-`} onOutline={toc => setVisualOutline({id:doc.id,toc})}
                onInsertImage={onInsertImage}
                toolbarTarget={settings.formatToolbarVisible ? toolbarTarget : null}
                annotationNamespace={`visual-cmp-${viewId}`}
                compact
                active={editing}
                documentId={doc.id}
                value={doc.draft ?? doc.content}
                savedValue={doc.content}
                dark={isDarkTheme(settings.theme)}
                assetRoot={documentAssetRoot(doc)} imageDocumentPath={readOnlyDocumentSource(doc).filePath}
                t={t}
                viewport={entryViewport}
                selectionRequest={selectionRequest}
                style={{
                  maxWidth: settings.width,
                  fontSize: settings.fontSize,
                  lineHeight: settings.lineHeight / 100,
                  fontWeight: nativeWeight(settings.font)
                    ? 400
                    : settings.fontWeight,
                  zoom: settings.zoom / 100,
                }}
                onChange={(value, id) => onDocumentChange(id, value)}
                setAnnotations={setAnnotations}
                annotations={annotations}
                onOpenThread={openThread}
                onAnnotationNavigation={noteRequest || panelState.kind === 'annotations' ? setVisualNavigation : undefined}
                colors={settings.annotationColors}
                highlightColor={settings.highlightColor}
                onHighlightColor={onHighlightColor}
                locked={!!doc.locked}
                onComment={(anchor, note) => {
                  setAnnotations((existing) => [
                    ...existing,
                    {
                      id: crypto.randomUUID(),
                      documentId: doc.id,
                      anchor,
                      color: 'yellow',
                      note,
                      kind: 'comment', noteOrigin:'ai',
                      createdAt: Date.now(),
                    },
                  ]);
                  setPanelTab('annotations');
                }}
              />
            </Suspense>
          )}
          {!editing && !!html && <ReadingEnd t={t} />}
        </div>
        </div>
        {editView === 'source' && <div
          ref={sourceLayout}
          className={`compare-source-layout${sourcePreviewOpen ? ' has-preview' : ''}${sourceCompact ? ' is-compact' : ''}${sourceStacked ? ' is-stacked' : ''}`}
          style={sourcePreviewOpen && !sourceCompact ? {
            gridTemplateColumns: sourceStacked ? 'minmax(0,1fr)' : `minmax(0,${sourceRatio}fr) 12px minmax(0,${100 - sourceRatio}fr)`,
            gridTemplateRows: sourceStacked ? `minmax(0,${sourceRatio}fr) 12px minmax(0,${100 - sourceRatio}fr)` : 'minmax(0,1fr)',
          } : undefined}
        >
          {sourceCompact && sourcePreviewOpen &&
            <Tabs value={sourceTab} onValueChange={value => setSourceTab(value as 'source' | 'preview')}>
              <TabsList className="compare-source-tabs" aria-label={t('源码与预览')}>
                <TabsTrigger value="source">{t('源码')}</TabsTrigger>
                <TabsTrigger value="preview">{t('预览')}</TabsTrigger>
              </TabsList>
            </Tabs>}
          <div className="compare-source-editor" hidden={sourceCompact && sourcePreviewOpen && sourceTab !== 'source'}>
            <Suspense fallback={<LoadingIndicator pending label={t('正在准备源码编辑…')} scopeKey={`source-mount:${doc.id}`} />}>
              <MarkdownEditor markdownEnabled={!plainText} assetRoot={documentAssetRoot(doc)}
                toolbarTarget={settings.formatToolbarVisible ? toolbarTarget : null}
                ref={sourceActions}
                initialLine={sourceEntryLine}
                onSelection={sourceSelection.onSelection}
                zoom={settings.sourceZoom}
                wrap={settings.sourceWrap}
                onZoom={onSourceZoom}
                onInsertImage={onInsertImage}
                documentId={doc.id}
                documentIds={docs.map(item => item.id)}
                foldContext={`compare:${viewId}:source`}
                locked={!!doc.locked}
                active={true}
                label={t('Markdown 源码')}
                value={doc.draft ?? doc.content}
                t={t}
                onChange={(value,id) => onDocumentChange(id,value)}
              />
            </Suspense>
          </div>
          {sourcePreviewOpen && !sourceCompact && <SplitDivider appearance="source" horizontal={sourceStacked} value={sourceRatio} onChange={setSourceRatio} label={t(sourceStacked ? '调整源码与预览高度' : '调整源码与预览宽度')} />}
          {/* Delegated link clicks include keyboard activation of native anchors. */}
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          {sourcePreviewOpen && <div className="read-viewport" hidden={sourceCompact && sourceTab !== 'preview'}><SourcePreviewHeader pending={preview.pending} visible={!sourceCompact || sourceTab === 'preview'} t={t} sync={settings.sourceSync} toggle={() => onSettings?.({sourceSync:!settings.sourceSync})} close={() => { setSourcePreviewOpen(false); setSourceTab('source'); }} /><div ref={sourcePreviewRef} className="compare-source-preview source-preview reader-scroll" hidden={sourceCompact && sourceTab !== 'preview'} onClick={event => clickLink(event, sourcePreviewRef.current)}>
            {article}{!!html && <ReadingEnd t={t} />}
          </div></div>}
        </div>}
      </div>
      <ReadingBar toc={toc} id={doc.id} bookmarkReason={bookmarkReason} side={side} ai={renderDocumentAi?.(doc,side)} save={renderSave?.(doc,side)}
        title={toc[activeTocIndex]?.title ?? doc.name} marks={marks} setMarks={setMarks} t={t}
        onBookmark={bookmark} bookmarkReceipt={markReceipt} onLocate={locateMark} source={editView === 'source'}
        zoom={editView === 'source' ? settings.sourceZoom : settings.zoom}
        onZoom={editView === 'source' ? onSourceZoom : onZoom}
        onProgress={value => {
          const previewOnly = sourceCompact && sourcePreviewOpen && sourceTab === 'preview';
          const view = editView === 'source'
            ? previewOnly ? sourcePreviewRef.current : sourceActions.current?.scroller()
            : reader.current;
          if (!view || view.hidden) return;
          if (view === reader.current) onNavigate(side);
          view.scrollTo({top:Math.max(0, view.scrollHeight - view.clientHeight) * value / 100, behavior:'instant'});
        }} />
      {editView !== 'source' && <ChapterRail toc={toc} chapters={chapters}
        activeId={activeHeading.replace('cmp-' + viewId + '-', '')} label={t('章节跳转')}
        title={t('本文目录')} outlineId={outlineAnchor} panelId={`compare-floating-${side}`} open={panelTab === 'toc'}
        onOutline={() => setPanelTab(value => value === 'toc' ? null : 'toc')}
        onJump={id => chooseChapter(reader.current, () => jumpOutline(toc.findIndex(item => item.id === id)))} />}

      <FloatingPanel
        id={`compare-floating-${side}`}
        open={panelState.open}
        onAfterClose={() => {setActiveThread(null);setPanelState(previous => !previous.open && previous.kind !== 'annotations' && previous.kind !== null ? {kind:null,open:false} : previous);}}
        onClose={() => {
          setPanelTab(null);
          requestAnimationFrame(() => {
            const target = document.getElementById(panelTab === 'toc' ? outlineAnchor : `compare-aux-${side}-${panelTab}`);
            target?.focus({preventScroll:true});
          });
        }}
        title={panelState.kind === 'toc' ? <OutlineTitle comparison text={t('目录')} toc={toc} name={doc.name} label={t('本文目录')+' · '+t(side==='left'?'左侧':'右侧')}/>
          : t(panelState.kind === 'annotations' ? '批注' : '书签') + ' · ' + t(side === 'left' ? '左侧' : '右侧')}
        headerActions={panelState.kind === 'toc' && <ChapterMenu t={t} disabled={!toc.length}
          run={action=>requestChapterCommand(outlineScope,action)}/>}
        closeLabel={t(panelState.kind === 'toc' ? '关闭目录' : '关闭')}
        subtitle={panelState.kind === 'toc' || thread ? undefined : doc.filePath ?? doc.name}
        placement={panelState.kind === 'toc' ? 'inline' : thread ? 'thread' : 'vertical'}
        width={panelState.kind === 'toc' ? 280 : thread ? 265 : 285}
        maxHeight={panelState.kind === 'toc' ? 382 : undefined} railOffset={11}
        anchorId={panelState.kind === 'toc' ? outlineAnchor : thread ? undefined : `compare-aux-${side}-${panelState.kind}`}
        scopeRef={paneElement}
        side={panelState.kind === 'toc' ? 'center' : 'right'}
        modalBelow={0}
        className={panelState.kind === 'toc' ? 'compare-floating-panel malo-outline-panel' : thread ? 'compare-floating-panel malo-thread' : 'compare-floating-panel'}
      >
        {panelState.kind === 'toc' && <ChapterOutline key={doc.id} toc={toc} activeIndex={activeTocIndex}
          prefix={'cmp-'+viewId+'-'} t={t} scope={outlineScope} open={panelState.open}
          onJump={index=>chooseChapter(reader.current,()=>jumpOutline(index))}/>}
        {panelState.kind === 'annotations' && <AnnotationPanel documentId={doc.id} onExcerpt={onAnnotationExcerpt ? ids => onAnnotationExcerpt(doc, ids) : undefined} custom={settings.annotationColors}
          items={annotations.filter(item => item.documentId === doc.id)} unresolved={noteNavigation?.unresolved ?? annotation.unresolved}
          thread={thread} onSeeAll={()=>setActiveThread(null)} focusItem={activeThread} onRelink={noteNavigation?.relink} onJump={id=>noteNavigation?.jump(id)} t={t} onChange={(id,changes) => setAnnotations(existing => changes
            ? existing.map(item => item.id === id ? {...item,...changes} : item)
            : existing.filter(item => item.id !== id))} />}
        {panelState.kind === 'bookmarks' && <div className="compare-bookmarks">
          <OperationHint label={bookmarkReason}>
            <button aria-disabled={!!bookmarkReason} aria-describedby={bookmarkReason ? `bookmark-reason-${viewId}` : undefined} onClick={bookmark}>
              <Bookmark />{t('添加书签')}
            </button>
          </OperationHint>
          {bookmarkReason && <span hidden id={`bookmark-reason-${viewId}`}>{bookmarkReason}</span>}
          {marks.filter(mark => mark.documentId === doc.id).sort((a,b)=>b.createdAt-a.createdAt).map(mark => <div className="bookmark-card" key={mark.id}>
            <button title={[mark.heading,mark.anchor?.quote].filter(Boolean).join(' · ')} onClick={() => locateMark(mark)}><strong>{mark.heading}</strong><small>{mark.percent}%</small></button>
            <textarea aria-label={t('书签备注')} value={mark.note} onChange={event => setMarks(existing => existing.map(item => item.id === mark.id ? {...item,note:event.target.value} : item))} />
            <DeleteIconButton className="mark-delete" label={t('删除书签')} onClick={() => setMarks(existing => existing.filter(item => item.id !== mark.id))} />
          </div>)}
        </div>}
      </FloatingPanel>
      {!editing && annotation.plainSelection?.documentId === doc.id && <ReadingSelectionFallback selection={annotation.plainSelection} t={t} />}
      {!editing && annotation.selection?.documentId === doc.id && (
        <SelectionBubble
          retainedRange={annotation.retainedRange}
          className="compare-selection"
          label={t('选中文字工具')}
        >
          <SelectionCopyButton key={doc.id} t={t}
            copy={()=>copyReadingSelection(annotation.selection!.anchor.quote, annotation.retainedRange)}/>
          <SelectionAnnotations documentId={doc.id} anchor={annotation.selection.anchor}
            canClear={annotation.coverage.any}
            appliedColor={annotation.coverage.color}
            undoLabel={annotation.undoLabel}
            onUndo={annotation.undoHighlight}
            color={settings.highlightColor}
            colors={settings.annotationColors}
            onColor={onHighlightColor}
            t={t}
            onHighlight={(color, mode) =>
              annotation.highlight(color, undefined, mode)
            }
          />
          <AiSelectionButton documentId={doc.id} t={t} capture={()=>{
            const selected=annotation.selection;
            const expected=doc.draft??doc.content;
            return selected?captureReadingAiTarget({documentId:doc.id,text:selected.anchor.quote,anchor:selected.anchor,version:expected,
              current:()=>aiDocument.current.id===doc.id&&paneElement.current?.isConnected?{version:aiDocument.current.draft??aiDocument.current.content}:null,
              scope:paneElement.current??undefined,saveNote:(anchor,note)=>setAnnotations(existing=>[...existing,{id:crypto.randomUUID(),documentId:doc.id,anchor,color:'yellow',kind:'comment',note,noteOrigin:'ai',createdAt:Date.now()}]),
            }):null;
          }}/>
          <SelectionMore documentId={doc.id} t={t} text={annotation.selection.anchor.quote} marks={annotation.selection.format}
            run={!doc.locked && !plainText ? name => { if (annotation.selection) void formatBody(name, annotation.selection.anchor); } : undefined}>
            {!doc.formatSource && !doc.structured && <SelectionExportButton menu documentId={doc.id} t={t} capture={() => selectedMarkdown(reader.current, annotation.retainedRange)} />}
          </SelectionMore>
        </SelectionBubble>
      )}
      {media && (
        <MediaViewer imageDocumentPath={readOnlyDocumentSource(doc).filePath} documentId={doc.id} media={media} onClose={() => setMedia(null)} t={t} />
      )}
    </section>
  );
}

const ReadingComparison = forwardRef<
  ComparisonActions,
  Shared & {
    state: ComparisonState;
    viewIds: Record<'left' | 'right', string>;
    paneZoom: (side: 'left' | 'right') => number;
    changeZoom: (delta: number | null, side: 'left' | 'right') => void;
    onSwap: () => void;
    onVisit:(id:string)=>void;
    onChange: Dispatch<SetStateAction<ComparisonState>>;
    onClose: (keep?: 'left' | 'right') => void;
    toolbarTarget: HTMLElement | null;
    onPickSide: (side: 'left' | 'right') => void;
    onSourceSide?: (side: 'left' | 'right' | null) => void;
  }
>(function ComparisonReader(props, ref) {
  const { state, viewIds, paneZoom, changeZoom, onChange, onClose, onPickSide, toolbarTarget, ...shared } = props;
  const left = shared.docs.find(doc => doc.id === state.left);
  const right = shared.docs.find(doc => doc.id === state.right);
  const session = useComparisonSession(ref, props, !!left && !!right);
  if (!left || !right)
    return <button onClick={() => onClose()}>{shared.t('退出对照')}</button>;

  const pane = (side: LinkSide, doc: ReaderDocument) => (
    <ComparePane
      {...shared}
      {...session.pane(side)}
      key={viewIds[side]}
      doc={doc}
      settings={{ ...shared.settings, zoom: paneZoom(side) }}
      onZoom={delta => changeZoom(delta, side)}
    />
  );
  return (
    <div className="comparison-reader">
      {toolbarTarget &&
        createPortal(
          <ReadingLinkToolbar
            link={session.link}
            names={{ left: left.name, right: right.name }}
            t={shared.t}
            progress={state.sync}
            sourceOpen={session.sourceOpen}
            paused={session.paused}
            onMode={session.changeLink}
            onPickSide={onPickSide}
            onExit={onClose}
            onUndo={session.undo}
            replacements={shared.replacements}
            sameDraft={left.id === right.id}
            onSwap={session.swap}
          />,
          toolbarTarget,
        )}
      <DualDocumentColumns reading reversed={viewIds.left !== 'left'} ratio={state.ratio} onRatio={ratio=>onChange(previous=>({...previous,ratio}))} label={shared.t('调整双文档宽度')}
        onKeyDownCapture={event => {
          const target = event.target as HTMLElement;
          if (target.closest('.ProseMirror,.cm-editor')) session.input();
          if (['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' '].includes(event.key) &&
              !target.closest('input,textarea,[contenteditable=true]')) session.gesture(target, true);
        }}
        onWheelCapture={event => {
          if (!event.ctrlKey && !event.metaKey) session.gesture(event.target, true);
        }}
        onPointerDownCapture={event => {
          session.gesture(event.target, false);
          if ((event.target as HTMLElement).closest('.ProseMirror,.cm-editor')) session.input();
        }}
      >
        {pane('left', left)}
        {pane('right', right)}
      </DualDocumentColumns>
    </div>
  );
});

export const ComparisonReader = forwardRef<ComparisonActions, ComponentPropsWithoutRef<typeof ReadingComparison> | (AiReviewProps & {mode:'ai'})>(
  function ComparisonReader(props,ref) {
    if ('mode' in props) return <Suspense fallback={null}><AiReview {...props}/></Suspense>;
    return <ReadingComparison {...props} ref={ref}/>;
  }
);
