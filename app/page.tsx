'use client';
/* eslint-disable jsx-a11y/no-noninteractive-element-to-interactive-role, jsx-a11y/prefer-tag-over-role -- Rendered Markdown is the keyboard entry to one lazy rich-text editor. */
import { isCompositionKey } from '@/lib/keyboard-composition';
import { useReaderChapterFolds } from '@/hooks/use-reader-chapter-folds';
import { useChapterViewState } from '@/hooks/use-chapter-view-state';
import { ChapterMenu, ChapterOutline, OutlineTitle } from '@/components/chapter-outline';
import { chapterScope, requestChapterCommand, revealFoldedElement, chapterReadingPercent } from '@/lib/chapter-fold-state';
import '../components/chapter-folds.css';
import { isDarkTheme, resolveTheme } from '@/lib/themes';
import { ApplicationMenu, DocumentMenu, MenuGlyph } from '@/components/workspace-command-menus';
import { WorkspaceFindProvider, CompactFindBar, BodyFindRegistration, FindHere } from '@/components/workspace-find';
import { EditorCommandRow } from '@/components/editor-command-row';
import { DocumentQuickAccess, BodyFormatStandby } from '@/components/document-quick-access';
import { useBodyActivation, type BodyActivationRequest } from '@/hooks/use-body-activation';
import { usePendingTask, waitForEditorActivation } from '@/hooks/use-pending-task';
import { useLibraryRemoval } from '@/hooks/use-library-removal';
import { useReaderLibraryState } from '@/hooks/use-reader-library-state';
import { useReaderPersistence } from '@/hooks/use-reader-persistence';
import { useLibraryFileSession } from '@/hooks/use-library-file-session';
import { useFileReview } from '@/hooks/use-file-review';
import { useDocumentClose } from '@/hooks/use-document-close';
import { useLibraryExternalSources } from '@/hooks/use-library-external-sources';
import { ExternalSourceDialog } from '@/components/external-source-dialog';
import { useComplexRecognitionIntake } from '@/hooks/use-complex-recognition-intake';
import { useLibraryEvidenceQuestion } from '@/hooks/use-library-evidence-question';
import { ComplexRecognitionIntakeDialog } from '@/components/complex-recognition-intake-dialog';
import { droppedMarkdownSources } from '@/lib/dropped-markdown-sources';
import { decodeDocumentFileText } from '@/lib/document-file-text';
import { createDocumentIntakeController, isOriginalFile, ORIGINAL_FILE_ACCEPT, parseRecognitionPages, type DocumentIntakeBatchContext, type DocumentIntakeCloseLease } from '@/lib/document-intake';
import { ImportTaskDialog, importReturnTask } from '@/components/import-result-details';
import { importSummary, singleImportSuccess, type ImportResult } from '@/lib/import-results';
import { createDocumentEnhancementController, LOCAL_OCR_ASSET_BASE } from '@/lib/document-enhancement';
import { DocumentRecognitionNotice, documentIntakeMessage, useRecognitionReturns } from '@/components/document-recognition-notice';
import { RecognitionTaskDialog } from '@/components/recognition-task-dialog';
import type { OriginalRecognitionOptions } from '@/lib/original-recognition-backend';
import type { ImageQuickTaskController, ImageQuickTaskHandoff } from '@/lib/image-quick-task';
import type { HtmlAnnotationState, HtmlResourceUpdate } from '@/lib/html-library-reading';
import type { HtmlReadingBridge } from '@/lib/html-reading-bridge';
import { FORMAT_READING_FILE_ACCEPT, formatReadingProblem, isFormatReadingFile } from '@/lib/format-reading-file';
import type { PrepareHtmlSource } from '@/lib/document-export';
import type { SourceRegion } from '@/lib/document-intelligence';
import { useEditorModeController } from '@/hooks/use-editor-mode-controller';
import { LoadingIndicator } from '@/components/loading-indicator';
import { completeStartup, failStartup, isNativeEntranceCovered, isNativeStartupPending } from '@/lib/startup-feedback';
import { ExternalFileNotice } from '@/components/external-file-notice';
import { DialogFrame } from '@/components/dialog-frame';
import { copyReadingSelection, selectedMarkdown } from '@/lib/structured-clipboard';
import { MarkdownImageTools } from '@/components/markdown-image-tools';
import { isStandaloneImage, showingOriginal } from '@/lib/document-intake-kind';
import { TaskSettingsNavigation, type TaskSettingsPage } from '@/components/task-settings-context';
import { LibraryResourceCleanupDialog, type LibraryResourceCleanupState } from '@/components/library-resource-cleanup-dialog';
import { FloatingPanel } from '@/components/floating-panel';
import { WorkspaceCaption } from '@/components/workspace-caption';
import { OperationHint } from '@/components/operation-hint';
import { LibraryResize, useLibraryLayout } from '@/components/library-resize';
import { ComparisonPicker } from '@/components/comparison-picker';
import { MaloIcon } from '@/components/malo-icon';
import { useFrameGrain } from '@/hooks/use-frame-grain';
import { useWorkspaceMotion } from '@/hooks/use-workspace-motion';
import { useTabClose } from '@/hooks/use-tab-close';
import { useCaretHeading } from '@/hooks/use-caret-heading';
import { ChapterRail, ReadingBar, ReadingEnd } from '@/components/reading-edge-tools';
import { useDocumentSpace } from '@/components/space/SpaceEntry';
import {useReadingTrails} from '@/hooks/use-reading-trails';
import {paneDestination} from '@/lib/reading-trail';
import { DOCUMENT_DRAG_MIME, documentDragItems, readDocumentDrag, endDocumentDrag, type DocumentDragItem } from '@/lib/document-drag';
import { useDocumentDragLifecycle } from '@/hooks/use-document-drag';
import { planLibraryOrganization, organizationDuplicates, applyLibraryOrganization, type OrganizationChange } from '@/lib/library-organization';
import { LocalLinksProvider } from '@/components/local-links';
import { useLocalLinks, type LocalLinkController } from '@/hooks/use-local-links';
import { localLinkSignature, type LocalLinkContext } from '@/lib/local-links';
import { captureEditorLink, applyEditorLink } from '@/lib/editor-session';
import { documentSourceLabel } from '@/lib/document-source';
import type { TocItem } from '@/lib/markdown';
import { seedEditorHistory, applyAiEditorParagraph, settleEditorInput, settleActiveEditorInput, settleBodyInput, activeEditorDocument, activeEditorKind, activeSourceView, editorBusy, editorValue, refreshEditorDocument, captureEditorSnapshot, revealEditorLine, captureSourcePatchTarget, revealSourcePatch } from '@/lib/editor-session';
import { WindowControls } from '@/components/window-controls';
import { captureSpaceEditor, type SpaceEditorPlace } from '@/lib/space-editor-place';
import { captureEditingViewport, restoreEditingViewport, type EditingViewport } from '@/lib/editing-viewport';
import { SelectionBubble, SplitDivider, MenuItem } from '@/components/workspace-controls';
import { ReadingSelectionFallback } from '@/components/reading-selection-fallback';
import type { TextAnchor } from '@/lib/annotations';

import { BookmarkPlus } from 'lucide-react';
import { createPortal, flushSync } from 'react-dom';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  Suspense,
  lazy,
} from 'react';
import { requestNativeFile, NativeFileError, beginNativeExportClose } from '@/lib/native-files';
import { beginNativeOutputClose } from '@/lib/native-output';
import { beginNativeSourceClose, isNativeSourceTicket, matchesNativeSource, settleNativeSource, readNativeSourceDocument, markNativeSourceReadReady, NativeSourceError, assertNativeSourceRetirementSafe, type NativeSourceTicket } from '@/lib/native-sources';
import { useFileMonitor, type ExternalFileState, type MonitoredFile } from '@/hooks/use-file-monitor';
import { FileComparison } from '@/components/file-comparison';
import type { EditorActions } from '@/components/markdown-editor';
import { previewBlocks, revealCitation, visiblePreviewLine, scrollPreviewToLine, type PreviewBlock, type ReadingCitation } from '@/lib/preview-lines';
import { cancelReadingNavigation, deferReadingResume, markNoteDestination, settleReadingNavigation, takeCitationOffset } from '@/lib/reading-navigation';
import {MarkdownEditor,VisualEditor,loadVisualEditor,pruneEditorSessions} from '@/components/prepared-editors';
import { useDocumentZoom } from '@/hooks/use-document-zoom';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import {useEditorWarmup} from '@/hooks/use-editor-warmup';
import { useMarkdownPreview, pruneMarkdownPreviews } from '@/hooks/use-markdown-preview';
import { textDocumentFormat } from '@/lib/document-text-kind';
import { useComparisonUndo, type Replacement } from '@/hooks/use-comparison-undo';
import { chooseChapter } from '@/lib/reading-motion';
import { SourceControls, SourcePreviewHeader, ReturnToBody, useSourceZoom } from '@/components/source-controls';
import { useSourcePreview } from '@/hooks/use-source-preview';
import { useSourceSelection } from '@/hooks/use-source-selection';
import { useDiagrams } from '@/hooks/use-diagrams';
import { ReaderObjectPanel } from '@/components/reader-object-panel';
import { useReaderTools } from '@/hooks/use-reader-tools';
import { DocumentResourceNotice } from '@/components/document-resource-notice';
import { MarkdownFormatReview } from '@/components/markdown-format-review';
import { ExportRepairNotice } from '@/components/export-repair-notice';
import { useExportTask } from '@/hooks/use-export-task';
import { MediaViewer, type ReaderMedia } from '@/components/media-viewer';
import { useAnnotations, type AnnotationNavigation } from '@/hooks/use-annotations';
import { CommentProvider } from '@/components/comment-composer';
import { SelectionAnnotations } from '@/components/selection-annotations';
import { SelectionMore } from '@/components/reading-selection-format';
import { SelectionToolsProvider, SelectionCopyButton, SelectionExportButton } from '@/components/selection-context';
import { ImageOcrAvailability } from '@/components/image-ocr-availability';
import { SelectionAiProvider, AiDocumentSummary, AiSelectionButton, AiDocumentButton } from '@/components/selection-ai';
import type { AiSelectionTarget } from '@/lib/ai-selection';
import { captureDocumentImages } from '@/lib/ai-document-images';
import { AI_DOCUMENT_LIMIT } from '@/lib/ai-service';
import { WorkspaceTasks, type WorkspaceTask } from '@/components/workspace-tasks';
import { captureReadingAiTarget } from '@/lib/ai-reading-target';
import { AnnotationPanel } from '@/components/annotation-panel';
import { AnnotationWorkspace } from '@/lib/annotation-workspace';
import { WindowActivities, type ActivityRegistry } from '@/components/close-activities';
import { AnnotationWorkspaceProvider } from '@/components/annotation-workspace';
import { collectionSource, useLibraryAnnotationCollection } from '@/hooks/use-library-annotation-collection';
import { DeleteIconButton } from '@/components/delete-icon-button';
import { LibraryPanel } from '@/components/library-panel';
import { emptyWorkspace, migrateWorkspace, supportedFile, inLibrarySearch, readableFolderPath } from '@/lib/library-workspace';
import { useLocalFolders } from '@/hooks/use-local-folders';
import { createCompleteLibraryBackup, readCompleteLibraryBackup, mergeLibraryBackup } from '@/lib/library-backup';
import { portableLibraryManifest, portableLibrarySummary } from '@/lib/portable-library-manifest';
import { documentHasDraft, withStructuredWorking } from '@/lib/library-structured';
import { associationGeneration, documentAssetRoot, documentContextDraft, readOnlyDocumentSource, withDocumentDraft, withoutDocumentDraft } from '@/lib/document-association';
import { captureStructuredLibraryInput, mergeStructuredLibraryCapture, runStructuredLibraryCommand, revealStructuredLibraryOriginal, structuredLibrarySessionBusy } from '@/lib/structured-library-session';
import { recoverStructuredVersionCopy } from '@/lib/structured-version-recovery';
import type { StructuredVersion } from '@/lib/structured-version-diff';
import type { DraftResource } from '@/lib/structured-draft-store';
import { resourceProtectionMessage, resourceCleanupMessage, storageFailureMessage } from '@/lib/storage-errors';
import { ComparisonReader, type ComparisonActions } from '@/components/comparison-reader';
import { sideForDocument, withPanePosition } from '@/lib/comparison';
import { current as currentTab, resolveViewTarget } from '@/lib/workspace-views';
import { useWorkspaceSession } from '@/hooks/use-workspace-session';
import { emptySession, pruneSession, afterInspection, capturePlaces, changeSession, trailsOf, comparable as supportsTextComparison, groupFor, openInSession, openPair, recoverSession, serializeTabs, workspaceId } from '@/lib/workspace-session';
const LibraryEvidencePicker = lazy(()=>import('@/components/library-evidence-picker').then(module=>({default:module.LibraryEvidencePicker})));
const SelectionAiQuestionPanel = lazy(() => import('@/components/selection-ai-question').then(module=>({default:module.SelectionAiQuestionPanel})));
const ImageQuickTaskDialog = lazy(() => import('@/components/image-quick-task-dialog').then(module=>({default:module.ImageQuickTaskDialog})));
const ExportDialog = lazy(() => import('@/components/export-dialog').then(module => ({ default: module.ExportDialog })));
const StructuredLibraryWorkspace = lazy(() => import('@/components/structured-library-workspace').then(module => ({ default:module.StructuredLibraryWorkspace })));
const HtmlLibraryWorkspace = lazy(() => import('@/components/html-library-workspace').then(module => ({default:module.HtmlLibraryWorkspace})));
const PlainVersionHistory = lazy(() => import('@/components/plain-version-history').then(module => ({default:module.PlainVersionHistory})));
import { acceptLocalDocument, documentPathKey, type ReaderDocument as Doc, type OpenDocument } from '@/lib/documents';
import { LibraryNotes, useLocateNote, type NoteRequest } from '@/components/library-notes';
import type { Mark, ReaderSnapshot } from '@/lib/reader-storage';
import {
  captureAnchor,
  restoreAnchor,
  storeAnchor,
  loadAnchor,
  type ReadingAnchor,
} from '@/lib/reading-anchor';
import 'katex/dist/katex.min.css';
import '@fontsource-variable/noto-sans-sc';
import '@fontsource-variable/noto-serif-sc';
import { Button } from '@/components/ui/button';
import { SettingsWindow } from '@/components/settings-window';
import { UnsavedDialog } from '@/components/unsaved-dialog';
import { DocumentSaveStatus } from '@/components/document-save-status';
import { saveRecovery, saveNeedsVerification, type SaveRecoveryRequest } from '@/lib/save-recovery';
import { sameReaderSnapshotInputs } from '@/lib/reader-storage';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  nativeWeight,
  type Settings,
} from '@/lib/settings';
import { translate } from '@/lib/i18n';
import '@/lib/fonts';
import './fonts.css';
import './loading-feedback.css';
import { Tabs, TabsContent } from '@/components/ui/tabs';

type DesktopDocumentMessage = OpenDocument & Partial<NativeSourceTicket> & {
  type: 'open-document';
  importBatchId?: string;
  importIndex?: number;
};
type DesktopBridge = {
  addEventListener: (
    name: 'message',
    listener: (event: MessageEvent) => void,
  ) => void;
  removeEventListener: (
    name: 'message',
    listener: (event: MessageEvent) => void,
  ) => void;
  postMessage: (message: string) => void;
  postMessageWithAdditionalObjects?: (message: string, objects: File[]) => void;
};

function timeLabel(timestamp: number, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(timestamp);
}

type ReadingImport = { side?: 'left'|'right'; paths: string[]; };
type ImportTarget = { generation: number; group?: string; tab?: string };
type NativeImportTarget = { target: ImportTarget; parent: string; reading: ReadingImport | null; cancelled?: boolean; opened?: boolean };

const replacingSide = (side: string | undefined): side is 'left' | 'right' => side === 'left' || side === 'right';

// Give WebView2 a starting point for Tab before it has to search offscreen
// long-document blocks. Never redirect an existing selection or editor focus.
function startDesktopNavigation(header: HTMLElement | null) {
  if (!header) return;
  const focus = () => {
    if (header.isConnected && document.activeElement === document.body && window.getSelection()?.isCollapsed !== false) {
      header.focus({ preventScroll: true });
    }
  };
  // Focusing an inert tree cannot succeed, but it still forces text layout
  // in the middle of the first React commit.
  if (header.closest('#root[inert]')) {
    window.addEventListener('malo-startup-released', focus, { once: true });
    return () => window.removeEventListener('malo-startup-released', focus);
  }
  focus();
}

export default function Home() {
  'use no memo'; // Mode transitions coordinate imperative editor and viewport handles.
  const {storage, docs, setDocs, workspace, setWorkspace, positions, setPositions, marks, setMarks, annotations, setAnnotations,lastSuccessfulOutput,setLastSuccessfulOutput} = useReaderLibraryState();
  const tabs = useWorkspaceSession();
  const { comparisonState, setComparisonState, activeId, compareOpen, viewIds, tabSession } = tabs;
  const [comparisonPicker, setComparisonPicker] = useState<'left' | 'right' | null>(null);
  const [libraryWidth, setLibraryWidth] = useState(264);
  const reader = useRef<HTMLDivElement>(null);
  const editorActions = useRef<EditorActions>(null);
  const mappedBlocks = useRef<PreviewBlock[]>([]);
  const sourcePanels = useRef<HTMLDivElement>(null);
  const readingStage = useRef<HTMLElement>(null);
  const [sourceNarrow, setSourceNarrow] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const openPicker = useRef<HTMLInputElement>(null);
  const latestDocs = useRef(docs);
  useLayoutEffect(() => { latestDocs.current = docs; }, [docs]);
  const compareActions = useRef<ComparisonActions>(null);
  const [settings, setSettingsRaw] = useState<Settings>(DEFAULT_SETTINGS);
  const [systemDark,setSystemDark]=useState(()=>window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(()=>{const media=window.matchMedia('(prefers-color-scheme: dark)');const sync=()=>setSystemDark(media.matches);media.addEventListener('change',sync);return()=>media.removeEventListener('change',sync);},[]);
  const resolvedTheme=resolveTheme(settings.theme, settings.followSystemTheme, systemDark);
  const themeSurface=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const surface=themeSurface.current;
    if(!surface)return;
    // Keep hover styles from interpolating across two different palettes.
    surface.dataset.paintPalette='';
    const resume=()=>{delete surface.dataset.paintPalette;};
    let frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(resume);});
    return ()=>{cancelAnimationFrame(frame);resume();};
  },[resolvedTheme]);
  const { zoom: documentZoom, changeZoom, paneZoom } = useDocumentZoom(settings.zoom, tabs);
  const renderedSettings=useMemo<Settings>(()=>({...settings,theme:resolvedTheme,zoom:documentZoom}),[settings,resolvedTheme,documentZoom]);
  const anchor = useRef<ReadingAnchor | null>(null);
  const headingTimer = useRef<number | undefined>(undefined);
  const changingLayout = useRef(false);
  const restoringDocument = useRef(true);
  const setSettings = useCallback((action: React.SetStateAction<Settings>) => {
    if (reader.current) anchor.current = captureAnchor(reader.current);
    changingLayout.current = true;
    setSettingsRaw(action);
  }, []);
  const [readingHeading, setActiveHeading] = useState('');
  const t = useCallback(
    (text: string, params?: Record<string, string | number>) =>
      translate(settings.locale, text, params),
    [settings.locale],
  );
  const clearLibrarySelection = useRef<(() => void) | null>(null);
  const readingSize = useRef({ width: 0, height: 0, until: 0 });
  const deferredScroll=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const sourceProgressTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(() => () => clearTimeout(sourceProgressTimer.current), []);
  const latestScroll=useRef<(preserveAnchor?: boolean)=>void>(()=>{});
  useEffect(()=>{const timer=deferredScroll;return()=>clearTimeout(timer.current);},[]);
  const [dropMarker, setDropMarker] = useState<{ target: HTMLElement; side: string; label: string } | null>(null);
  const [organizationBusy, setOrganizationBusy] = useState(false);
  const organizationRunning = useRef(false);
  const [organizationNotice, setOrganizationNotice] = useState<{ run: () => Promise<boolean>; message: string }>();
  const libraryHover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const invalidDropReason = useRef('');
  useDocumentDragLifecycle(id => docs.some(doc => doc.id === id));
  useEffect(() => {
    const end = () => { clearTimeout(libraryHover.current); libraryHover.current = undefined; setDropMarker(null); reportInvalidDrop(); };
    const leave = () => { invalidDropReason.current = ''; end(); };
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end);
    window.addEventListener('blur', end);
    window.addEventListener('malo-document-drag-end', end);
    window.addEventListener('malo-document-drag-leave', leave);
    return () => {
      window.removeEventListener('dragend', end);
      window.removeEventListener('drop', end);
      window.removeEventListener('blur', end);
      window.removeEventListener('malo-document-drag-end', end);
      window.removeEventListener('malo-document-drag-leave', leave);
      clearTimeout(libraryHover.current);
    };
  }, []);
  const [author, setAuthor] = useState(
    () => {
      try { return localStorage.getItem('moonreader-author') ?? ''; }
      catch { return ''; }
    },
  );
  const desktop = (window as Window & { chrome?: { webview?: DesktopBridge } })
    .chrome?.webview;
  const sendWindow = (message: string) => desktop?.postMessage(message);
  const importParent = useRef('');
  const readingImport = useRef<ReadingImport | null>(null);
  const [pendingNativeOpen, setPendingNativeOpen] = useState<{id:string;target:ImportTarget}|null>(null);
  const [pendingReadingDrop, setPendingReadingDrop] = useState<(ReadingImport & {target:ImportTarget}) | null>(null);
  const latestLibrary = useRef<ReaderSnapshot | null>(null);
  const persistPaused=useRef(false);
  const closePending=useRef(false);
  const intakeClose=useRef<DocumentIntakeCloseLease|null>(null);
  const outputClose=useRef<ReturnType<typeof beginNativeOutputClose>|null>(null);
  const sourceClose=useRef<ReturnType<typeof beginNativeSourceClose>|null>(null);
  const legacyExportClose=useRef<ReturnType<typeof beginNativeExportClose>|null>(null);
  const [persistResume,setPersistResume]=useState(0);
  const [enhancement]=useState(()=>createDocumentEnhancementController());
  const intakeSession = (id: string) => openInSession(tabs.read(), id, { side: 'single' }, () => false);
  const publishIntake = (id: string) => {
    const next = intakeSession(id);
    if (next) tabs.publish(next);
    setEditorMode('read');
  };
  const [intake]=useState(()=>createDocumentIntakeController({storage,read:()=>latestLibrary.current!,
    tabsForOpen:id=>{
      const next=intakeSession(id);
      return next ? serializeTabs(next.views,next.waiting) : latestLibrary.current!.tabSession;
    },
    onPersisting:value=>{persistPaused.current=value||closePending.current;if(!value)setPersistResume(value=>value+1);},publish:(doc,kind,activate=true)=>{
    const current=latestLibrary.current!;
    if(kind==='existing'){
      if(!activate)return;
      latestLibrary.current={...current,activeId:doc.id};
      publishIntake(doc.id);return;
    }
    const next=kind==='add'?doc:kind==='recognition'?{...current.imported.find(item=>item.id===doc.id)!,recognition:doc.recognition}:doc;
    latestLibrary.current={...current,activeId:kind==='add'&&activate?doc.id:current.activeId,imported:kind==='add'?[...current.imported,next]:current.imported.map(item=>item.id===doc.id?next:item)};
    setDocs(existing=>kind==='add'?[...existing,next]:existing.map(item=>item.id===doc.id?(kind==='recognition'?{...item,recognition:next.recognition}:next):item));
    if(kind==='add'&&activate)publishIntake(doc.id);
  }},{assetBase:LOCAL_OCR_ASSET_BASE}));
  const [closeRegistry] = useState<ActivityRegistry>(()=>new Map());
  const [drafts] = useState(()=>new AnnotationWorkspace());
  const localReplies = useSyncExternalStore(drafts.subscribeRetained,drafts.readRetained);
  const intakeState=useSyncExternalStore(intake.subscribe,intake.getSnapshot,intake.getSnapshot);
  const enhancementState=useSyncExternalStore(enhancement.subscribe,enhancement.getSnapshot,enhancement.getSnapshot);
  const [recognitionTarget,setRecognitionTarget]=useState<string|null>(null);
  const [recognitionPages,setRecognitionPages]=useState('1');
  const [recognitionKind,setRecognitionKind]=useState<'resume'|'new'>('resume');
  const [recognitionRequest,setRecognitionRequest]=useState<{documentId:string;baseline:string;options:OriginalRecognitionOptions}|null>(null);
  const [recognitionError,setRecognitionError]=useState('');
  const [resourceCleanup,setResourceCleanup]=useState<LibraryResourceCleanupState|null>(null);
  const [recognitionDraftEpoch,setRecognitionDraftEpoch]=useState(0);
  const [enhancementRequest,setEnhancementRequest]=useState(0);
  const [settingsDestination,setSettingsDestination]=useState<TaskSettingsPage>('文档增强');
  const [imageQuick,setImageQuick]=useState<ImageQuickTaskController|null>(null);
  const imageQuickRef=useRef<ImageQuickTaskController|null>(null),openingImageQuick=useRef(false);
  useEffect(()=>()=>{void imageQuickRef.current?.close().catch(()=>{});},[]);
  const [settingsReturn,setSettingsReturn]=useState<{documentId:string;side:'single'|'left'|'right';task:'recognition'|'ai'|'image';paired:boolean}|null>(null);
  const recognitionDocument=docs.find(doc=>doc.id===recognitionTarget && doc.recognition);
  const [tab, setTab] = useState<'toc' | 'annotations' | 'bookmarks'>('toc');
  const [leftOpen, setLeftPreference] = useState(true);
  const [rightOpen, setRightOpen] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [noteRequest, setNoteRequest] = useState<NoteRequest|null>(null);
  const lastTreeFocus = useRef<HTMLElement|null>(null);
  const { compact, temporary, animateDrawer, setTemporary, breakpointFocus, rememberReadingRange, restoreReadingRange } = useLibraryLayout(libraryWidth);
  useLayoutEffect(() => {
    // A pending hover captured the other layout's drawer or persistent preference.
    clearTimeout(libraryHover.current);
    libraryHover.current = undefined;
  }, [compact]);
  const collapsed = compact || !leftOpen;
  const leftVisible = compact ? temporary : leftOpen;
  const pendingLibraryFocus = useRef<'trigger' | 'notes' | null>(null);
  useLayoutEffect(() => {
    const previous = breakpointFocus.current;
    breakpointFocus.current = null;
    const lost = previous && (!previous.isConnected || previous.closest('[inert],[hidden]')) &&
      (document.activeElement === previous || document.activeElement === document.body);
    const requested = pendingLibraryFocus.current;
    pendingLibraryFocus.current = null;
    if (!requested && !lost) return;
    const target = requested === 'notes' && leftVisible && showNotes
      ? document.querySelector<HTMLInputElement>('.malo-notes .library-search input')
      : document.getElementById('library-trigger');
    target?.focus({preventScroll:true});
    if (!leftVisible) restoreReadingRange();
  }, [leftVisible,showNotes,compact,breakpointFocus,restoreReadingRange]);
  const rightVisible = rightOpen;
  const setLeftOpen = useCallback((value: boolean) => {
    if (compact) setTemporary(value);
    else setLeftPreference(value);
    if (!value) setShowNotes(false);
  }, [compact, setTemporary]);
  useLayoutEffect(() => {
    if (!compact || !temporary) return;
    // The floating find bar is a sibling of the inert paper. Preserve its
    // query and current match without exposing its controls behind the drawer.
    const find = document.querySelector<HTMLElement>('.reader-shell > .compact-find');
    if (!find || find.inert) return;
    find.inert = true;
    return () => { find.inert = false; };
  }, [compact,temporary]);
  useEffect(() => {
    if (!temporary) return;
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape' || isCompositionKey(event) || event.defaultPrevented ||
          document.querySelector('dialog:modal,:popover-open')) return;
      event.preventDefault();
      pendingLibraryFocus.current='trigger';
      setTemporary(false);
    }
    window.addEventListener('keydown',cancel);
    return () => window.removeEventListener('keydown',cancel);
  }, [temporary,setTemporary]);
  useFrameGrain();
  const beforeSplit = useWorkspaceMotion(tabs.views);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const colorReturn=useRef<{range:Range;backward:boolean;text:string}|null>(null);
  useEffect(()=>{
    if(settingsOpen || !colorReturn.current)return;
    const {range,backward,text}=colorReturn.current;
    colorReturn.current=null;
    const valid=()=>range.commonAncestorContainer.isConnected && !range.collapsed && range.toString()===text;
    const restore=requestAnimationFrame(()=>{
      if(!valid() || document.querySelector('dialog:modal'))return;
      const {startContainer:a,startOffset:i,endContainer:b,endOffset:j}=range;
      if(backward)window.getSelection()?.setBaseAndExtent(b,j,a,i);
      else window.getSelection()?.setBaseAndExtent(a,i,b,j);
    });
    return ()=>cancelAnimationFrame(restore);
  },[settingsOpen]);
  const { message: notice, show: toast, clear: clearNotice, showForSelection: showFoldNotice, ref: noticeRef, style: noticeStyle } = useTransientNotice(2200);
  const reportInvalidDrop = useEffectEvent(() => { const message = invalidDropReason.current; invalidDropReason.current = ''; if (message) toast(t(message)); });
  const [ready, setReady] = useState(false);
  const startupCompleted = useRef(false);
  const startupHolds = useRef(0);
  const [startupRevision, setStartupRevision] = useState(0);
  const holdStartup = useCallback(() => {
    if (startupCompleted.current) return;
    startupHolds.current++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--startupHolds.current === 0) setStartupRevision(value => value + 1);
    };
  }, []);
  useEffect(() => {
    const refresh = () => setStartupRevision(value => value + 1);
    window.addEventListener('startup-native-ready', refresh);
    return () => window.removeEventListener('startup-native-ready', refresh);
  }, []);
  const localFolders = useLocalFolders(desktop, ready, workspace, setWorkspace, () => latestLibrary.current?.imported ?? latestDocs.current, setDocs, t, intake.isClosing);
  const { reportImport, trackImport, recordNativeImport, completeNativeImport, forgetReport } = localFolders;
  const notifyImport = useEffectEvent((result: ImportResult) => {
    if (closePending.current) return;
    const file = singleImportSuccess(result);
    if (file) {
      // A pathless copy has different save behaviour from a linked local file.
      if (!file.path && file.status === 'added' && file.reason && supportedFile(file.name)) toast(t(file.reason));
    } else if (!leftVisible || showNotes) toast(importSummary(result, t));
  });
  const nativeImportTargets = useRef(new Map<string, NativeImportTarget>());
  // Only native read failures have a reusable receipt. A retry must not
  // consume the target of an unrelated picker or activate a different tab.
  const nativeImportRetries = useRef(new Map<string, NativeImportTarget>());
  const latestNativeBatch = useRef('');
  const failedFiles = useRef(new Map<string,{parent:string; files:File[]}>());
  const shownImportResult = useRef('');
  useEffect(() => {
    const result = intakeState.importResult;
    if (!result) return;
    trackImport(result);
    if (!result.complete || result.id === shownImportResult.current) return;
    shownImportResult.current = result.id;
    if (reportImport(result)) notifyImport(result);
  }, [intakeState.importResult, reportImport, trackImport]);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarNarrow, setToolbarNarrow] = useState(innerWidth < 820);
  const [editorMode, setEditorMode] = useState<'read' | 'source' | 'visual'>('read');
  const [sourcePreviewOpen, setSourcePreviewOpen] = useState(false);
  const sourcePreviewVisible = editorMode === 'source' && sourcePreviewOpen;
  const [compactSourceTab, setCompactSourceTab] = useState<'source' | 'preview'>('source');
  const [sourceCompact, setSourceCompact] = useState(false);
  const [visualToolbarTarget,setVisualToolbarTarget]=useState<HTMLDivElement|null>(null);
  const [comparisonToolbarTarget,setComparisonToolbarTarget]=useState<HTMLDivElement|null>(null);
  const [sourceReturnTarget,setSourceReturnTarget] = useState<HTMLDivElement | null>(null);
  const [comparisonSource, setComparisonSource] = useState<'left'|'right'|null>(null);
  const [comparisonEditorTarget,setComparisonEditorTarget]=useState<HTMLDivElement|null>(null);
  const [visualLoaded, setVisualLoaded] = useState(false);
  const [visualOutline,setVisualOutline] = useState<{id:string;toc:TocItem[]}|null>(null);
  const [splitRatio, setSplitRatio] = useState(50);
  const [sourceEntryLine,setSourceEntryLine]=useState(1);
  const [resumeAt,setResumeAt]=useState<{documentId:string;line:number;token:number;viewId?:string}|null>(null);
  const openGeneration = useRef(0);
  const readTabs = tabs.read;
  const startImportTarget = useCallback(():ImportTarget => {
    const views = readTabs().views;
    return {generation:++openGeneration.current,group:views?.inputGroup,tab:views ? groupFor(views).current : undefined};
  },[readTabs]);
  const importStillCurrent = useCallback((target:ImportTarget) => {
    const views = readTabs().views;
    return !closePending.current && target.generation === openGeneration.current &&
      target.group === views?.inputGroup && target.tab === (views ? groupFor(views).current : undefined);
  },[readTabs]);
  const openingTask = usePendingTask();
  const replacements=useComparisonUndo(comparisonState,docs.map(doc=>doc.id));
  const [selectionRequest, setSelectionRequest] = useState<(BodyActivationRequest & {documentId: string}) | null>(null);
  const visualReader = useRef<HTMLDivElement>(null);
  const [editingViewport,setEditingViewport] = useState<EditingViewport>();
  const readingViewport = useRef<EditingViewport | null>(null);
  const [readingRestoreRequest,setReadingRestoreRequest]=useState(0);

  async function exitComparison(keep?: 'left' | 'right') {
    const generation = ++openGeneration.current;
    const task = openingTask.begin(t('正在切换阅读视图…'));
    try {
      const side = keep ?? comparisonState.focus;
      const places = trails.snapshot(false).places;
      const id = comparisonState[side];
      const position = compareActions.current?.readingPosition(side, id);
      const sourceLine = compareActions.current?.sourceReadingLine(side, id);
      if (await compareActions.current?.exitEdit() === false || generation !== openGeneration.current) return false;
      replacements.clear();
      // A wheel movement in the peer must not activate it. On explicit exit,
      // hand back the chosen view, even if its last scroll preceded focus.
      if (sourceLine) setResumeAt({ documentId: id, line: sourceLine, token: generation });
      else if (position) {
        setPositions(previous => ({ ...previous, [id]: position }));
        setComparisonState(previous => withPanePosition(previous, side, id, position));
      }
      const next = changeSession(capturePlaces(tabs.read(), places), {type: 'exit', keep: side}, () => true);
      if (!next) return false;
      beforeSplit();
      tabs.publish(next);
      setEditorMode('read');
      return true;
    } finally { openingTask.finish(task); }
  }
  const [editorLoaded, setEditorLoaded] = useState(false);
  const [confirmation, setConfirmation] = useState<{ title: string; body: string; action: string } | null>(null);
  const confirmResult = useRef<((accepted: boolean) => void) | null>(null);
  const finishConfirmation = (accepted: boolean) => {
    const resolve = confirmResult.current;
    confirmResult.current = null; setConfirmation(null); resolve?.(accepted);
  };
  const confirmTask = useCallback((request: { title: string; body: string; action: string }) => {
    confirmResult.current?.(false);
    setConfirmation(request);
    return new Promise<boolean>(resolve => { confirmResult.current = resolve; });
  }, []);
  useEffect(() => () => { confirmResult.current?.(false); }, []);
  const [media, setMedia] = useState<ReaderMedia | null>(null);
  const [paneNavigation,setPaneNavigation]=useState<{documentId:string;fragment?:string;line?:number;token:number;recordReturn?:boolean;citation?:ReadingCitation;side?:'left'|'right'}|null>(null);
  const [pendingLink, setPendingLink] = useState<{ documentId: string; fragment: string; line?:number; generation: number; recordReturn: boolean; citation?: ReadingCitation; side?: 'left'|'right' } | null>(null);
  const [externalFiles, setExternalFiles] = useState<Record<string, ExternalFileState>>({});
  const [fileMonitorReady, setFileMonitorReady] = useState(false);
  const [plainHistoryTarget, setPlainHistoryTarget] = useState<{ document: Doc; side: 'left' | 'right' | 'single' } | null>(null);
  // The editor may still be releasing the previous pane. Only an explicit
  // activation changes focus. Find, scrolling and local tools do not.
  const commandSide = compareOpen ? comparisonState.focus : 'single';
  const [proofTools,setProofTools] = useState<HTMLDivElement | null>(null);
  const commandTarget = resolveViewTarget(compareOpen ? comparisonState : { single: activeId }, commandSide);
  const commandDocument = commandTarget && docs.find(doc => doc.id === commandTarget.documentId);
  const hasCommands = !!commandDocument;
  useLayoutEffect(() => {
    const element = toolbarRef.current;
    if (!element || !hasCommands) return;
    const fit = () => setToolbarNarrow(element.clientWidth < 820);
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    if (!isNativeEntranceCovered()) fit();
    return () => observer.disconnect();
  }, [ready, hasCommands]);
  const current = docs.find(doc => doc.id === (compareOpen ? comparisonState[comparisonState.focus] : activeId));
  const receipt = localFolders.importResult;
  const receivedId = singleImportSuccess(receipt)?.documentId;
  // Hide the transient receipt during the hand-off, not just after the first paint.
  const folderPanel = receivedId && (receivedId === current?.id || receivedId === pendingNativeOpen?.id || pendingReadingDrop || openingTask.pending)
    ? { ...localFolders, message: '', importResult: null } : localFolders;
  // Leave a late receipt accessible if the user changed tabs before delivery.
  useLayoutEffect(() => {
    if (receipt && receivedId && current?.id === receivedId && localFolders.activeReport?.id !== receipt.id)
      forgetReport(receipt.id);
  }, [receipt, receivedId, current?.id, localFolders.activeReport?.id, forgetReport]);
  const comparisonHint = compareOpen && current
    ? t(commandSide === 'right' ? '保留右栏并退出对照' : '保留左栏并退出对照') + ' · ' + (current.displayName || current.name)
    : t('开启对照');
  const commandSource = compareOpen ? comparisonSource === commandSide : editorMode === 'source';
  const {
    fileError, setFileError, fileSaving, setFileSaving, savingFile, importImage, relinkFile, relinkTargets,
    relinkLibraryDocument, saveDocument, hasSaveError, checkingSave, saveInExclusive, saveRequested, saveStateFor, setFileStates, recoverSave,
    hasUnresolvedSave, pendingReceipt, sourceProjection, sourceRetainers, sourceRestoration, restoreSources,
    reconcileAssociationInExclusive,
  } = useLibraryFileSession({
    current, docs, desktop, t, latestLibrary, confirmTask, storage, setDocs, intake, ready, closePending,
    setExternalFiles, toast,
  });
  const commandId = commandDocument?.id;
  const liveCommand = useRef(commandTarget);
  useLayoutEffect(() => {
    // Even a return to the old document must not revive a cancelled request.
    liveCommand.current = commandId ? { side: commandSide, documentId: commandId } : undefined;
  }, [commandId, commandSide]);
  // Only implicit menu/shortcut commands depend on focus. An explicit save
  // of a named draft (close batch, file recovery, review) stays pinned to it.
  const saveCommand = (saveAs = false) => {
    if (!commandDocument) return Promise.resolve(false);
    if (showingOriginal(commandDocument) || commandDocument.formatSource) {
      toast(t('当前查看的是只读原件。'));
      return Promise.resolve(false);
    }
    const start = liveCommand.current;
    const valid = () => start === liveCommand.current && start?.side === commandSide &&
      start.documentId === commandDocument.id;
    return saveDocument(saveAs, commandDocument, undefined, valid);
  };
  const renderSave = (doc:Doc, side:'single'|'left'|'right' = 'single') => {
    const start = tabs.views && groupFor(tabs.views,side === 'single' ? undefined : side).current;
    const valid = () => {
      const views = tabs.read().views;
      return !!views && !!views.right === (side !== 'single') &&
        groupFor(views,side === 'single' ? undefined : side).current === start &&
        latestLibrary.current?.imported.some(item => item.id === doc.id) === true;
    };
    const save = (saveAs:boolean) => { if (valid()) void saveDocument(saveAs,doc,undefined,valid); };
    return <DocumentSaveStatus key={doc.id} doc={doc} state={saveStateFor(doc)} native={!!desktop}
      stored={storageStatus === 'saved'} busy={fileSaving || closeOpen} onSave={() => save(false)}
      onSaveAs={desktop ? () => save(true) : undefined} onRecover={request => void handleSaveRecovery(request)} t={t}/>;
  };
  const saveReviewChanges = useCallback((doc: Doc) => { void saveDocument(false, doc); }, [saveDocument]);
  function publishLibraryUpdate(doc: Doc) {
    const base = latestLibrary.current!;
    const replace = (items: Doc[]) => items.map(item => item.id === doc.id ? doc : item);
    latestLibrary.current = { ...base, imported: replace(base.imported) };
    setDocs(replace);
  }
  const externalSources = useLibraryExternalSources({ storage, read:()=>latestLibrary.current!, exclusive:work=>intake.exclusive(work), desktop, t, report:toast,
    canOpen:()=>ready && !fileSaving && !closeOpen && !resourceCleanup && !recognitionTarget && !complexIntake.state && intakeState.activity==='idle',
    capture:async id=>current?.id===id && await exitEditing(),
    publish: publishLibraryUpdate,
  });
  const complexIntake = useComplexRecognitionIntake({ storage, read:()=>latestLibrary.current!, exclusive:work=>intake.exclusive(work), t, report:toast,
    canOpen:()=>ready && !fileSaving && !closeOpen && !resourceCleanup && !recognitionTarget && !externalSources.state && intakeState.activity==='idle',
    capture:async id=>current?.id===id && await exitEditing(),
    publish: publishLibraryUpdate,
  });
  // Temporary reading has its own views and trail. Only the return address is
  // pinned: contents, local drafts, replies and save receipts always stay live.
  const [spaceHome,setSpaceHome]=useState<Pick<ReaderSnapshot,'activeId'|'tabSession'|'comparison'|'panels'>>();
  const readerSnapshot = useMemo<ReaderSnapshot>(() => ({ workspace, imported: docs.filter(doc => doc.origin === '本地导入'), activeId, tabSession, positions, marks, annotations, unsubmittedAnnotations:localReplies.length?localReplies:undefined, comparison: comparisonState, settings,lastSuccessfulOutput, panels: {left:leftOpen,width:libraryWidth,right:rightOpen,context:tab}, ...spaceHome }), [spaceHome, workspace, docs, activeId, tabSession, localReplies, libraryWidth, positions, marks, annotations, comparisonState, settings,lastSuccessfulOutput, leftOpen, rightOpen, tab]);
  useLayoutEffect(() => { latestLibrary.current = { ...readerSnapshot,imported:docs }; }, [readerSnapshot,docs]);
  const {storageStatus, storageError} = useReaderPersistence({storage, snapshot: readerSnapshot, ready, paused:persistPaused,resumeKey:persistResume, coalesce: docs.some(doc => !!doc.structured || !!doc.formatSource || (doc.draft?.length ?? 0) > 100000), onLoad: saved => {
      const migrated = migrateWorkspace(saved.imported, saved.workspace);
      const all = migrated.documents;
      latestLibrary.current = { ...saved, imported: all, workspace: migrated.workspace };
      restoreSources();
      setDocs(all); setWorkspace(migrated.workspace);
      setPositions(saved.positions ?? {});
      setMarks(saved.marks ?? []);
      setAnnotations(saved.annotations ?? []);
      drafts.restore(saved.unsubmittedAnnotations ?? [], saved.annotations ?? []);
      const recovered = recoverSession(saved, all);
      tabs.publish(recovered.session);
      if (recovered.missing) setFileError(t('上次的部分文档无法恢复，已保留其余稿件。请从资料库重新打开。'));
      setSettings(normalizeSettings(saved.settings));
      setLastSuccessfulOutput(saved.lastSuccessfulOutput);
      setReady(true);
      setLeftPreference(saved.panels?.left !== false);
      if (typeof saved.panels?.width === 'number' && Number.isFinite(saved.panels.width))
        setLibraryWidth(Math.max(208, Math.min(345, saved.panels.width)));
      setRightOpen(saved.panels?.right === true);
      setTab(saved.panels?.context === 'search' ? 'toc' : saved.panels?.context ?? 'toc');
  }});
  const {closeOpen, closeBusy, closeReady, closeDocuments, closeProgress, chooseClose,
    closeActivities,closeNotes,waitingForClose,stopWaiting} = useDocumentClose({setDocs, commandDocument, snapshot: readerSnapshot, storage, storageStatus, desktop, t, dirty: docs.some(documentHasDraft), fileSaving, savingFile, setFileError, saveDocument: saveCommand,
    pendingNotes: snapshot => drafts.pending(snapshot.annotations ?? []),
    unresolved:pendingReceipt,
    getActivities: () => {
      const active=Array.from(closeRegistry.values());
      const job=intake.getSnapshot();
      if (job.activity!=='idle') active.push({
        documentId:job.documentId ?? undefined,name:t(job.activity==='recognizing'?'识别原件':'导入结果'),
        state:t('等待已提交的操作完成'),blocking:true,
      });
      return active;
    },
    saveForClose:(saveAs,target,onSaved)=>intakeClose.current ? intakeClose.current.exclusive(()=>saveInExclusive(saveAs,target,onSaved)) : Promise.resolve(false),
    cancelClose:()=>{intakeClose.current?.release();intakeClose.current=null;outputClose.current?.release();outputClose.current=null;sourceClose.current?.release();sourceClose.current=null;legacyExportClose.current?.release();legacyExportClose.current=null;closePending.current=false;persistPaused.current=false;sourceProjection.resume();setPersistResume(value=>value+1);},
    beforeApprove:async()=>{if(imageQuickRef.current){await imageQuickRef.current.close();imageQuickRef.current=null;setImageQuick(null);}},
    backgroundBusy:!!imageQuick||!!resourceCleanup||!!externalSources.state||!!complexIntake.state||intakeState.activity!=='idle'||['verifying-package','loading-core','loading-language','initializing'].includes(enhancementState.phase),beforeClose:async()=>{
      const closingTaskId=intake.getSnapshot().documentId;
      const closingTaskDocument=latestLibrary.current?.imported.find(doc=>doc.id===closingTaskId);
      const closingTask=closingTaskId?{id:closingTaskId,name:closingTaskDocument?.displayName||closingTaskDocument?.name||t('标题未知')}:null;
      if(resourceCleanup)closeResourceCleanup();
      // Seal synchronously before awaiting any other producer. An accepted
      // commit may finish; no new file or ordinary write can enter behind it.
      closePending.current=true;persistPaused.current=true;sourceProjection.seal();intakeClose.current=intake.beginClose();
      setPlainHistoryTarget(null);
      outputClose.current=beginNativeOutputClose(desktop);legacyExportClose.current=beginNativeExportClose(desktop);
      sourceClose.current=beginNativeSourceClose(desktop);
      openGeneration.current++;readingImport.current=null;setPendingReadingDrop(null);setPendingNativeOpen(null);
      await complexIntake.cancel();await externalSources.cancel();await enhancement.cancel();
      await imageQuickRef.current?.cancel();
      try{await intake.cancel();await intake.flush();}catch(error){
        const reason=t(documentIntakeMessage(error instanceof Error?error.message:''));
        throw new Error(closingTask?t('关闭前无法保护任务“{name}”。{reason} 请重试关闭，或取消退出后检查任务。',{name:closingTask.name,reason})
          :t('关闭前无法保护未能确认资料身份的任务。{reason} 请重试关闭，或取消退出后检查任务。',{reason}),{cause:error});
      }
      try{await legacyExportClose.current.flush();await outputClose.current.flush();}catch(error){throw new Error(t('导出任务需要处理，请先核对导出窗口。'),{cause:error});}
      // A native receipt can precede the output preference transaction and
      // the dialog's idle commit. Capture blockers only after both settle.
      const settling = [...closeRegistry.values()].flatMap(task=>task.settled ? [task.settled] : []);
      if (settling.length) await Promise.all(settling);
      try { await sourceProjection.flush(work => intakeClose.current!.exclusive(work)); await sourceClose.current.flush(); }
      catch (error) {
        if (error instanceof NativeSourceError && error.code === 'source-unconfirmed') throw new Error(t('文件关联结果尚未确认，当前稿件已保留。请检查文件变更后重试关闭。'), { cause: error });
        throw error;
      }
    },latestSnapshot:()=>latestLibrary.current!});
  const closeTarget = closeProgress ? docs.find(doc => doc.id === closeProgress.documentId)
    : closeActivities.find(activity=>activity.blocking && activity.documentId) ?
      docs.find(doc=>doc.id===closeActivities.find(activity=>activity.blocking && activity.documentId)?.documentId) : undefined;
  const closeSaveState = closeTarget ? saveStateFor(closeTarget) : undefined;
  const closeRecovery = saveRecovery(closeSaveState);
  const editRequest = useRef(0);
  useLayoutEffect(() => { editRequest.current++; }, [current?.id, compareOpen, editorMode]);
  const plainText = !!current && textDocumentFormat(current) === 'text';
  useEditorWarmup(ready && !compareOpen && !plainText && !current?.formatSource && editorMode === 'read' ? current?.draft ?? current?.content ?? '' : null);
  const documentIds = useMemo(() => docs.map(doc => doc.id), [docs]);
  useEffect(() => { pruneEditorSessions(documentIds); pruneMarkdownPreviews(documentIds); }, [documentIds]);
  const editorController = useEditorModeController({
    scope: (current?.id ?? '') + ':' + compareOpen, documentId: current?.id, documentIds,
    value: current?.draft ?? current?.content ?? '', mode: editorMode,
    unavailable: !current || current.unloaded || !!current.structured || !!current.formatSource || compareOpen, locked: current?.locked, t, onError: setFileError,
    onValue: (id, value) => setDocs(existing => existing.map(doc => doc.id === id ? withDocumentDraft(doc, value) : doc)),
    beforeEnter: (to, entry) => {
      if (to === 'visual') {
        if (reader.current) setEditingViewport(entry?.resume?.viewport ?? captureEditingViewport(reader.current, 0.5));
        setSelectionRequest(current && (entry?.activation || entry?.anchor) ? { ...entry.activation, documentId: current.id, anchor: entry.anchor, token: entry.activation?.token ?? Date.now() } : null);
      } else {
        const view = editorMode === 'visual' ? visualReader.current : reader.current;
        setSourceEntryLine(entry?.resume?.scroll ? 0 : view && view.scrollTop > 0 ? visiblePreviewLine(view, previewBlocks(view)) : 1);
        setSelectionRequest(null); setCompactSourceTab('source');
      }
    },
    onEnter: to => { if (to === 'source') setEditorLoaded(true); else setVisualLoaded(true); setEditorMode(to); },
    onSwitch: (to, result) => {
      setSelectionRequest(null);
      if (to === 'source') { setSourceEntryLine(result.sourceLine); setEditorLoaded(true); setCompactSourceTab('source'); }
      else { setEditingViewport(result.targetViewport); setVisualLoaded(true); }
      setEditorMode(to);
    },
    onRollback: from => { setSelectionRequest(null); setEditorMode(from); },
    onExit: (from, snapshot) => {
      if (from === 'source') setResumeAt({ documentId: current!.id, line: snapshot.sourceLine ?? editorActions.current?.visibleLine() ?? 1, token: Date.now() });
      if (from === 'visual' && visualReader.current) { readingViewport.current = captureEditingViewport(visualReader.current); setReadingRestoreRequest(value => value + 1); }
      setSelectionRequest(null); setEditorMode('read');
    },
  });
  const editorTask = editorController.task;
  const switchingEditor = editorController.pending;
  const switchEditor = editorController.switchView;
  async function beginVisual(anchor?: TextAnchor, activation?: BodyActivationRequest) {
    if (compareOpen) { compareActions.current?.edit(); return; }
    await editorController.enter('visual', { anchor, activation });
  }
  async function beginSource(fromMenu=false) {
    if (!commandDocument || textDocumentFormat(commandDocument) === 'text') return;
    if (current?.structured || current?.formatSource) { setFileError(t('此格式保留原件，只读内容不会进入 Markdown 编辑。')); return; }
    const menu = fromMenu ? document.activeElement?.closest('.malo-document-menu') : null;
    const entered = compareOpen ? await compareActions.current?.source(commandDocument.id) : await editorController.enter('source');
    // On a cold read → source transition there is no prior editor to return
    // focus. Only take it from the same command menu, never a later action.
    if (entered && menu && menu.contains(document.activeElement) && !commandDocument.locked &&
        activeEditorDocument() === commandDocument.id) activeSourceView()?.focus();
  }
  async function exitEditing() {
    if (current?.structured) { try { const input=captureStructuredLibraryInput(current.id),base=latestLibrary.current!,live=base.imported.find(doc=>doc.id===current.id);if(live){const updated=mergeStructuredLibraryCapture(live,input);if(updated!==live){latestLibrary.current={...base,imported:base.imported.map(doc=>doc.id===current.id?updated:doc)};setDocs(existing=>existing.map(doc=>doc.id===current.id?updated:doc));}}return true; } catch (error) { setFileError(error instanceof Error ? t(error.message) : t('编辑器交接失败，请重试。')); return false; } }
    if (compareOpen) return await compareActions.current?.exitEdit() !== false;
    return editorController.exit();
  }
  const { isPending: bodyActivationPending, ...bodyActivation } = useBodyActivation({
    contextKey: current?.id,
    enabled: !!current && !current.structured && !current.formatSource && !current.locked && !current.unloaded && !compareOpen && editorMode === 'read',
    prepare: loadVisualEditor,
    activate: request => beginVisual(request.anchor,request),
    onError: () => setFileError(t('编辑器加载失败，输入已暂存。点击正文重试，也可复制暂存文字。')),
  });
  async function formatBody(name: string) {
    if (!commandDocument || commandDocument.locked) return;
    if (compareOpen) await compareActions.current?.format(commandDocument.id, name);
    else await editorController.format(name, annotationState.selection?.documentId === commandDocument.id ? annotationState.selection.anchor : undefined);
  }
  function requestDocumentChapter(action: Parameters<typeof requestChapterCommand>[1]) {
    if (!commandDocument) return;
    if (commandDocument.structured) { runStructuredLibraryCommand(commandDocument.id,action); return; }
    const scope = commandSide !== 'single'
      ? `compare:${viewIds[commandSide]}:${compareActions.current?.editingSide() === commandSide && activeEditorKind(commandDocument.id) === 'source' ? 'source' : 'body'}`
      : `single:${editorMode === 'source' ? 'source' : 'body'}`;
    requestChapterCommand(chapterScope(commandDocument.id,scope),action);
  }
  async function toggleDocumentLock() {
    const target = commandDocument; if (!target || fileSaving) return;
    const origin = liveCommand.current;
    try { captureStructuredLibraryInput(target.id); const settled = await settleActiveEditorInput(); if (settled) settled.snapshot.save(); }
    catch (error) { setFileError(error instanceof Error ? t(error.message) : t('输入尚未提交，请完成当前输入后重试。')); return; }
    const base=latestLibrary.current!;
    const live = base.imported.find(doc=>doc.id===target.id);
    if (!live || liveCommand.current !== origin || live.locked !== target.locked || live.formatSource) return;
    const locked = !live.locked;
    latestLibrary.current={...base,imported:base.imported.map(doc=>doc.id===target.id?{...doc,locked}:doc)};
    setDocs(all => all.map(doc => doc.id === target.id ? {...doc, locked} : doc));
  }
  const libraryScopeKey=useMemo(()=>JSON.stringify([
    workspace.roots.map(root=>[root.id,root.path,!!root.accessLost]),workspace.excludedPaths,
  ]),[workspace.roots,workspace.excludedPaths]);
  const searchableDocs = useMemo(()=>docs.filter(doc=>inLibrarySearch(doc,workspace)),[docs,workspace]);
  const source = current?.draft ?? current?.content ?? '';
  const chapterPresent = (id: string, scope?: string) => {
    if (!compareOpen) return current?.id === id && (!scope || scope.startsWith('single:'));
    return (['left', 'right'] as const).some(side =>
      comparisonState[side] === id && (!scope || scope.startsWith(`compare:${viewIds[side]}:`)));
  };
  const deliveryContext = useRef(chapterPresent);
  useLayoutEffect(() => { deliveryContext.current = chapterPresent; });
  useChapterViewState(current?.id ?? '', editorMode === 'source' ? 'single:preview' : 'single:body');
  const readerVisible = !compareOpen && !current?.structured && !current?.formatSource && (editorMode === 'read' || sourcePreviewVisible);
  const previewNeeded = readerVisible || (!current?.structured && !current?.formatSource && !compareOpen && rightVisible && tab === 'toc');
  const previewState = useMarkdownPreview(source, current?.id ?? '', current ? documentAssetRoot(current) : undefined, !compareOpen && sourcePreviewVisible, !previewNeeded, plainText);
  const { html: rendered } = previewState.result;
  const toc = editorMode === 'visual' && visualOutline && visualOutline.id === current?.id ? visualOutline.toc : previewState.result.toc;
  const activeHeading = useCaretHeading(editorMode === 'visual' ? visualReader : reader,
    !compareOpen && editorMode !== 'source' ? current?.id ?? '' : '',toc,editorMode === 'visual') ?? readingHeading;
  const activeTocIndex = toc.findIndex(item => item.id === activeHeading);
  const sourceSync = useSourcePreview(reader, editorActions, !compareOpen && sourcePreviewVisible, !previewState.pending && !previewState.error, rendered, current?.id ?? '', settings.sourceSync, settings.sourceViewport);
  const revealFindObject = useEffectEvent((detail: { documentId: string; object: string }) => {
    if (compareOpen || detail.documentId !== current?.id) return;
    if (detail.object === 'source' && editorMode !== 'source') void beginSource();
    else if (editorMode === 'source') {
      setCompactSourceTab(detail.object === 'source' ? 'source' : 'preview');
      if (detail.object === 'body') setSourcePreviewOpen(true);
    }
  });
  useEffect(() => {
    const navigate = (event: Event) => { const detail = (event as CustomEvent<{documentId:string;object:string}>).detail; if (!compareOpen && detail.documentId === current?.id) {sourceSync.beforeReveal(detail.object === 'source' ? 'editor' : 'reader'); if (editorMode === 'source') {setCompactSourceTab(detail.object === 'source' ? 'source' : 'preview'); if (detail.object === 'body') setSourcePreviewOpen(true);}} };
    const object = (event: Event) => revealFindObject((event as CustomEvent<{documentId:string;object:string}>).detail);
    document.addEventListener('workspace-find-navigation', navigate); document.addEventListener('workspace-find-object', object);
    return () => { document.removeEventListener('workspace-find-navigation', navigate); document.removeEventListener('workspace-find-object', object); };
  }, [compareOpen,current?.id,editorMode,sourceSync]);
  const sourceSelection = useSourceSelection(reader, editorActions, source, rendered, !compareOpen && sourcePreviewVisible && !previewState.pending && !previewState.error, settings.sourceAutoReveal, current?.id ?? '', sourceSync.beforeReveal);
  const sourceStacked = settings.sourceLayout === 'rows' || (settings.sourceLayout === 'auto' && sourceNarrow);
  useLayoutEffect(() => {
    const element = sourcePanels.current; if (!element || compareOpen || !sourcePreviewVisible) return;
    const minimumWidth = 12 + Math.max(280 * Math.max(1, settings.sourceZoom / 100) / (splitRatio / 100), 280 * Math.max(1, settings.zoom / 100) / (1 - splitRatio / 100));
    const measure = () => { setSourceNarrow(element.clientWidth < minimumWidth); setSourceCompact(element.clientWidth < 315 || element.clientHeight < 260 || (settings.sourceLayout === 'columns' && element.clientWidth < 580)); };
    const observer = new ResizeObserver(measure); observer.observe(element);
    measure(); return () => observer.disconnect();
  }, [editorMode, sourcePreviewOpen, sourcePreviewVisible, compareOpen, settings.sourceZoom, settings.zoom, settings.sourceLayout, splitRatio]);
  useDiagrams(reader, rendered, isDarkTheme(resolvedTheme), t, readerVisible);
  const imageResources = useReaderTools(reader, rendered, t, setMedia, readerVisible, current?.id, !current?.locked && !sourcePreviewVisible,source);
  const [htmlAnnotationState,setHtmlAnnotationState]=useState<HtmlAnnotationState|null>(null);
  const htmlReadingBridge = useRef<HtmlReadingBridge | null>(null);
  const registerHtmlBridge = useCallback((bridge: HtmlReadingBridge | null) => { htmlReadingBridge.current = bridge; }, []);
  const htmlAnnotationTarget=current?.formatSource && current.formatSource.kind!=='epub'&&htmlAnnotationState?.documentId===current.id&&htmlAnnotationState.byteVersion===current.formatSource.source.byteVersion?htmlAnnotationState:null;
  const [activeThread,setActiveThread] = useState<{id:string}|null>(null);
  const thread = tab==='annotations' && !!activeThread && annotations.some(item=>
    item.id===activeThread.id && item.documentId===current?.id && item.kind==='comment');
  function openThread(id:string){
    setActiveThread({id});setTab('annotations');setRightOpen(true);
  }
  // Opening the thread reflows the page. The next ResizeObserver must use
  // the settled quote position, not the scroll event from the old layout.
  const rememberLocatedQuote = useCallback((view:HTMLElement, documentId:string) => {
    if (view === reader.current && view.dataset.linkDocument === documentId) anchor.current = captureAnchor(view);
  }, []);
  const annotationState = useAnnotations(reader, rendered, current?.id ?? '', annotations, 'moon', setAnnotations, readerVisible, openThread, t('查看批注'), rememberLocatedQuote,
    previewState.pending || previewState.error ? undefined : source);
  const [visualNavigation, setVisualNavigation] = useState<AnnotationNavigation | null>(null);
  const annotationTarget = editorMode === 'visual'
    ? visualNavigation?.documentId === current?.id ? visualNavigation : null
    : readerVisible ? annotationState : null;
  useLayoutEffect(() => { mappedBlocks.current = reader.current ? previewBlocks(reader.current) : []; }, [rendered, current?.id]);
  const markup = useMemo(() => ({ __html: readerVisible ? rendered : '' }), [rendered, readerVisible]);
  useReaderChapterFolds(reader, current?.id ?? '', rendered, readerVisible && !compareOpen, editorMode === 'source' ? 'single:preview' : 'single:body', t, source, !previewState.pending && !previewState.error, showFoldNotice);
  const currentMarks = marks.filter((mark) => mark.documentId === current?.id);
  function locateMark(mark: Mark) {
    if (!current || mark.documentId !== current.id) return;
    const view = editorMode === 'visual' ? visualReader.current : reader.current;
    if (editorMode === 'source') {
      if (mark.sourceLine === undefined) toast(t('书签缺少精确位置，已定位到附近。'));
      editorActions.current?.scrollToLine(mark.sourceLine ?? Math.max(1, Math.round(mark.percent / 100 * (source.split('\n').length - 1)) + 1));
      return;
    }
    if (!view) return;
    restoringDocument.current = false;
    setResumeAt(null);
    cancelReadingNavigation(view);
    const exact = loadAnchor(view,mark.anchor);
    if (exact) { restoreAnchor(view,exact); return; }
    if (mark.anchor) toast(t('原文已变化，已定位到书签附近。'));
    else if (mark.sourceLine === undefined) toast(t('书签缺少精确位置，已定位到附近。'));
    if (mark.sourceLine !== undefined && editorMode === 'visual') revealEditorLine(mark.documentId, mark.sourceLine);
    else if (mark.sourceLine !== undefined) scrollPreviewToLine(view, previewBlocks(view), mark.sourceLine, undefined, true);
    else view.scrollTo({top:mark.scrollTop,behavior:'instant'});
  }
  const noteNavigation = current?.formatSource ? htmlAnnotationTarget : annotationTarget;
  useLocateNote(!compareOpen ? noteRequest : null,'single',current?.id ?? '',
    !previewState.pending && (noteRequest?.kind === 'bookmarks' || !!noteNavigation || !!previewState.error), request => {
      if (request.kind === 'bookmarks') {
        const mark = currentMarks.find(value => value.id === request.id);
        if (mark) locateMark(mark);
      } else {
        if (request.details || noteNavigation?.unresolved.has(request.id)) openThread(request.id);
        noteNavigation?.jump(request.id);
      }
    },() => setNoteRequest(null));
  const monitoredDocuments = compareOpen
    ? docs.filter(doc => doc.id === comparisonState.left || doc.id === comparisonState.right)
    : current ? [current] : [];
  const pendingFileResults = useRef(new Map<string, {version?: string; generation?: string; state: ExternalFileState | null; manual: boolean}>());
  const fileResultTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function applyFileResults() {
    // Cancelling close remounts the monitor and requests a fresh reading.
    if (closePending.current) { pendingFileResults.current.clear(); return; }
    if (savingFile.current || saveRequested.current) {fileResultTimer.current = setTimeout(() => applyFileResults(), 150); return;}
    for (const [id,result] of pendingFileResults.current) {
      const doc = latestLibrary.current?.imported.find(item => item.id === id);
      if (!doc || doc.fileVersion !== result.version || associationGeneration(doc) !== result.generation) {pendingFileResults.current.delete(id);continue;}
      if (result.state?.kind === 'changed' && editorBusy(id)) continue;
      const live = editorValue(id);
      const dirtyDoc = (live ?? doc.draft ?? doc.content) !== doc.content || documentContextDraft(doc);
      const refresh = !result.manual && result.state?.kind === 'changed' && !dirtyDoc && !documentHasDraft(doc) && !doc.association?.transfer && !hasUnresolvedSave(doc);
      if (refresh && result.state?.kind === 'changed') {
        if (!refreshEditorDocument(id,result.state.document.content)) continue;
        const changed = result.state.document;
        setDocs(all => all.map(item => item.id === id && item.fileVersion === result.version && associationGeneration(item) === result.generation && !documentHasDraft(item) ? withoutDocumentDraft({...item,...changed}) : item));
      }
      setExternalFiles(previous => {const next = {...previous}; if (refresh || !result.state) delete next[id]; else next[id] = result.state; return next;});
      pendingFileResults.current.delete(id);
    }
    if (pendingFileResults.current.size) fileResultTimer.current = setTimeout(() => applyFileResults(),150);
  }
  useEffect(() => () => clearTimeout(fileResultTimer.current), []);
  const checkFile = useFileMonitor(monitoredDocuments, desktop, !fileMonitorReady || fileSaving || closeBusy || closeOpen || closeReady, (id,version,state,manual,generation) => {
    pendingFileResults.current.set(id,{version,state,generation,manual});
    clearTimeout(fileResultTimer.current); fileResultTimer.current = setTimeout(() => applyFileResults(),0);
  }, (doc, encoding, signal) => readKnownDocument(doc, false, encoding, signal));
  const [checkingFile, setCheckingFile] = useState(false);
  const checkFileManually = async () => {
    if (checkingFile) return;
    setCheckingFile(true);
    toast(t('正在检查文件变更…'));
    try {
      if (desktop && commandDocument?.filePath && !closePending.current && !intake.isClosing()) {
        await intake.exclusive(async () => { await reconcileAssociationInExclusive(commandDocument.id); await sourceProjection.syncInExclusive([], true); });
        setFileError(previous => [t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。'), t('关联交接未完成，稿件与保护引用仍保留。请用“检查文件变更”重试。'), t('外部文件已写入，资料库关联交接未完成。稿件与保护引用仍保留，请用“检查文件变更”重试。'), t('文件关联结果尚未确认，当前稿件已保留。请检查文件变更后重试关闭。')].some(message => previous === message || previous.startsWith(message + ' (')) ? '' : previous);
      }
      const result = await checkFile(commandDocument?.id, true);
      toast(t(result === 'busy' ? '文件检查正在进行，请稍后重试。' : result === 'unavailable' ? '暂时无法检查文件，请稍后重试。' : !result ? '文件未变化。' : result.kind === 'changed' ? '发现文件变更，当前内容已保留。可选择重新载入。' : result.kind === 'missing' ? '原文件已移动或删除，当前内容仍保留。' : '检查文件失败，请检查文件权限后重试。'));
    } catch {
      setFileError(t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。'));
    } finally { setCheckingFile(false); }
  };
  const exportTask = useExportTask({ documents: docs, latest: () => latestDocs.current, currentId: current?.id,
    lastSuccessfulParameters:lastSuccessfulOutput,
    onSuccessfulParameters:async(parameters,current)=>{
      if(!current())return;
      const saved=await storage.rememberSuccessfulOutput(parameters,current);
      if(!saved||!current())return;
      latestLibrary.current={...latestLibrary.current!,lastSuccessfulOutput:saved};
      setLastSuccessfulOutput(saved);
    },
    captureStructured: id => {
      const live = latestLibrary.current?.imported.find(doc => doc.id === id);
      if (!live?.structured) return live;
      const updated = mergeStructuredLibraryCapture(live, captureStructuredLibraryInput(id));
      if (updated !== live) {
        latestLibrary.current = { ...latestLibrary.current!, imported: latestLibrary.current!.imported.map(doc => doc.id === id ? updated : doc) };
        latestDocs.current = latestDocs.current.map(doc => doc.id === id ? updated : doc);
        setDocs(existing => existing.map(doc => doc.id === id ? updated : doc));
      }
      return updated;
    },
    prepareStructuredResources: async doc => {
      const ids = [...new Set([doc.structured?.working, doc.structured?.saved].flatMap(snapshot => snapshot?.resourceIds ?? []))];
      const release = storage.protectResources(ids);
      try { return { resources: await storage.resourcesFor({ imported: [doc] }), release }; }
      catch (error) { release(); throw error; }
    },
    side: id => compareOpen ? sideForDocument(comparisonState, id) ?? 'single' : 'single',
    present: chapterPresent,
    reveal: async (id, source, line, valid) => {
      if (closePending.current || !valid()) return false;
      if (compareOpen) { if (!await compareActions.current?.source(id)) return false; }
      else if (current?.id !== id || !await editorController.enter('source')) return false;
      const target = captureSourcePatchTarget(id);
      if (!target || target.value !== source || closePending.current || !valid()) return false;
      const starts = [0]; for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length);
      return line > 0 && line <= starts.length && revealSourcePatch(target, starts[line - 1]);
    },
    closing: () => closePending.current, openDocument: (id,side) => openDoc(id,compareOpen && side !== 'single' ? side : undefined), onError: setFileError, t,
  });
  const exportDialog = exportTask.dialog, exportRepair = exportTask.repair;
  const repairDocument = exportRepair ? docs.find(doc => doc.id === exportRepair.documentId) : undefined;
  const prepareHtmlSource=useCallback<PrepareHtmlSource>(async(doc,options)=>(await import('@/lib/html-library-reading')).prepareStoredHtmlPortable(doc,storage,options),[storage]);
  async function openOfficeOriginal(doc: Doc) {
    if (!desktop || doc.formatSource?.kind !== 'docx') return;
    await requestNativeFile(desktop, { operation: 'open-docx-original', expectedVersion: doc.formatSource.source.byteVersion, name: doc.name });
  }
  const commitHtmlResources=async(documentId:string,update:HtmlResourceUpdate,signal:AbortSignal)=>{
    if(signal.aborted||closePending.current||savingFile.current||intake.isClosing())return false;
    const {htmlFormatIdentity}=await import('@/lib/html-library-reading');
    return intake.exclusive(async()=>{
      signal.throwIfAborted();
      const base=latestLibrary.current!,live=base.imported.find(doc=>doc.id===documentId);
      if(live?.formatSource?.kind!=='html'||live.locked||htmlFormatIdentity(live.formatSource)!==update.expectedIdentity)return false;
      const changed={...live,content:update.content,formatSource:{...update.formatSource,position:live.formatSource.position}};
      const next={...base,imported:base.imported.map(doc=>doc.id===documentId?changed:doc)};
      await storage.saveWithResourcesIfCurrent({...next,imported:next.imported.filter(doc=>doc.origin==='本地导入')},update.resources,
        ()=>latestLibrary.current===base&&!closePending.current&&!signal.aborted,signal);
      // Preserve any view/other-document updates delivered after the commit.
      const merge=(doc:Doc)=>doc.id===documentId&&doc.formatSource?.kind==='html'&&htmlFormatIdentity(doc.formatSource)===update.expectedIdentity
        ?{...doc,content:update.content,formatSource:{...update.formatSource,position:doc.formatSource.position}}:doc;
      const latest=latestLibrary.current!;latestLibrary.current={...latest,imported:latest.imported.map(merge)};
      setDocs(existing=>existing.map(merge));return true;
    });
  };
  const openOutput = (target = current, annotationIds?: string[]) => {
    if(target?.formatSource&&target.formatSource.kind!=='html'){setFileError(t('单篇输出适配尚未开放，可用资料包保留原件。'));return Promise.resolve(false);}
    return exportTask.open(target?.id, annotationIds);
  };
  const chapterDelivery = useEffectEvent(async (detail: { documentId: string; scope: string; ordinal: number; sourceLine?: number; sourceValue?: string; title?: string; level: number; action: string; headingId?: string; structuredContent?: string }) => {
    const target = docs.find(doc => doc.id === detail.documentId);
    const present = () => !!target && deliveryContext.current(target.id,detail.scope);
    if (!target || !present() || editorBusy(target.id) || exportTask.isPreparing()) { toast(t('请先完成当前输入或插入操作。')); return; }
    if (detail.action !== 'copy-current') { await exportTask.openChapter(detail); return; }
    try {
      await settleBodyInput(target.id);
      const kind = activeEditorKind(target.id), snapshot = kind ? await settleEditorInput(kind, target.id) : undefined;
      const original = snapshot?.value ?? latestDocs.current.find(doc => doc.id === target.id)?.draft ?? target.content;
      if (detail.sourceValue !== undefined && detail.sourceValue !== original.replace(/\r\n|\r/g, '\n')) throw new Error('稿件已变化，请重新选择章节导出。');
      const { chapterExcerpt } = await import('@/lib/chapter-excerpt');
      const excerpt = chapterExcerpt(original, detail.ordinal, detail.sourceLine);
      if (!excerpt || excerpt.level !== detail.level || (detail.title !== undefined && excerpt.title !== detail.title)) throw new Error('章节范围已变化，请重新选择章节导出。');
      const live = editorValue(target.id) ?? latestDocs.current.find(doc => doc.id === target.id)?.draft ?? latestDocs.current.find(doc => doc.id === target.id)?.content;
      if (!present() || live !== original) throw new Error('稿件已变化，请重新选择章节导出。');
      await navigator.clipboard.writeText(excerpt.value);
      if (present()) {
        window.dispatchEvent(new CustomEvent('malo-chapter-copied',{ detail: {scope:detail.scope, ordinal:detail.ordinal} }));
        if (!document.querySelector('.malo-outline-panel[open]')) toast(t('已复制当前章节，包含下属小节及相关引用定义。'));
      }
    } catch (error) { toast(t(error instanceof Error ? error.message : '章节复制或导出失败，请重试。')); }
  });
  useEffect(() => {
    const receive = (event: Event) => { void chapterDelivery((event as CustomEvent<Parameters<typeof chapterDelivery>[0]>).detail); };
    window.addEventListener('malo-chapter-delivery', receive); return () => window.removeEventListener('malo-chapter-delivery', receive);
  }, []);
  const newDocument = async (folderId = '') => {
    if (intake.isClosing() || closePending.current || fileSaving) return;
    const generation = ++openGeneration.current;
    const task = openingTask.begin(t('正在准备正文编辑…'));
    try {
      const blank = !current && !tabs.read().views && editorMode === 'read';
      const doc: Doc = { id: `local-${crypto.randomUUID()}`, name: 'Untitled.md', content: '',
        origin: '本地导入', sourceKind: 'untitled', folderId, addedAt: Date.now(), encoding: 'utf-8', fileKind: 'markdown' };
      const publish = () => {
        const next = openInSession(capturePlaces(tabs.read(), trails.snapshot(false).places), doc.id, {}, () => true);
        if (!next) return false;
        tabs.publish(next);
        setDocs(existing => [...existing, doc]);
        return true;
      };
      if (blank) {
        // Give the first keystroke a real document and its existing IME buffer
        // before waiting for the editor chunk. There is no previous editor to exit.
        if (!flushSync(publish)) return;
        reader.current?.querySelector('article')?.focus({preventScroll:true});
      }
      const request = ++editRequest.current;
      try { await loadVisualEditor(); }
      catch {
        if (request === editRequest.current && !editorBusy(doc.id)) setFileError(t('编辑器加载失败，请重试。'));
        return;
      }
      if (request !== editRequest.current || generation !== openGeneration.current || closePending.current) return;
      if (blank) {
        // Once input starts, body activation owns the handoff, including composition.
        if (workspaceId(tabs.read().views) !== doc.id || editorBusy(doc.id) || activeEditorKind(doc.id)) return;
      } else if (!await exitEditing() || generation !== openGeneration.current || closePending.current || !publish()) return;
      setSelectionRequest({documentId:doc.id,token:Date.now()});
      setVisualLoaded(true);
      if (!compareOpen) setEditorMode('visual');
      if (compareOpen) requestAnimationFrame(() => compareActions.current?.edit(doc.id));
      await waitForEditorActivation(doc.id,'visual',openingTask.signal(task));
    } finally { openingTask.finish(task); }
  };
  function applyAiParagraph(id:string, expected:string, from:number, to:number, replacement:string, reviewDraft = false) {
    const doc=latestDocs.current.find(item=>item.id===id);
    if (!doc || doc.locked || doc.unloaded || doc.formatSource || doc.structured || closePending.current || savingFile.current || editorBusy(id)) return false;
    const live=editorValue(id)??doc.draft??doc.content;
    if (live!==expected || !Number.isInteger(from) || !Number.isInteger(to) || from<0 || to<from || to>live.length) return false;
    if (activeEditorDocument()===id) return applyAiEditorParagraph(id,expected,from,to,replacement,reviewDraft);
    const next=expected.slice(0,from)+replacement+expected.slice(to);
    seedEditorHistory('visual',id,next,expected);
    setDocs(items=>items.map(item=>item.id===id && !item.locked && (item.draft??item.content)===expected ? withDocumentDraft(item,next) : item));
    return true;
  }
  async function applyImageReference(id:string, expected:string, from:number, to:number, replacement:string) {
    if(applyAiParagraph(id,expected,from,to,replacement))return true;
    if(activeEditorDocument()!==id || activeEditorKind(id)!=='visual' || documentCommandBlocked())return false;
    const entered=compareOpen ? await compareActions.current?.source(id) : current?.id===id && await editorController.enter('source');
    return !!entered && activeEditorDocument()===id && activeEditorKind(id)==='source' && applyAiParagraph(id,expected,from,to,replacement);
  }
  function captureWholeDocument(selected=commandDocument,requestedSide?:'left'|'right'):AiSelectionTarget|null {
    const doc=latestDocs.current.find(item=>item.id===selected?.id);
    if(!doc || doc.formatSource || doc.structured || doc.unloaded) return null;
    if(editorBusy(doc.id)) throw new Error('请先完成当前输入，再打开全文 AI。');
    const value=()=>{const live=latestDocs.current.find(item=>item.id===doc.id);return live ? editorValue(doc.id)??live.draft??live.content : undefined;};
    const text=value();
    if(!text?.trim()) throw new Error('文稿还没有正文。');
    const markdown = textDocumentFormat(doc) === 'markdown';
    if(text.length>AI_DOCUMENT_LIMIT && (!markdown || text.length>16*1024*1024 || !text.includes('data:image/'))) throw new Error('全文超过 100,000 字符，请选择章节或段落。');
    const resourceSource=readOnlyDocumentSource(doc);
    const {assetRoot,filePath:documentPath}=resourceSource;
    const documentImages=captureDocumentImages(text,{markdown,assetRoot,documentPath});
    if(documentImages.text.length>AI_DOCUMENT_LIMIT) throw new Error('全文超过 100,000 字符，请选择章节或段落。');
    const reason=()=>{
      const live=latestDocs.current.find(item=>item.id===doc.id);
      if(!live || live.unloaded)return '无法读取这篇文档的最新正文。';
      if(editorBusy(doc.id))return '请先完成当前输入，再打开全文 AI。';
      if(value()!==text)return '基于修改前的正文';
      const resource=readOnlyDocumentSource(live);
      return resource.assetRoot===assetRoot && resource.filePath===documentPath ? null : '文档资源位置已变化';
    };
    const current=()=>reason()===null;
    const side=compareOpen?(requestedSide??sideForDocument(comparisonState,doc.id)):undefined;
    if(compareOpen && (!side || !resolveViewTarget(comparisonState,side,doc.id)))return null;
    return {documentId:doc.id,origin:side==='left'?'全文 · 左侧':side==='right'?'全文 · 右侧':'全文',text,wholeDocument:true,documentImages,documentMarkdown:markdown,
      scope:side?document.querySelector<HTMLElement>(`.compare-pane[data-side="${side}"]`)??undefined:undefined,
      reason,
      saveDraft:result=>intake.exclusive(async()=>{
        if(!current()||closePending.current||savingFile.current||!result.trim())return false;
        const base=latestLibrary.current!;
        const copy:Doc={id:'local-'+crypto.randomUUID(),name:(doc.displayName||doc.name).replace(/\.(md|markdown|txt)$/i,'')+' · '+t('AI 副本')+'.md',
          content:result,origin:'本地导入',sourceKind:'untitled',folderId:doc.folderId,fileKind:'markdown',encoding:'utf-8',assetRoot,...(assetRoot||documentPath?{portableSource:resourceSource}:{}),addedAt:Date.now()};
        await storage.saveIfCurrent({...base,imported:[...base.imported.filter(item=>item.origin==='本地导入'),copy]},()=>current()&&base===latestLibrary.current&&!closePending.current);
        latestLibrary.current={...base,imported:[...base.imported,copy]};setDocs(items=>[...items,copy]);return true;
      })};
  }

  useEffect(() => {
    if (!ready) return;
    const bridge = (window as Window & { chrome?: { webview?: DesktopBridge } })
      .chrome?.webview;
    if (!bridge) return;
    const receiveDocument = (event: MessageEvent<DesktopDocumentMessage>) => {
      const payload = event.data;
      const batchEvent = payload as unknown as { type: string; batchId?: string; retryOf?: string; items?: unknown[]; reason?: string };
      if (batchEvent.type === 'file-import-cancelled') {
        const comparing = !!readingImport.current;
        importParent.current = '';
        readingImport.current = null;
        if (comparing && batchEvent.reason === 'comparison-format')
          toast(t('双篇对照当前支持 Markdown 和 TXT；此格式请使用单篇阅读。'));
        return;
      }
      if (batchEvent.type === 'close-request') {
        for (const context of nativeImportTargets.current.values()) context.cancelled = true;
        nativeImportTargets.current.clear();
      }
      if (batchEvent.type === 'file-import-start' && typeof batchEvent.batchId === 'string') {
        const id = batchEvent.batchId;
        if (typeof batchEvent.retryOf === 'string' && batchEvent.retryOf) {
          const previous = nativeImportRetries.current.get(batchEvent.retryOf);
          nativeImportRetries.current.delete(batchEvent.retryOf);
          // Unknown or expired receipts cannot default to the active group or root.
          nativeImportTargets.current.set(id, previous ?? {
            target: {generation: -1}, parent: '', reading: null, cancelled: true,
          });
          if (previous && latestNativeBatch.current === batchEvent.retryOf && importStillCurrent(previous.target))
            latestNativeBatch.current = id;
        } else {
          nativeImportTargets.current.set(id, { target:startImportTarget(), parent: importParent.current, reading: readingImport.current });
          latestNativeBatch.current = id;
          importParent.current = ''; readingImport.current = null;
        }
        return;
      }
      const batchId = typeof payload.importBatchId === 'string' ? payload.importBatchId : '';
      const batchKey = Number.isSafeInteger(payload.importIndex) && payload.importIndex! >= 0 ? String(payload.importIndex) : '';
      const reportCancelled = () => { if (batchId && batchKey) recordNativeImport(batchId, batchKey, { status: 'unprocessed', reason: '已取消，未处理；此前提交的结果保留。' }); };
      const ticket = isNativeSourceTicket(payload) ? payload : null;
      if (payload?.type === 'open-document' && 'sourceToken' in payload && !ticket) return;
      if (ticket && !matchesNativeSource(bridge, ticket)) return;
      const settle = (ownerId: string, decision: 'adopt' | 'reject') => {
        if (ticket) void settleNativeSource(bridge, ticket, ownerId, decision).catch(() => setFileError(t('来源登记未完成，导出仍使用新文件名；原资料未改动。')));
      };
      if (batchId && (!nativeImportTargets.current.has(batchId) || nativeImportTargets.current.get(batchId)?.cancelled)) {
        if (ticket) settle(ticket.sourceOwner, 'reject');
        reportCancelled();
        return;
      }
      if (ticket && (intake.isClosing() || closePending.current)) { settle(ticket.sourceOwner, 'reject'); reportCancelled(); return; }
      if(intake.isClosing()){reportCancelled();return;}
      if ((payload as { type: string })?.type === 'file-import-result') {
        if (typeof batchEvent.batchId === 'string' && Array.isArray(batchEvent.items)) {
          const id = batchEvent.batchId, outcomes = batchEvent.items, context = nativeImportTargets.current.get(id);
          void intake.exclusive(async () => {
            if (context && !context.cancelled && outcomes.some(value =>
              value && typeof value === 'object' && 'status' in value && value.status === 'failed')) {
              nativeImportRetries.current.set(id, {
                ...context, reading: context.reading ? {side: context.reading.side, paths: []} : null,
              });
            }
            const completedResult = await completeNativeImport(id, outcomes);
            if (completedResult) notifyImport(completedResult);
            if (context?.reading && !context.cancelled && id === latestNativeBatch.current && importStillCurrent(context.target))
              setPendingReadingDrop({...context.reading,target:context.target});
          }).finally(() => nativeImportTargets.current.delete(id)).catch(() => {});
          return;
        }
        importParent.current = '';
        if (readingImport.current) {
          const completed = {...readingImport.current,target:startImportTarget()};
          readingImport.current = null;
          void intake.exclusive(async () => { if (!closePending.current) setPendingReadingDrop(completed); }).catch(() => {});
        }
        return;
      }
      if (
        payload?.type !== 'open-document' ||
        !payload.name ||
        typeof payload.content !== 'string'
      )
        return;
      const context = nativeImportTargets.current.get(batchId);
      // Non-batch native activation is an ordinary open, never a pending import target.
      const parent = context?.parent ?? '';
      const reading = context?.reading ?? null;
      const target = context?.target ?? (!batchId ? startImportTarget() : undefined);
      // The host can finish posting the launch files before their source tickets
      // settle. Keep the restored tab inert until the explicit open takes over.
      const releaseStartup = !batchId ? holdStartup() : undefined;
      let acceptedId: string | undefined;
      void intake.exclusive(async () => {
        if (intake.isClosing() || closePending.current) {
          if (ticket) await settleNativeSource(bridge, ticket, ticket.sourceOwner, 'reject');
          reportCancelled();
          return;
        }
        const base = latestLibrary.current!;
        if (parent && !base.workspace?.folders.some(folder => folder.id === parent)) throw new Error('import-folder-changed');
        const result = acceptLocalDocument(base.imported, {
          name: payload.name,
          content: payload.content,
          assetRoot: payload.assetRoot,
          filePath: payload.filePath,
          fileVersion: payload.fileVersion,
          encoding: payload.encoding,
          lineEnding: payload.lineEnding,
          fileKind: payload.fileKind,
        }, `local-${crypto.randomUUID()}`, Date.now());
        const previous = base.imported.find(doc => doc.id === result.document.id);
        const existed = !!previous;
        const imported = result.documents.map(doc => doc.id === result.document.id ? { ...doc, lastOpened: previous?.lastOpened, libraryHidden: false, unloaded: false, folderId: existed && !doc.libraryHidden ? doc.folderId : parent || doc.folderId } : doc);
        acceptedId = result.document.id;
        latestLibrary.current = { ...base, imported }; setDocs(imported);
        if (ticket) await settleNativeSource(bridge, ticket, result.document.id, 'adopt');
        await sourceProjection.syncInExclusive([result.document.id]);
        if (reading && payload.filePath) reading.paths.push(payload.filePath);
        if (batchId && batchKey) recordNativeImport(batchId, batchKey, { status: existed ? 'existing' : 'added', documentId: result.document.id, reason: existed ? '按同一本地路径复用资料身份；已有草稿和归类保留。' : '已接入本地文件，未改动磁盘原文件。' });
        if (!reading && target && importStillCurrent(target) &&
            (!batchId || batchId === latestNativeBatch.current && !context?.opened && !context?.cancelled)) {
          if (context) context.opened = true;
          setPendingNativeOpen({id:result.document.id,target});
        }
      }).catch(error => {
        if (ticket && !acceptedId) settle(ticket.sourceOwner, 'reject');
        if (batchId && batchKey) recordNativeImport(batchId, batchKey, { status: acceptedId ? 'unconfirmed' : 'failed', documentId: acceptedId, reason: acceptedId ? '接纳结果尚未确认，已有资料与保护引用保留，请检查文件变更。' : '接纳文件未完成，原资料和目标保留。', error: error instanceof Error ? error.message : undefined });
        setFileError(t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。'));
      }).finally(releaseStartup);
    };
    bridge.addEventListener('message', receiveDocument);
    let active = true;
    void (sourceRestoration.current ?? Promise.resolve()).then(() => {
      if (!active) return;
      // Windows cannot post file replies before ready, even when IndexedDB has already loaded.
      bridge.postMessage('ready');
      markNativeSourceReadReady(bridge);
      setFileMonitorReady(true);
    });
    return () => { active = false; bridge.removeEventListener('message', receiveDocument); };
  }, [ready, setDocs,intake,t,setFileError,sourceProjection,sourceRestoration,completeNativeImport,recordNativeImport,toast,startImportTarget,importStillCurrent,holdStartup]);

  const openingBlocked = !ready || fileSaving || closeOpen || intakeState.activity !== 'idle';
  const pickDocuments = (parent = '', side?: 'left'|'right') => {
    if (intake.isClosing() || openingBlocked || readingImport.current) return;
    importParent.current = parent;
    latestNativeBatch.current = '';
    // Comparison only accepts editable text. The general chooser also accepts
    // originals and read-only formats, just like dropping the same files.
    if (side) {
      readingImport.current = { side, paths:[] };
      if (desktop) desktop.postMessage('pick-documents');
      else picker.current?.click();
    } else openPicker.current?.click();
  };
  useEffect(() => {
    const inputs = [picker.current, openPicker.current];
    const cancel = () => { readingImport.current = null; importParent.current = ''; };
    inputs.forEach(input => input?.addEventListener('cancel', cancel));
    return () => inputs.forEach(input => input?.removeEventListener('cancel', cancel));
  }, [ready]);
  const chooseDocuments = () => pickDocuments();
  const runOpeningShortcut = useEffectEvent((key: string) => {
    if (openingBlocked || intake.isClosing() || settingsOpen) return;
    if (key === 'o') chooseDocuments();
    else void newDocument('');
  });
  const changeSourceZoom = useSourceZoom(setSettings);
  const toggleSettings = () => {
    setSettingsReturn(null);
    setSettingsOpen(!settingsOpen);
  };
  const toggleRightPanel = useCallback(() => { if (!compareOpen && !isStandaloneImage(current)) { setTab('toc'); setRightOpen(!(rightVisible && tab === 'toc')); } }, [compareOpen, current, rightVisible, tab, setRightOpen]);
  const addMark = useCallback(() => {
    if (compareOpen) {
      if (commandTarget && commandTarget.side !== 'single')
        compareActions.current?.bookmark(commandTarget.side, commandTarget.documentId);
      return;
    }
    const view = editorMode === 'visual' ? visualReader.current : editorMode === 'source' ? editorActions.current?.scroller() : reader.current;
    if (!current || !view) return;
    const sourceLine = editorMode === 'source' ? editorActions.current?.visibleLine() : editorMode === 'visual' ? captureEditorSnapshot('visual', current.id)?.sourceLine : visiblePreviewLine(view, previewBlocks(view));
    if (editorMode === 'read' && (previewState.error || previewState.pending)) {
      toast(t(previewState.error ? '预览生成失败，原文和草稿仍保留。' : '正在生成预览…'));
      return;
    }
    const top = view.scrollTop;
    const here = (mark: Mark) => mark.documentId === current.id && Math.abs(mark.scrollTop - top) < 2;
    if (marks.some(here)) { toast(t('此处已有书签。')); return; }
    const markPercent = Math.round(top/Math.max(1,view.scrollHeight-view.clientHeight)*100);
    const markAnchor = editorMode === 'source' ? undefined : storeAnchor(view,captureAnchor(view));
    const headings = Array.from(
      view.querySelectorAll<HTMLElement>('h1,h2,h3,h4'),
    );
    const threshold = view.getBoundingClientRect().top + 80;
    const nearest =
      [...headings]
        .reverse()
        .find((heading) => !heading.closest('[data-chapter-hidden="true"]') && heading.getBoundingClientRect().top <= threshold) ??
      headings[0];
    setMarks((existing) => existing.some(here) ? existing : [
      {
        id: crypto.randomUUID(),
        documentId: current.id,
        heading: toc.find(item => item.id === nearest?.id)?.title ?? t('当前位置'),
        scrollTop: top,
        percent: markPercent,
        anchor: markAnchor,
        sourceLine: sourceLine === undefined ? undefined : Math.max(1, Math.round(sourceLine)),
        note: '',
        createdAt: Date.now(),
      },
      ...existing,
    ]);
    toast(t('已在 {n}% 添加书签', { n: markPercent }));
  }, [current, editorMode, toast, t, compareOpen, commandTarget, marks, setMarks, toc, previewState.pending, previewState.error]);

  const bodyShortcuts = !!current && !current.structured && !current.formatSource && !isStandaloneImage(current);
  useEffect(() => {
    if (settingsOpen || !bodyShortcuts) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCompositionKey(event) || event.altKey ||
        !(event.target instanceof Element)) return;
      const key = event.key.toLowerCase();
      const zoom = event.ctrlKey || event.metaKey;
      if (zoom ? !['+', '=', '-', '0'].includes(key) : !['b','t'].includes(key)) return;
      const target = event.target;
      if (target.closest('dialog[open],[role=menu],:popover-open,input,textarea,select,[role=combobox],.cm-editor')) return;
      const single = commandSide === 'single';
      const readerId = single ? 'document-aux' : 'compare-aux-'+commandSide;
      const mark = document.getElementById(readerId+'-bookmarks');
      if (!mark || mark.closest('[inert],[hidden]')) return;
      const pane = mark.closest('.compare-pane');
      const mode = single ? editorMode : pane?.querySelector<HTMLElement>('.compare-body')?.dataset.editView;
      if (zoom) {
        // CodeMirror owns its shortcuts. A focused body editor, including a
        // lazy one, must zoom only its own view, never the whole window.
        if (target.closest('[contenteditable=true]') && !target.closest('.ProseMirror')) return;
        const source = mode === 'source' && !target.closest('.reader-scroll') && (single
          ? !sourceCompact || !sourcePreviewVisible || compactSourceTab === 'source'
          : !!pane?.querySelector('.compare-source-editor:not([hidden])'));
        event.preventDefault();
        const delta = key === '0' ? null : key === '-' ? -10 : 10;
        if (source) changeSourceZoom(delta);
        else changeZoom(delta);
        return;
      }
      if (mode !== 'read' || event.repeat || event.shiftKey || target.closest('[contenteditable=true]') ||
        (key === 't' && !single)) return;
      event.preventDefault();
      if (key === 'b') mark.querySelector<HTMLButtonElement>('button')?.click();
      else toggleRightPanel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commandSide, changeZoom, changeSourceZoom, editorMode, settingsOpen, toggleRightPanel,
      bodyShortcuts, sourceCompact, sourcePreviewVisible, compactSourceTab]);
  useEffect(() => {
    const target = editorMode === 'visual' ? visualReader.current : reader.current;
    if (!target) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (event.deltaY) changeZoom(event.deltaY < 0 ? 10 : -10);
    };
    target.addEventListener('wheel', onWheel, { passive: false });
    return () => target.removeEventListener('wheel', onWheel);
  }, [changeZoom, editorMode, current?.id, compareOpen, sourcePreviewVisible]);

  function onScroll(preserveAnchor = false) {
    const view = editorMode === 'visual' ? visualReader.current : reader.current;
    if (compareOpen || !current || !view || view.hidden) return;
    // Visual editing has its own visible DOM; a background Markdown render must not block its progress.
    if (editorMode !== 'visual' && (restoringDocument.current || previewState.pending || previewState.error)) return;
    if (view.clientWidth < 80 || view.clientHeight < 40) return;
    const size = readingSize.current;
    // Scrollbar changes can alter the client area without a content-box ResizeObserver notification.
    if (size.width && (size.width !== view.clientWidth || size.height !== view.clientHeight)) {
      size.width = view.clientWidth; size.height = view.clientHeight; size.until = performance.now() + 180;
    }
    if (size.width && performance.now() < size.until) {
      clearTimeout(deferredScroll.current);
      deferredScroll.current=setTimeout(()=>latestScroll.current(true),Math.max(0,size.until-performance.now())+30);
      return;
    }
    const headings = view.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6');
    const viewBox = view.getBoundingClientRect();
    const threshold = viewBox.top + 80;
    let nearest = headings[0];
    for (const heading of headings) {
      if (heading.closest('[data-chapter-hidden="true"]')) continue;
      const chunk = heading.closest<HTMLElement>('.reading-chunk');
      const groupBox = chunk?.getBoundingClientRect();
      if (groupBox && groupBox.bottom <= threshold) { nearest = heading; continue; }
      if (groupBox && groupBox.top > threshold) break;
      if (heading.getBoundingClientRect().top <= threshold) nearest = heading;
      else break;
    }
    setActiveHeading(nearest?.id ?? '');
    if (!changingLayout.current && !preserveAnchor) anchor.current = captureAnchor(view);
    const { scrollTop, clientHeight } = view;
    const value = chapterReadingPercent(view, Math.round((scrollTop / Math.max(1, view.scrollHeight - clientHeight)) * 100));
    setPositions((existing) => ({
      ...existing,
      [current.id]: {
        scrollTop,
        percent: Math.min(100, Math.max(0, value)),
        updatedAt: Date.now(),
        anchor: source.length > 100000 ? storeAnchor(view, anchor.current) : undefined,
      },
    }));
  }
  function onReaderScroll() {
    if (!sourcePreviewVisible) { onScroll(); return; }
    if (sourceProgressTimer.current !== undefined) return;
    sourceProgressTimer.current = setTimeout(() => { sourceProgressTimer.current = undefined; latestScroll.current(); }, 120);
  }
  const [loadingLocal, setLoadingLocal] = useState('');
  const localLoadGeneration = useRef(0);
  useLayoutEffect(()=>{latestScroll.current=onScroll;});
  async function readKnownDocument(doc: MonitoredFile & Pick<Doc, 'association'>, interactive: boolean, encoding?: string, signal?: AbortSignal,
    update?: (latest: Doc, result: OpenDocument) => Doc | undefined): Promise<OpenDocument | undefined> {
    if (!desktop || !doc.filePath || intake.isClosing() || closePending.current) return undefined;
    let received: OpenDocument | undefined;
    const generation = doc.sourceGeneration ?? doc.association?.generation;
    await readNativeSourceDocument(desktop, { ownerId: doc.id, path: doc.filePath, encoding, interactive }, async (result, adopt) => {
      if (intake.isClosing() || closePending.current || signal?.aborted) return false;
      return intake.exclusive(async () => {
        const base = latestLibrary.current!, latest = base.imported.find(item => item.id === doc.id);
        if (intake.isClosing() || closePending.current || signal?.aborted || !latest || latest.filePath !== doc.filePath || latest.fileVersion !== doc.fileVersion || associationGeneration(latest) !== generation) return false;
        const next = update?.(latest, result);
        if (update && !next) return false;
        if (next && next !== latest) {
          const imported = base.imported.map(item => item.id === doc.id ? next : item);
          latestLibrary.current = { ...base, imported }; setDocs(imported);
        }
        await adopt();
        await sourceProjection.syncInExclusive([doc.id]);
        received = result; return true;
      });
    }, signal);
    return received;
  }
  const loadLocalDocument = async (id: string, signal?: AbortSignal) => {
    const doc = latestLibrary.current?.imported.find(d => d.id === id);
    if (!doc) return false;
    if (!doc.unloaded) return true;
    if (!desktop || !doc.filePath) { setFileError(t('请在 Windows 桌面版中打开此本地文件。')); return false; }
    const request = ++localLoadGeneration.current;
    setLoadingLocal(id);
    try {
      return !!await readKnownDocument(doc, true, undefined, signal, (latest, result) => latest.draft === doc.draft && latest.unloaded ? { ...latest, ...result, id, unloaded: false, missing: false } : undefined);
    } catch (error) {
      if (request === localLoadGeneration.current && !signal?.aborted && !closePending.current && !((error instanceof NativeFileError || error instanceof NativeSourceError) && error.code === 'cancelled')) setFileError(t(error instanceof NativeSourceError && error.observedState ? '来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。' : '读取本地文件失败，请检查权限或重新定位。'));
      return false;
    } finally { if(request === localLoadGeneration.current)setLoadingLocal(''); }
  };
  const recordVisit=useCallback((id:string)=>{
    const date=Date.now();
    setDocs(all=>all.map(doc=>doc.id===id?{...doc,lastOpened:date}:doc));
  },[setDocs]);
  const openDoc = async (id: string, target?: 'left' | 'right' | 'single', loaded = false, preserveSearch = false, sharePane = false, restore?: Replacement,
    options: {viewId?:string; history?:boolean; keepFocus?:boolean; fromSpace?:boolean} = {}) => {
    if (intake.isClosing() || closePending.current) return false;
    const opening = latestDocs.current.find(doc => doc.id === id);
    if (!opening) return false;
    if (opening.structured || opening.formatSource) target = 'single';
    else if ((current?.structured || current?.formatSource) && target && target !== 'single') {
      toast(t('结构稿请使用原件与稿校对；双篇对照当前支持 Markdown 和 TXT。')); return false;
    }
    const generation = ++openGeneration.current;
    const task = openingTask.begin(t('正在打开文档…'));
    try {
      editRequest.current++;
      if ((!loaded && !await loadLocalDocument(id, openingTask.signal(task))) ||
          generation !== openGeneration.current || intake.isClosing()) return false;
      if (compareOpen && compareActions.current?.allowChange() === false) return false;
      const requested = target ?? (compareOpen ? comparisonState.focus : undefined);
      const other = requested === 'left' ? 'right' : requested === 'right' ? 'left' : null;
      const sharing = !!(other && (sharePane || restore?.shared));
      const replacing = compareOpen && other && requested !== 'single' && !options.history && !options.viewId && !restore ? requested : undefined;
      const previousPlace = replacing && comparisonState[replacing] !== id ? {
        position: compareActions.current?.readingPosition(replacing, comparisonState[replacing]),
        sourceLine: compareActions.current?.sourceReadingLine(replacing, comparisonState[replacing]),
      } : undefined;
      const preservePeer = compareOpen && other && (sharing || id !== comparisonState[other]) &&
        compareActions.current?.editingSide() === other && activeEditorDocument() === comparisonState[other] &&
        !editorBusy(comparisonState[other]);
      const before = tabs.read().views;
      const inspectingPair = before?.right && !supportsTextComparison(opening)
        ? { resume:captureWorkspace(true), left:before.left.current, right:before.right.current,
            id, side:requested==='left'||requested==='right' ? requested : comparisonState.focus } : null;
      const places = trails.snapshot(false).places;
      if ((!preservePeer && !await exitEditing()) || generation !== openGeneration.current || intake.isClosing()) return false;
      const live = tabs.read();
      if (!latestDocs.current.some(doc => doc.id === id) || live.views?.left.current !== before?.left.current || live.views?.right?.current !== before?.right?.current) return false;
      if (restore && (!replacingSide(target) || id !== restore.from || !replacements.canRestore(target, restore))) return false;
      const initial = options.fromSpace ? emptySession : capturePlaces(live, places);
      const canCompare = (key: string) => supportsTextComparison(latestDocs.current.find(doc => doc.id === key));
      const viewId = options.history && ![...initial.views?.left.tabs ?? [], ...initial.views?.right?.tabs ?? []]
        .some(tab => tab.viewId === options.viewId && tab.place.id === id) ? undefined : options.viewId;
      let next = openInSession(initial, id, { side: requested, shared: sharing, viewId, replace: !!replacing, keepFocus: options.keepFocus }, canCompare);
      if (!next?.views) { toast(t('双篇对照当前支持 Markdown 和 TXT；此格式请使用单篇阅读。')); return false; }
      if (temporary) setTemporary(false);
      if (!compareOpen && next.views.right) {
        setRightOpen(false);
        next = { ...next, comparison: { ...next.comparison, positions: { ...next.comparison.positions, ...positions } } };
      }
      if (target === 'single' && compareOpen) { replacements.clear(); setEditorMode('read'); }
      if (restore && replacingSide(target)) {
        if (restore.sourceLine) setResumeAt({ documentId: id, line: restore.sourceLine, token: generation, viewId: viewIds[target] });
        if (restore.position) next = { ...next, comparison: withPanePosition(next.comparison, target, id, restore.position) };
      } else if (replacing && comparisonState[replacing] !== id && next.comparison[replacing] === id) {
        replacements.record(replacing, id, (docs.find(doc => doc.id === comparisonState[replacing])?.name ?? '') + ' → ' + (opening?.name ?? ''), previousPlace);
      }
      if (!!next.views?.right !== compareOpen) beforeSplit();
      if (inspectingPair) inspecting.current = inspectingPair;
      tabs.publish(next);
      if (!options.history && !restore && next.views) {
        const destination = currentTab(groupFor(next.views));
        if (destination.place.id === id && destination.place.top !== undefined &&
            destination.viewId !== before?.left.current && destination.viewId !== before?.right?.current)
          trails.restoreTab(next.views.right ? next.comparison.focus : 'single', destination.place);
      }
      recordVisit(id);
      const keepNotes = !compareOpen && (!target || target === 'single') &&
        rightVisible && tab === 'annotations' && supportsTextComparison(current) && supportsTextComparison(opening);
      if (!preserveSearch && !keepNotes) setTab('toc');
      return true;
    } finally { openingTask.finish(task); }
  };
  async function locateNote({id,documentId,kind,resume,side:requested}:Omit<NoteRequest,'viewId'|'details'>,details:boolean) {
    if (documentCommandBlocked()) return false;
    const target = compareOpen ? requested : undefined;
    const side = compareOpen ? sideForDocument(comparisonState,documentId,target) : undefined;
    if (target && target!==side || !side && (compareOpen || current?.id !== documentId)) {
      if (!await openDoc(documentId,target,false,false,!!target && !!side)) return false;
    } else if (kind === 'annotations' && (side
      ? compareActions.current?.sourceReadingLine(side,documentId)
      : editorMode === 'source')) {
      if (!await exitEditing()) return false;
    }
    const next = tabs.read();
    if (!next.views) return false;
    const destination = next.views.right && sideForDocument(next.comparison,documentId,target);
    if (next.views.right ? !destination : currentTab(next.views.left).place.id !== documentId) return false;
    setTemporary(false);
    setNoteRequest({kind,id,documentId,details,resume,viewId:destination ? groupFor(next.views,destination).id : 'single'});
    return true;
  }
  function returnToLibrary() {
    setShowNotes(false);
    requestAnimationFrame(() => {
      const target = lastTreeFocus.current;
      if (target?.isConnected) target.focus({preventScroll:true});
      else document.querySelector<HTMLInputElement>('.library-search input')?.focus({preventScroll:true});
    });
  }
  function undoReplacement(side: 'left' | 'right') {
    const record = replacements.records[side];
    if (!record || !replacements.canRestore(side, record)) return;
    if (editorBusy(record.to)) { toast(t('请先完成当前输入或插入操作。')); return; }
    void openDoc(record.from, side, false, false, false, record);
  }
  async function toggleComparison() {
    if (compareOpen) { await exitComparison(); return; }
    if (!current) return;
    if (!supportsTextComparison(current)) { toast(t('双篇对照当前支持 Markdown 和 TXT；此格式请使用单篇阅读。')); return; }
    setComparisonPicker('right');
  }
  const nativeOpenGeneration = useRef(0);
  const finishNativeOpen = useEffectEvent(async () => {
    if (!pendingNativeOpen || intake.isClosing()) return;
    const { id, target } = pendingNativeOpen, request = ++nativeOpenGeneration.current;
    try {
      if (importStillCurrent(target) && latestDocs.current.some(doc=>doc.id===id) && await openDoc(id, undefined, true))
        clearLibrarySelection.current?.();
    } finally {
      if(request === nativeOpenGeneration.current)setPendingNativeOpen(value => value === pendingNativeOpen ? null : value);
    }
  });
  useEffect(() => { if (pendingNativeOpen) { const sequence=nativeOpenGeneration;const timer=setTimeout(()=>void finishNativeOpen(),0);return ()=>{clearTimeout(timer);sequence.current++;}; } }, [pendingNativeOpen]);
  const loadCurrentLocal = useEffectEvent(() => { if (current?.unloaded) void loadLocalDocument(current.id); });
  useEffect(() => { const timer = setTimeout(() => loadCurrentLocal(), 0); return () => clearTimeout(timer); }, [current?.id, current?.unloaded]);
  const loadSearchDocuments = async (signal: AbortSignal, selectedIds?: ReadonlySet<string>) => {
    if (!desktop || intake.isClosing() || closePending.current || signal.aborted) return;
    const base = latestLibrary.current;
    const pending = (base?.imported ?? []).filter(d => d.unloaded && readableFolderPath(d.filePath,base?.workspace) && (!selectedIds || selectedIds.has(d.id)));
    const failures: string[] = [], failedIds:string[]=[];
    for (let offset = 0; offset < pending.length && !signal.aborted; offset += 4) {
      await Promise.all(pending.slice(offset, offset + 4).map(async doc => {
        try {
          if(signal.aborted || !readableFolderPath(doc.filePath,latestLibrary.current?.workspace))return;
          const loaded = await readKnownDocument(doc, false, undefined, signal, (latest, result) =>
            latest.unloaded && latest.draft === doc.draft && readableFolderPath(latest.filePath,latestLibrary.current?.workspace) ? { ...latest, ...result, id: doc.id, unloaded: false, missing: false } : undefined);
          if (!loaded && !signal.aborted && !intake.isClosing()) {failures.push(doc.name);failedIds.push(doc.id);}
        } catch (error) {
          if (!signal.aborted && !intake.isClosing()) {
            failures.push(doc.name);failedIds.push(doc.id);
            if (error instanceof NativeSourceError && error.observedState) setFileError(t('来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。'));
          }
        }
      }));
      if (signal.aborted) return;
      if (intake.isClosing() || closePending.current) return;
    }
    if (failures.length && !signal.aborted) localFolders.report(t('部分文档读取失败，搜索结果可能不完整。'), failures);
    return {failed:failures,failedIds};
  };
  const searchLoader=useRef(loadSearchDocuments);
  useLayoutEffect(()=>{searchLoader.current=loadSearchDocuments;});
  const loadLibraryForFind = useCallback((signal: AbortSignal, selectedIds?: ReadonlySet<string>) => searchLoader.current(signal, selectedIds), []);
  const compareFromLibrary = (id: string) => { void openDoc(id, 'right'); };
  const removeLibraryDocuments = useLibraryRemoval({workspace, activeId, comparisonState, compareOpen, leftOpen, rightOpen, tab, ready, closeOpen, fileSaving, latestLibrary, storage,
    sourceRetainers, exclusive: work => intake.exclusive(work),
    prepareRemoval: async ids => {
      assertNativeSourceRetirementSafe(desktop);
      for (const id of ids) {
        const doc = latestLibrary.current?.imported.find(item => item.id === id);
        if (doc?.association?.transfer) await reconcileAssociationInExclusive(id);
      }
      await sourceProjection.syncInExclusive(ids, true);
      assertNativeSourceRetirementSafe(desktop);
    },
    syncSources: () => sourceProjection.syncInExclusive(),
    canMutate: () => !intake.isClosing(),
    exitEditing, t, toast, saveDocument: saveInExclusive, setFileError, replacements, setDocs, setWorkspace, tabs, setMarks, setAnnotations, setPositions, setEditorMode});
  const jumpHeading = (id: string, recordReturn = true) => {
    const index = toc.findIndex(item => item.id === id);
    if (editorMode === 'source') {
      if (recordReturn && current) document.dispatchEvent(new CustomEvent('workspace-find-navigation', { detail: { documentId: current.id, object: 'source' } }));
      const heading = new DOMParser().parseFromString(rendered, 'text/html').querySelector('#' + CSS.escape(id));
      editorActions.current?.scrollToLine(Number((heading as HTMLElement | null)?.dataset.sourceLine ?? 1));
      return;
    }
    if (editorMode === 'visual') {
      const view = visualReader.current;
      const heading = view?.querySelectorAll<HTMLElement>('.ProseMirror h1,.ProseMirror h2,.ProseMirror h3,.ProseMirror h4,.ProseMirror h5,.ProseMirror h6')[index];
      if (view && heading) { if (recordReturn) document.dispatchEvent(new CustomEvent('malo-reading-jump', { detail: { view } })); revealFoldedElement(heading); view.scrollTo({top:view.scrollTop + heading.getBoundingClientRect().top - view.getBoundingClientRect().top - 28, behavior:'instant'}); }
      return;
    }
    readingSize.current.until = 0;
    const view = reader.current;
    const heading = view?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (view && heading) {
      if (recordReturn) document.dispatchEvent(new CustomEvent('malo-reading-jump', { detail: { view } }));
      revealFoldedElement(heading);
      clearTimeout(headingTimer.current);
      cancelReadingNavigation(view);
      readingSize.current = { width: view.clientWidth, height: view.clientHeight, until: 0 };
      const targetAnchor: ReadingAnchor = { node: heading, element: heading, offset: 0, y: takeCitationOffset(view, heading) ?? 38 };
      const placeHeading = () => {
        anchor.current = targetAnchor;
        changingLayout.current = true;
        restoreAnchor(view, targetAnchor);
      };
      if (heading.closest('.reading-chunk, .markdown-body.long-document')) {
        settleReadingNavigation(view, heading, () => restoreAnchor(view, targetAnchor), {
          recordReturn: false,
          // The start event clears the old anchor. Install this one only
          // once the navigation owns the viewport and passes validation.
          initial: placeHeading,
          onFinish: completed => {
            if (reader.current !== view || anchor.current !== targetAnchor) return;
            changingLayout.current = false;
            readingSize.current.until = 0;
            if (completed) {
              markNoteDestination(view,heading);
              onScroll();
            }
          },
        });
        return;
      }
      placeHeading();
      markNoteDestination(view,heading);
      headingTimer.current = window.setTimeout(() => {
        if (reader.current !== view || !heading.isConnected) return;
        restoreAnchor(view, targetAnchor);
        changingLayout.current = false;
        readingSize.current.until = 0;
        onScroll();
      }, 100);
      return;
    }
  };
  const followDocumentLink = useEffectEvent((event: MouseEvent) => {
    if (event.defaultPrevented || !event.isTrusted) return;
    const link = (event.target as Element)?.closest<HTMLAnchorElement>('a[href]');
    if (!link || !reader.current?.contains(link)) return;
    const href = link.getAttribute('href') ?? '';
    if (!href.startsWith('#')) return;
    event.preventDefault();
    if (href.startsWith('#malo-evidence/')) {
      void evidenceQuestion.followNoteCitation(href, reader.current);
      return;
    }
    let fragment = href.slice(1);
    try { fragment = decodeURIComponent(fragment); } catch { /* Keep literal fragment. */ }
    if (fragment && reader.current.querySelector(`#${CSS.escape(fragment)}`)) jumpHeading(fragment);
    else if (fragment) toast(t('找不到链接指向的段落。'));
  });
  useEffect(() => {
    const root = reader.current;
    const click = (event: MouseEvent) => { followDocumentLink(event); };
    root?.addEventListener('click', click);
    return () => root?.removeEventListener('click', click);
  }, [current?.id]);
  const finishLink = useEffectEvent(async () => {
    const link = pendingLink;
    if (!link) return;
    if (link.generation !== openGeneration.current) {
      setPendingLink(null);
      return;
    }
    if (
      !compareOpen &&
      (current?.id !== link.documentId ||
        previewState.pending ||
        previewState.error)
    )
      return;
    const doc = latestDocs.current.find((d) => d.id === link.documentId);
    if (!doc) return;
    let line = link.line;
    if (
      !line &&
      link.fragment &&
      doc.filePath &&
      /\.(md|markdown)$/i.test(doc.filePath)
    ) {
      const { createSpaceIndex } = await import('@/lib/space-index');
      if (link.generation !== openGeneration.current) return;
      const content = doc.draft ?? doc.content;
      const engine = createSpaceIndex({
        entryPath: doc.filePath,
        source: content,
      });
      try {
        const hit = await engine.read(
          doc.filePath,
          '#' + encodeURIComponent(link.fragment),
        );
        if (openGeneration.current !== link.generation) return;
        const fresh = latestDocs.current.find((d) => d.id === link.documentId);
        if (!fresh || (fresh.draft ?? fresh.content) !== content) return;
        if (hit.anchorState === 'ambiguous') {
          setPendingLink(null);
          toast(t('有多个可能的章节，已打开文档。'));
          return;
        }
        line = hit.anchorLine;
      } catch {
        /* Native heading IDs remain usable if the index was unavailable. */
      } finally {
        engine.dispose();
      }
    }
    if (link.generation !== openGeneration.current) return;
    if (compareOpen) {
      if (
        [comparisonState.left, comparisonState.right].includes(link.documentId)
      )
        setPaneNavigation({ ...link, line, side: sideForDocument(comparisonState, link.documentId, link.side), token: performance.now() });
    } else if (line && reader.current) {
      if (link.citation && revealCitation(reader.current, line, link.citation)) {
        setPendingLink(null);
        return;
      }
      if (link.citation?.href || link.citation?.passage) toast(t('未能确认具体引用，已打开所在段落。'));
      scrollPreviewToLine(
        reader.current,
        previewBlocks(reader.current),
        line,
        undefined,
        true,
        undefined,
        false,
      );
    } else if (
      link.fragment &&
      reader.current?.querySelector('#' + CSS.escape(link.fragment))
    )
      jumpHeading(link.fragment, link.recordReturn);
    else toast(t('找不到链接指向的段落。'));
    setPendingLink(null);
  });
  useEffect(() => {
    const frame = requestAnimationFrame(() => finishLink());
    return () => cancelAnimationFrame(frame);
  }, [pendingLink, current?.id, rendered, previewState.pending, previewState.error, compareOpen, comparisonState.left, comparisonState.right]);
  const commandState = useRef({ fileSaving, closeOpen });
  useLayoutEffect(() => { commandState.current = { fileSaving, closeOpen }; }, [fileSaving, closeOpen]);
  const documentCommandBlocked = () => intake.isClosing() || closePending.current || commandState.current.fileSaving || commandState.current.closeOpen || organizationRunning.current || !!document.querySelector('dialog:modal:not(#document-library)') || !!(activeEditorDocument() && editorBusy(activeEditorDocument()!));
  const documentViewIdentity = () => JSON.stringify([...document.querySelectorAll<HTMLElement>('.reader-shell,.document-panels,.compare-pane,.compare-body,.compare-source-layout,.compare-source-editor,.compare-source-preview')].map(element => [element.dataset.view, element.dataset.findDocument, element.dataset.editView, element.dataset.sourceTab, element.hidden, element.className]));
  const commitOrganization = async (change: OrganizationChange, undo = false) => {
    if (documentCommandBlocked()) { toast(t('当前操作尚未完成，请结束输入或关闭对话框后重试。')); return false; }
    organizationRunning.current = true; setOrganizationBusy(true);
    try {
      await intake.exclusive(async () => {
        if (intake.isClosing()) throw new Error('当前操作尚未完成，请结束输入或关闭对话框后重试。');
        const base = latestLibrary.current!, planned = applyLibraryOrganization(base.imported, base.workspace!, change, undo);
        await storage.save({ ...base, imported: planned.documents.filter(doc => doc.origin === '本地导入'), workspace: planned.workspace });
        // Only position fields belong to this command. Typing and other newer
        // document fields remain owned by their current editor/library state.
        const live = latestLibrary.current!, merged = applyLibraryOrganization(live.imported, live.workspace!, change, undo);
        latestLibrary.current = { ...live, imported: merged.documents, workspace: merged.workspace };
        setDocs(merged.documents); setWorkspace(merged.workspace);
      });
      return true;
    } catch (error) { const message = error instanceof Error ? error.message : ''; setFileError(t(['库内位置已变化，请重新检查后操作。', '原文件夹已变化，无法安全整理或撤销。', '当前操作尚未完成，请结束输入或关闭对话框后重试。'].includes(message) ? message : storageFailureMessage(error))); return false; }
    finally { organizationRunning.current = false; setOrganizationBusy(false); }
  };
  const organizeDocuments = async (items: DocumentDragItem[], folder: string) => {
    try {
      const base = latestLibrary.current!, change = planLibraryOrganization(base.imported, base.workspace!, items, folder);
      if (!change.documents.length && !change.folders.length) return false;
      const conflicts=organizationDuplicates(base.imported,base.workspace!,change);
      if(conflicts.length){
        if(!await confirmTask({title:t('目标中有同名资料'),body:conflicts.join('、')+' · '+t('各自保留，原文件不变。是否继续整理？'),action:t('保留同名资料')}))return false;
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
        const latest=latestLibrary.current!;
        if(JSON.stringify(organizationDuplicates(latest.imported,latest.workspace!,change))!==JSON.stringify(conflicts)){
          setFileError(t('库内位置已变化，请重新检查后操作。'));return false;
        }
      }
      const fromLocal = items.some(item => item.kind === 'doc' && base.imported.find(doc => doc.id === item.id)?.libraryHidden);
      if (!await commitOrganization(change)) return false;
      setOrganizationNotice({ run: () => commitOrganization(change, true), message: fromLocal ? '已添加到我的资料库，原文件未移动。' : '整理完成' });
      return true;
    } catch (error) { setFileError(t(error instanceof Error ? error.message : '整理未保存，原库内位置保持不变。')); return false; }
  };
  const openReadingDrop = async (input: string[], side?: 'left' | 'right', internal = false, explicitSide = false, resumePair = false) => {
    if (internal && (documentCommandBlocked() || document.querySelector('dialog:modal:not(#document-library)'))) { toast(t('当前操作尚未完成，请结束输入或关闭对话框后重试。')); return; }
    const ids = [...input];
    const targets = ids.map(id => latestDocs.current.find(doc => doc.id === id));
    if ((!resumePair && new Set(ids).size !== ids.length) || targets.some(doc => !doc)) { toast(t('拖拽来源已失效，请重新拖动。')); return; }
    const targetId = compareOpen ? comparisonState[side ?? comparisonState.focus] : explicitSide ? undefined : current?.id;
    if (ids.length === 1 && ids[0] === targetId) return;
    const generation=++openGeneration.current;
    const viewVersion = editRequest.current;
    const viewIdentity = documentViewIdentity();
    if (ids.length > 1 && targets.some(doc => doc?.formatSource)) { toast(t('双篇对照当前支持 Markdown 和 TXT；此格式请使用单篇阅读。')); return; }
    if (ids.length > 1 && targets.some(doc => doc?.structured)) { toast(t('结构稿请使用原件与稿校对；双篇对照当前支持 Markdown 和 TXT。')); return; }
    if (!ids.length || ids.length > 2) {
      toast(t('请拖入一篇或两篇文档。文件夹请放到资料库中。'));
      return;
    }
    const task = openingTask.begin(t('正在打开文档…'));
    try {
    const loaded = await Promise.all([...new Set(ids)].map(id => loadLocalDocument(id, openingTask.signal(task))));
    if (generation !== openGeneration.current || internal && (viewVersion !== editRequest.current || viewIdentity !== documentViewIdentity())) return;
    if (!loaded.every(Boolean)) { if (internal) setFileError(t('读取所选资料失败，原阅读现场保持不变。')); return; }
    if (internal) {
      if (documentCommandBlocked() || storageStatus === 'error' || hasSaveError()) { toast(t('保存或输入需要处理，原阅读现场保持不变。')); return; }
      const settled = await settleActiveEditorInput(); settled?.snapshot.save();
      await intake.exclusive(async () => {
        const base = latestLibrary.current!;
        const imported = settled ? base.imported.map(doc => doc.id === settled.documentId ? withDocumentDraft(doc, settled.snapshot.value) : doc) : base.imported;
        await storage.save({ ...base, imported: imported.filter(doc => doc.origin === '本地导入') });
      });
      if (generation !== openGeneration.current || viewVersion !== editRequest.current || viewIdentity !== documentViewIdentity() || documentCommandBlocked() || settled && editorValue(settled.documentId) !== settled.snapshot.value) return;
    }
    if (ids.some(id => !latestDocs.current.some(doc => doc.id === id))) { toast(t('拖拽来源已失效，请重新拖动。')); return; }
    const sourceReturn = internal && targetId && activeEditorKind(targetId) === 'source';
    if (sourceReturn) document.dispatchEvent(new CustomEvent('workspace-find-navigation', { detail: { documentId: targetId, object: 'source' } }));
    // A single-document navigation already leaves editing through openDoc.
    // Leaving here as well races the editor's read transition with that exit.
    if (ids.length === 1) {
      if (internal && !sourceReturn) {
        const view = compareOpen ? document.querySelector<HTMLElement>(`.compare-pane[data-side="${side ?? comparisonState.focus}"] .compare-scroll`) : reader.current ?? visualReader.current;
        if (view) document.dispatchEvent(new CustomEvent('malo-reading-jump', { detail: { view } }));
      }
      if (await openDoc(ids[0], explicitSide || compareOpen ? side : undefined, true)) clearLibrarySelection.current?.();
      return;
    }
    if (!await exitEditing() || generation !== openGeneration.current || ids.some(id => !latestDocs.current.some(doc => doc.id === id))) return;
    if (internal) {
      const view = compareOpen ? document.querySelector<HTMLElement>(`.compare-pane[data-side="${side ?? comparisonState.focus}"] .compare-scroll`) : reader.current ?? visualReader.current;
      if (view && !sourceReturn) document.dispatchEvent(new CustomEvent('malo-reading-jump', { detail: { view } }));
    }
    const pair = openPair(capturePlaces(tabs.read(), trails.snapshot(false).places), ids[0], ids[1], side ?? 'left',
      id => supportsTextComparison(latestDocs.current.find(doc => doc.id === id)));
    if (!pair) return;
    if (!compareOpen) beforeSplit();
    tabs.publish({ ...pair, comparison: { ...pair.comparison, positions: { ...positions, ...pair.comparison.positions } } });
    setDocs(all => all.map(doc => ids.includes(doc.id) ? { ...doc, lastOpened: Date.now() } : doc));
    clearLibrarySelection.current?.(); setEditorMode('read'); replacements.clear();
     if (temporary) setTemporary(false);
    } catch (error) { setFileError(t(error instanceof Error ? error.message : '保存或输入需要处理，原阅读现场保持不变。')); }
    finally { openingTask.finish(task); }
  };
  const documentReadingTarget = (target: EventTarget | null) => {
    const element = target instanceof Element ? target : null;
    if (!element || current?.structured || current?.formatSource || documentCommandBlocked() || document.querySelector('dialog:modal') || element.closest('button,input,textarea,select,dialog,[popover],[data-reader-tool],[role="separator"],.split-divider,.comparison-divider,.document-resource-notice')) return null;
    if (compareOpen) {
      const pane = element.closest<HTMLElement>('.compare-pane');
      return pane && element.closest('.reader-scroll,.markdown-editor,.visual-editor') ? pane.dataset.side as 'left' | 'right' : null;
    }
    return 'reader' as const;
  };
  const finishReadingImport = useEffectEvent(() => {
    if (!pendingReadingDrop || intake.isClosing()) return;
    const ids = pendingReadingDrop.paths.map(path => docs.find(doc => doc.filePath === path)?.id).filter((id): id is string => !!id);
    if (ids.length && importStillCurrent(pendingReadingDrop.target)) void openReadingDrop(ids, pendingReadingDrop.side,false,!!pendingReadingDrop.side);
    setPendingReadingDrop(null);
  });
  useEffect(() => {
    if (!pendingReadingDrop) return;
    const timer = setTimeout(() => finishReadingImport(), 0);
    return () => clearTimeout(timer);
  }, [pendingReadingDrop, docs]);
  const restoreStructuredVersion = async (documentId: string, version: StructuredVersion) => {
    if (savingFile.current || closePending.current || intake.isClosing()) throw new Error('version-recovery-busy');
    setFileSaving(true);
    try {
      await intake.exclusive(async () => {
        const base = latestLibrary.current!, target = base.imported.find(doc => doc.id === documentId);
        if (!target?.structured || target.locked) throw new Error('invalid-version-recovery');
        const copy = recoverStructuredVersionCopy(target, version, 'local-' + crypto.randomUUID(), Date.now());
        await storage.save({ ...base, imported: [...base.imported.filter(doc => doc.origin === '本地导入'), copy] });
        const live = latestLibrary.current!;
        latestLibrary.current = { ...live, imported: [...live.imported, copy] };
        setDocs(existing => [...existing, copy]);
      });
    } finally { setFileSaving(false); }
  };
  const openPlainHistory = async (document: Doc) => {
    if (!ready || savingFile.current || closePending.current || intake.isClosing() || document.unloaded || document.structured || document.formatSource) return;
    const side = compareOpen ? document.id === comparisonState.left ? 'left' : 'right' : 'single';
    if (!await exitEditing() || closePending.current || intake.isClosing()) return;
    const target = latestLibrary.current?.imported.find(doc => doc.id === document.id);
    if (target && !target.unloaded && !target.structured && !target.formatSource) setPlainHistoryTarget({ document: target, side });
  };
  const restorePlainVersion = async (versionId: string): Promise<boolean> => {
    const opened = plainHistoryTarget;
    if (!opened || savingFile.current || closePending.current || intake.isClosing()) return false;
    setFileSaving(true);
    try {
      return await intake.exclusive(async () => {
        const base = latestLibrary.current!, target = base.imported.find(doc => doc.id === opened.document.id);
        if (target !== opened.document || target.structured || target.formatSource || closePending.current) return false;
        const { recoverPlainVersionCopy } = await import('@/lib/plain-version-history');
        const { source, copy } = recoverPlainVersionCopy(target, versionId, 'local-' + crypto.randomUUID(), Date.now());
        const imported = [...base.imported.map(doc => doc.id === target.id ? source : doc), copy];
        await storage.saveIfCurrent({ ...base, imported: imported.filter(doc => doc.origin === '本地导入') },
          () => !closePending.current && !intake.isClosing() && sameReaderSnapshotInputs(base, latestLibrary.current));
        latestLibrary.current = { ...latestLibrary.current!, imported };
        setDocs(imported);
        return true;
      });
    } catch { return false; }
    finally { setFileSaving(false); }
  };
  const importTextFiles = async (files:File[],parent:string,context:DocumentIntakeBatchContext,target:ImportTarget,reading?:{side?:'left'|'right'},dropBridge?:DesktopBridge):Promise<void|'keep-reading'> => {
    const task = openingTask.begin(t('正在读取本地文档…'));
    try {
    type Received={file:File;document:Doc;resources:DraftResource[]};
    for (const file of files.filter(file => !supportedFile(file.name) && !isFormatReadingFile(file.name))) context.result(file, { status: 'skipped', reason: '此格式不在当前导入支持范围内。' });
    const markdownFiles = files.filter(file => /\.(?:md|markdown)$/i.test(file.name));
    const locations = dropBridge ? droppedMarkdownSources(dropBridge,markdownFiles,context.signal) : undefined;
    const results = await Promise.all(Array.from(files).filter(file => supportedFile(file.name)).map(async (file):Promise<Received|null> => {
      let bytes: ArrayBuffer;
      try { bytes = await file.arrayBuffer(); }
      catch { context.result(file, { status: 'failed', reason: '读取文件失败，请检查权限后重试。' }); return null; }
      context.signal.throwIfAborted();
      const content = decodeDocumentFileText(bytes);
      if (content === null) {
        context.result(file, { status: 'failed', reason: desktop
          ? '无法识别此文件的编码。请单独打开它并选择编码。'
          : '无法识别此文件的编码。请转换为 UTF-8 后重试。' });
        return null;
      }
      return { file, resources:[], document: { id: 'local-' + crypto.randomUUID(), name: file.name, content,
        origin: '本地导入' as const, addedAt: Date.now(), importedPath: file.webkitRelativePath || undefined, sourceKind: 'imported' as const, folderId: parent } };
    }));
    const sources = await locations;
    for(const item of results){
      const filePath=item && sources?.get(item.file);
      if(item && filePath)item.document.portableSource={schema:1,documentId:item.document.id,filePath};
    }
    for(const file of files.filter(item => isFormatReadingFile(item.name))) {
      context.signal.throwIfAborted();
      try {
        const {createFormatReadingIntake}=await import('@/lib/format-reading-intake');
        const prepared=await createFormatReadingIntake(file,{sourceId:crypto.randomUUID(),resourceId:'format-'+crypto.randomUUID(),name:file.name,signal:context.signal});
        results.push({file,resources:prepared.resources,document:{id:'local-'+crypto.randomUUID(),name:file.name,content:prepared.content,formatSource:prepared.formatSource,origin:'本地导入',addedAt:Date.now(),folderId:parent,sourceKind:'imported'}});
      } catch(error) {context.signal.throwIfAborted();context.result(file,{status:'failed',reason:t(formatReadingProblem(error,file.size)),error:error instanceof Error?error.message:undefined});}
    }
    context.signal.throwIfAborted();
    const received = results.filter(record => record !== null).sort((a,b)=>files.indexOf(a.file)-files.indexOf(b.file)), records = received.map(record => record.document);
    try {
    await context.exclusive(async()=>{
      const base=latestLibrary.current!;
      if(parent && !base.workspace?.folders.some(folder=>folder.id===parent))throw new Error('import-folder-changed');
      const added=records;
      const imported=[...base.imported,...added];
      const next={...base,imported};
      context.signal.throwIfAborted();
      await storage.saveWithResources({...next,imported:imported.filter(doc=>doc.origin==='本地导入')},received.flatMap(record=>record.resources));
      // Publish synchronously to the same snapshot close will capture. An
      // abort after this commit cannot erase its actual successful additions.
      latestLibrary.current=next;latestDocs.current=imported;context.committed(added.map(doc=>doc.id));setDocs(imported);
      for (const item of received) context.result(item.file, { status: 'added', documentId: item.document.id, reason: item.document.portableSource?'已作为独立副本导入，配图从原目录读取。':'已作为独立副本导入；没有可验证的磁盘路径。' });
    });
    } catch (error) {
      if (!(context.signal.aborted && error instanceof DOMException && error.name === 'AbortError'))
        for (const item of received) context.result(item.file, { status: 'failed', reason: '保存导入结果失败，未新增此副本；原资料保留。' });
      throw error;
    }
    if (!reading || !records.length || context.signal.aborted || !importStillCurrent(target)) return;
    const comparable = records.filter(supportsTextComparison);
    if (comparable.length && comparable.length <= 2)
      await openReadingDrop(comparable.map(record => record.id), reading.side,false,!!reading.side);
    else await openDoc(records[0].id, undefined, true);
    return 'keep-reading';
    } finally { openingTask.finish(task); }
  };
  const importFiles=async(files:FileList|File[]|null,reading?:{side?:'left'|'right'},dropBridge?:DesktopBridge)=>{
    const accepted=Array.from(files??[]),parent=importParent.current;importParent.current='';
    if(picker.current)picker.current.value='';
    if(!accepted.length||!ready||fileSaving||closeOpen)return;
    latestNativeBatch.current = '';
    setRecognitionError('');
    const target = startImportTarget();
    let claimed = false;
    try {
      await intake.importBatch(accepted,parent,{
        prepare:()=>exitEditing(),
        onFinished:report=>{
          const files = accepted.filter((_,index)=>report.items[index].status==='failed');
          if (files.length) failedFiles.current.set(report.id,{parent,files});
        },
        texts:async (texts,folder,context)=>{
          // Directed drops choose the receiving pane or pair themselves.
          claimed = !!reading;
          const result = await importTextFiles(texts,folder,context,target,reading,dropBridge);
          claimed = result === 'keep-reading';
          return result;
        },
        onFirst:id=>{
          if (!claimed && importStillCurrent(target)) setPendingNativeOpen({id,target});
        },
      });
    }
    catch(error){if(!(error instanceof DOMException&&error.name==='AbortError'))setFileError(t(documentIntakeMessage(error instanceof Error?error.message:'')));}
  };
  const receiveFiles=(files:File[],reading?:{side?:'left'|'right'})=>{
    if(intake.isClosing())return;
    if(files.some(file=>isOriginalFile(file.name)||isFormatReadingFile(file.name))){
      void importFiles(files,reading,desktop?.postMessageWithAdditionalObjects?desktop:undefined);
    }else if(desktop?.postMessageWithAdditionalObjects){
      if(reading){if(readingImport.current)return;readingImport.current={side:reading.side,paths:[]};}
      desktop.postMessageWithAdditionalObjects('drop-files',files);
    }else void importFiles(files,reading).catch(()=>toast(t('无法读取文件，请重试。')));
  };
  const openRecognition=(doc:Doc,kind:'resume'|'new'='resume',region?:{pageIndex:number;value?:SourceRegion})=>{
    if(fileSaving||closeOpen||intakeState.activity!=='idle')return;
    if(!doc.recognition)return;
    const {region:_previousRegion,...options}=doc.recognition.options;
    setRecognitionTarget(doc.id);setRecognitionKind(doc.recognition.task?kind:'new');
    setRecognitionRequest({documentId:doc.id,baseline:JSON.stringify([doc.recognition.spec,doc.recognition.task?.id]),options:region?.value?{...options,region:region.value}:options});
    setRecognitionPages(region?String(region.pageIndex+1):doc.recognition?.task?.spec.selectedPages.map(page=>page+1).join(',')??'1');setRecognitionError('');
  };
  const openTaskSettings=(documentId:string,task:'recognition'|'ai'|'image',page:TaskSettingsPage=task==='ai'?'AI 服务':'文档增强',origin?:'left'|'right')=>{
    const side=compareOpen ? sideForDocument(comparisonState,documentId,origin) ?? 'single' : 'single';
    const paired = side !== 'single' && comparisonState.left === comparisonState.right;
    setSettingsReturn({documentId,side,task,paired});setSettingsDestination(page);setEnhancementRequest(value=>value+1);setSettingsOpen(true);
  };
  const returnFromTaskSettings=async()=>{
    const target=settingsReturn;if(!target)return;
    if(target.task==='image'){setSettingsOpen(false);setSettingsReturn(null);return;}
    if(!latestLibrary.current?.imported.some(doc=>doc.id===target.documentId)&&!docs.some(doc=>doc.id===target.documentId)){
      if(target.task==='ai'){setSettingsOpen(false);setSettingsReturn(null);}
      toast(t('原任务资料已移除，未切换其他资料。'));return;
    }
    const inPlace=resolveViewTarget(compareOpen?comparisonState:{single:activeId},target.side,target.documentId);
    if(!inPlace&&!await openDoc(target.documentId,target.side,false,false,target.paired))return;
    if(target.task==='recognition')setRecognitionTarget(target.documentId);
    setSettingsOpen(false);setSettingsReturn(null);
  };
  const openImageQuick=async(file?:File)=>{
    if(openingImageQuick.current||imageQuickRef.current||!ready||fileSaving||closeOpen||closePending.current||intakeState.activity!=='idle'||documentCommandBlocked())return;
    openingImageQuick.current=true;const generation=openGeneration.current;
    try{
      if(!file&&!await exitEditing())return;
      const module=await import('@/lib/image-quick-task');
      if(generation!==openGeneration.current||closePending.current||intake.isClosing())return;
      const controller=module.createLocalImageQuickTaskController(LOCAL_OCR_ASSET_BASE);
      imageQuickRef.current=controller;setImageQuick(controller);
      if (file) await controller.open(file).catch(()=>{}); // Controller exposes the error in the same dialog.
    }catch{toast(t('图片识别暂时无法打开，请重试。'));}
    finally{openingImageQuick.current=false;}
  };
  const continueImageQuick=async(handoff:ImageQuickTaskHandoff)=>{
    if(closePending.current||!await exitEditing())throw new Error('image-short-continue-failed');
    await intake.acceptImageQuickTask(handoff);
  };
  const [choosingMaterials,setChoosingMaterials]=useState(false);
  const evidenceQuestion=useLibraryEvidenceQuestion({t,storage,fileBridge:desktop,read:()=>latestLibrary.current!,liveText:editorValue,exclusive:work=>intake.exclusive(work),
    currentDocumentId:!compareOpen&&editorMode==='read'?current?.id:undefined,reader,
    canPrepare:()=>ready&&!compareOpen&&editorMode==='read'&&!current?.structured&&!current?.formatSource&&!fileSaving&&!closePending.current&&!resourceCleanup&&!externalSources.state&&!complexIntake.state&&intakeState.activity==='idle',
    canPrepareHtml:()=>ready&&!compareOpen&&current?.formatSource?.kind==='html'&&!fileSaving&&!closePending.current&&!resourceCleanup&&!externalSources.state&&!complexIntake.state&&intakeState.activity==='idle',
    canUseLines:doc=>ready&&!doc.libraryHidden&&!doc.locked&&!doc.unloaded&&!doc.missing&&!doc.pendingSave&&
      !doc.structured&&!doc.formatSource&&!doc.recognition&&!editorBusy(doc.id)&&!closePending.current&&!intake.isClosing(),
    locateLines:(id,ref)=>readLibraryCitation(id,ref),
    locateHtml:async target=>{
      const deadline=performance.now()+3000;
      do {
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
        if(closePending.current || latestLibrary.current?.activeId!==target.documentId)return false;
        const bridge=htmlReadingBridge.current;
        if(bridge?.documentId===target.documentId)return bridge.reveal(target);
      } while(performance.now()<deadline);
      return false;
    },
    canSave:()=>ready&&!fileSaving&&!closePending.current&&!intake.isClosing()&&!activeEditorDocument()&&!structuredLibrarySessionBusy()&&!resourceCleanup&&!externalSources.state&&!complexIntake.state&&intakeState.activity==='idle',
    openDocument:id=>openDoc(id,'single'),report:message=>toast(t(message)),
    prepareOriginalSave:async()=>{
      try {
        const captured=captureStructuredLibraryInput(),base=latestLibrary.current!;
        if(captured){
          const doc=base.imported.find(doc=>doc.id===captured.documentId);
          const updated=doc&&mergeStructuredLibraryCapture(doc,captured);
          if(updated&&updated!==doc){latestLibrary.current={...base,imported:base.imported.map(item=>item.id===updated.id?updated:item)};setDocs(existing=>existing.map(item=>item.id===updated.id?updated:item));await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}
        }
        return true;
      }catch{return false;}
    },
    locateOriginal:async target=>{
      const deadline=performance.now()+1500;
      while(performance.now()<deadline){
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
        if(closePending.current||latestLibrary.current?.activeId!==target.documentId)return false;
        try{if(captureStructuredLibraryInput(target.documentId))return revealStructuredLibraryOriginal(target);}catch{return false;}
      }
      return false;
    },
    publish:(doc,kind)=>{const base=latestLibrary.current!;latestLibrary.current={...base,imported:kind==='add'?[...base.imported,doc]:base.imported.map(item=>item.id===doc.id?doc:item)};setDocs(existing=>kind==='add'?[...existing,doc]:existing.map(item=>item.id===doc.id?doc:item));},
  });
  const annotationCollection=useLibraryAnnotationCollection({t,documents:docs,storage,read:()=>latestLibrary.current!,exclusive:work=>intake.exclusive(work),
    canSave:()=>{
      if (!ready || fileSaving || closePending.current || intake.isClosing() || resourceCleanup ||
          externalSources.state || complexIntake.state || intakeState.activity !== 'idle' || structuredLibrarySessionBusy()) return false;
      // Returning from source leaves a live editor. An idle, synchronized
      // editor can keep its selection and history while a separate note is
      // added. Recheck the exact text at every storage commit barrier.
      const id = activeEditorDocument();
      if (!id) return true;
      const stored = latestLibrary.current?.imported.find(item => item.id === id);
      return !!stored && !stored.unloaded && !editorBusy(id) && editorValue(id) === (stored.draft ?? stored.content);
    },
    publish:doc=>{const base=latestLibrary.current!;latestLibrary.current={...base,imported:[...base.imported,doc]};setDocs(existing=>[...existing,doc]);},
  });
  const cancelRecognition=async()=>{try{await intake.cancel();}catch(error){setFileError(t(documentIntakeMessage(error instanceof Error?error.message:'')));}};
  const startRecognition=async()=>{
    if(!recognitionDocument||intakeState.activity!=='idle'||fileSaving||closeOpen)return;
    const targetId=recognitionDocument.id;
    try{
      if(recognitionRequest?.documentId!==targetId||recognitionRequest.baseline!==JSON.stringify([recognitionDocument.recognition!.spec,recognitionDocument.recognition!.task?.id]))throw new Error('recognition-library-target-changed');
      const resume=recognitionKind==='resume' && recognitionDocument.recognition!.task;
      const pages=resume?[...resume.spec.selectedPages]:parseRecognitionPages(recognitionPages,recognitionDocument.recognition!.spec.pageCount);
      if(!settings.localOcrEnabled||!enhancementState.prepared){openTaskSettings(targetId,'recognition');return;}
      const id=recognitionDocument.id;setRecognitionTarget(null);setRecognitionError('');
      if(recognitionKind==='new')await intake.newVersion(id,pages,structuredClone(recognitionRequest.options));
      else await intake.run(id,pages);
    }catch(error){setRecognitionError(t(documentIntakeMessage(error instanceof Error?error.message:'')));if(latestLibrary.current?.activeId===targetId)setRecognitionTarget(targetId);}
  };
  const applyRecognition=async(doc:Doc)=>{
    try{
      if(editorBusy(doc.id))throw new Error('recognition-human-draft-protected');
      const input=captureStructuredLibraryInput(doc.id),base=latestLibrary.current!;
      const live=base.imported.find(item=>item.id===doc.id)!;
      if(input&&JSON.stringify(input.snapshot.content)!==JSON.stringify((live.structured!.working??live.structured!.saved)!.content)){
        const updated=withStructuredWorking(live,input.snapshot,Date.now());latestLibrary.current={...base,imported:base.imported.map(item=>item.id===doc.id?updated:item)};setDocs(existing=>existing.map(item=>item.id===doc.id?updated:item));
      }
      await intake.apply(doc.id);setRecognitionDraftEpoch(value=>value+1);toast(t('已生成待校对稿；确认后保存到资料库。'));
    }catch(error){setFileError(t(documentIntakeMessage(error instanceof Error?error.message:'')));}
  };
  const copyRecognition=async(doc:Doc)=>{
    try{await navigator.clipboard.writeText((doc.recognition?.candidates??[]).map(page=>page.rawText).join('\n\n'));toast(t('已复制识别结果'));}
    catch{setFileError(t('复制失败，请检查剪贴板权限。'));}
  };
  const backupLibrary = () => intake.exclusive(async () => {
    if (savingFile.current) return;
    try {
      const settled = await settleActiveEditorInput(); settled?.snapshot.save();
      const structured = captureStructuredLibraryInput();
      const base = latestLibrary.current!;
      const snapshot = { ...base, imported:base.imported.map(doc => structured?.documentId === doc.id ? mergeStructuredLibraryCapture(doc,structured) : settled?.documentId === doc.id ? withDocumentDraft(doc,settled.snapshot.value) : doc) };
      const resources = await storage.resourcesFor(snapshot);
      const manifest = portableLibraryManifest(snapshot, resources);
      if (!await confirmTask({ title: t('创建便携资料包'), body: portableLibrarySummary(manifest, t), action: t('创建备份') })) return;
      const text = await createCompleteLibraryBackup(snapshot, resources, { portable: true, createdAt: manifest.createdAt });
      const url = URL.createObjectURL(new Blob([text], { type:'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = `Malo-${new Date().toISOString().slice(0,10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url),60000);
    } catch (error) { setFileError(t(resourceProtectionMessage(error) ?? '完整备份生成失败，请检查资源和容量。当前资料仍保留。')); }
  });
  async function handleSaveRecovery(request: SaveRecoveryRequest) {
    if (savingFile.current) return;
    // Release the close lane before executing an explicit fixed-document action.
    // Recovery never silently resumes the earlier close attempt.
    if (closeOpen) await chooseClose('cancel');
    const target = latestLibrary.current?.imported.find(doc => doc.id === request.documentId);
    if (!target) { setFileError(t('这份资料已离开当前资料库，未执行保存恢复。')); return; }
    try {
      if (request.action === 'query-save') await intake.exclusive(() => recoverSave(target.id));
      else if (request.action === 'backup-library') await backupLibrary();
      else if (request.action === 'check-file') {
        await intake.exclusive(async () => { await reconcileAssociationInExclusive(target.id); await sourceProjection.syncInExclusive([], true); });
        await checkFile(target.id, true);
        setFileStates(states => { const next = { ...states }; delete next[target.id]; return next; });
        setFileError('');
      } else if (request.action === 'relink') await relinkLibraryDocument(target.id);
      else if (request.action === 'occupied-document' && request.path) {
        const occupied = latestLibrary.current?.imported.find(doc => doc.id !== target.id && doc.filePath && documentPathKey(doc) === documentPathKey({ name: '', content: '', filePath: request.path }));
        if (occupied) await openDoc(occupied.id);
      } else if (request.action === 'resource-location' && desktop) {
        const root = documentAssetRoot(target);
        if (root) await requestNativeFile(desktop, { operation: 'show-folder', path: root });
        else if (target.filePath) await requestNativeFile(desktop, { operation: 'show-file', path: target.filePath });
      } else if (request.action === 'recover-copy') sendWindow('recover-file-copy');
    } catch { setFileError(t('原保存终态尚未完成恢复，稿件仍在窗口中。请勿重复写入。')); }
  }
  const inspectLibraryResources = async (recheck = false) => {
    if (!recheck && (!ready || savingFile.current || closeOpen || intakeState.activity !== 'idle')) return;
    // Keep autosaves paused while the confirmed preview is open. The editor
    // handoff and the explicit save below include its latest human draft/view.
    persistPaused.current = true; setFileSaving(true);
    setResourceCleanup({plan:null,busy:true,error:''});
    try {
      if (!await exitEditing()) throw new Error('resource-cleanup-editor-busy');
      await storage.save(latestLibrary.current!);
      const plan = await storage.previewResourceCleanup();
      setResourceCleanup({plan,busy:false,error:''});
    } catch (error) {
      setResourceCleanup({plan:null,busy:false,error:error instanceof Error && error.message === 'resource-cleanup-editor-busy' ? t('请先完成当前输入或关闭校对任务窗口，再重新检查。') : t(resourceCleanupMessage(error))});
    } finally { setFileSaving(false); }
  };
  const closeResourceCleanup = () => {
    if (resourceCleanup?.busy) return;
    setResourceCleanup(null); setFileSaving(false);
    persistPaused.current = false; setPersistResume(value=>value+1);
  };
  const confirmResourceCleanup = async () => {
    const plan = resourceCleanup?.plan;
    if (!plan || resourceCleanup.busy || resourceCleanup.error) return;
    setFileSaving(true);
    setResourceCleanup({...resourceCleanup,busy:true,error:''});
    try {
      const result = await storage.cleanupResources(plan);
      setResourceCleanup({plan,busy:false,error:'',result});
    } catch (error) { setResourceCleanup({plan,busy:false,error:t(resourceCleanupMessage(error, 'cleanup'))}); }
    finally {setFileSaving(false);}
  };
  const restoreLibrary = () => {
    if(intake.isClosing())return;
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.json';
    input.onchange = async () => {
      const file = input.files?.[0]; if (!file) return;
      let ownsBusy = false;
      let committed = false;
      try {
        if (file.size > 100 * 1024 * 1024) throw new Error('backup-limit');
        const complete = await readCompleteLibraryBackup(await file.text()); const incoming = complete.snapshot;
        const summary = complete.manifest ? portableLibrarySummary(complete.manifest, t)
          : t('备份包含 {n} 篇文档、{m} 个库内文件夹。', { n: incoming.imported.length, m: incoming.workspace?.folders.length ?? 0 });
        const external = incoming.imported.some(doc => !doc.structured && !doc.formatSource && (doc.filePath || doc.portableSource || doc.assetRoot));
        const body = [summary, external && t('恢复的独立文稿需另存。外部图片按本机路径读取，换电脑后请核对是否为原图。'),
          t('将合并备份中的文档与批注，保留当前已有文档、草稿和设置。是否继续？')].filter(Boolean).join('\n\n');
        if (!await confirmTask({ title: t('恢复备份'), body, action: t('继续') })) return;
        await intake.cancel();await enhancement.cancel();
        if (intake.isClosing() || savingFile.current || !await exitEditing() || intake.isClosing()) return;
        ownsBusy = true; setFileSaving(true);
        await intake.exclusive(async () => {
          const settled = await settleActiveEditorInput(); settled?.snapshot.save();
          const base = latestLibrary.current!;
          const captured = { ...readerSnapshot, ...base, imported:base.imported.map(doc => settled?.documentId === doc.id ? withDocumentDraft(doc,settled.snapshot.value) : doc) };
          const merged = mergeLibraryBackup(captured, incoming, () => crypto.randomUUID(), { portable: true, legacy: !complete.manifest });
          // Current rows, imported metadata and bytes share one durable commit.
          await storage.saveWithResources(merged,complete.resources);
          committed = true; latestLibrary.current=merged;
          setDocs(merged.imported); setWorkspace(merged.workspace ?? emptyWorkspace()); setPositions(merged.positions ?? {}); setMarks(merged.marks ?? []); setAnnotations(merged.annotations ?? []); setSettings(normalizeSettings(merged.settings));
          await sourceProjection.syncInExclusive();
        });
        toast(t('备份已合并'));
      } catch (error) { setFileError(t(committed ? '来源交接未完成，保护引用仍保留。请用“检查文件变更”重新核对。' : resourceProtectionMessage(error) ?? '备份读取失败，当前文档库未被替换。')); }
      finally { if (ownsBusy) { setFileSaving(false); } }
    }; input.click();
  };

  const refreshScroll = useCallback(() => latestScroll.current(), []);
  const latestRestoreDocument = useRef<() => (() => void) | undefined>(() => undefined);
  useEffect(() => {
    const explicit = (event: Event) => {
      const view = (event as CustomEvent<{ view: HTMLElement }>).detail.view;
      if (view !== reader.current && view !== visualReader.current) return;
      // A deliberate jump owns the viewport before the delayed document resume runs.
      if (restoringDocument.current && !startupCompleted.current) setStartupRevision(value => value + 1);
      restoringDocument.current = false;
      anchor.current = null;
      readingViewport.current = null;
    };
    document.addEventListener('malo-reading-navigation-start', explicit);
    return () => document.removeEventListener('malo-reading-navigation-start', explicit);
  }, []);
  const firstPosition = useRef(true);
  function restoreDocumentPosition() {
    const view = reader.current;
    if (!view || !restoringDocument.current || previewState.pending || previewState.error) return;
    const saved = current && settings.resumeReading ? positions[current.id] : undefined;
    const resumeLine = !resumeAt?.viewId && resumeAt?.documentId === current?.id && editorMode === 'read' ? resumeAt?.line : undefined;
    const selected = () => {
      const range = window.getSelection();
      return range && !range.isCollapsed && range.anchorNode && view.contains(range.anchorNode);
    };
    // A reused scroll container can initially show the bottom of the previous
    // file. Start a fresh document at the top before paint, never again later.
    const fresh = editorMode === 'read' && !saved?.scrollTop && !saved?.anchor &&
      resumeLine === undefined && !readingViewport.current;
    const pristine = firstPosition.current && isNativeEntranceCovered();
    firstPosition.current = false;
    if (fresh && !pristine && !selected()) view.scrollTop = 0;
    const finish = () => {
      restoringDocument.current = false;
      onScroll();
      if (!startupCompleted.current) setStartupRevision(value => value + 1);
    };
    if (fresh) {
      const timer = window.setTimeout(() => {
        if (restoringDocument.current && reader.current === view) finish();
      }, 60);
      return () => clearTimeout(timer);
    }
    return deferReadingResume(view, 60, () => {
      if (!restoringDocument.current || reader.current !== view) return;
      if (!selected() && !sourcePreviewVisible) {
        anchor.current = loadAnchor(view, saved?.anchor);
        if (resumeLine !== undefined) {
          scrollPreviewToLine(view, previewBlocks(view), resumeLine, undefined, true);
          setResumeAt(null);
        } else if (readingViewport.current) {
          restoreEditingViewport(view, readingViewport.current);
          readingViewport.current = null;
        } else if (anchor.current) restoreAnchor(view, anchor.current);
        else view.scrollTo({ top: saved?.scrollTop ?? 0, behavior: 'instant' });
      }
      finish();
    }, () => {
      if (reader.current !== view) return;
      if (resumeLine !== undefined) setResumeAt(value => value === resumeAt ? null : value);
      if (!restoringDocument.current) return;
      restoringDocument.current = false;
      anchor.current = null;
      readingViewport.current = null;
      if (!startupCompleted.current) setStartupRevision(value => value + 1);
    });
  }
  useLayoutEffect(() => { latestRestoreDocument.current = restoreDocumentPosition; });
  useLayoutEffect(() => {
    const view = reader.current;
    restoringDocument.current = true;
    anchor.current = null;
    clearTimeout(headingTimer.current);
    if (view) cancelReadingNavigation(view);
    view?.style.removeProperty('--anchor-space');
    return () => { if (view) cancelReadingNavigation(view); };
  }, [current?.id, rendered, editorMode, sourcePreviewOpen]);
  useLayoutEffect(() => latestRestoreDocument.current(), [current?.id, rendered, readingRestoreRequest, editorMode, previewState.pending, previewState.error]);
  const finishStartupFrame = useEffectEvent(() => {
    if(startupCompleted.current || startupHolds.current || !ready || current?.unloaded || loadingLocal || pendingNativeOpen || openingTask.pending || previewState.pending || previewState.error || isNativeStartupPending())return;
    if(current && readerVisible && restoringDocument.current)return;
    startupCompleted.current = true;
    completeStartup();
  });
  useEffect(() => {
    if(startupCompleted.current)return;
    // A failed library load cannot send ready. A missing tab can, and must
    // still wait for the host to dispatch any explicitly opened document.
    if(storageError){failStartup();return;}
    if(isNativeStartupPending() || startupHolds.current || pendingNativeOpen || openingTask.pending)return;
    if(fileError || previewState.error){failStartup();return;}
    const frame = requestAnimationFrame(() => finishStartupFrame());
    return () => cancelAnimationFrame(frame);
  }, [ready, current?.id, current?.unloaded, loadingLocal, pendingNativeOpen, openingTask.pending, previewState.pending, previewState.error, storageError, fileError, startupRevision]);
  const visualDocument = editorMode === 'visual' && visualLoaded && !compareOpen ? current?.id : undefined;
  useLayoutEffect(() => {
    if (editorMode === 'visual') {
      changingLayout.current = false;
      const editor = visualReader.current;
      if (!editor || !visualDocument) return;
      // The reading pane is hidden. Sample the editor once after layout,
      // without forcing a synchronous reflow during its first transaction.
      const firstLayout = new ResizeObserver(() => {
        firstLayout.disconnect();
        if (visualReader.current === editor) refreshScroll();
      });
      firstLayout.observe(editor);
      return () => firstLayout.disconnect();
    }
    const view = reader.current;
    if (!view) return;
    if (!sourcePreviewVisible) restoreAnchor(view, anchor.current);
    changingLayout.current = false;
    refreshScroll();
  }, [settings, leftOpen, rightOpen, settingsOpen, editorMode, visualDocument, sourcePreviewOpen, sourcePreviewVisible, refreshScroll]);
  useEffect(() => {
    const view = reader.current;
    const article = view?.querySelector('article');
    if (!view || !article) return;
    const observer = new ResizeObserver(() => {
      if (view.clientWidth < 80 || view.clientHeight < 40 || compareOpen) return;
      const size = readingSize.current;
      const resized = size.width > 0 && (size.width !== view.clientWidth || size.height !== view.clientHeight);
      readingSize.current = { width: view.clientWidth, height: view.clientHeight, until: resized ? performance.now() + 180 : size.until };
      if (!sourcePreviewVisible) restoreAnchor(view, anchor.current);
      if (resized || performance.now() < readingSize.current.until) {
        // Keep the paragraph anchored immediately, but commit progress once the
        // resize settles instead of rerendering the whole workspace each frame.
        clearTimeout(deferredScroll.current);
        deferredScroll.current = setTimeout(() => latestScroll.current(true), 210);
        return;
      }
      refreshScroll();
    });
    observer.observe(article);
    observer.observe(view);
    return () => observer.disconnect();
  }, [current?.id, rendered, compareOpen, editorMode, sourcePreviewOpen, sourcePreviewVisible, refreshScroll]);
  useEffect(() => {
    if (!ready) return;
    desktop?.postMessage('startup:' + settings.startup);
    desktop?.postMessage('theme:' + (settings.followSystemTheme ? 'system-' : '') + resolvedTheme);
    desktop?.postMessage('locale:' + settings.locale);
    document.documentElement.lang = settings.locale;
  }, [ready, settings.startup, resolvedTheme, settings.followSystemTheme, settings.locale, desktop]);
  useEffect(() => {
    reader.current
      ?.querySelectorAll<HTMLElement>('.math-error')
      .forEach((element) => {
        element.title = t('公式语法有误或含不支持的命令');
      });
  }, [rendered, t]);
  useEffect(() => {
    if (!rightOpen || tab !== 'toc') return;
    const active = document.querySelector<HTMLElement>(
      '.toc-list [aria-current="location"]',
    );
    const panel = active?.closest<HTMLElement>('.context-content');
    if (!active || !panel) return;
    const row = active.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    if (row.top < bounds.top) panel.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom)
      panel.scrollTop += row.bottom - bounds.bottom;
  }, [activeHeading, tab, rightOpen]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCompositionKey(event)) return;
      if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && /^[no]$/i.test(event.key)) {
        event.preventDefault();
        if (!event.repeat && !document.querySelector('dialog[open]')) {
          document.querySelector<HTMLElement>('[popover]:popover-open')?.hidePopover();
          runOpeningShortcut(event.key.toLowerCase());
        }
        return;
      }
      if (event.key === 'F11' && desktop) {
        event.preventDefault();
        if (!event.repeat) desktop.postMessage('toggle-fullscreen');
      }
      if (event.key === 'Escape' && !event.repeat && !settingsOpen) {
        if (document.querySelector('dialog[open], [popover]:popover-open, #document-library[data-overlay=true]')) return;
        desktop?.postMessage('exit-fullscreen');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [desktop, settingsOpen]);

  const { startReview, comparison } = useFileReview({
    desktop, latestLibrary, externalFiles, setExternalFiles, setDocs, checkFile, saveDocument, confirmTask, t,
    blocked: doc => closePending.current || saveRequested.current || savingFile.current || hasUnresolvedSave(doc),
  });
  const fileNoticeAction = useCallback((id: string, action: 'retry' | 'compare' | 'reload' | 'save-as' | 'relink') => {
    const doc = docs.find(item => item.id === id);
    if (!doc) return;
    const state = externalFiles[id];
    if (action === 'retry') void checkFile(id);
    else if ((action === 'compare' || action === 'reload') && state?.kind === 'changed') startReview(doc, state.document, action === 'reload');
    else if (action === 'save-as') void saveDocument(true, doc);
    else if (action === 'relink') void relinkFile(doc);
  }, [docs, externalFiles, checkFile, startReview, saveDocument, relinkFile]);
  const renderFileNotice = (doc: Doc) => {
    const state = externalFiles[doc.id];
    const existing = docs.find(item => item.id === relinkTargets[doc.id]);
    return state ? <ExternalFileNotice doc={doc} state={state} busy={fileSaving} existingDocument={existing ? {name:`${existing.displayName || existing.name} · ${documentSourceLabel(existing, docs, t)}`,onOpen:()=>void openDoc(existing.id)} : undefined}
      onRetry={() => fileNoticeAction(doc.id, 'retry')} onCompare={() => fileNoticeAction(doc.id, 'compare')}
      onReload={() => fileNoticeAction(doc.id, 'reload')} onSaveAs={() => fileNoticeAction(doc.id, 'save-as')} onRelink={() => fileNoticeAction(doc.id, 'relink')} t={t} /> : null;
  };

  const getLinkDocument = (id: string) => {
    const doc = latestLibrary.current?.imported.find(doc => doc.id === id) ?? docs.find(doc => doc.id === id);
    if (!doc) return undefined;
    const value = editorValue(id); return value === undefined ? doc : withDocumentDraft(doc, value);
  };
  async function loadLinkedDocument(
    path: string,
    signal: AbortSignal,
    valid: () => boolean,
    show: (id: string) => Promise<boolean>,
  ) {
    if (!desktop || !valid() || signal.aborted) return false;
    const key = path.replace(/\\/g, '/').toLowerCase();
    const target = latestLibrary.current!.imported.find(
      (doc) => doc.filePath?.replace(/\\/g, '/').toLowerCase() === key,
    );
    const task = openingTask.begin(t('正在打开文档…')),
      controller = new AbortController(),
      taskSignal = openingTask.signal(task);
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    taskSignal.addEventListener('abort', abort, { once: true });
    if (signal.aborted || taskSignal.aborted) controller.abort();
    try {
      let acceptedId = target?.id;
      if (!target || target.unloaded) {
        const ownerId = target?.id ?? crypto.randomUUID();
        const accepted = await readNativeSourceDocument(
          desktop,
          { ownerId, path, interactive: true },
          (result, adopt) =>
            intake.exclusive(async () => {
              if (controller.signal.aborted || !valid()) return false;
              const base = latestLibrary.current!,
                accepted = acceptLocalDocument(
                  base.imported,
                  result,
                  ownerId,
                  Date.now(),
                );
              acceptedId = accepted.document.id;
              if (acceptedId !== ownerId) return false;
              const imported = accepted.documents.map((doc) =>
                doc.id === acceptedId ? { ...doc, unloaded: false } : doc,
              );
              latestLibrary.current = { ...base, imported };
              setDocs(imported);
              await adopt();
              await sourceProjection.syncInExclusive([acceptedId]);
              return true;
            }),
          controller.signal,
        );
        if (!accepted) return false;
      }
      if (
        target &&
        !target.unloaded &&
        target.fileVersion &&
        target.filePath &&
        !documentHasDraft(target) &&
        !target.association?.transfer &&
        !hasUnresolvedSave(target) &&
        !activeEditorKind(target.id)
      ) {
        const disk = await requestNativeFile(
          desktop,
          { operation: 'stat', path: target.filePath, background: true },
          controller.signal,
        );
        if (!disk.exists || !valid()) return false;
        if (disk.fileVersion !== target.fileVersion) {
          const encoding =
            target.encoding === 'gb18030' ||
            target.encoding?.endsWith('-no-bom')
              ? target.encoding
              : undefined;
          const updated = await readKnownDocument(
            target,
            false,
            encoding,
            controller.signal,
            (latest, result) => {
              if (
                !valid() ||
                documentHasDraft(latest) ||
                documentContextDraft(latest) ||
                latest.association?.transfer ||
                hasUnresolvedSave(latest) ||
                activeEditorKind(latest.id) ||
                !refreshEditorDocument(latest.id, result.content)
              )
                return;
              return withoutDocumentDraft({
                ...latest,
                ...result,
                unloaded: false,
                missing: false,
              });
            },
          );
          if (!updated) return false;
        }
      }
      if (!acceptedId || controller.signal.aborted || !valid()) return false;
      return await show(acceptedId);
    } finally {
      signal.removeEventListener('abort', abort);
      taskSignal.removeEventListener('abort', abort);
      openingTask.finish(task);
    }
  }
  const linkSide = compareOpen ? comparisonState.focus : 'single';
  const trails = useReadingTrails({
    id: current?.id ?? '',
    side: linkSide,
    panes: {
      single: activeId,
      left: comparisonState.left,
      right: comparisonState.right,
    },
    focus:(side,id)=>{
      setComparisonState(previous=>previous[side]===id&&previous.focus!==side?{...previous,focus:side}:previous);
      recordVisit(id);
    },
    trails: tabs.trails,
    update: tabs.updateTrails,
    hasView: (side, id, viewId) => tabs.read().views?.[side]?.tabs.some(tab => tab.viewId === viewId && tab.place.id === id) ?? false,
    open: (id, side, shared, viewId) =>
      latestDocs.current.some((d) => d.id === id)
        ? openDoc(id, side, false, false, shared, undefined, { history: true, viewId })
        : Promise.resolve(false),
    report: (message) => toast(t(message)),
    blocked: () => !ready || documentCommandBlocked() || settingsOpen,
  });
  const liveSpace = useRef({ exitEditing, enter: editorController.enter });
  const swapComparison = () => {
    openGeneration.current++;
    setPaneNavigation(null);
    const next = changeSession(tabs.read(), { type: 'swap' }, () => true);
    if (!next) return;
    trails.cancel();
    tabs.publish(next);
    replacements.swap();
  };
  useLayoutEffect(() => {
    liveSpace.current = { exitEditing, enter: editorController.enter };
  });
  const returningEditor = useRef<{
    id: string;
    kind: 'visual' | 'source';
    generation: number;
    split: boolean;
    place: SpaceEditorPlace;
    signal: AbortSignal;
    focus: 'left' | 'right';
    restoreTabFocus: boolean;
    replace: boolean;
  } | null>(null);
  const spaceRead = useRef(false);
  const inspecting = useRef<{resume: ReturnType<typeof captureWorkspace>; left:string; right:string; id:string; side:'left'|'right'} | null>(null);
  const recognitionReturns=useRecognitionReturns(docs,intakeState,compareOpen?undefined:current?.id,inspecting.current);
  const returnToPair = current && !supportsTextComparison(current) && !compareOpen ? inspecting.current : null;
  useLayoutEffect(() => {
    if (!returnToPair || !tabs.views || !tabs.views.left.tabs.some(item => item.viewId === returnToPair.left) ||
      !tabs.views.left.tabs.some(item => item.viewId === returnToPair.right)) inspecting.current = null;
  }, [returnToPair,tabs.views]);
  function captureWorkspace(inspection = false) {
    const saved = trails.snapshot(),
      savedTabs = capturePlaces(tabs.read(), saved.places),
      savedReplacements = replacements.records,
      editing = activeEditorDocument();
    const kind = editing ? activeEditorKind(editing) : undefined;
    const place = kind ? captureSpaceEditor(kind) : undefined;
    if (!inspection) spaceRead.current = false;
    return async (target?: {id:string;side:'left'|'right'}, closed=false) => {
      if (!inspection && !spaceRead.current && !target) {
        if (saved.places.some(place => place.selection)) trails.resume(saved);
        return true;
      }
      const original = compareOpen
        ? [comparisonState.left, comparisonState.right]
        : [current?.id];
      if(target && original.length===2 && original.includes(target.id) && original[target.side==='left'?0:1]!==target.id)
        target={...target,side:target.side==='left'?'right':'left'};
      const ids = target ? paneDestination(original, target) : original;
      if (
        !ids.every((id) =>
          latestDocs.current.some((d) => d.id === id && !d.unloaded),
        )
      ) {
        toast(t('原文档已不可用，保留当前阅读位置。'));
        if(!target && !inspection)setSpaceHome(undefined);
        return !target;
      }
      const generation = ++openGeneration.current;
      if (
        (!closed && !(await liveSpace.current.exitEditing())) ||
        openGeneration.current !== generation ||
        intake.isClosing()
      )
        return false;
      setPendingLink(null);
      setPaneNavigation(null);
      setResumeAt(null);
      readingViewport.current = null;
      const split = ids.length === 2;
      const canCompare = (key: string) => supportsTextComparison(latestDocs.current.find(doc => doc.id === key));
      const liveTabs=tabs.read();
      const front=liveTabs.views && currentTab(liveTabs.views.left);
      const dismiss=!closed && front && !latestDocs.current.some(doc=>doc.id===front.place.id && documentHasDraft(doc)) ? front.viewId : undefined;
      const remaining=new Set(latestDocs.current.map(doc=>doc.id));
      const home=pruneSession(savedTabs,remaining,'');
      const next = inspection ? afterInspection(savedTabs,liveTabs,remaining,dismiss)
        : !target ? home
        : !split ? openInSession(home,target.id,{side:'single'},canCompare)
        : compareOpen ? openInSession(home,target.id,{side:target.side,replace:comparisonState[target.side]!==target.id},canCompare)
        : openPair(home,ids[0]!,ids[1]!,target.side,canCompare);
      if (!next) { toast(t('对照文档已变化，保留当前阅读位置。')); return false; }
      if (inspection) {
        inspecting.current = null;
        beforeSplit();
      }
      if(!inspection) {
        setSpaceHome(undefined);
        spaceRead.current=false;
        if(!!liveTabs.views?.right!==split)beforeSplit();
      }
      tabs.publish(next);
      replacements.restore(savedReplacements);
      if (target && split && compareOpen && comparisonState[target.side] !== target.id)
        replacements.record(target.side, target.id, (docs.find(doc => doc.id === comparisonState[target.side])?.name ?? '') +
          ' → ' + (latestDocs.current.find(doc => doc.id === target.id)?.name ?? ''));
      setEditorMode('read');
      setTab(tab);
      setLeftPreference(leftOpen);
      setRightOpen(target ? false : rightOpen);
      setTemporary(false);
      if (target)
        setDocs((all) =>
          all.map((doc) =>
            doc.id === target.id ? { ...doc, lastOpened: Date.now() } : doc,
          ),
        );
      const signal = trails.resume({...saved,trails:trailsOf(next.views)}, target ? { target: target.id, ids } : undefined);
      const side = !split ? undefined : place?.side && ids[place.side === 'left' ? 0 : 1] === editing
        ? place.side : ids[0] === editing ? 'left' : 'right';
      const focus = target?.side ?? comparisonState.focus;
      const background = !!side && side !== focus;
      returningEditor.current =
        editing && kind && place && ids.includes(editing) && target?.id !== editing
          ? { id: editing, kind, generation, split, signal, place: { ...place, side, background },
              focus, replace: !!target, restoreTabFocus: background && !target &&
                !saved.places.some(visit => visit.selection) }
          : null;
      return true;
    };
  }
  const space = useDocumentSpace({
    t,
    onUnavailable: doc => {
      if (desktop && doc && !doc.filePath && supportsTextComparison(doc) && doc.fileKind !== 'text') {
        void confirmTask({ title:t('进入空间'),body:t('请先把当前文稿另存为本地 Markdown 文件。'),action:t('另存为') })
          .then(accepted => { if (accepted && liveCommand.current?.documentId === doc.id) void saveCommand(true); });
      } else toast(t(!desktop ? '文档空间需要桌面版和本地 Markdown 文件。' :
        compareOpen ? '当前栏不支持空间，请先点选有本地路径的 Markdown 文稿。' : '空间需要当前打开的本地 Markdown 文档。'));
    },
    originIds: compareOpen ? [comparisonState.left, comparisonState.right] : [activeId],
    documents: docs,
    current,
    bridge: desktop,
    closePending: closeOpen || closeBusy || closeReady,
    canSwitch: () =>
      !documentCommandBlocked() && !settingsOpen && !switchingEditor,
    retainReading: async signal => {
      // Never cover a temporary editor with the map until its draft is durable.
      const generation = openGeneration.current;
      const currentVisit = () => !signal.aborted && generation === openGeneration.current &&
        !documentCommandBlocked() && !!spaceHome;
      try {
        const settled = await settleActiveEditorInput();
        if (!currentVisit()) return false;
        const unchanged = () => currentVisit() && (!settled ||
          editorValue(settled.documentId) === settled.snapshot.value);
        return await intake.exclusive(async () => {
          const base = latestLibrary.current!;
          if (!unchanged()) return false;
          const imported = base.imported.filter(doc => doc.origin === '本地导入').map(doc =>
            settled?.documentId === doc.id && (doc.draft ?? doc.content) !== settled.snapshot.value
              ? withDocumentDraft(doc, settled.snapshot.value) : doc);
          if (settled && !imported.some(doc => doc.id === settled.documentId)) return false;
          const valid = () => unchanged() && sameReaderSnapshotInputs(base, latestLibrary.current);
          try {
            await storage.saveIfCurrent({ ...base, imported }, valid);
            if (valid()) return true;
          } catch (error) {
            if (!(error instanceof Error) || error.message !== 'library-input-changed') throw error;
          }
          // The very first reading position can arrive during an immediate
          // return. Retry once only if every other input still matches.
          const next = latestLibrary.current;
          if (!next || !unchanged() || next.positions === base.positions ||
              !sameReaderSnapshotInputs(base, { ...next, positions: base.positions })) return false;
          const stillCurrent = () => unchanged() && sameReaderSnapshotInputs(next, latestLibrary.current);
          await storage.saveIfCurrent({ ...next, imported }, stillCurrent);
          return stillCurrent();
        });
      } catch (error) {
        if (!signal.aborted) toast(t(storageFailureMessage(error)));
        return false;
      }
    },
    authority: trails.authority,
    previewDocuments:searchableDocs,
    scopeKey:libraryScopeKey,
    follow: (link,beside) => localLinkController.followPreview(link,beside),
    capture: () => captureWorkspace(),
    open: async (entryPath, to, signal, restore) => {
      if (!desktop || intake.isClosing() || closePending.current) return false;
      const generation = openGeneration.current;
      const valid = () =>
        !signal.aborted &&
        generation === openGeneration.current &&
        !intake.isClosing() &&
        !closePending.current;
      let side:'left'|'right'|'single' =
        to.pane === 'compare'
          ? 'right'
          : to.pane === 'main'
            ? 'left'
            : 'single';
      if (side!=='single') {
        const key=to.path.replaceAll('\\','/').toLowerCase();
        const doc=latestDocs.current.find(candidate=>candidate.filePath?.replaceAll('\\','/').toLowerCase()===key);
        const id=doc?.id;
        const home=spaceHome?.comparison??comparisonState;
        const paired=!!(spaceHome?spaceHome.tabSession?.right:compareOpen);
        if (paired && home[side==='right'?'left':'right']===id && home[side]!==id)
          side=side==='right'?'left':'right';
        const slot=t(side==='left'?'左栏':'右栏');
        const oldId=paired?home[side]:undefined;
        const old=oldId ? latestDocs.current.find(item=>item.id===oldId) : undefined;
        const same=!!doc && old?.id===id;
        const title=doc?.displayName||doc?.name||to.path.split(/[\\/]/).at(-1);
        const body=[slot+' · '+title,to.path,
          to.ref?.quote?.slice(0,88),
          old && !same ? t('换出')+' '+(old.displayName||old.name)+(documentHasDraft(old)?' · '+t('未保存修改仍保留'):'') : '',
        ].filter(Boolean).join('\n');
        if (!await confirmTask({title:t(same?'定位已打开的文稿':'换入工作区'),body,
          action:t(same?'定位':side==='left'?'放到左栏':'放到右栏')})) return 'cancelled' as const;
        if(!valid())return false;
      }
      const { filePath } = await requestNativeFile(desktop, {
        operation: 'space-open',
        path: entryPath,
        sourcePath: to.path,
      });
      if (!valid()) return false;
      return loadLinkedDocument(filePath, signal, valid, async (id) => {
        const doc = getLinkDocument(id);
        if (!doc || !valid()) return false;
        const ref = to.ref;
        const line = ref?.anchorLine;
        let verified: number | undefined;
        if (line !== undefined && ref?.quote) {
          const { originalLine } = await import('@/lib/space-index');
          if ((!ref.version || (doc.draft === undefined && ref.version === doc.fileVersion)) &&
            originalLine(doc.draft ?? doc.content, line) === ref.quote)
            verified = line;
        }
        if (!valid()) return false;
        const opened =
          side === 'single'
            ? await openDoc(id, side, true,false,false,undefined,{fromSpace:true})
            : await restore({ side, id });
        if (!opened) return false;
        if (!to.pane) {
          if (!spaceRead.current) setSpaceHome({activeId,tabSession,comparison:comparisonState,panels:readerSnapshot.panels});
          spaceRead.current = true;
          trails.reset();
        }
        setTemporary(false);
        if (line !== undefined && !verified)
          toast(t('原句已变化，已打开文档。'));
        else if (verified || ref?.fragment)
          setPendingLink({
            documentId: id,
            fragment: ref?.fragment ?? '',
            line: verified,
            side: side === 'single' ? undefined : side,
            citation: verified && ref ? {
              href: ref.href, occurrence: ref.occurrence, total: ref.total, label: ref.label, passage: ref.passage,
            } : undefined,
            generation: openGeneration.current,
            recordReturn: false,
          });
        return true;
      });
    },
  });
  // Opening the second pane may suspend while the comparison view mounts.
  // Restore the editor only after committing the destination and closing the map.
  useEffect(() => {
    const pending = returningEditor.current;
    if (
      !pending ||
      space.show ||
      space.reading ||
      pending.split !== compareOpen
    )
      return;
    returningEditor.current = null;
    if (
      pending.generation !== openGeneration.current ||
      intake.isClosing() ||
      closePending.current
    )
      return;
    const { place, kind, id, signal, focus, generation } = pending;
    const side = place.side;
    const displayed = side === 'left' ? comparisonState.left : side === 'right' ? comparisonState.right : current?.id;
    if (signal.aborted || displayed !== id) return;
    const resume = side
      ? compareActions.current?.resume(side, kind, place)
      : liveSpace.current.enter(kind, { resume: place });
    void resume?.then((ready) => {
      if (!ready || generation !== openGeneration.current || signal.aborted ||
          intake.isClosing() || closePending.current || activeEditorDocument() !== id) return;
      if (kind === 'source' && place.scroll && !activeSourceView()?.restore(place.scroll, signal, !pending.replace && !place.background))
        toast(t('原文位置有变化，已恢复到附近'));
      // A peer selection is restored by the reading trail. Otherwise keep
      // keyboard navigation on the active tab unless the user moved on.
      if (pending.restoreTabFocus && document.activeElement === document.body)
        document.querySelector<HTMLElement>(`.malo-tab-group[data-side="${focus}"] [data-current="true"] .malo-tab-switch`)?.focus({preventScroll:true});
      if (side) setComparisonState(previous =>
        previous[side] !== id || previous.focus === focus ? previous : { ...previous, focus });
    });
  }, [
    space.show,
    space.reading,
    compareOpen,
    comparisonState.left,
    comparisonState.right,
    setComparisonState,
    current?.id,
    intake,
    t,
    toast,
  ]);
  const localLinkController: LocalLinkController = useLocalLinks({
    bridge: desktop, getDocument: getLinkDocument, navigation: () => openGeneration.current,
    sideOfDocument: (id, preferred) => compareOpen
      ? sideForDocument(comparisonState, id, preferred === 'single' ? undefined : preferred)
      : current?.id === id ? 'single' : undefined,
    closing: () => intake.isClosing() || closePending.current,
    t, toast,
    openExisting: async (context, path) => {
      const key = path.replace(/\\/g, '/').toLowerCase();
      const target = searchableDocs.find(doc => doc.filePath?.replace(/\\/g, '/').toLowerCase() === key && !doc.unloaded && /\.(md|markdown|txt)$/i.test(doc.name));
      if (!target || !localLinkController.isCurrent(context)) return false;
      const record=trails.leave(context);
      const opened = await openDoc(target.id, context.beside ? context.side==='right'?'left':'right':context.side, true);
      if(opened)record(target.id);
      const mark = context.href.indexOf('#');
      if (opened && mark >= 0) setPendingLink({ documentId: target.id, fragment: decodeURIComponent(context.href.slice(mark + 1)), generation: openGeneration.current, recordReturn: false });
      return opened;
    },
    openInternal: async (context,path,fragment,signal)=>{
      const record=trails.leave(context);
      return loadLinkedDocument(path,signal,()=>localLinkController.isCurrent(context),async id=>{
        const opened=await openDoc(id,context.beside ? context.side==='right'?'left':'right':context.side,true);
        if(!opened)return false;
        record(id);
        if(fragment)setPendingLink({documentId:id,fragment,generation:openGeneration.current,recordReturn:false});
        return true;
      });
    },
    openAnchor: async (context, fragment) => {
      if (!localLinkController.isCurrent(context)) return false;
      if (!await openDoc(context.documentId, context.side, true)) return false;
      setPendingLink({ documentId: context.documentId, fragment, generation: openGeneration.current, recordReturn: false }); return true;
    },
    repair: async (context: LocalLinkContext, href: string) => {
      if (!localLinkController.isCurrent(context) || context.readOnly) return false;
      if (context.editorTarget) return applyEditorLink(context.editorTarget, href);
      const unchanged = () => { const doc = getLinkDocument(context.documentId); return !!doc && !doc.locked && !doc.structured && localLinkSignature(doc) === context.signature && !intake.isClosing(); };
      if (!unchanged() || !await openDoc(context.documentId, context.side, true)) return false;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!unchanged()) return false;
      await beginSource();
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!unchanged()) return false;
      const target = captureEditorLink(context.documentId, context.descriptor);
      return !!target && applyEditorLink(target, href);
    },
  });

  const readLibraryCitation = async (id: string, ref: {line:number;anchor:string;passage:string}) => {
    const generation = openGeneration.current;
    const [{ originalLine }, { isLibraryAnalysisDocument }] = await Promise.all([
      import('@/lib/space-index'),
      import('@/lib/space-library-analysis'),
    ]);
    const doc = getLinkDocument(id);
    if (!doc || !isLibraryAnalysisDocument(doc) || generation !== openGeneration.current ||
        closePending.current || intake.isClosing() || editorBusy(id) || !ref.line || !ref.anchor ||
        originalLine(editorValue(id) ?? doc.draft ?? doc.content, ref.line) !== ref.anchor) {
      toast(t('原文位置有变化，请重新选择。'));
      return false;
    }
    const side = compareOpen ? sideForDocument(comparisonState,id) ?? comparisonState.focus : 'single';
    if (!await openDoc(id, side, true)) return false;
    setTemporary(false);
    setPendingLink({ documentId: id, fragment: '', line: ref.line,
      side: side === 'single' ? undefined : side,
      citation: ref.passage ? { href: '', label: '', passage: ref.passage } : undefined,
      generation: openGeneration.current, recordReturn: false });
    return true;
  };

  const tabClose = useTabClose({
    tabs, storage, documents:docs, snapshot:()=>latestLibrary.current,
    updateSnapshot:next=>{ latestLibrary.current=next; }, setDocs, t, native:!!desktop,
    returnFromReading:space.reading?space.returnToSpace:undefined,
    blocked: () => space.show || intake.isClosing() || closePending.current || closeOpen || organizationRunning.current,
    save:saveDocument, exclusive:work => intake.exclusive(work), unresolved:hasUnresolvedSave,
    exitEditing, report:toast, changed:(empty,closed) => {
      if (closed && closed === current?.id && returnToPair) {
        void returnToPair.resume(undefined,true);
        return;
      }
      openGeneration.current++;
      if (!tabs.read().views?.right) replacements.clear();
      if (empty) { setEditorMode('read'); setRightOpen(false); setLeftOpen(true); }
    },
  });
  const previousLeft = comparisonPicker && docs.find(doc => doc.id === comparisonState.left);
  const previousRight = comparisonPicker && docs.find(doc => doc.id === comparisonState.right);
  const pickSource = comparisonPicker && compareOpen ? docs.find(doc => doc.id === comparisonState[comparisonPicker]) : current;
  if (!ready)
    return (
      <main className={`reader-loading startup-fallback theme-${resolvedTheme}`} data-theme={resolvedTheme} data-storage-state={storageStatus} aria-busy={!storageError}>
        <div className="startup-card">
          <img className="startup-logo" src={`./branding/startup/word-${resolvedTheme}.png`} width={310} height={136} alt="Malo" />
          <div className="startup-art" aria-hidden="true">
            <img className="startup-fold" src={`./branding/startup/fold-${resolvedTheme}.png`} alt="" />
            {!storageError && <div className="startup-cut"><img className="startup-face" src="./branding/startup/face.png" alt="" /></div>}
          </div>
          <div className="startup-track" aria-hidden="true"><span className="startup-fill" style={{transform:'scaleX(.68)'}} /></div>
          <p className="startup-label" role={storageError ? 'alert' : 'status'}>{t(storageError || '正在整理你的文档…')}</p>
          {storageError && <div className="startup-actions">
            <Button className="startup-action" onClick={() => window.location.reload()}>{t('重试')}</Button>
            {desktop && <Button className="startup-action" onClick={() => sendWindow('close-window')}>{t('关闭窗口')}</Button>}
          </div>}
        </div>
      </main>
    );
  const returnTasks:WorkspaceTask[] = recognitionReturns(t,openDoc);
  const report = localFolders.activeReport;
  const hideReport = () => localFolders.showReport('');
  const finishReport = () => {
    if (!report) return;
    if (nativeRetry) desktop?.postMessage('finish-import:'+report.id);
    nativeImportRetries.current.delete(report.id);
    failedFiles.current.delete(report.id);
    localFolders.forgetReport(report.id);
  };
  const retry = report && failedFiles.current.get(report.id);
  const nativeRetry = desktop && report && /^[0-9a-f]{32}$/i.test(report.id) && nativeImportRetries.current.get(report.id);
  for (const item of localFolders.reports) {
    if (item.id !== report?.id) returnTasks.push(importReturnTask(item,()=>localFolders.showReport(item.id),t));
  }
  const outputOrigin = (id:string,side:'single'|'left'|'right') =>
    t(side==='left'?'左栏':side==='right'?'右栏':'本篇')+' · '+(docs.find(doc=>doc.id===id)?.name ?? t('原稿'));
  for (const item of exportTask.suspended) {
    const {documentId,side,taskId,scope} = item.task.context;
    const format = {pdf:'PDF',html:'HTML',markdown:'Markdown',docx:'Word',epub:'EPUB',excerpts:t('批注摘录')}[item.parameters.kind];
    returnTasks.push({
      key:taskId, kind:'export', name:t('返回导出'), documentId,side,
      description:t('导出')+' '+format+' · '+t(scope.kind==='selection'?'选区':scope.kind==='chapter'?'本章':'全文'),
      rowTitle:scope.kind==='document' ? t('导出')+' '+format : undefined,
      origin:outputOrigin(documentId,side), state:t(item.failed==='stale'?'需核对':item.failed?'失败':'可继续'),
      attention:item.failed?'error':undefined, resume:()=>void exportTask.resume(item),
    });
  }
  for (const item of exportTask.repairs) {
    const {documentId,side,taskId} = item;
    returnTasks.push({key:taskId, kind:'export', name:t('返回导出'), documentId,side,
      description:t('导出'),origin:outputOrigin(documentId,side),state:t('待修复'),attention:'error',
      resume:()=>void exportTask.resumeRepair(item)});
  }
  const question = evidenceQuestion.state;
  if (question && !question.open && !question.viewingCitation) {
    const id = question.session.originDocumentId ?? question.session.evidence.materials[0]?.documentId;
    returnTasks.push({
      key:'evidence:'+question.session.id, kind:'answer', name:t('返回回答'),
      description:t('资料问答'), documentId:id, origin:docs.find(doc=>doc.id===id)?.name ?? t('资料库'),
      state:t('可继续'), resume:evidenceQuestion.show,
    });
  }
  const dismissLibrary = () => {
    pendingLibraryFocus.current='trigger';
    setLeftOpen(false);
  };
  const libraryActions = <>
    <button type="button" id="document-aux-annotations" className="malo-notes-trigger" aria-label={t('书签与批注')} aria-expanded={false}
      onClick={() => { pendingLibraryFocus.current='notes'; if (!leftVisible) setLeftOpen(true); setShowNotes(true); }}>
      <MaloIcon name="notes" /><span>{t('书签与批注')}</span>
    </button>
    {space.launch}
  </>;
  const readingStyle = {maxWidth:settings.width,fontSize:settings.fontSize,fontWeight:nativeWeight(settings.font)?400:settings.fontWeight,lineHeight:settings.lineHeight/100};
  const scaledReadingStyle = {...readingStyle,zoom:documentZoom/100};
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The entire reader is a drop target for local documents.
    <WindowActivities value={closeRegistry}>
    <WorkspaceFindProvider libraryScopeKey={libraryScopeKey} currentSide={linkSide} leftViewId={viewIds.left} rightViewId={viewIds.right} docs={searchableDocs} folders={workspace.folders} positions={positions} currentId={current?.id ?? ''} leftId={comparisonState.left} rightId={comparisonState.right} compare={compareOpen} floating t={t} onLoadLibrary={loadLibraryForFind} onOpenDocument={async (id,side)=>{const ok=await openDoc(id,side,false,true);if(ok){setTemporary(false);setRightOpen(false);}return ok;}}>
    <LocalLinksProvider controller={localLinkController} t={t}>
    <TaskSettingsNavigation.Provider value={page=>{
      if(page==='批注配色'){
        const selected=getSelection();
        if(selected?.rangeCount && !selected.isCollapsed && selected.anchorNode?.parentElement?.closest('.markdown-body,.html-reader-body'))
          colorReturn.current={range:selected.getRangeAt(0).cloneRange(),backward:selected.direction==='backward',text:selected.toString()};
        setSettingsDestination(page);setSettingsReturn(null);setEnhancementRequest(value=>value+1);setSettingsOpen(true);
      } else openTaskSettings((compareOpen?comparisonState[comparisonState.focus]:current?.id)??'image-task','image',page);
    }}><ImageOcrAvailability.Provider value={settings.localOcrEnabled && enhancementState.prepared}><SelectionAiProvider evidenceVisible={!!evidenceQuestion.state?.open} onWorkspaceOpen={()=>{if(evidenceQuestion.state?.open)evidenceQuestion.dismiss();}} returnTasks={returnTasks} viewIds={viewIds} comparison={compareOpen?comparisonState:undefined} renderReview={props=><ComparisonReader mode="ai" {...props}
      bodyStyle={readingStyle}
      initialZoom={compareOpen && props.originSide && comparisonState[props.originSide] === props.documentId
        ? paneZoom(props.originSide)
        : !compareOpen && current?.id === props.documentId
          ? documentZoom
          : comparisonState.zooms?.[props.documentId] ?? settings.zoom}
      initialLinked={compareOpen ? comparisonState.sync : undefined}
      getCurrentSource={id=>{
        const doc=latestDocs.current.find(item=>item.id===id);
        return doc && !doc.unloaded ? editorValue(id)??doc.draft??doc.content : undefined;
      }}/>} applyParagraph={applyAiParagraph} t={t} report={toast} title={id=>docs.find(doc=>doc.id===id)?.name??id} documents={docs} settingsOpen={settingsOpen&&settingsReturn?.task!=='image'} onSettings={(id,page,side)=>openTaskSettings(id,'ai',page,side)} originalEvidence={evidenceQuestion.originalActions}>
      <MarkdownImageTools t={t} recognize={openImageQuick} resolve={id=>{
        const doc=latestDocs.current.find(item=>item.id===id);
        return doc && !doc.structured && !doc.formatSource ? {source:editorValue(id)??doc.draft??doc.content,documentPath:readOnlyDocumentSource(doc).filePath,assetWritePath:doc.filePath===readOnlyDocumentSource(doc).filePath?doc.filePath:undefined,writable:!doc.locked&&!doc.unloaded&&!documentCommandBlocked()} : null;
      }} apply={applyImageReference}/>
    <SelectionToolsProvider enabled={settings.selectionToolbar && !exportDialog} onExport={exportTask.openSelection} onCopyError={toast}>
    <AnnotationWorkspaceProvider author={author} drafts={drafts} documentIds={documentIds} annotations={annotations} {...annotationCollection}
      onAskAnnotationQuotes={async notes=>{
        const {annotationExcerpts,captureExcerpts}=await import('@/lib/library-evidence-lines');
        const live=(id:string)=>editorBusy(id)?null:editorValue(id);
        const items=annotationExcerpts(notes,latestDocs.current,live);
        if(!items)return false;
        const snapshot=await captureExcerpts(items,id=>latestDocs.current.find(doc=>doc.id===id),live);
        if(!notes.every(item=>latestLibrary.current?.annotations?.some(note=>note.id===item.id&&note.documentId===item.documentId&&
          note.anchor.fingerprint===item.anchor.fingerprint&&note.anchor.start===item.anchor.start&&note.anchor.quote===item.anchor.quote)))return false;
        if(!evidenceQuestion.prepareLines(snapshot))return false;
        setRightOpen(false);return true;
      }}
      onExportAnnotationNote={exportTask.openCollection}
      onLocateAnnotation={(documentId,id)=>locateNote({id,documentId,kind:'annotations'},true)}>
    <CommentProvider t={t} submit={note=>{
      setAnnotations(previous=>previous.some(item=>item.id===note.id)?previous:[...previous,note]);
      toast(t('已添加批注'));
    }}>
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The reader accepts local file drops. */}
    <main
      ref={themeSurface}
      className={`reader-shell theme-${resolvedTheme} font-${settings.font}`}
      data-theme={resolvedTheme}
      data-reading-weight={settings.fontWeight}
      style={{'--library-width': libraryWidth + 'px'} as React.CSSProperties}
      data-collapsed={collapsed}
      data-native={!!desktop}
      data-overlay={compact && temporary}
      inert={closeReady || (closeBusy && !closeOpen)}
      onWheelCapture={() => { readingSize.current.until = 0; }}
      onKeyDownCapture={event => { readingSize.current.until = 0; if (event.currentTarget.dataset.input !== 'keyboard') event.currentTarget.dataset.input = 'keyboard'; }}
      onFocusCapture={event => {
        if (!(event.target as HTMLElement).closest('.library-panel')) clearLibrarySelection.current?.();
      }}
      onPointerDownCapture={event => {
        if (event.currentTarget.dataset.input !== 'pointer') event.currentTarget.dataset.input = 'pointer';
        readingSize.current.until = 0;
        if (!(event.target as HTMLElement).closest('.library-panel')) clearLibrarySelection.current?.();
      }}
      data-view={compareOpen ? 'compare' : 'single'}
      data-question-foreground={evidenceQuestion.state?.open && !settingsOpen ? '' : undefined}
      data-editing={editorMode === 'source' && !compareOpen}
      data-find-document={!compareOpen ? current?.id : undefined}
      data-storage-state={storageStatus}
      lang={settings.locale}
      onDragEnterCapture={event => {
        if (notice && event.dataTransfer.types.includes('Files')) clearNotice();
      }}
      onDragOver={(event) => {
        setDropMarker(null);
        if (event.dataTransfer.types.includes(DOCUMENT_DRAG_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = 'none'; return; }
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDropMarker(null);
        if (event.dataTransfer.types.includes(DOCUMENT_DRAG_MIME)) { event.stopPropagation(); invalidDropReason.current = ''; toast(t('此处不能放置资料，请选择阅读区或资料库文件夹。')); endDocumentDrag(); return; }
        if (!event.dataTransfer.types.includes('Files')) return;
        const files = Array.from(event.dataTransfer.files);
        importParent.current = '';
        setSettingsOpen(false);
        receiveFiles(files);
      }}
    >
      <header className="malo-titlebar" ref={desktop ? startDesktopNavigation : undefined} tabIndex={desktop ? -1 : undefined}
        onDoubleClick={event => {
          if (event.currentTarget.hasAttribute('data-fullscreen') && (event.target as Element).closest('.malo-grab')) sendWindow('maximize-window');
        }}>
        <div className="malo-brand">
          <ApplicationMenu t={t} busy={openingBlocked} scanBusy={!!imageQuick} onNew={() => void newDocument('')}
            onOpen={chooseDocuments} onScan={() => void openImageQuick()} onImport={restoreLibrary}
            onFullscreen={desktop ? () => sendWindow('toggle-fullscreen') : undefined} onSettings={toggleSettings} />
          <div className="malo-grab"/>
        </div>
        <WorkspaceCaption folders={workspace.folders} temporaryReading={space.reading} views={tabs.views} docs={docs} t={t} trail={trails.current}
          onGo={index => void trails.go(index)}
          onChoose={(view, side) => {
            const live = tabs.read().views;
            if (!live || groupFor(live).current === view.viewId) return;
            if (side !== 'single' && live[side]?.current === view.viewId) {
              if (editorBusy(workspaceId(live)) === 'composition') {
                toast(t('请先完成当前输入或插入操作。'));
                return;
              }
              openGeneration.current++;
              recordVisit(view.place.id);
              setComparisonState(previous => ({...previous,focus:side}));
              return;
            }
            void openDoc(view.place.id, side, false, false, false, undefined, { viewId: view.viewId });
          }}
          onClose={view => void tabClose.close(view)}
          onMove={(viewId,before) => {
            if (documentCommandBlocked()) return;
            const next = changeSession(tabs.read(),{type:'move',viewId,before},() => true);
            if (next) tabs.publish(next);
          }} />
        <WorkspaceTasks t={t}/>
        {desktop && <WindowControls bridge={desktop} theme={resolvedTheme} t={t} />}
      </header>
      <ReaderObjectPanel t={t}/>
      <aside id="document-library" className="library-panel malo-library" data-expanded={leftVisible}
        data-transient={compact} data-overlay={temporary && compact} aria-label={t('资料库')}
        onPointerDownCapture={event => {
          if (compact && !temporary && (event.target as Element).closest('.library-toggle,.malo-notes-trigger'))
            rememberReadingRange();
        }}>
        {!leftVisible && <button type="button" id="library-trigger" className="library-toggle" aria-expanded={leftVisible}
          aria-controls="document-library" aria-label={t('展开左侧文档库')}
          onClick={event => {
            if (event.detail === 0) {
              if (compact) rememberReadingRange();
              pendingLibraryFocus.current='trigger';
            }
            setLeftOpen(true);
          }} onDragEnter={event => {
            if (event.dataTransfer.types.includes(DOCUMENT_DRAG_MIME) && documentDragItems().length && !libraryHover.current)
              libraryHover.current = setTimeout(() => { libraryHover.current = undefined; setLeftOpen(true); },650);
          }} onDragLeave={() => { clearTimeout(libraryHover.current); libraryHover.current = undefined; }}>
          <MaloIcon name="expand"/>
        </button>}
        <input ref={openPicker} type="file" data-open-files aria-label={t('打开文件')}
          accept={'.md,.markdown,.txt,' + ORIGINAL_FILE_ACCEPT + ',' + FORMAT_READING_FILE_ACCEPT}
          multiple hidden onChange={event => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (files.length) receiveFiles(files);
          }}/>
        <input ref={picker} aria-label={t('选择对照文档')} type="file" accept=".md,.markdown,.txt" multiple hidden
          onChange={event => {
            const reading = readingImport.current;
            readingImport.current = null;
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (!reading || !files.length || files.some(file => !supportedFile(file.name))) {
              importParent.current = '';
              if (reading && files.length) toast(t('双篇对照当前支持 Markdown 和 TXT；此格式请使用单篇阅读。'));
              return;
            }
            void importFiles(files, reading);
          }}/>
        {!leftVisible && libraryActions}
        <div className="malo-library-layer" data-drawer-motion={animateDrawer || undefined} inert={compact && !temporary}>
          {compact && <button type="button" tabIndex={-1} aria-label={t('关闭资料库')} className="malo-library-shield" onClick={dismissLibrary}/>}
          <div className="malo-library-shelf">
            <div className="malo-library-tree" hidden={(!compact && !leftVisible) || showNotes}
              onFocusCapture={event => { lastTreeFocus.current = event.target; }}>
              <LibraryPanel collapse={<button type="button" id={leftVisible && !showNotes ? 'library-trigger' : undefined}
                className="library-toggle" aria-label={t('收起左侧文档库')} aria-controls="document-library" aria-expanded
                onClick={dismissLibrary}><MaloIcon name="collapse" /></button>}
                pendingNotes={ids=>drafts.pending(annotations).filter(item=>ids.includes(item.documentId)).length}
                onChooseMaterials={()=>{
                  setTemporary(false);
                  if(evidenceQuestion.state&&!evidenceQuestion.collection.pending)evidenceQuestion.show();
                  else setChoosingMaterials(true);
                }} clearSelectionRef={clearLibrarySelection} docs={docs} workspace={workspace} setDocs={setDocs} setWorkspace={setWorkspace} currentId={current?.id} positions={positions} onOrganize={organizeDocuments} organizationNotice={organizationNotice}
                onOpenDocuments={(ids,side)=>void openReadingDrop(ids,side,true,true)} onOpen={async id=>{if(await openDoc(id) && temporary)setTemporary(false)}}
                onOpenTarget={(id, side) => void openDoc(id, side)} openTarget={compareOpen ? comparisonState.focus : undefined}
                openContext={compareOpen ? comparisonState : undefined} onCompare={compareFromLibrary} onNew={parent => void newDocument(parent)} onImport={parent => pickDocuments(parent)}
                onRemove={async(plan,save)=>{
                  if(drafts.pending(annotations).some(item=>plan.documentIds.includes(item.documentId)))return null;
                  await intake.cancel();return removeLibraryDocuments(plan,save);
                }} onBackup={backupLibrary} onRestore={restoreLibrary} onCleanupResources={()=>void inspectLibraryResources()} open={leftVisible && !showNotes}
                onDropEnd={() => setDropMarker(null)}
                onFiles={(files, parent) => { setDropMarker(null); importParent.current = parent; receiveFiles(files); }}
                onRelink={id => void relinkLibraryDocument(id)} bridge={desktop} busy={fileSaving || closeOpen || organizationBusy} error={fileError} local={folderPanel} t={t} />
            </div>
            {showNotes
              ? <LibraryNotes isVisible={leftVisible} current={commandDocument?.id} side={compareOpen?comparisonState.focus:undefined} docs={docs} marks={marks} annotations={annotations} t={t}
                  activeThread={rightVisible && tab==='annotations' ? activeThread?.id : undefined} onCollapse={dismissLibrary}
                  onReturn={returnToLibrary} onOpen={(item, details) => void locateNote(item,details)}
                  onChange={(mark,note) => setMarks(previous => previous.flatMap(value =>
                    value.id !== mark.id || value.documentId !== mark.documentId ? [value] : note === null ? [] : [{ ...value, note }]))} />
              : leftVisible && libraryActions}
            {leftVisible && showNotes && space.launch}
          </div>
        </div>
        {!collapsed && <LibraryResize label={t('调整资料库宽度')} width={libraryWidth} commit={setLibraryWidth} />}
      </aside>
      {!isStandaloneImage(current) && <CompactFindBar/>}
      <section className="malo-paper" inert={compact && temporary} aria-label={t('读写区')} data-empty={!current}>
        <div ref={toolbarRef} data-compact={toolbarNarrow} className="reading-view-toolbar malo-tools" role="toolbar" aria-label={t('阅读视图工具')}>
          {commandDocument && <>
            {returnToPair && <button type="button" className="malo-inspect-return" disabled={fileSaving || closeOpen}
              onClick={() => { if (!documentCommandBlocked()) void returnToPair.resume(); }}>
              <MaloIcon name="back" />{t('返回对照')}
            </button>}
            <DocumentMenu key={commandSide + ':' + commandDocument.id} t={t} doc={commandDocument} docs={docs}
              side={commandSide} compact={toolbarNarrow} native={!!desktop} source={commandSource}
              busy={fileSaving || switchingEditor || closeOpen} checking={checkingFile}
              historyBusy={openingBlocked || !!commandDocument.unloaded}
              onSource={supportsTextComparison(commandDocument) && (!plainText || commandSource) ? () => {
                if (!commandSource) void beginSource(true);
                else if (compareOpen) compareActions.current?.edit(commandDocument.id);
                else void switchEditor('visual');
              } : undefined}
              onRecognize={commandDocument.recognition ? () => openRecognition(commandDocument) : undefined}
              onLock={() => void toggleDocumentLock()} onSave={as => void saveCommand(as)}
              onBackup={() => void backupLibrary()} onExport={() => void openOutput(commandDocument)} onCheck={() => void checkFileManually()}
              onHistory={() => void openPlainHistory(commandDocument)}
              onLocate={() => {
                if (desktop && commandDocument.filePath)
                  void requestNativeFile(desktop, { operation: 'show-file', path:commandDocument.filePath })
                    .catch(() => toast(t('无法打开所在位置')));
              }}>
              {/* The default Markdown toolbar already exposes the check command.
                  Keep the fallback in Document if tools were hidden or source owns the view. */}
              {supportsTextComparison(commandDocument) && !plainText && (commandSource || commandDocument.locked || !settings.formatToolbarVisible) && <>
                <MenuItem onClick={() => window.dispatchEvent(new CustomEvent('malo-check-format',{detail:{documentId:commandDocument.id}}))}>
                  <MenuGlyph name="checkpage"/>{t('检查格式')}
                </MenuItem>
                <MenuItem aria-checked={settings.formatToolbarVisible} onClick={() => setSettings(value => ({...value,formatToolbarVisible:!value.formatToolbarVisible}))}>
                  <MaloIcon name="formatMark" />{t('显示格式工具')}
                </MenuItem>
              </>}
              {(commandDocument.structured && !showingOriginal(commandDocument) || commandSource && !plainText) &&
                <ChapterMenu t={t} run={requestDocumentChapter} structured={!!commandDocument.structured}/>}
            </DocumentMenu>
            <div className="source-return-target" ref={setSourceReturnTarget}>
              {!compareOpen && editorMode === 'source' && <ReturnToBody disabled={switchingEditor} t={t} show={() => void switchEditor('visual')} />}
            </div>
            {commandDocument.structured && <div ref={setProofTools} className="malo-proof-slot"/>}
            {commandDocument.formatSource ? <output className="malo-readonly">{commandDocument.formatSource.kind.toUpperCase()} · {t('只读')}</output> :
              !showingOriginal(commandDocument) && <DocumentQuickAccess doc={commandDocument} busy={switchingEditor || (fileSaving && !!commandDocument.locked)} onLock={() => void toggleDocumentLock()} t={t} />}
          </>}
          <div className="workspace-editor-slot" ref={setComparisonEditorTarget} data-format-visible={settings.formatToolbarVisible} hidden={!!current?.structured || !!current?.formatSource}>
            {!compareOpen && <EditorCommandRow t={t} hidden={false} onTarget={setVisualToolbarTarget} controls={editorMode === 'source' ? <>

              <SourceControls settings={settings} split={sourcePreviewVisible} onSplit={() => {setSourcePreviewOpen(value => !value); setCompactSourceTab('source');}} onSettings={changes => setSettings(value => ({...value,...changes}))} onZoom={changeSourceZoom} t={t} />
            </> : null} />}
            {!compareOpen && settings.formatToolbarVisible && current && editorMode === 'read' && <BodyFormatStandby format={annotationState.selection?.format} markdown={!plainText} documentId={current.id} locked={!!current?.locked} run={name => void formatBody(name)} t={t} />}
          </div>
          <div className="workspace-view-controls malo-pair">
            <div className="comparison-tools-slot" ref={setComparisonToolbarTarget} />
            {supportsTextComparison(current) && <OperationHint label={comparisonHint} describe>
              <button type="button" role="switch" className="malo-toggle"
                aria-label={t('双文档对照')} aria-checked={compareOpen}
                onClick={() => void toggleComparison()}>
                <span>{t('对照')}</span><i aria-hidden="true" />
              </button>
            </OperationHint>}
          </div>
        </div>
      <section
        className={`workspace${compareOpen ? ' comparing' : ''}`}
      >
        <section ref={readingStage} className="reading-stage"
          data-reading-drop={dropMarker?.side ?? ''}
          onDragOverCapture={event => {
            const internal = event.dataTransfer.types.includes(DOCUMENT_DRAG_MIME);
            if (!internal && !event.dataTransfer.types.includes('Files')) return;
            event.preventDefault(); event.stopPropagation();
            let count: number;
            if (internal) {
              const items = documentDragItems(), target = documentReadingTarget(event.target);
              count = items.length;
              const scopeValid = items.length > 0 && items.length <= 2 && items.every(item => item.kind === 'doc');
              const structuredPair = items.length === 2 && items.some(item => docs.find(doc => doc.id === item.id)?.structured||docs.find(doc => doc.id === item.id)?.formatSource);
              const valid = !!target && scopeValid && !structuredPair;
              invalidDropReason.current = valid ? '' : documentCommandBlocked() || document.querySelector('dialog:modal') ? '当前操作尚未完成，请结束输入或关闭对话框后重试。' : !scopeValid ? '请拖入一篇或两篇文档。文件夹请放到资料库中。' : structuredPair ? '结构稿请使用原件与稿校对；双篇对照当前支持 Markdown 和 TXT。' : '此处不能放置资料，请选择阅读区或资料库文件夹。';
            } else {
              invalidDropReason.current = '';
              count = Array.from(event.dataTransfer.items).filter(item => item.kind === 'file').length || event.dataTransfer.files.length || 1;
            }
            // A pair opens across both panes. A single file goes to the actual
            // pane, whose width need not be half of the reading stage.
            const pane = count === 1 && (event.target as HTMLElement).closest<HTMLElement>('.compare-pane[data-side]');
            const target = pane || event.currentTarget;
            const side = invalidDropReason.current ? 'invalid' : target.dataset.side ?? 'reader';
            event.dataTransfer.dropEffect = side === 'invalid' ? 'none' : 'copy';
            const label = side === 'invalid' ? t(invalidDropReason.current) :
              internal && count === 2 ? t('松开打开两篇对照') :
              t(side === 'left' ? '左栏 · {n} 项' : side === 'right' ? '右栏 · {n} 项' : '阅读区 · {n} 项', { n: count });
            setDropMarker(old => old?.target === target && old.side === side && old.label === label ? old : { target, side, label });
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) { if (event.relatedTarget instanceof Node) invalidDropReason.current = ''; setDropMarker(null); }
          }}
          onDropCapture={event => {
            const internal = event.dataTransfer.types.includes(DOCUMENT_DRAG_MIME);
            if (!internal && !event.dataTransfer.types.includes('Files')) return;
            event.preventDefault(); event.stopPropagation();
            setDropMarker(null);
            invalidDropReason.current = '';
            const side = (event.target as HTMLElement).closest<HTMLElement>('.compare-pane')?.dataset.side as 'left' | 'right' | undefined;
            if (internal) {
              try {
                const items = readDocumentDrag(event.dataTransfer, item => item.kind === 'doc' ? latestDocs.current.some(doc => doc.id === item.id) : !!latestLibrary.current?.workspace?.folders.some(folder => folder.id === item.id), true);
                if (documentCommandBlocked() || document.querySelector('dialog:modal')) { toast(t('当前操作尚未完成，请结束输入或关闭对话框后重试。')); return; }
                const target = documentReadingTarget(event.target);
                if (!target || !items.length || items.length > 2 || items.some(item => item.kind !== 'doc')) {
                  toast(t('请拖入一篇或两篇文档。文件夹请放到资料库中。')); return;
                }
                void openReadingDrop(items.map(item => item.id), target === 'reader' ? undefined : target, true);
              } catch (error) { toast(t(error instanceof Error ? error.message : '拖拽来源已失效，请重新拖动。')); }
              finally { endDocumentDrag(); }
              return;
            }
            const files = Array.from(event.dataTransfer.files);
            importParent.current = '';
            receiveFiles(files,{side});
          }}>
          <BodyFindRegistration elementRef={editorMode==='visual' ? visualReader : reader} documentId={current?.id ?? ''} version={editorMode==='visual' ? source : rendered} enabled={!current?.structured && !current?.formatSource && !compareOpen && (editorMode!=='source' || sourcePreviewVisible)} beforeReveal={()=>sourceSync.beforeReveal('reader')}/>
          <LoadingIndicator pending={!!openingTask.pending || !!loadingLocal || (!compareOpen && (!!editorTask.pending || bodyActivationPending || previewState.pending))}
            label={openingTask.pending?.label ?? (loadingLocal ? t('正在读取本地文档…') : editorTask.pending?.label ?? (bodyActivationPending ? t('正在准备正文编辑…') : t('正在更新长文预览，可继续编辑…')))}
            scopeKey={openingTask.pending ? `open:${openingTask.pending.token}` : loadingLocal ? `local:${localLoadGeneration.current}` : editorTask.pending ? `edit:${editorTask.pending.token}` : `${current?.id ?? ''}:${bodyActivationPending ? 'body' : 'preview'}`} />
          {fileError && <div className="editor-error" role="alert">{fileError}<Button variant="ghost" onClick={() => setFileError('')}>{t('关闭')}</Button></div>}
          {recognitionError&&!recognitionTarget&&<div className="editor-error" role="alert">{recognitionError}<Button variant="ghost" onClick={()=>setRecognitionError('')}>{t('关闭')}</Button></div>}
          {(intakeState.activity==='importing'||intakeState.activity==='saving-original')&&<aside className="document-resource-notice"><span><strong>{t(intakeState.activity==='importing'?'正在读入原件…':'正在保存原件…')}</strong><small>{t('原件保存到资料库，识别由你主动开始。')}</small></span><Button variant="outline" disabled={intakeState.activity==='saving-original'} onClick={()=>void cancelRecognition()}>{t('取消读入')}</Button></aside>}
          {!compareOpen&&current?.recognition&&<DocumentRecognitionNotice doc={current} state={intakeState} busy={fileSaving||closeOpen||intakeState.activity!=='idle'} onOpen={()=>openRecognition(current)} onNew={()=>openRecognition(current,'new')} onCancel={()=>void cancelRecognition()} onApply={()=>void applyRecognition(current)} onCopy={()=>void copyRecognition(current)} t={t}/>}
          {exportRepair && repairDocument && <ExportRepairNotice name={repairDocument.name} side={compareOpen ? t(comparisonState.left === repairDocument.id ? '左侧' : '右侧') : undefined} issues={exportRepair.issues} message={exportRepair.message} onLocate={(source, location) => void exportTask.locate(source, location)} onLocateStructured={issue => void exportTask.locateStructured(issue)} onResume={() => void openOutput(repairDocument)} onEnd={() => exportTask.end()} t={t} />}
          {!compareOpen && current && renderFileNotice(current)}
          {!compareOpen && readerVisible && <DocumentResourceNotice resources={imageResources} t={t} />}
          {!compareOpen && current?.formatSource && <Suspense fallback={<LoadingIndicator pending label={t('正在准备只读资料…')} scopeKey={current.id}/>}>
            <HtmlLibraryWorkspace revealAnnotation={noteRequest?.kind==='annotations' && noteRequest.documentId===current.id || rightOpen && tab==='annotations'} key={current.id} doc={current} storage={storage} t={t}
              annotations={annotations} onAnnotationsChange={setAnnotations} onAnnotationState={setHtmlAnnotationState}
              onReadingBridge={registerHtmlBridge} onQuestionSelection={(selection, anchorId) => void evidenceQuestion.prepareHtml(selection, anchorId)}
              onOpenDocxOriginal={desktop ? () => openOfficeOriginal(current) : undefined}
              onResourceCommit={(update, signal) => commitHtmlResources(current.id, update, signal)}
              bodyStyle={scaledReadingStyle}
              onPosition={position => {
                const base = latestLibrary.current!, live = base.imported.find(doc => doc.id === current.id);
                if (!live?.formatSource || live.formatSource.source.byteVersion !== position.byteVersion || JSON.stringify(live.formatSource.position) === JSON.stringify(position)) return;
                const next = { ...live, formatSource: { ...live.formatSource, position } };
                latestLibrary.current = { ...base, imported: base.imported.map(doc => doc.id === live.id ? next : doc) };
                setDocs(existing => existing.map(doc => doc.id === live.id ? { ...doc, formatSource: next.formatSource } : doc));
              }}/>
          </Suspense>}
          {!compareOpen && current && !current.structured && !current.formatSource && <MarkdownFormatReview key={current.id} doc={current} onSave={saveReviewChanges} nativeSave={!!desktop} unavailable={fileSaving || switchingEditor} onSource={() => editorController.enter('source')} t={t} />}
          {!compareOpen && current?.structured && <Suspense fallback={<LoadingIndicator pending label={t('正在准备校订资料…')} scopeKey={current.id} />}>
            <StructuredLibraryWorkspace inspecting={!!returnToPair} tools={proofTools} saveControl={renderSave(current)}
              onRecognize={current.recognition ? pageIndex => openRecognition(current,'new',{pageIndex}) : undefined}
              key={current.id+':'+recognitionDraftEpoch+':'+(current.recognition?.accepted.map(page=>page.id).join(',')??'')} doc={current} storage={storage} locked={!!current.locked || !!resourceCleanup || !!externalSources.state || !!complexIntake.state || fileSaving || closeOpen || closeBusy || closeReady} t={t}
              onManageSource={sourceId=>void externalSources.open(current.id,sourceId)}
              onImportComplex={current.recognition?()=>void complexIntake.open(current.id):undefined}
              onRestoreVersion={version => restoreStructuredVersion(current.id, version)}
              onRecognizeRegion={(pageIndex,value)=>openRecognition(current,'new',{pageIndex,value})}
              bodyStyle={scaledReadingStyle}
              onViewChange={view=>{const base=latestLibrary.current!,live=base.imported.find(doc=>doc.id===view.materialId);if(!live?.structured||JSON.stringify(live.structuredView)===JSON.stringify(view))return;const next={...live,structuredView:structuredClone(view)};latestLibrary.current={...base,imported:base.imported.map(doc=>doc.id===live.id?next:doc)};setDocs(existing=>existing.map(doc=>doc.id===live.id?next:doc));}}
              onChange={snapshot => {const base=latestLibrary.current!,live=base.imported.find(doc=>doc.id===current.id)!;const next=withStructuredWorking(live,snapshot,Date.now());latestLibrary.current={...base,imported:base.imported.map(doc=>doc.id===current.id?next:doc)};setDocs(existing=>existing.map(doc=>doc.id===current.id?next:doc));}}
              onSave={async () => { if (!await saveDocument(false,current)) throw new Error('structured-library-save-failed'); }} />
          </Suspense>}
          {!compareOpen && sourcePreviewVisible && source.length > 400000 && <output className="source-map-status">{t('大文档：选区使用块级定位')}</output>}
          {previewState.error && <div className="editor-error" role="alert">{t('预览生成失败，原文和草稿仍保留。')}<Button onClick={previewState.retry}>{t('重试')}</Button></div>}
          {compareOpen && [comparisonState.left,comparisonState.right].every(id=>supportsTextComparison(docs.find(doc=>doc.id===id))) && <ComparisonReader
            holdStartup={holdStartup}
            onVisit={recordVisit} onSourceSide={setComparisonSource} renderSave={renderSave} noteRequest={noteRequest} onNoteLocated={() => setNoteRequest(null)}
            onNoteCitation={(href, view, side, origin) => {
              const pane = view.closest<HTMLElement>('.compare-pane');
              void evidenceQuestion.followNoteCitation(href, view, {
                origin,
                open: id => openDoc(id, side),
                viewFor: id => pane?.isConnected && pane.dataset.side === side &&
                  pane.dataset.linkDocument === id && pane.dataset.editing === 'false' &&
                  pane.dataset.active === 'true'
                  ? pane.querySelector<HTMLElement>('.compare-scroll:not([hidden]):not([data-preview-pending])') : null,
              });
            }}
            viewIds={viewIds} paneZoom={paneZoom} changeZoom={changeZoom} onSourceZoom={changeSourceZoom} onSwap={swapComparison}
            renderDocumentAi={(doc,side)=><AiDocumentButton documentId={doc.id} side={side} t={t} capture={()=>captureWholeDocument(doc,side)}/>}
            onFoldNotice={showFoldNotice} onFeedback={toast} onSaveChanges={saveReviewChanges} nativeSave={!!desktop}
            onAnnotationExcerpt={(doc,ids)=>void openOutput(doc,ids)} fileBusy={fileSaving}
            editorRowTarget={comparisonEditorTarget} sourceReturnTarget={sourceReturnTarget} renderFileNotice={renderFileNotice}
            onSettings={patch => setSettings(value => ({...value, ...patch}))} toolbarTarget={comparisonToolbarTarget} onInsertImage={desktop ? importImage : undefined}
            replacements={replacements.records} onUndoReplacement={undoReplacement} ref={compareActions} navigation={paneNavigation} onResume={()=>setResumeAt(null)} resumeAt={resumeAt}
            docs={docs} settings={renderedSettings} annotations={annotations} marks={marks} setAnnotations={setAnnotations} setMarks={setMarks} t={t}
            onHighlightColor={highlightColor => setSettings(previous => ({...previous,highlightColor}))} state={comparisonState} onPickSide={setComparisonPicker} onChange={setComparisonState} onClose={exitComparison} onDocumentChange={(id,value) => setDocs(existing=>existing.map(doc=>doc.id===id?withDocumentDraft(doc,value):doc))} onProgress={(id, position) => setPositions(previous => ({ ...previous, [id]: position }))}
            />}
          {!compareOpen && sourcePreviewVisible && sourceCompact && <div className="source-compact-tabs" role="tablist" aria-label={t('源码与预览')}>
            <button role="tab" aria-selected={compactSourceTab === 'source'} onClick={() => setCompactSourceTab('source')}>{t('源码')}</button><button role="tab" aria-selected={compactSourceTab === 'preview'} onClick={() => setCompactSourceTab('preview')}>{t('预览')}</button>
          </div>}
          <div ref={sourcePanels} className={`document-panels mode-${sourcePreviewVisible ? 'split' : editorMode === 'source' ? 'edit' : editorMode}${sourceStacked ? ' source-stacked' : ''}${sourcePreviewVisible && sourceCompact ? ' source-compact' : ''}`} data-source-tab={compactSourceTab} hidden={compareOpen || !!current?.structured || !!current?.formatSource} style={sourcePreviewVisible && !sourceCompact ? { display: compareOpen || current?.structured || current?.formatSource ? 'none' : 'grid', gridTemplateColumns: sourceStacked ? 'minmax(0,1fr)' : `minmax(0, ${splitRatio}fr) 12px minmax(0, ${100 - splitRatio}fr)`, gridTemplateRows: sourceStacked ? `minmax(0, ${splitRatio}fr) 12px minmax(0, ${100 - splitRatio}fr)` : 'minmax(0,1fr)' } : undefined}>
          {current && editorLoaded && !compareOpen && editorMode === 'source' && <div className="editor-host"><Suspense fallback={<LoadingIndicator pending label={t('正在准备源码编辑…')} scopeKey={`source-mount:${current.id}`} />}>
            <MarkdownEditor markdownEnabled={!plainText} assetRoot={documentAssetRoot(current)} toolbarTarget={settings.formatToolbarVisible ? visualToolbarTarget : null} initialLine={sourceEntryLine} onSelection={sourceSelection.onSelection} ref={editorActions} zoom={settings.sourceZoom} wrap={settings.sourceWrap} onZoom={changeSourceZoom} onInsertImage={desktop ? importImage : undefined} documentId={current.id} documentIds={docs.map(doc => doc.id)} locked={!!current.locked} active={!compareOpen && (editorMode === 'source')} label={t('Markdown 源码')} value={source} t={t}
              onChange={(value, id) => setDocs(existing => existing.map(doc => doc.id === id ? withDocumentDraft(doc, value) : doc))} />
          </Suspense></div>}
          {sourcePreviewVisible && !sourceCompact && <SplitDivider appearance="source" horizontal={sourceStacked} value={splitRatio} onChange={setSplitRatio} label={t(sourceStacked ? '调整源码与预览高度' : '调整源码与预览宽度')} />}
          {current && visualLoaded && !compareOpen && editorMode === 'visual' && <div className="read-viewport visual-viewport"><div ref={visualReader} onScroll={onReaderScroll} className="reader-scroll visual-scroll" hidden={editorMode !== 'visual'}><Suspense fallback={<LoadingIndicator pending label={t('正在准备正文编辑…')} scopeKey={`visual-mount:${current.id}`} />}>
            <AiDocumentSummary id={current.id} source={source} t={t}/><VisualEditor markdownEnabled={!plainText} onOutline={toc => setVisualOutline({id:current.id,toc})} onInsertImage={desktop ? importImage : undefined} toolbarTarget={settings.formatToolbarVisible ? visualToolbarTarget : null} viewport={editingViewport} documentId={current.id} value={source} savedValue={current.content} active={!compareOpen && editorMode === 'visual' && !closeOpen && !closeReady} dark={isDarkTheme(resolvedTheme)} assetRoot={documentAssetRoot(current)} imageDocumentPath={readOnlyDocumentSource(current).filePath} t={t}
              onOpenThread={openThread} onAnnotationNavigation={noteRequest || rightVisible && tab === 'annotations' ? setVisualNavigation : undefined}
              setAnnotations={setAnnotations} annotations={annotations} colors={settings.annotationColors} selectionRequest={selectionRequest} highlightColor={settings.highlightColor} onHighlightColor={highlightColor => setSettings(previous => ({...previous, highlightColor}))} locked={!!current.locked}
              onComment={(anchor, note) => { setAnnotations(previous => [...previous, {id:crypto.randomUUID(), documentId:current.id, anchor, color:'yellow', note, noteOrigin:'ai',kind:'comment', createdAt:Date.now()}]); setRightOpen(true); setTab('annotations'); }}
              style={scaledReadingStyle}
              onChange={(value, id) => setDocs(existing => existing.map(doc => doc.id === id ? withDocumentDraft(doc, value) : doc))} />
          </Suspense></div></div>}
          {current ? (
            <div className="read-viewport" hidden={(editorMode === 'source' && !sourcePreviewOpen) || editorMode === 'visual'}>{sourcePreviewVisible && <SourcePreviewHeader pending={previewState.pending} visible={!sourceCompact || compactSourceTab === 'preview'} t={t} sync={settings.sourceSync} toggle={() => setSettings(value => ({...value,sourceSync:!value.sourceSync}))} close={() => { setSourcePreviewOpen(false); setCompactSourceTab('source'); }} />}<div ref={reader} className="reader-scroll" data-link-document={current?.id} data-preview-pending={previewState.pending?'':undefined} data-link-view="body" onScroll={onReaderScroll} hidden={(editorMode === 'source' && !sourcePreviewOpen) || editorMode === 'visual'}>
              <AiDocumentSummary id={current.id} source={source} t={t}/>
              <article
                {...bodyActivation}
                role="textbox"
                aria-readonly={sourcePreviewVisible || !!current.locked}
                data-plain-text={plainText ? '' : undefined}
                data-empty-hint={!source && !current.unloaded && !current.locked ? t('空文件，点击此处开始输入') : undefined}
                tabIndex={0}
                aria-label={t(sourcePreviewVisible ? '只读预览' : '正文')}
                className={`markdown-body${source.length > 100000 ? ' long-document' : ''}`}
                lang="und"
                style={scaledReadingStyle}
                dangerouslySetInnerHTML={markup}
              />
              {!!rendered && <ReadingEnd t={t} />}
            </div></div>
          ) : (
            <div className="malo-blank">
              <div className="malo-empty-actions">
                <button type="button" disabled={openingBlocked} onClick={chooseDocuments}>
                  <MaloIcon name="open" size={18} />{t('打开文件')}
                </button>
                <button type="button" disabled={openingBlocked} onClick={() => void newDocument('')}>
                  <MaloIcon name="newFile" size={18} />{t('新建文档')}
                </button>
                <span>{t('也可以将文件拖到这里')}</span>
              </div>
              {!!tabs.waiting?.length && <div className="malo-survivors">
                <strong>{t('选择要恢复的文档')}</strong>
                {tabs.waiting.map(view => {
                  const item = docs.find(doc => doc.id === view.place.id);
                  return item && <button key={view.viewId} type="button"
                    onClick={() => void openDoc(item.id,undefined,false,false,false,undefined,{viewId:view.viewId})}>
                    {item.displayName || item.name} · {documentSourceLabel(item,docs,t)}
                  </button>;
                })}
              </div>}
            </div>
          )}
          </div>
          {!compareOpen && current?.formatSource && <footer className="reading-status-bar malo-edges special-footer">
            <FindHere id={current.id} t={t}/>
            {current.formatSource.kind !== 'epub' && <button type="button" aria-expanded={rightVisible && tab === 'annotations'}
              onClick={()=>{setActiveThread(null);setTab('annotations');setRightOpen(value=>!(value && tab==='annotations'));}}>
              <MaloIcon name="annotation"/>{t('批注')}
            </button>}
          </footer>}
          {!compareOpen && current && !current.structured && !current.formatSource && <>
            <ReadingBar toc={toc} id={current.id} bookmarkReason={editorMode !== 'read' ? undefined : previewState.error ? t('预览生成失败，原文和草稿仍保留。') : previewState.pending ? t('正在生成预览…') : undefined} marks={marks} setMarks={setMarks} onBookmark={addMark} onLocate={locateMark}
              ai={<AiDocumentButton documentId={current.id} t={t} capture={()=>captureWholeDocument(current)}/>}
              save={renderSave(current)} t={t} title={toc[activeTocIndex]?.title ?? current.name}
              source={editorMode === 'source'} zoom={editorMode === 'source' ? settings.sourceZoom : documentZoom}
              onZoom={editorMode === 'source' ? changeSourceZoom : changeZoom}
              onProgress={value => {
                const view = editorMode === 'source' && (!sourceCompact || !sourcePreviewVisible || compactSourceTab === 'source') ? editorActions.current?.scroller()
                  : editorMode === 'visual' ? visualReader.current : reader.current;
                if (!view) return;
                restoringDocument.current = false;
                readingViewport.current = null;
                setResumeAt(null);
                cancelReadingNavigation(view);
                view.scrollTop = Math.max(0,view.scrollHeight - view.clientHeight) * value / 100;
              }} />
            {editorMode !== 'source' && <ChapterRail toc={toc} activeId={activeHeading} label={t('章节跳转')}
              outlineId="reading-progress-outline" panelId="reading-context" title={t('本文目录')}
              open={rightVisible && tab === 'toc'} onOutline={toggleRightPanel} onJump={id => chooseChapter(editorMode === 'visual' ? visualReader.current : reader.current, () => jumpHeading(id))}/>}
          </>}
        </section>
        <FloatingPanel id="reading-context" open={rightVisible && !compareOpen && !!current && !isStandaloneImage(current)}
          onClose={() => setRightOpen(false)} onAfterClose={()=>setActiveThread(null)}
          title={tab === 'toc' ? <OutlineTitle toc={toc} name={current?.name ?? ''} label={t('本文目录')} text={t('目录')}/> : t(tab === 'annotations' ? '批注' : '书签')}
          headerActions={tab === 'toc' && <ChapterMenu t={t} run={requestDocumentChapter} structured={!!current?.structured} disabled={!toc.length}/>}
          subtitle={tab === 'toc' || thread ? undefined : current?.name} anchorId={tab === 'toc' ? 'reading-progress-outline' : undefined}
          scopeRef={tab === 'toc' ? undefined : readingStage}
          placement={tab === 'toc' ? 'inline' : thread ? 'thread' : 'vertical'} side={tab === 'toc' ? 'center' : 'right'} maxHeight={610}
          width={tab === 'toc' ? 255 : thread ? 265 : 285}
          className={tab === 'toc' ? 'context-panel malo-outline-panel' : thread ? 'context-panel malo-thread' : 'context-panel'}
          closeLabel={t(tab === 'toc' ? '关闭目录' : tab === 'annotations' ? '关闭批注' : '关闭书签')}>
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as typeof tab)}
            className="h-full"
          >
            <TabsContent value="toc" className="context-content">
              {current && !compareOpen && <ChapterOutline key={current.id} t={t} toc={toc} activeIndex={activeTocIndex}
                open={rightVisible && tab === 'toc'} scope={chapterScope(current.id,'single:body')}
                onJump={index=>chooseChapter(editorMode==='visual' ? visualReader.current : reader.current,()=>jumpHeading(toc[index].id))}/>}
            </TabsContent>
            <TabsContent value="bookmarks" className="context-content">
              <div className="context-title">
                <strong>{t('本篇书签')}</strong>
              </div>
              <Button variant="ghost" onClick={addMark}><BookmarkPlus />{t('添加书签')}</Button>
              <div className="bookmark-list">
                {currentMarks.length ? (
                  currentMarks.sort((a,b)=>b.createdAt-a.createdAt).map((mark) => (
                    <div className="bookmark-card" key={mark.id}>
                      <button
                        title={[mark.heading,mark.anchor?.quote].filter(Boolean).join(' · ')}
                        onClick={() => locateMark(mark)}
                      >
                        <strong>{mark.heading}</strong>
                        <small>
                          {mark.percent}% ·{' '}
                          {timeLabel(mark.createdAt, settings.locale)}
                        </small>
                      </button>
                      <textarea
                        value={mark.note}
                        onChange={(event) =>
                          setMarks((existing) =>
                            existing.map((item) =>
                              item.id === mark.id
                                ? { ...item, note: event.target.value }
                                : item,
                            ),
                          )
                        }
                        placeholder={t('给书签写一句备注…')}
                      />
                      <DeleteIconButton className="mark-delete" label={t('删除书签')} onClick={() => setMarks(existing => existing.filter(item => item.id !== mark.id))}/>
                    </div>
                  ))
                ) : (
                  <div className="context-empty">
                    <BookmarkPlus />
                    <span>{t('按 B 或点击“书签”记录当前位置')}</span>
                  </div>
                )}
              </div>
            </TabsContent>
            <TabsContent value="annotations" className="context-content">
              <AnnotationPanel documentId={current?.id ?? ''} onExcerpt={current && !current.structured && (!current.formatSource || current.formatSource.kind==='html') ? ids => void openOutput(current, ids) : undefined} custom={settings.annotationColors} items={annotations.filter(item => item.documentId === current?.id)} unresolved={current?.formatSource?htmlAnnotationTarget?.unresolved??new Set(annotations.filter(item=>item.documentId===current.id).map(item=>item.id)):annotationTarget?.unresolved ?? new Set()}
                thread={thread} onSeeAll={()=>setActiveThread(null)} focusItem={activeThread} onRelink={annotationTarget?.relink}
                onJump={current?.formatSource?id=>htmlAnnotationTarget?.jump(id):annotationTarget?.jump} t={t} onChange={(id, changes) => setAnnotations(existing => changes ? existing.map(item => item.id === id ? { ...item, ...changes } : item) : existing.filter(item => item.id !== id))} />
            </TabsContent>
          </Tabs>
        </FloatingPanel>
      </section>
      </section>
      {tabClose.dialog}
      {comparisonPicker && tabs.views && pickSource && <ComparisonPicker current={pickSource} views={tabs.views}
        side={comparisonPicker} docs={docs} t={t}
        previous={previousLeft && previousRight ? {left:previousLeft, right:previousRight} : undefined}
        onSelect={(id,same) => openDoc(id,comparisonPicker,false,false,same,undefined,{keepFocus:!compareOpen})}
        onCancel={() => setComparisonPicker(null)}
        onResume={() => {
          setComparisonPicker(null);
          void openReadingDrop([comparisonState.left,comparisonState.right],comparisonState.focus,false,false,true);
        }}
        onPick={() => {
          setComparisonPicker(null);
          pickDocuments('',comparisonPicker);
        }} />}
      {storageError && <div className="storage-error" role="alert">{t(storageError)}{ready && <Button variant="outline" onClick={backupLibrary}>{t('创建备份')}</Button>}</div>}
      {space.content}
      {waitingForClose && <DialogFrame title={t(checkingSave ? '正在核对保存结果' : '正在等待保存')} closeLabel="" initialFocus="[data-stay]"
        dismissOnBackdrop={false} onClose={stopWaiting} className="malo-close-tab"
        actions={<Button data-stay onClick={stopWaiting}>{t('取消关闭')}</Button>}>
        <p>{t(checkingSave ? '取消关闭后仍会继续核对，不会重复写入文件。' : '正在写入文件。取消关闭不会撤销这次保存。')}</p>
      </DialogFrame>}
      {closeBusy && !closeOpen && !closeReady && !!closeActivities.length &&
        <DialogFrame title={t('等待任务完成')} busy closeLabel="" onClose={()=>{}} actions={null}>
          {closeActivities.map((job,index)=><p key={index}>{job.name} · {docs.find(item=>item.id===job.documentId)?.name} {job.state}</p>)}
        </DialogFrame>}
      {closeOpen && <UnsavedDialog documents={closeDocuments} native={!!desktop}
          activities={closeActivities} notes={closeNotes} library={docs}
          origin={doc=>space.reading && space.originIds?.includes(doc.id) ? t('进入空间前') : compareOpen && comparisonState.left===doc.id && comparisonState.right===doc.id ? t('两栏') :
            compareOpen && comparisonState.left===doc.id ? t('左栏') : compareOpen && comparisonState.right===doc.id ? t('右栏')
            : current?.id===doc.id ? t('本篇') : t('后台文档')} progress={closeProgress} wait={closeSaveState?.wait}
          busy={closeBusy || fileSaving} error={fileError} onChoose={choice => void chooseClose(choice)} t={t}
          recovery={closeTarget && closeRecovery ? { documentId: closeTarget.id, ...closeRecovery } : null}
          verificationRequired={!!closeSaveState?.error && saveNeedsVerification(closeSaveState)} onRecover={request => void handleSaveRecovery(request)} />}
      {comparison && <FileComparison {...comparison} t={t} />}
      {plainHistoryTarget && <Suspense fallback={null}><PlainVersionHistory key={plainHistoryTarget.document.id} doc={docs.find(doc => doc.id === plainHistoryTarget.document.id) ?? plainHistoryTarget.document} scopeLabel={plainHistoryTarget.side === 'single' ? undefined : t(plainHistoryTarget.side === 'left' ? '左侧' : '右侧')} onRestoreCopy={restorePlainVersion} onClose={() => setPlainHistoryTarget(null)} t={t} /></Suspense>}
      {media && <MediaViewer imageDocumentPath={current ? readOnlyDocumentSource(current).filePath : undefined} documentId={current?.id} media={media} onClose={() => setMedia(null)} t={t} />}
      {choosingMaterials&&<Suspense fallback={null}><LibraryEvidencePicker documents={docs} t={t}
        panes={compareOpen?[comparisonState.left,comparisonState.right]:current?[current.id]:[]}
        visible={!settingsOpen} onClose={()=>{setChoosingMaterials(false);if(evidenceQuestion.collection.pending)evidenceQuestion.show();}}
        onSetup={()=>{setSettingsDestination('AI 服务');setSettingsReturn(null);setEnhancementRequest(value=>value+1);setSettingsOpen(true);}}
        onPreview={choice=>{if(!evidenceQuestion.prepareLines(choice))return false; setChoosingMaterials(false);return true;}}/></Suspense>}
      {evidenceQuestion.state&&<Suspense fallback={null}><SelectionAiQuestionPanel onEnd={()=>evidenceQuestion.end()} onChooseMaterials={()=>setChoosingMaterials(true)} scopeRef={readingStage} session={evidenceQuestion.state.session} localSources={evidenceQuestion.state.captured} evidenceCollection={evidenceQuestion.collection} open={evidenceQuestion.state.open&&!settingsOpen} t={t} currentVersion={evidenceQuestion.currentVersion} onLocate={evidenceQuestion.locate} onSaveNote={evidenceQuestion.saveNote} originalMetadata={evidenceQuestion.state.originalMetadata} currentMetadata={evidenceQuestion.currentMetadata} onApplyMetadata={evidenceQuestion.applyMetadata} onExportExtractionCsv={evidenceQuestion.exportExtractionCsv} onReviewedExtraction={input=>evidenceQuestion.saveNote({request:input.request,markdown:input.output.markdown},t('字段提取核对笔记.md'))} onSettings={id=>openTaskSettings(id,'ai')} onDismiss={evidenceQuestion.dismiss} onReturnFromCitation={evidenceQuestion.state.viewingCitation && !settingsOpen ? evidenceQuestion.backToAnswer : undefined}/></Suspense>}
      {report && <ImportTaskDialog key={report.id} result={report} documents={docs} t={t}
        busy={intakeState.activity!=='idle' || closeOpen || fileSaving} hide={hideReport} finish={finishReport}
        onOpen={async id=>{ if (await openDoc(id)) { hideReport();setTemporary(false); } }}
        onOpenFolder={id=>{
          if (!workspace.roots.some(root=>root.id===id) && !workspace.folders.some(folder=>folder.id===id)) {
            toast(t('对应资料已移除，结果记录保留。'));return;
          }
          setWorkspace(value=>({...value,expanded:[...new Set([...value.expanded,'library','local',id])]}));
          hideReport();setShowNotes(false);setLeftOpen(true);
          requestAnimationFrame(()=>{
            const row = document.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(id)}"]`);
            row?.scrollIntoView({block:'nearest'});row?.focus({preventScroll:true});
          });
        }}
        onRetry={retry ? ()=>{
          if (retry.parent && !workspace.folders.some(folder=>folder.id===retry.parent)) {
            toast(t('原文件夹已变化，无法安全整理或撤销。'));return;
          }
          if (!failedFiles.current.has(report.id) || intake.isClosing()) return;
          finishReport();importParent.current=retry.parent;receiveFiles(retry.files);
        } : nativeRetry ? ()=>{
          if (nativeRetry.parent && !workspace.folders.some(folder=>folder.id===nativeRetry.parent)) {
            toast(t('原文件夹已变化，无法安全整理或撤销。'));return;
          }
          if (intake.isClosing() || !nativeImportRetries.current.has(report.id)) return;
          desktop?.postMessage('retry-import:'+report.id);
        } : undefined}/>}
      {exportTask.dialogs.map(item => <Suspense fallback={null} key={item.context.taskId}>
        <ExportDialog suspended={item !== exportDialog}
          onSuspend={(parameters,failed)=>exportTask.suspend(item.context.taskId,parameters,failed)}
          context={item.context} prepareHtmlSource={prepareHtmlSource}
          structuredResources={item.structuredResources}
          sourceDocument={item.collection ? collectionSource(item.doc,item.collection,annotations,docs) : docs.find(doc => doc.id === item.doc.id)}
          pendingNotes={item===exportDialog && drafts.pending(annotations).some(entry=>entry.documentId===item.doc.id)}
          sourceLabel={item.sourceLabel} selectionExpired={item.selectionExpired} retainedSelection={!!item.previousSelection && !item.selectionExpired}
          onRange={item.collection || item.parameters?.annotationIds ? undefined :
            (parameters,range,signal)=>exportTask.changeRange(item.context.taskId, parameters, range, signal)}
          onRefresh={item.collection?undefined:(parameters, signal) => exportTask.refresh(item.context.taskId, parameters, signal)}
          side={item.context.side === 'single' ? undefined : t(item.context.side === 'left' ? '左侧' : '右侧')} scopeDescription={item.section?.description} preparationError={item.message}
          doc={item.doc} initialParameters={item.parameters}
          occupiedPaths={docs.flatMap(doc => doc.filePath ? [doc.filePath] : [])}
          annotations={item.section || item.collection ? [] : annotations} marks={item.section || item.collection ? [] : marks} bridge={desktop}
          onRepair={(parameters, issues) => void exportTask.returnToRepair(item.context.taskId, parameters, issues)}
          onSuccess={parameters=>exportTask.rememberSuccess(item.context.taskId,parameters)}
          onClose={() => exportTask.end(item.context.taskId)} t={t} />
      </Suspense>)}
      {!current?.formatSource && !compareOpen && (editorMode === 'read' || sourcePreviewVisible) && annotationState.selection && annotationState.selection.documentId === current?.id && <SelectionBubble retainedRange={annotationState.retainedRange} className="annotation-toolbar" label={t('添加高亮')}>
        <SelectionCopyButton key={current.id} t={t} copy={()=>copyReadingSelection(annotationState.selection!.anchor.quote,annotationState.retainedRange)}/>
        <SelectionAnnotations documentId={current.id} anchor={annotationState.selection.anchor} canClear={annotationState.coverage.any} appliedColor={annotationState.coverage.color} undoLabel={annotationState.undoLabel} onUndo={annotationState.undoHighlight} color={settings.highlightColor} colors={settings.annotationColors} t={t} onColor={highlightColor => setSettings(previous => ({...previous,highlightColor}))}
          onHighlight={(color,mode)=>annotationState.highlight(color,undefined,mode)}
        />
        <AiSelectionButton documentId={current.id} t={t}
          onQuestion={editorMode === 'read' && current.origin === '本地导入' && !current.structured && !current.formatSource
            ? anchorId => { const selected = annotationState.selection; if (selected) void evidenceQuestion.prepare({documentId: selected.documentId, anchor: selected.anchor, anchorId}); }
            : undefined} capture={()=>{
          const selected=annotationState.selection;
          return selected?captureReadingAiTarget({documentId:current.id,text:selected.anchor.quote,anchor:selected.anchor,version:source,scope:reader.current?.closest<HTMLElement>('.document-panels')??undefined,current:()=>{const doc=latestDocs.current.find(item=>item.id===current.id);return doc?{version:doc.draft??doc.content}:null;},saveNote:(anchor,note)=>setAnnotations(previous=>[...previous,{id:crypto.randomUUID(),documentId:current.id,anchor,color:'yellow',kind:'comment',note,noteOrigin:'ai',createdAt:Date.now()}])}):null;
        }}/>
        <SelectionMore documentId={current.id} t={t} text={annotationState.selection.anchor.quote}
          marks={annotationState.selection.format} run={editorMode === 'read' && !current.locked && !plainText
            ? name => { if (annotationState.selection) void editorController.format(name, annotationState.selection.anchor); } : undefined}>
          {!current.structured && <SelectionExportButton menu documentId={current.id} t={t} capture={() => selectedMarkdown(reader.current, annotationState.retainedRange)} />}
        </SelectionMore>
      </SelectionBubble>}
      {current && !current.formatSource && !compareOpen && (editorMode === 'read' || sourcePreviewVisible)
        && annotationState.plainSelection?.documentId === current.id
        && <ReadingSelectionFallback selection={annotationState.plainSelection} t={t} />}
      {confirmation && <DialogFrame initialFocus="[data-cancel-confirmation]" title={confirmation.title} closeLabel={t('取消')} onClose={() => finishConfirmation(false)}
        actions={<><Button variant="outline" data-cancel-confirmation onClick={() => finishConfirmation(false)}>{t('取消')}</Button><Button onClick={() => finishConfirmation(true)}>{confirmation.action}</Button></>}>
        <p className="confirmation-message">{confirmation.body}</p>
      </DialogFrame>}
      {resourceCleanup && <LibraryResourceCleanupDialog state={resourceCleanup} t={t} onClose={closeResourceCleanup} onInspect={()=>void inspectLibraryResources(true)} onConfirm={()=>void confirmResourceCleanup()} />}
      {externalSources.state && docs.find(doc=>doc.id===externalSources.state!.documentId) && <ExternalSourceDialog doc={docs.find(doc=>doc.id===externalSources.state!.documentId)!} state={externalSources.state} native={!!desktop} t={t} onSelect={sourceId=>externalSources.select(sourceId)} onFile={file=>void externalSources.prepare(file)} onPick={()=>void externalSources.pick()} onCheck={()=>void externalSources.check()} onAccept={()=>void externalSources.accept()} onCancel={()=>void externalSources.cancel()} />}
      {complexIntake.state && docs.find(doc=>doc.id===complexIntake.state!.documentId) && <ComplexRecognitionIntakeDialog name={docs.find(doc=>doc.id===complexIntake.state!.documentId)!.name} state={complexIntake.state} locked={!!docs.find(doc=>doc.id===complexIntake.state!.documentId)!.locked} t={t} onFile={file=>void complexIntake.prepare(file)} onAccept={()=>void complexIntake.accept()} onCancel={()=>void complexIntake.cancel()} />}

      {!storageError && notice && (
        <output ref={noticeRef} className="notice" style={noticeStyle} aria-live="polite">
          {notice}
        </output>
      )}
      {imageQuick&&<Suspense fallback={<LoadingIndicator pending label={t('正在准备图片…')} scopeKey="image-quick-dialog" />}><ImageQuickTaskDialog controller={imageQuick} t={t} suspended={(settingsOpen&&settingsReturn?.documentId==='image-quick')||closeOpen||closeBusy||closeReady} canRecognize={settings.localOcrEnabled&&enhancementState.prepared}
        onCheckComponents={()=>openTaskSettings('image-quick','image')}
        onContinue={continueImageQuick} onClose={()=>{if(imageQuickRef.current===imageQuick){imageQuickRef.current=null;setImageQuick(null);}}}/></Suspense>}
      {recognitionDocument && !settingsOpen && <RecognitionTaskDialog
        doc={recognitionDocument} documentId={recognitionDocument.id} mode={recognitionKind}
        options={recognitionKind==='resume'?recognitionDocument.recognition!.options:recognitionRequest?.documentId===recognitionDocument.id?recognitionRequest.options:{}}
        disabled={fileSaving||intakeState.activity!=='idle'} t={t} pages={recognitionPages} error={recognitionError}
        onPages={pages=>{setRecognitionPages(pages);setRecognitionError('');}}
        onMode={mode=>{setRecognitionKind(mode);setRecognitionError('');}}
        onCheck={()=>openTaskSettings(recognitionDocument.id,'recognition')}
        onClose={()=>setRecognitionTarget(null)} onStart={()=>void startRecognition()}
        onChange={change=>{
          if(change.documentId!==recognitionTarget||recognitionKind!=='new'||fileSaving||intakeState.activity!=='idle')return;
          setRecognitionRequest(previous=>previous?.documentId===change.documentId?{...previous,options:change.options}:previous);
        }}/>}

      <SettingsWindow
        resolvedTheme={resolvedTheme}
        destination={settingsDestination}
        enhancement={enhancement} enhancementRequest={enhancementRequest} taskBusy={intakeState.activity!=='idle'} returnTaskLabel={settingsReturn?.task==='ai'?t('返回 AI 结果'):settingsReturn?.documentId==='image-quick'?t('返回图片识别'):undefined} onReturnTask={settingsReturn?()=>void returnFromTaskSettings():undefined}
        updateBridge={desktop}
        canPeek={!!current}
        open={settingsOpen}
        onClose={() => {if(settingsReturn){void returnFromTaskSettings();return;}if(intakeState.activity!=='idle'){setSettingsOpen(false);return;}void enhancement.cancel().then(()=>setSettingsOpen(false)).catch(()=>setFileError(t('组件未能安全释放，请重新打开软件。')));}}
        settings={settings}
        onChange={setSettings}
        desktop={!!desktop}
        sendWindow={sendWindow}
        author={author}
        onAuthor={(value) => {
          setAuthor(value);
          try { localStorage.setItem('moonreader-author', value); }
          catch { toast(t('本次设置有未保存的修改。')); }
        }}
      />
      {dropMarker && createPortal(
        <div className="malo-drop-marker" role="status"><span>{dropMarker.label}</span></div>,
        dropMarker.target,
      )}
    </main></CommentProvider></AnnotationWorkspaceProvider></SelectionToolsProvider></SelectionAiProvider></ImageOcrAvailability.Provider></TaskSettingsNavigation.Provider></LocalLinksProvider></WorkspaceFindProvider></WindowActivities>
  );
}
