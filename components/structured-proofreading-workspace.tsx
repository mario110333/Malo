import { proofreadingDifferences } from '@/lib/proofreading-differences';
import { createPortal } from 'react-dom';
import { undoDepth, redoDepth } from 'prosemirror-history';
import { FindHere } from './workspace-find';
import { MaloIcon } from './malo-icon';
import { AiSelectionButton } from './selection-ai';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import { registerAiSelection } from '@/lib/ai-selection';
import { captureProseAiSelection } from '@/lib/ai-prosemirror';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  CircleCheck,
  ArrowRight,
  ChevronDown,
  ListChecks,
  Save,
} from 'lucide-react';
import type { OriginalSource } from '@/lib/original-source';
import type {
  DraftSnapshot,
  DraftResource,
} from '@/lib/structured-draft-store';
import type {
  StructuredBlock,
  RecognitionPage,
  SourceLocation,
  SourceRegion,
  SourceVersion,
} from '@/lib/document-intelligence';
import {
  libraryRecognitionVersions,
  type LibraryRecognition,
} from '@/lib/library-structured';
import {
  candidateBlocks,
  isTextOnlyOcrRegion,
  type RecognitionApprovalTarget,
} from '@/lib/recognition-comparison';
import { RecognitionComparisonDialog } from './recognition-comparison-dialog';
import { StructuredVersionComparison } from './structured-version-comparison';
import { DualDocumentColumns } from './dual-document-columns';
import { ComparisonSideControl } from './comparison-controls';
import {
  structuredVersions,
  type StructuredVersion,
} from '@/lib/structured-version-diff';
import type { ReaderDocument } from '@/lib/documents';
import {
  attachStructuredEditor,
  type StructuredEditorSession,
} from '@/lib/structured-editor-session';
import type { StructuredEditTarget } from '@/lib/structured-visual';
import { commandContext, type StructuredCommandTarget } from '@/lib/structured-commands';
import { StructuredCommandDialog, type CommandDialogMode } from './structured-command-dialog';
import { conversionSelection, consecutiveParagraphs } from '@/lib/structured-conversion';
import { StructuredReplacementDialog } from './structured-replacement-dialog';
import type { StructuredReplacement } from '@/lib/structured-replace';
import {
  structuredBlocks,
  structuredBlockSources,
  sameOriginalVersion,
  structuredChapterSnapshot,
  restoreProofreadingPosition,
  type StructuredProofreadingPosition,
} from '@/lib/structured-proofreading';
import { chapterScope, requestChapterCommand } from '@/lib/chapter-fold-state';
import { ToolButton } from './operation-hint';
import { ActionMenu, MenuItem } from './workspace-controls';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { OriginalPageView } from './original-page-view';
import { OriginalReadingControls } from './original-reading-controls';
import { WorkspaceFindRange } from './workspace-find-range';
import type { OriginalPageSize } from '@/lib/original-reading-layout';
import type { OriginalSelectableText } from '@/lib/original-selectable-text';
import { originalTextSelection, type OriginalTextLocator } from '@/lib/original-text-selection';
import { captureEvidence } from '@/lib/selection-ai-evidence';
import { captureOriginalSelectionAiTarget } from '@/lib/selection-ai-original';
import { StructuredFormulaPreview } from './structured-formula-preview';
import { registerStructuredLibrarySession } from '@/lib/structured-library-session';
import {
  restoreStructuredWorkspaceState,
  sourceVersionKey,
  type StructuredWorkspaceState,
} from '@/lib/structured-workspace-state';
import { LoadingIndicator } from './loading-indicator';
import { useStructuredFind } from '@/hooks/use-structured-find';
import { useOriginalFind } from '@/hooks/use-original-find';
import { useOriginalCitation } from '@/hooks/use-original-citation';
import 'prosemirror-view/style/prosemirror.css';
import 'katex/dist/katex.min.css';
import './visual-editor.css';
import './structured-proofreading.css';

type Mode = StructuredWorkspaceState['mode'];
type PatchDialog = {
  api: ReturnType<typeof attachStructuredEditor>;
  target: StructuredEditTarget;
  block: StructuredBlock;
  value: string;
  composing: boolean;
};
function ProofSelectionAction(props:{documentId:string;t:(key:string)=>string}) {
  const anchor=useRef<HTMLSpanElement>(null);
  const [selected,setSelected]=useState(false);
  useEffect(()=>{
    const parent=anchor.current?.closest('.proof-document');
    if(!parent)return;
    const sync=()=>{
      const selection=document.getSelection();
      const root=selection?.anchorNode?.parentElement?.closest('.original-pdf-text-layer,.structured-draft-body');
      setSelected(!!root && !!selection && !selection.isCollapsed && parent.contains(root) && root.contains(selection.focusNode));
    };
    sync();
    document.addEventListener('selectionchange',sync);
    return ()=>document.removeEventListener('selectionchange',sync);
  },[]);
  return <span className="proof-selection-action" ref={anchor} hidden={!selected}>
    <AiSelectionButton {...props}/>
  </span>;
}

/** Shared B1 adapter for the current library and its original source. */
export function StructuredProofreadingWorkspace(props: {
  name: string;
  snapshot: DraftSnapshot;
  session: StructuredEditorSession;
  originals: OriginalSource[];
  resources: DraftResource[];
  t: (key: string) => string;
  locked?: boolean;
  initialDirty?: boolean;
  context?: string;
  initialMode?: Mode;
  position?: StructuredProofreadingPosition;
  onPosition?: (position: StructuredProofreadingPosition) => void;
  onChange: (snapshot: DraftSnapshot) => void;
  onSave: (snapshot: DraftSnapshot) => Promise<void>;
  onChapterDelivery?: (
    snapshot: DraftSnapshot,
    action: 'copy-current' | 'export-current',
  ) => void;
  embedded?: boolean;
  tools?: HTMLElement | null;
  saveControl?: React.ReactNode;
  onRecognize?:(pageIndex:number)=>void;
  bodyStyle?: CSSProperties;
  recognition?: LibraryRecognition;
  onRecognizeRegion?: (pageIndex: number, region: SourceRegion) => void;
  sourceEntries?: { version: SourceVersion; label: string }[];
  sourcePending?: boolean;
  sourceError?: string;
  onSourceRequest?: (source: SourceVersion) => void;
  onRetrySource?: () => void;
  viewState?: StructuredWorkspaceState;
  onViewChange?: (view: StructuredWorkspaceState) => void;
  versionDocument?: ReaderDocument;
  onManageSource?: (sourceId?: string) => void;
  onImportComplex?: () => void;
  onRestoreVersion?: (version: StructuredVersion) => Promise<void>;
}) {
  const host = useRef<HTMLDivElement>(null),
    api = useRef<ReturnType<typeof attachStructuredEditor> | null>(null);
  const originalText = useRef<OriginalSelectableText | null>(null);
  const [visibleLayer, setVisibleLayer] = useState<OriginalSelectableText | null>(null);
  const originalCitation = useRef({ refresh: () => {}, cancel: () => {}, reveal: (_target: OriginalTextLocator): Promise<boolean> => Promise.resolve(false) });
  const revealOriginal = useCallback((target: OriginalTextLocator) => originalCitation.current.reveal(target), []);
  const receiveOriginalText = useCallback((value: OriginalSelectableText | null) => {
    const previous = originalText.current;
    originalText.current = value;
    setVisibleLayer(value);
    if (previous && previous !== value) window.dispatchEvent(new Event('malo-ai-target-released'));
    originalCitation.current.refresh();
  }, []);
  const [initialPosition] = useState(() =>
    props.position
      ? restoreProofreadingPosition(
          props.position,
          props.session.content,
          props.originals,
        )
      : null,
  );
  const entries =
    props.sourceEntries ??
    props.originals.map((original, index) => ({
      version: original.source,
      label: `${props.t('原件')} ${index + 1}`,
    }));
  const [initialView] = useState(() =>
    restoreStructuredWorkspaceState(
      props.viewState,
      props.session.content,
      entries.map((entry) => entry.version),
      props.initialMode ?? 'proofread',
    ),
  );
  const latest = useRef(props),
    modeRef = useRef<Mode>(initialView.mode);
  const [mode, setMode] = useState<Mode>(initialView.mode);
  const paper = mode==='original', paired = mode==='proofread';
  const [regionHost,setRegionHost]=useState<HTMLElement|null>(null);
  const [pendingCompare, setPendingCompare] = useState(false);
  const [attach, setAttach] = useState<{
    id:string; location:SourceLocation; content:StructuredEditorSession['content'];
  } | null>(null);
  const frameButton=useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState(
    initialPosition?.blockId ?? initialView.selectedBlockId ?? '',
  );
  const syncSelected=useRef(props.viewState || initialPosition ? selected : '');
  const [selectRegion, setSelectRegion] = useState(false);
  const [originalSize, setOriginalSize] = useState<OriginalPageSize>('page');
  const [proofRatio, setProofRatio] = useState(50);
  const [region, setRegion] = useState<{
    source: OriginalSource;
    pageIndex: number;
    value: SourceRegion;
  } | null>(null);
  const [sourceIndex, setSourceIndex] = useState(() =>
    Math.max(
      0,
      entries.findIndex(
        (entry) =>
          (initialPosition || initialView.source) &&
          sourceVersionKey(entry.version) ===
            sourceVersionKey((initialPosition ?? initialView.source)!),
      ),
    ),
  );
  const [pageIndex, setPageIndex] = useState(
      initialPosition?.pageIndex ??
        initialView.sources.find(
          (item) =>
            initialView.source &&
            sourceVersionKey(item.source) ===
              sourceVersionKey(initialView.source),
        )?.pageIndex ??
        0,
    ),
    [location, setLocation] = useState<SourceLocation | undefined>(() => {
      const block = structuredBlocks(props.session.content).find(
          (item) => item.id === initialView.selectedBlockId,
        ),
        candidate =
          initialView.locationIndex === null
            ? undefined
            : block?.sources[initialView.locationIndex];
      return candidate &&
        initialView.source &&
        sourceVersionKey(candidate) === sourceVersionKey(initialView.source) &&
        candidate.pageIndex ===
          (initialView.sources.find(
            (item) =>
              sourceVersionKey(item.source) ===
              sourceVersionKey(initialView.source!),
          )?.pageIndex ?? 0)
        ? candidate
        : undefined;
    });
  const [panel, setPanel] = useState(initialView.panel),
    [narrowTab, setNarrowTab] = useState<'original' | 'draft'>(
      initialView.narrowTab,
    );
  const draftPane = useRef<HTMLElement>(null),
    originalPane = useRef<HTMLElement>(null);
  const pages = useRef(initialView.sources),
    scrolls = useRef({ ...initialView.draftScroll }),
    bookmark = useRef(initialView.selection);
  const captureView = useRef<() => StructuredWorkspaceState>(() => initialView),
    viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    lastView = useRef(JSON.stringify(props.viewState));
  const pendingDraftScroll = useRef<number | null>(
    initialView.draftScroll[
      initialView.mode === 'proofread' ? 'proofread' : 'normal'
    ],
  );
  const pendingOriginalScroll = useRef<number | null>(
    initialView.sources.find(
      (item) =>
        initialView.source &&
        sourceVersionKey(item.source) === sourceVersionKey(initialView.source),
    )?.scrollTop ?? 0,
  );
  const flushView = useCallback(() => {
    if (viewTimer.current) clearTimeout(viewTimer.current);
    viewTimer.current = null;
    const value = captureView.current(),
      serialized = JSON.stringify(value);
    if (serialized !== lastView.current) {
      lastView.current = serialized;
      latest.current.onViewChange?.(value);
    }
  }, []);
  const scheduleView = useCallback(() => {
    if (viewTimer.current) clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(flushView, 180);
  }, [flushView]);
  useEffect(() => () => flushView(), [flushView]);
  const { message: foldNotice, showForSelection: showFoldNotice, ref: foldNoticeRef } = useTransientNotice();
  const [dialog, setDialog] = useState<PatchDialog | null>(null),
    [error, setError] = useState(() =>
      props.viewState?.source &&
      !entries.some(
        (entry) =>
          sourceVersionKey(entry.version) ===
          sourceVersionKey(props.viewState!.source!),
      )
        ? props.t(
            '上次查看的原件版本不可用，已返回可用来源；人工稿和旧关联保留。',
          )
        : '',
    );
  const [commandDialog, setCommandDialog] = useState<{
    api: ReturnType<typeof attachStructuredEditor>;
    target: StructuredCommandTarget;
    block: StructuredBlock;
    siblings: StructuredBlock[];
    initial: CommandDialogMode;
    selectedRows?: number;
    initialOffset: number;
  } | null>(null);
  const commandFocus = useRef<ReturnType<typeof attachStructuredEditor> | null>(null);
  const [replacementDialog, setReplacementDialog] = useState<{
    api: ReturnType<typeof attachStructuredEditor>;
    target: StructuredReplacement;
  } | null>(null);
  useEffect(() => {
    if (commandDialog || replacementDialog || !commandFocus.current) return;
    const current = commandFocus.current;
    commandFocus.current = null;
    const frame = requestAnimationFrame(() => {
      if (api.current === current && !document.querySelector('dialog[open]')) current.view.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [commandDialog, replacementDialog]);
  const changeMode = useCallback((next: Mode) => {
    originalCitation.current.cancel();
    if (api.current?.view.composing) return;
    const view = captureView.current();
    pendingDraftScroll.current =
      scrolls.current[next === 'proofread' ? 'proofread' : 'normal'];
    if ((next === 'proofread' || next === 'original') && view.source)
      pendingOriginalScroll.current =
        view.sources.find(
          (item) =>
            sourceVersionKey(item.source) === sourceVersionKey(view.source!),
        )?.scrollTop ?? 0;
    setMode(next);
    setRegion(null);
    setSelectRegion(false);
    if (next!=='proofread') setPanel(false);
  }, [setRegion,setSelectRegion,setPanel]);
  const changeNarrowTab = useCallback((next: 'original' | 'draft') => {
    originalCitation.current.cancel();
    const view = captureView.current();
    if (view.source)
      pendingOriginalScroll.current =
        view.sources.find(
          (item) =>
            sourceVersionKey(item.source) === sourceVersionKey(view.source!),
        )?.scrollTop ?? 0;
    pendingDraftScroll.current =
      scrolls.current[modeRef.current === 'proofread' ? 'proofread' : 'normal'];
    setNarrowTab(next);
  }, [setNarrowTab]);
  const [comparison, setComparison] = useState<{
    api: ReturnType<typeof attachStructuredEditor>;
    target: RecognitionApprovalTarget;
    block?: StructuredBlock;
    recognition: LibraryRecognition;
  } | null>(null);
  const approvalFocus = useRef<ReturnType<
    typeof attachStructuredEditor
  > | null>(null);
  useEffect(() => {
    const current = approvalFocus.current;
    if (comparison || !current) return;
    approvalFocus.current = null;
    // DialogFrame first restores its trigger; an explicit content approval
    // then returns to the same editor so Ctrl+Z immediately undoes it.
    const frame = requestAnimationFrame(() => {
      if (api.current === current && !document.querySelector('dialog[open]'))
        current.view.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [comparison]);
  const [dialogError, setDialogError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [save, setSave] = useState<'idle' | 'busy' | 'saved' | 'error'>('idle');
  const aiOperationBusy=useRef(false);
  const [, redraw] = useReducer((value) => value + 1, 0);
  const [savedDoc, setSavedDoc] = useState(() =>
    props.initialDirty ? null : props.session.state.doc,
  );
  const scope = chapterScope(
    props.session.content.materialId,
    mode === 'proofread'
      ? 'proofread:structured'
      : (props.context ?? 'single:structured'),
  );
  useLayoutEffect(() => {
    latest.current = props;
    modeRef.current = mode;
    captureView.current = () => {
      const draftScope = mode === 'proofread' ? 'proofread' : 'normal';
      if (mode!=='original' && pendingDraftScroll.current !== null)
        scrolls.current[draftScope] = pendingDraftScroll.current;
      else if (draftPane.current?.clientHeight)
        scrolls.current[draftScope] = draftPane.current.scrollTop;
      const version = entries[sourceIndex]?.version;
      if (version) {
        const key = sourceVersionKey(version),
          previous = pages.current.find(
            (item) => sourceVersionKey(item.source) === key,
          );
        pages.current = [
          ...pages.current.filter(
            (item) => sourceVersionKey(item.source) !== key,
          ),
          {
            source: {
              sourceId: version.sourceId,
              byteVersion: version.byteVersion,
              byteLength: version.byteLength,
            },
            pageIndex,
            scrollTop:
              pendingOriginalScroll.current ??
              (originalPane.current?.clientHeight
                ? originalPane.current.scrollTop
                : (previous?.scrollTop ?? 0)),
          },
        ].slice(-32);
      }
      const linkedIndex = location
        ? structuredBlockSources(props.session.content, selected).findIndex(
            (item) => JSON.stringify(item) === JSON.stringify(location),
          )
        : -1;
      return {
        schema: 1,
        materialId: props.session.content.materialId,
        mode,
        source: version
          ? {
              sourceId: version.sourceId,
              byteVersion: version.byteVersion,
              byteLength: version.byteLength,
            }
          : null,
        sources: structuredClone(pages.current),
        selectedBlockId: selected || null,
        locationIndex: linkedIndex >= 0 ? linkedIndex : null,
        selection: api.current?.selectionBookmark() ?? bookmark.current,
        draftScroll: { ...scrolls.current },
        panel,
        narrowTab,
      };
    };
  });
  useEffect(() => {
    scheduleView();
  }, [
    mode,
    selected,
    sourceIndex,
    pageIndex,
    location,
    panel,
    narrowTab,
    scheduleView,
  ]);
  useLayoutEffect(() => {
    const attached: (() => void)[] = [];
    for (const [element, pending] of [
      [originalPane.current, pendingOriginalScroll],
      [draftPane.current, pendingDraftScroll],
    ] as const) {
      if (!element) continue;
      const cancel = () => {
        pending.current = null;
      };
      for (const event of ['pointerdown', 'wheel', 'keydown'])
        element.addEventListener(event, cancel, { passive: true });
      attached.push(() => {
        for (const event of ['pointerdown', 'wheel', 'keydown'])
          element.removeEventListener(event, cancel);
      });
    }
    return () => attached.forEach((dispose) => dispose());
  }, [mode]);
  useLayoutEffect(() => {
    const pane = draftPane.current;
    if (pane && pendingDraftScroll.current !== null && pane.clientHeight)
      pane.scrollTop = pendingDraftScroll.current;
    const original = originalPane.current;
    if (
      original &&
      pendingOriginalScroll.current !== null &&
      original.clientHeight
    )
      original.scrollTop = pendingOriginalScroll.current;
  }, [mode, narrowTab]);
  const editorResourceKey = JSON.stringify(
    props.resources
      .filter((resource) => resource.role === 'owned')
      .map((resource) => [
        resource.id,
        resource.byteVersion,
        resource.mediaType,
      ])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
  );
  useLayoutEffect(() => {
    if (!host.current) return;
    if (props.session.content.materialId !== props.snapshot.content.materialId)
      throw new Error('structured-session-material-mismatch');
    const urls = new Map<string, string>();
    // URLs live with this one view; destroy it before releasing its resources.
    const needed = new Set(
      structuredBlocks(props.session.content)
        .filter((block) => block.kind === 'image')
        .map((block) => block.resourceId),
    );
    for (const resource of latest.current.resources)
      if (
        !urls.has(resource.id) &&
        needed.has(resource.id) &&
        resource.role === 'owned' &&
        /^image\/(png|jpeg|webp)$/.test(resource.mediaType)
      )
        urls.set(resource.id, URL.createObjectURL(resource.bytes));
    const current = attachStructuredEditor(host.current, props.session, {
      scope,
      resources: urls,
      editing: () => modeRef.current === 'edit' || modeRef.current === 'proofread',
      locked: () => !!latest.current.locked,
      t: (key) => latest.current.t(key),
      onChange: (content) => {
        latest.current.onChange({ ...latest.current.snapshot, content });
        setError('');
        redraw();
      },
      onSelectBlock: setSelected,
      onSelectionChange: (value) => {
        bookmark.current = value;
        scheduleView();
      },
      onFeedback: showFoldNotice,
      onChapterDelivery: (content, headingId, action) => {
        if (latest.current.embedded && action === 'export-current') {
          const heading = content.blocks.find(block => block.id === headingId);
          if (heading?.kind === 'heading') window.dispatchEvent(new CustomEvent('malo-chapter-delivery', { detail: {
            documentId: content.materialId, scope: 'single:structured:' + content.materialId, ordinal: content.blocks.filter(block => block.kind === 'heading').findIndex(block => block.id === headingId),
            title: heading.text, level: heading.level, headingId, structuredContent: JSON.stringify(content), action,
          } }));
          return;
        }
        const section = structuredChapterSnapshot(
          { ...latest.current.snapshot, content },
          headingId,
        );
        if (section) latest.current.onChapterDelivery?.(section, action);
      },
    });
    api.current = current;
    const unregisterAi=registerAiSelection(props.snapshot.content.materialId,()=>{
      const read = originalText.current;
      const selected = read?.available() ? originalTextSelection(read.root, read.page) : null;
      if (read && selected) {
        if (aiOperationBusy.current || current.view.composing) return null;
        if (selected.text.length > 12_000) { setError(latest.current.t('原页选区最多12000个字符，请缩小范围。')); return null; }
        const available = read.available, unitId = `page-${selected.pageIndex}`;
        const revision = `${selected.source.byteVersion}:${selected.source.byteLength}:${selected.pageIndex}`;
        try {
          const evidence = captureEvidence([{
            documentId: selected.materialId, revision, representation: 'original-text', source: selected.source,
            title: latest.current.name,
            coverage: { method: 'selection', totalUnits: latest.current.originals.find(item => sameOriginalVersion(item.source, selected.source))?.pageCount ?? null,
              examinedUnitIds: [unitId], omitted: [latest.current.t('仅使用当前页选中文字，未选择的内容及其他页面未包含。')] },
            excerpts: [{ location: { unitId, pageIndex: selected.pageIndex }, text: read.page.rawText, start: selected.from, end: selected.to }],
          }]);
          return captureOriginalSelectionAiTarget({ evidence, fragmentId: evidence.fragments[0].id, scope: read.root,
            active: () => originalText.current?.available === available && available(),
            currentVersion: documentId => {
              const page = originalText.current?.page;
              return page && page.materialId === documentId ? { documentId, representation: 'original-text', revision: `${page.source.byteVersion}:${page.source.byteLength}:${page.pageIndex}`, source: page.source } : null;
            },
          });
        } catch { return null; }
      }
      const selection = window.getSelection();
      if (selection?.anchorNode && originalPane.current?.contains(selection.anchorNode)) return null;
      return captureProseAiSelection(current.view,{
        documentId:props.snapshot.content.materialId,origin:'校订稿',structured:true,
        available:()=>api.current===current,editable:()=>modeRef.current!=='read'&&!latest.current.locked,
        busy:()=>current.view.composing||aiOperationBusy.current,
      });
    });
    current.restoreSelection(bookmark.current);
    return () => {
      current.destroy();
      unregisterAi();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      if (api.current === current) api.current = null;
    };
  }, [
    props.session,
    props.snapshot.content.materialId,
    scope,
    editorResourceKey,
    paper,
    scheduleView,
    showFoldNotice,
  ]);
  useLayoutEffect(() => {
    api.current?.refresh();
  }, [props.locked, mode]);
  const openComparison = useCallback(() => {
    const current = api.current,
      recognition = latest.current.recognition;
    if (
      !current ||
      current.view.composing ||
      !recognition ||
      !libraryRecognitionVersions(recognition).some(
        (value) => value.candidates.length,
      )
    )
      return;
    const block = structuredBlocks(latest.current.session.content).find(
      (value) => value.id === selected,
    );
    const target = current.captureRecognition(block?.id ?? null);
    if (target)
      setComparison({
        api: current,
        target,
        block: block && structuredClone(block),
        recognition: structuredClone(recognition),
      });
  }, [selected,setComparison]);
  const [fullComparison, setFullComparison] = useState<{
    versions: StructuredVersion[];
    fingerprint: string;
  } | null>(null);
  useLayoutEffect(()=>{aiOperationBusy.current=!!dialog||!!commandDialog||!!replacementDialog||!!comparison||!!fullComparison||selectRegion||save==='busy';},[dialog,commandDialog,replacementDialog,comparison,fullComparison,selectRegion,save]);
  useLayoutEffect(() => { if (originalText.current) window.dispatchEvent(new Event('malo-ai-target-released')); }, [mode, narrowTab]);
  const versionFingerprint = fullComparison ? JSON.stringify([
    props.session.content,
    props.snapshot.sources,
    props.versionDocument?.structured?.saved,
    props.recognition,
  ]) : '';
  const openFullComparison = useCallback(() => {
    if (
      !latest.current.versionDocument ||
      api.current?.view.composing ||
      dialog ||
      commandDialog ||
      comparison ||
      fullComparison
    )
      return;
    setFullComparison({
      versions: structuredVersions(latest.current.versionDocument, {
        ...latest.current.snapshot,
        content: latest.current.session.content,
      }),
      fingerprint: JSON.stringify([
        latest.current.session.content,
        latest.current.snapshot.sources,
        latest.current.versionDocument.structured?.saved,
        latest.current.recognition,
      ]),
    });
  }, [dialog, commandDialog, comparison, fullComparison, setFullComparison]);
  const openStructure = useCallback((initial: CommandDialogMode) => {
    const current = api.current;
    if (!current || current.view.composing || modeRef.current === 'read' || latest.current.locked || dialog || commandDialog || comparison || fullComparison) return;
    const converting = initial === 'convert-table' || initial === 'convert-formula';
    const selection = converting ? conversionSelection(current.view.state, selected) : null;
    const context = commandContext(latest.current.session.content, selection?.id ?? selected);
    if (!context) return;
    if (converting && (!selection || Math.max(1, selection.count) > consecutiveParagraphs(context.siblings, selection.id).length ||
        (initial === 'convert-formula' && selection.count > 1))) {
      setError(latest.current.t('将光标放在普通行内，或完整选择同一位置的连续普通行。公式仅限一行。'));
      return;
    }
    const targetId = converting ? selection?.id : initial === 'move' || initial === 'split-block' || initial === 'merge-block' ? selected : context.block.kind === 'table' ? selected : context.parentTableId;
    if (!targetId) return;
    const targetContext = commandContext(latest.current.session.content, targetId), target = current.captureCommand(targetId);
    const cursor = current.view.state.selection.$from;
    const initialOffset = cursor.parent.attrs.meta?.id === targetId ? cursor.parentOffset : 0;
    if (target && targetContext) setCommandDialog({ api: current, target, block: structuredClone(targetContext.block), siblings: structuredClone(targetContext.siblings), initial, initialOffset, selectedRows: selection?.count });
  }, [selected, dialog, commandDialog, comparison, fullComparison, setError, setCommandDialog]);
  useLayoutEffect(() => {
    if (!props.embedded) return;
    return registerStructuredLibrarySession({
      documentId: props.snapshot.content.materialId,
      snapshot: () => ({
        ...latest.current.snapshot,
        content: latest.current.session.content,
      }),
      view: () => captureView.current(),
      busy: () =>
        !!api.current?.view.composing ||
        !!dialog ||
        !!commandDialog ||
        !!replacementDialog ||
        !!comparison ||
        !!fullComparison ||
        save === 'busy',
      reveal: blockId => {
        const revealed = api.current?.reveal(blockId) ?? false;
        if (revealed) setSelected(blockId);
        return revealed;
      },
      revealOriginal,
      command: (name) => {
        if (
          api.current?.view.composing ||
          dialog ||
          commandDialog ||
          replacementDialog ||
          comparison ||
          fullComparison
        )
          return false;
        if (name === 'compare-versions') {
          openFullComparison();
          return true;
        }
        if (name === 'manage-source') {
          latest.current.onManageSource?.(
            entries[sourceIndex]?.version.sourceId,
          );
          return true;
        }
        if (name==='import-recognition') { latest.current.onImportComplex?.(); return true; }
        if (name==='compare-recognition') {
          if (!latest.current.recognition || !libraryRecognitionVersions(latest.current.recognition).some(v=>v.candidates.length)) {
            setError(latest.current.t('识别完成页后可比较候选与当前稿。'));
            return false;
          }
          if (modeRef.current==='original') {changeMode('proofread');setPendingCompare(true);}
          else openComparison();
          return true;
        }
        if (['read', 'edit', 'proofread','original'].includes(name)) {
          changeMode(name as Mode);
          return true;
        }
        if (latest.current.locked && !['export-current', 'collapse-all', 'expand-all', 'focus-current', 'restore-focus', 'restore-navigation'].includes(name)) return false;
        if (name === 'edit-structure') { openStructure('table'); return true; }
        if (name === 'reading-order') { openStructure('move'); return true; }
        if (name === 'undo' || name === 'redo') {
          api.current?.[name]();
          return true;
        }
        requestChapterCommand(
          scope,
          name as Parameters<typeof requestChapterCommand>[1],
        );
        return true;
      },
    });
  }, [
    props.embedded,
    props.snapshot.content.materialId,
    dialog,
    commandDialog,
    replacementDialog,
    comparison,
    fullComparison,
    save,
    scope,
    openComparison,
    openFullComparison,
    openStructure,
    changeMode,
    revealOriginal,
    entries,
    sourceIndex,
  ]);
  const { t } = props,
    content = props.session.content;
  const blocks = useMemo(()=>structuredBlocks(content), [content]),
    currentBlock = blocks.find((block) => block.id === selected);
  const pending = useMemo(()=>blocks.filter(block=>block.review!=='reviewed'),[blocks]);
  // Previously reviewed, hand-written outline labels are not numbered source
  // blocks. Keep every pending item in the queue, including unverified titles.
  const reviewTotal = useMemo(()=>blocks.reduce((n,block)=>n+Number(
    block.kind!=='heading'||block.sources.length>0||block.provenance!=='manual'||block.review!=='reviewed'
  ),0)||blocks.length,[blocks]);
  const activeEntry = entries[sourceIndex];
  const source = props.originals.find(
    (original) =>
      activeEntry && sameOriginalVersion(activeEntry.version, original.source),
  );
  const textOnlyRegions = useMemo(() => {
    const recognition = props.recognition;
    if (!source || !recognition) return [];
    // For each exact region, display the newest retained result on this original page.
    const latestRegion = new Map<string, RecognitionPage>();
    const remember = (result: RecognitionPage) => {
      const box = result.region;
      if (!box || result.pageIndex !== pageIndex || !sameOriginalVersion(result.source, source.source)) return;
      latestRegion.set([box.x, box.y, box.width, box.height].join(','), result);
    };
    recognition.accepted.forEach(remember);
    for (const version of libraryRecognitionVersions(recognition)) version.candidates.forEach(remember);
    return [...latestRegion.values()].filter(isTextOnlyOcrRegion);
  }, [props.recognition, pageIndex, source]);
  const [searchLocation, setSearchLocation] = useState<SourceLocation | null>(null);
  const citation = useOriginalCitation({
    documentId: content.materialId, versions: entries.map(entry => entry.version), version: activeEntry?.version,
    source, pageIndex, sourceError: props.sourceError, text: originalText, pane: originalPane,
    busy: () => !!api.current?.view.composing || aiOperationBusy.current,
    show: (version, page, index) => {
      captureView.current(); setSourceIndex(index); setPageIndex(page); setLocation(undefined); setSearchLocation(null);
      setSelectRegion(false); setRegion(null); pendingOriginalScroll.current = 0;
      setMode(previous=>previous==='original'?'original':'proofread'); setNarrowTab('original'); latest.current.onSourceRequest?.(version);
    },
    onLocated: () => { pendingOriginalScroll.current = null; scheduleView(); },
  });
  useLayoutEffect(() => { originalCitation.current = citation; });
  useStructuredFind(paper?'':props.versionDocument?.id ?? '', content, draftPane, () => setNarrowTab('draft'), (matches, replacement, regexp, expectedText) => {
    const current = api.current;
    if (!current || aiOperationBusy.current) return false;
    const target = current.captureReplacement(matches, replacement, regexp, expectedText);
    if (!target) return false;
    setReplacementDialog({ api: current, target });
    return true;
  }, mode === 'read' ? t('请先进入编辑') : undefined);
  useOriginalFind({ id: props.versionDocument?.id ?? '', source:paper||paired?source:undefined, pageIndex, pane: originalPane, pending: props.sourcePending, t,
    reveal: found => { setSearchLocation(found); setMode(previous=>previous==='original'?'original':'proofread'); setNarrowTab('original'); setLocation(found); },
    restore: saved => { setMode(previous=>previous==='original'?'original':'proofread'); setNarrowTab('original'); setPageIndex(saved.page!); setLocation(undefined); pendingOriginalScroll.current = saved.offset * Math.max(1, originalPane.current?.clientWidth ?? 1); },
  });
  useEffect(() => {
    const change = (event: Event) => {
      const detail = (event as CustomEvent<{ documentId: string; object: string }>).detail;
      if (detail.documentId !== props.versionDocument?.id) return;
      if (detail.object === 'original') { setMode(previous=>previous==='original'?'original':'proofread'); setNarrowTab('original'); }
      else if (detail.object === 'body') setNarrowTab('draft');
    };
    document.addEventListener('workspace-find-object', change);
    return () => document.removeEventListener('workspace-find-object', change);
  }, [props.versionDocument?.id]);
  useEffect(() => {
    if (!source || pageIndex < source.pageCount) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setPageIndex(0);
        setLocation(undefined);
        pendingOriginalScroll.current = 0;
        setError(t('原页范围已改变，已返回此来源第一页；稿件和旧关联保留。'));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [source, pageIndex, t]);
  const switchSource = (index: number) => {
    originalCitation.current.cancel();
    const entry = entries[index];
    if (!entry || api.current?.view.composing || dialog || commandDialog || comparison || fullComparison) return;
    captureView.current();
    const stored = pages.current.find(
      (item) =>
        sourceVersionKey(item.source) === sourceVersionKey(entry.version),
    );
    setSourceIndex(index);
    setPageIndex(stored?.pageIndex ?? 0);
    setLocation(undefined);
    setSelectRegion(false);
    setRegion(null);
    pendingOriginalScroll.current = stored?.scrollTop ?? 0;
    setError('');
    props.onSourceRequest?.(entry.version);
  };
  const locations = currentBlock
    ? structuredBlockSources(content, selected)
    : [];
  const locate = (id:string,requested=0, toOriginal=true) => {
    originalCitation.current.cancel();
    if (api.current?.view.composing || dialog || commandDialog || comparison || fullComparison) return;
    const candidates = structuredBlockSources(props.session.content, id),
      candidate = candidates[requested];
    syncSelected.current=id;
    setSelected(id);
    // Looking up the current source must keep the draft caret or selection.
    // An explicit jump from the review list or original still targets the block.
    if (!toOriginal || api.current?.selectionBookmark()?.anchor.blockId !== id)
      api.current?.reveal(id);
    if (!candidate) {
      setLocation(undefined);
      setError(t('此块尚未关联原页，未推测来源。'));
      return;
    }
    const index = entries.findIndex(
      (entry) =>
        sourceVersionKey(candidate) === sourceVersionKey(entry.version),
    );
    const original = props.originals.find(
      (item) =>
        index >= 0 && sameOriginalVersion(entries[index].version, item.source),
    );
    if (index < 0 || (original && candidate.pageIndex >= original.pageCount)) {
      setLocation(undefined);
      setError(t('对应原件版本不可用，原关联保留。'));
      return;
    }
    setSourceIndex(index);
    setPageIndex(candidate.pageIndex);
    setLocation(candidate);
    setError('');
    if(toOriginal)setNarrowTab('original');
    captureView.current();
    pendingOriginalScroll.current = 0;
    setRegion(null);
    setSelectRegion(false);
    props.onSourceRequest?.(entries[index].version);
    props.onPosition?.({
      materialId: content.materialId,
      ...entries[index].version,
      pageIndex: candidate.pageIndex,
      blockId: id,
    });
  };
  const edit = () => {
    const current = api.current,
      target = current?.capture(selected);
    if (
      !current ||
      !target ||
      !currentBlock ||
      !['paragraph', 'heading', 'list-item', 'formula'].includes(
        currentBlock.kind,
      )
    )
      return;
    const value =
      currentBlock.kind === 'formula'
        ? currentBlock.latex
        : 'text' in currentBlock
          ? currentBlock.text
          : '';
    setDialogError('');
    setDialog({
      api: current,
      target,
      block: structuredClone(currentBlock),
      value,
      composing: false,
    });
  };
  const saveCurrent = async () => {
    if (save === 'busy' || api.current?.view.composing) return;
    const captured = structuredClone({
        ...props.snapshot,
        content: props.session.content,
      }),
      capturedDoc = props.session.state.doc,
      capturedSession = props.session;
    const stillActive = () =>
      latest.current.session === capturedSession && !!api.current;
    setSave('busy');
    try {
      await props.onSave(captured);
      if (stillActive()) {
        setSavedDoc(capturedDoc);
        setSave('saved');
        setSaveError('');
      }
    } catch {
      if (stillActive()) {
        setSave('error');
        setSaveError(t('校订稿保存失败，当前修改仍保留。'));
      }
    }
  };
  const disabled = paper || mode === 'read' || !!props.locked;
  const currentSaved = !!savedDoc?.eq(props.session.state.doc);
  const reason = t(props.locked ? '文档已锁定' : '请先进入编辑');
  const canEditBlock =
    currentBlock &&
    ['paragraph', 'heading', 'list-item', 'formula'].includes(
      currentBlock.kind,
    );
  const structureContext = currentBlock ? commandContext(content, currentBlock.id) : null;
  const canEditTable = !!structureContext && (structureContext.block.kind === 'table' || !!structureContext.parentTableId);
  const textBlock = structureContext && 'text' in structureContext.block ? structureContext.block : null;
  const nextText = structureContext?.siblings[(structureContext?.siblings.findIndex(item => item.id === selected) ?? -1) + 1];
  const canMergeText = !!textBlock && !!nextText && 'text' in nextText && textBlock.kind === nextText.kind && (textBlock.kind !== 'heading' || nextText.kind === 'heading' && textBlock.level === nextText.level) && (textBlock.kind !== 'list-item' || nextText.kind === 'list-item' && textBlock.depth === nextText.depth && textBlock.ordered === nextText.ordered);
  const movePage = (index: number) => {
    originalCitation.current.cancel();
    if (!source || index < 0 || index >= source.pageCount) return;
    setPageIndex(index);
    setLocation(undefined);
    setRegion(null);
    setSelectRegion(false);
    pendingOriginalScroll.current = 0;
    if (originalPane.current) originalPane.current.scrollTop = 0;
    props.onPosition?.({
      materialId: content.materialId,
      ...source.source,
      pageIndex: index,
      blockId: selected || null,
    });
  };
  const frameAllowed = !!source && source.textCopyAllowed!==false;
  const recognizeAllowed = source && props.recognition && sameOriginalVersion(props.recognition.spec.source,source.source)
    && frameAllowed && !props.locked;
  const box = region && region.source===source && region.pageIndex===pageIndex ? region.value : undefined;
  const showFrame=(open:boolean)=>{
    originalCitation.current.cancel();
    setSelectRegion(open);
    setRegion(null);
    if(!open) frameButton.current?.focus({preventScroll:true});
  };
  const check=()=>{
    const target=api.current?.capture(selected);
    if (target && api.current?.apply(target,{kind:'reviewed'})) {
      setSelected(selected);
      redraw();
    }
  };
  const nextPending=()=>{
    const index=blocks.findIndex(item=>item.id===selected);
    const next=blocks.find((item,i)=>i>index && item.review!=='reviewed') ?? pending[0];
    if (next) locate(next.id,0,false);
  };
  const interactiveBoxes=useMemo(()=>{
    if (!paired || !source) return [];
    return blocks.flatMap(block=>block.sources
      .filter(link=>link.pageIndex===pageIndex && !!link.polygon && sameOriginalVersion(link,source.source))
      .map(location=>({id:block.id,location})));
  },[paired,source,pageIndex,blocks]);
  // A restored page may be deliberately different from the selected block.
  const sourceRequested=props.onSourceRequest;
  useLayoutEffect(()=>{
    if (!paired || !currentBlock || attach || syncSelected.current===currentBlock.id) return;
    syncSelected.current=currentBlock.id;
    if (currentBlock.sources.length!==1) {
      // eslint-disable-next-line react/react-compiler -- Clear the old original's overlay in the same layout pass as the editor's block selection.
      if (location && !currentBlock.sources.some(link=>JSON.stringify(link)===JSON.stringify(location))) setLocation(undefined);
      return;
    }
    const link=currentBlock.sources[0];
    const index=entries.findIndex(entry=>sameOriginalVersion(link,entry.version));
    if (index<0 || selectRegion) return;
    if (sourceIndex!==index || pageIndex!==link.pageIndex) {
      captureView.current();
      pendingOriginalScroll.current=0;
      setSourceIndex(index);
      setPageIndex(link.pageIndex);
      sourceRequested?.(entries[index].version);
    }
    setLocation(link);
  },[paired,currentBlock,attach,location,entries,selectRegion,sourceIndex,pageIndex,sourceRequested]);
  // The editor is mounted by the switch out of original-only view. Revalidate
  // the saved content against that live session before applying a command.
  useLayoutEffect(()=>{
    if (!paired || !api.current) return;
    // eslint-disable-next-line react/react-compiler -- A queued command must run once, after ProseMirror has attached and before the user can edit.
    if(pendingCompare) { setPendingCompare(false);openComparison(); }
    if (!attach) return;
    setAttach(null);
    const target = api.current.capture(attach.id);
    if (!props.locked && props.session.content===attach.content && target &&
      api.current.apply(target,{kind:'associate',location:attach.location})) {
      syncSelected.current=attach.id;
      api.current.reveal(attach.id);
      setSelected(attach.id);
      setLocation(attach.location);
      setNarrowTab('draft');
      showFoldNotice(t('已关联原页区域，可撤销。'));
    } else setError(t('目标已变化或区域已关联，未修改校订稿。'));
  },[paired,pendingCompare,openComparison,attach,props.locked,props.session,showFoldNotice,t]);
  useLayoutEffect(()=>{
    const layer=visibleLayer, editor=api.current?.view, page=layer?.page;
    if(!paired || !editor || !layer?.available() || !page || !source || source.textCopyAllowed===false ||
        !sameOriginalVersion(page.source,source.source) || page.materialId!==content.materialId || page.pageIndex!==pageIndex ||
        !CSS.highlights || typeof Highlight==='undefined') return;
    // Keep comparisons bounded to the current page. No mark is inserted into
    // ProseMirror. Copy, input, undo, saved drafts and export stay untouched.
    const ranges:Range[]=[];
    let work=0;
    for(const block of content.blocks) {
      if(block.kind!=='paragraph' || block.review==='reviewed' || block.sources[0]?.pageIndex!==pageIndex) continue;
      work+=page.blocks.length;
      if(work>24_000 || ranges.length>=100 || block.text.length>8192) break;
      const offsets=proofreadingDifferences(block,page);
      if(!offsets.length) continue;
      const el=editor.dom.querySelector('[data-structured-block="'+CSS.escape(block.id)+'"]');
      const text=el?.firstChild;
      if(!text || text.nodeType!==Node.TEXT_NODE || text.textContent!==block.text) continue;
      for(const offset of offsets) {
        const range=new Range();
        range.setStart(text,offset);range.setEnd(text,offset+1);ranges.push(range);
      }
    }
    if(!ranges.length)return;
    const key='malo-proof-differences', highlight=new Highlight(...ranges);
    CSS.highlights.set(key,highlight);
    return ()=>{if(CSS.highlights.get(key)===highlight)CSS.highlights.delete(key)};
  },[paired,visibleLayer,content,source,pageIndex,editorResourceKey]);
  useLayoutEffect(()=>{
    api.current?.focusBlock(paired ? selected : '');
  },[paired,selected,mode,editorResourceKey]);
  useLayoutEffect(()=>{
    if (props.embedded) flushView();
  },[props.embedded,mode,flushView]);
  const viewCommands=<>
    {entries.length>0 && <fieldset className="proof-segment" aria-label={t('校对模式')}>
      <button type="button" aria-pressed={paper} onClick={()=>changeMode('original')}>{t('原件')}</button>
      <button type="button" aria-label={t('并排校对')} aria-pressed={paired} onClick={()=>changeMode('proofread')}>
        <MaloIcon name="proof"/><span>{t('并排校对')}</span>
      </button>
    </fieldset>}
    {paper && source && <fieldset className="proof-segment paper-selection" aria-label={t('选择方式')}>
      {source.kind==='pdf' && <button type="button" disabled={!frameAllowed} aria-pressed={!selectRegion}
        onClick={()=>showFrame(false)} aria-label={t('选取文字')}><MaloIcon name="selectText"/><span>{t('选取文字')}</span></button>}
      <button type="button" ref={frameButton} disabled={!frameAllowed} aria-pressed={selectRegion}
        onClick={()=>showFrame(!selectRegion)} aria-label={t('框选区域')}><MaloIcon name="selectRegion"/><span>{t('框选区域')}</span></button>
    </fieldset>}
    {paired && <div className="proof-view-actions">
      {locations.length<=1 ?
        <button type="button" disabled={!currentBlock} aria-label={t('查看原页')} onClick={()=>locate(selected)}>
          <MaloIcon name="original"/><span>{t('查看原页')}</span></button> :
        <ActionMenu label={t('查看原页')} icon={<MaloIcon name="original"/>}>
          {locations.map((item,i)=><MenuItem key={i} onClick={()=>locate(selected,i)}>
            {t('原件')} {entries.findIndex(entry=>sameOriginalVersion(item,entry.version))+1} · {t('第 {n} 页').replace('{n}', String(item.pageIndex+1))} · {i+1}
          </MenuItem>)}
        </ActionMenu>}
      <button type="button" aria-expanded={panel} aria-label={t('待核列表')} onClick={()=>setPanel(!panel)}>
        <span>{t('待核列表')}</span>{pending.length}<ChevronDown/>
      </button>
    </div>}
  </>;
  const draftTools=<header className="proof-draft-head">
    <strong>{t('校订稿')}</strong>
    {!paired && <span>{t(mode==='read'?'阅读':'编辑')}</span>}
    <div className="proof-edit">
      {!props.embedded && <ToolButton label={t('修改当前块')} disabled={disabled||!canEditBlock} reason={reason}
        onClick={edit}><MaloIcon name="prose"/></ToolButton>}
      <ToolButton label={t('撤销')} disabled={disabled || !undoDepth(props.session.state)}
        reason={disabled ? reason : t('没有可撤销的操作')} onClick={()=>api.current?.undo()}><MaloIcon name="undo"/></ToolButton>
      <ToolButton label={t('重做')} disabled={disabled || !redoDepth(props.session.state)}
        reason={disabled ? reason : t('没有可重做的操作')} onClick={()=>api.current?.redo()}><MaloIcon name="redo"/></ToolButton>
      <ActionMenu label={t('文字块')} icon={null}>
        <MenuItem disabled={disabled || !canEditBlock} reason={disabled ? reason : t('请选择文字块或公式；表格请选中单元格内容。')}
          onClick={edit}>{t('修改当前块')}</MenuItem>
          <MenuItem disabled={disabled || currentBlock?.kind !== 'paragraph'} reason={disabled ? reason : t('请选择普通文字行。')} onClick={() => openStructure('convert-table')}>{t('普通行转表格…')}</MenuItem>
          <MenuItem disabled={disabled || currentBlock?.kind !== 'paragraph'} reason={disabled ? reason : t('请选择普通文字行。')} onClick={() => openStructure('convert-formula')}>{t('普通行转公式…')}</MenuItem>
          <MenuItem disabled={disabled || !textBlock} reason={disabled ? reason : t('请选择文字块。')} onClick={() => openStructure('split-block')}>{t('拆分文字块…')}</MenuItem>
          <MenuItem disabled={disabled || !canMergeText} reason={disabled ? reason : t('下一个块须为同类文字；标题层级及列表属性须一致。')} onClick={() => openStructure('merge-block')}>{t('合并相邻文字块…')}</MenuItem>
          <MenuItem disabled={disabled || !canEditTable} reason={disabled ? reason : t('请选择表格或其中的内容。')} onClick={() => openStructure('table')}>{t('表格行列…')}</MenuItem>
          <MenuItem disabled={disabled || !canEditTable} reason={disabled ? reason : t('请选择表格或其中的内容。')} onClick={() => openStructure('merge')}>{t('合并／拆分单元格…')}</MenuItem>
          <MenuItem disabled={disabled || !structureContext || structureContext.siblings.length < 2} reason={disabled ? reason : t('请选择要移动的内容块。')} onClick={() => openStructure('move')}>{t('阅读顺序…')}</MenuItem>
      </ActionMenu>
    </div>
  </header>;
  const sourceControls=<>
              {entries.length > 1 && (
                <select
                  aria-label={t('原件来源')}
                  value={sourceIndex}
                  onChange={(event) => switchSource(Number(event.target.value))}
                >
                  {entries.map((entry, index) => (
                    <option key={sourceVersionKey(entry.version)} value={index}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              )}
              {!source && <span>{t('原件')} · {t(props.sourcePending ? '正在准备…' : '未关联')}</span>}
    {source && <>
      {source.kind==='pdf' && !paired && <FindHere id={content.materialId} original t={t}/>}
                  {source.kind === 'pdf' && source.textCopyAllowed !== false && !selectRegion && (
                    <WorkspaceFindRange input={{ original: source, materialId: content.materialId }} current={pageIndex} t={t}
                      onReveal={hit => {
                        movePage(hit.index);
                        void revealOriginal({
                          documentId: content.materialId, source: source.source,
                          pageIndex: hit.index, from: hit.from, to: hit.to, quote: hit.quote,
                        });
                        if (hit.location && sameOriginalVersion(hit.location, source.source)) {
                          setLocation(hit.location);
                        }
                      }} />
                  )}
      {paper && !selectRegion && props.onRecognize &&
        <button type="button" disabled={!recognizeAllowed} aria-haspopup="dialog" aria-label={t('本地识别')} onClick={()=>props.onRecognize?.(pageIndex)}>
          <MaloIcon name="recognize"/><span>{t('本地识别')}</span>
        </button>}
      <OriginalReadingControls key={sourceVersionKey(source.source)} source={source} compact={paired}
        pageIndex={pageIndex} size={originalSize} onSize={setOriginalSize} onPage={movePage} t={t}/>
      {paired && props.onRecognizeRegion && <button type="button" ref={frameButton}
        aria-label={t('重新识别')} aria-pressed={selectRegion} disabled={!recognizeAllowed} onClick={()=>showFrame(!selectRegion)}>
        <MaloIcon name="recognize"/><span>{t('重新识别')}</span>
      </button>}
    </>}
  </>;
  const reviewControls=<footer className="proof-draft-edge">
    {paired && <>
      <Button disabled={disabled || !currentBlock || currentBlock.review==='reviewed'} onClick={check}>
        <CircleCheck/>{t(currentBlock?.review==='reviewed'?'已核对':'标为已核')}
      </Button>
      <Button variant="outline" disabled={!pending.length} onClick={nextPending}><ArrowRight/>{t('下一待核')}</Button>
      <output>{reviewTotal-pending.length} / {reviewTotal} {t('已核')}</output>
    </>}
    {!paired && <FindHere id={content.materialId} t={t}/>}
    {paired ? <ProofSelectionAction documentId={content.materialId} t={t}/> : <AiSelectionButton documentId={content.materialId} t={t}/>}
    {props.saveControl}
  </footer>;
  return (
    <section
      className="structured-proofreading-workspace comparison-reader"
      data-mode={mode}
      aria-label={t('校对任务')}
    >
      {!props.embedded && (
        <header className="structured-workspace-head">
          <strong title={props.name}>{props.name}</strong>
          <ToolButton
            label={t(
              save === 'busy'
                ? '保存中…'
                : save === 'error'
                  ? '保存失败'
                  : currentSaved && save === 'saved'
                    ? '校订稿已保存'
                    : '保存校订稿',
            )}
            disabled={save === 'busy'}
            onClick={() => {
              void saveCurrent();
            }}
          >
            <Save />
            <span>
              {t(
                save === 'busy'
                  ? '保存中…'
                  : save === 'error'
                    ? '保存失败'
                    : currentSaved && save === 'saved'
                      ? '校订稿已保存'
                      : '保存校订稿',
              )}
            </span>
          </ToolButton>
          <ActionMenu label={t('视图')} icon={<ListChecks />}>
            {(['read', 'edit', 'proofread'] as const).map((value) => (
              <MenuItem
                key={value}
                checked={mode === value}
                onClick={() => changeMode(value)}
              >
                {t(
                  value === 'read'
                    ? '阅读校订稿'
                    : value === 'edit'
                      ? '编辑校订稿'
                      : '原件与稿校对',
                )}
              </MenuItem>
            ))}
            <MenuItem
              disabled
              reason={t('结构稿保留表格和公式，源码仅用于局部公式。')}
            >
              {t('源码视图')}
            </MenuItem>
            {(
              [
                'collapse-all',
                'expand-all',
                'focus-current',
                'restore-focus',
              ] as const
            ).map((action, index) => (
              <MenuItem
                key={action}
                onClick={() => requestChapterCommand(scope, action)}
              >
                {t(
                  [
                    '收起所有章节',
                    '展开所有章节',
                    '聚焦当前章节',
                    '恢复章节视图',
                  ][index],
                )}
              </MenuItem>
            ))}
            {props.onChapterDelivery && (
              <MenuItem
                onClick={() => requestChapterCommand(scope, 'export-current')}
              >
                {t('导出当前章节')}
              </MenuItem>
            )}
          </ActionMenu>
        </header>
      )}
      {props.tools ? createPortal(viewCommands,props.tools) :
        <div className="structured-workspace-tools">{viewCommands}</div>}
      {error && (
        <p className="structured-workspace-error" role="alert">
          {error}
        </p>
      )}
      {saveError && (
        <p className="structured-workspace-error" role="alert">
          {saveError}
        </p>
      )}
      {foldNotice && <output className="notice" ref={foldNoticeRef}>{foldNotice}</output>}
      {mode === 'proofread' && (
        <ComparisonSideControl className="structured-narrow-tabs" side={narrowTab === 'original' ? 'left' : 'right'} labels={[t('原件'), t('校订稿')]}
          onSide={side => changeNarrowTab(side === 'left' ? 'original' : 'draft')} label={t('校对视图')} />
      )}
      <div className="proof-document" data-region={selectRegion} data-tab={narrowTab}>
      <DualDocumentColumns reading className="structured-proofreading-panes" ratio={proofRatio} onRatio={setProofRatio} label={t('调整校对宽度')} data-tab={narrowTab}>
        {paper || paired ? (
          <div className="proof-sheet">
            {paired && <header className="proof-original-head">
              <strong>{t('原件')}</strong><span>{t('只读')}</span>
              {sourceControls}
            </header>}
          <section
            className="structured-original-pane"
            aria-label={t('原件')}
            ref={originalPane}
            onLoadCapture={() => {
              if (
                originalPane.current &&
                pendingOriginalScroll.current !== null
              )
                originalPane.current.scrollTop = pendingOriginalScroll.current;
            }}
            onScroll={() => {
              if (pendingOriginalScroll.current === null) scheduleView();
            }}
          >
            {source ? (
              <OriginalPageView
                source={source}
                textOnlyRegions={textOnlyRegions}
                materialId={content.materialId}
                onTextPage={receiveOriginalText}
                size={originalSize}
                pageIndex={pageIndex}
                location={location}
                revealLocation={!!location && (paired || searchLocation===location)}
                targets={interactiveBoxes}
                onTarget={(id,item)=>{
                  const index=structuredBlockSources(content,id).findIndex(link=>JSON.stringify(link)===JSON.stringify(item));
                  if (index>=0) {locate(id,index,false);setNarrowTab('draft');}
                }}
                controls={{
                  host:regionHost, selected, blocks, close:()=>showFrame(false),
                  onRecognize:recognizeAllowed && props.onRecognizeRegion ? ()=>{
                    if (box) props.onRecognizeRegion?.(pageIndex,box);
                  } : undefined,
                  onAssociate:!props.locked && frameAllowed ? (id,link)=>{
                    if(!box || !sameOriginalVersion(link,source.source) || link.pageIndex!==pageIndex) return;
                    setAttach({id,location:link,content});
                    changeMode('proofread');
                  } : undefined,
                }}
                t={t}
                selectRegion={selectRegion}
                onSuggestRegion={props.onRecognizeRegion && props.recognition && sameOriginalVersion(props.recognition.spec.source, source.source)
                  ? value => { setSelectRegion(true); setRegion({ source, pageIndex, value }); }
                  : undefined}
                selectionRegion={box}
                onRegion={(value) =>
                  setRegion(value ? { source, pageIndex, value } : null)
                }
              />
            ) : props.sourcePending ? (
              <LoadingIndicator
                pending
                label={t('正在准备原页…')}
                scopeKey={
                  activeEntry ? sourceVersionKey(activeEntry.version) : ''
                }
              />
            ) : (
              <p role="alert">
                {props.sourceError || t('对应原件版本不可用，原关联保留。')}
                {props.onRetrySource && (
                  <Button variant="outline" onClick={props.onRetrySource}>
                    {t('重试原件')}
                  </Button>
                )}
              </p>
            )}
          </section>
          {paper && <footer className="malo-page-edge">{sourceControls}</footer>}
          </div>
        ) : null}
        {!paper ? <div className="proof-manuscript">
          {draftTools}
        <section
          className="structured-draft-pane reader-scroll"
          aria-label={t('校订稿')}
          ref={draftPane}
          onLoadCapture={() => {
            if (draftPane.current && pendingDraftScroll.current !== null)
              draftPane.current.scrollTop = pendingDraftScroll.current;
          }}
          onScroll={() => {
            if (
              draftPane.current?.clientHeight &&
              pendingDraftScroll.current === null
            ) {
              scrolls.current[mode === 'proofread' ? 'proofread' : 'normal'] =
                draftPane.current.scrollTop;
              scheduleView();
            }
          }}
        >
          <div
            className="markdown-body structured-draft-body"
            style={props.bodyStyle}
            ref={host}
          />
        </section>
          {reviewControls}
        </div> : null}
      </DualDocumentColumns>
      {selectRegion && <aside className="malo-region-panel" aria-label={t('框选区域')} ref={setRegionHost}/>}
      </div>
      {mode === 'proofread' && panel && (
        <aside className="structured-review-list" aria-label={t('待核列表')}>
          {pending.length ? (
            pending.slice(0, 100).map((block) => (
              <Button
                key={block.id}
                variant="ghost"
                aria-pressed={selected === block.id}
                onClick={() => { locate(block.id,0,false);setPanel(false);setNarrowTab('draft'); }}
              >
                {'text' in block
                  ? block.text.slice(0, 60) || t('空内容')
                  : t(
                      block.kind === 'formula'
                        ? '公式'
                        : block.kind === 'table'
                          ? '表格'
                          : '图片',
                    )}
              </Button>
            ))
          ) : (
            <p>{t('已核对全部现有块')}</p>
          )}
          {pending.length > 100 && (
            <p>{t('列表显示前100项，可用下一待核继续。')}</p>
          )}
        </aside>
      )}
      {replacementDialog && <StructuredReplacementDialog
        target={replacementDialog.target}
        stale={props.session.state.doc !== replacementDialog.target.doc}
        locked={!!props.locked || mode === 'read'}
        composing={replacementDialog.api.view.composing}
        t={t}
        onClose={() => setReplacementDialog(null)}
        onApply={selected => {
          if (replacementDialog.api !== api.current || !replacementDialog.api.applyReplacement(selected)) return false;
          commandFocus.current = replacementDialog.api;
          setReplacementDialog(null);
          setError('');
          setNarrowTab('draft');
          redraw();
          return true;
        }}
      />}
      {comparison && (
        <RecognitionComparisonDialog
          name={props.name}
          recognition={comparison.recognition}
          target={comparison.block}
          locked={!!props.locked}
          reading={mode === 'read'}
          onEdit={() => changeMode('edit')}
          onClose={() => setComparison(null)}
          t={t}
          onApply={(pageId, block, action) => {
            const page =
              latest.current.recognition &&
              libraryRecognitionVersions(latest.current.recognition)
                .flatMap((value) => value.candidates)
                .find((value) => value.id === pageId);
            if (
              !page ||
              !candidateBlocks(page).some(
                (value) => JSON.stringify(value) === JSON.stringify(block),
              ) ||
              comparison.api !== api.current
            )
              return false;
            const okay = comparison.api.applyRecognition(
              comparison.target,
              block,
              action,
            );
            if (okay) {
              approvalFocus.current = comparison.api;
              setError('');
              redraw();
            }
            return okay;
          }}
        />
      )}
      {fullComparison && (
        <StructuredVersionComparison
          versions={fullComparison.versions}
          resources={props.resources}
          stale={fullComparison.fingerprint !== versionFingerprint}
          onRestore={props.onRestoreVersion && !props.locked ? async (version: StructuredVersion) => {
            const restore = latest.current.onRestoreVersion;
            if (!restore || latest.current.locked || api.current?.view.composing || fullComparison.fingerprint !== versionFingerprint)
              throw new Error('structured-version-recovery-stale');
            await restore(version);
          } : undefined}
          onClose={() => setFullComparison(null)}
          t={t}
        />
      )}
      {commandDialog && <StructuredCommandDialog
        selectedRows={commandDialog.selectedRows}
        table={commandDialog.block.kind === 'table' ? commandDialog.block : undefined}
        block={commandDialog.block} siblings={commandDialog.siblings} initial={commandDialog.initial} initialOffset={commandDialog.initialOffset}
        stale={commandDialog.target.state !== props.session.state}
        locked={!!props.locked || mode === 'read'} t={t} onClose={() => setCommandDialog(null)}
        onApply={command => {
          if (api.current !== commandDialog.api || !commandDialog.api.applyCommand(commandDialog.target, command)) return false;
          commandFocus.current = commandDialog.api; setCommandDialog(null); setError(''); redraw(); return true;
        }}
      />}
      {dialog && (
        <DialogFrame
          title={t(
            dialog.block.kind === 'formula' ? '修改公式源内容' : '修改当前块',
          )}
          closeLabel={t('取消')}
          onClose={() => setDialog(null)}
          className="structured-edit-dialog"
          actions={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                {t('取消')}
              </Button>
              <Button
                disabled={dialog.composing}
                onClick={() => {
                  const okay =
                    dialog.api === api.current &&
                    dialog.api.apply(dialog.target, {
                      kind:
                        dialog.block.kind === 'formula' ? 'formula' : 'text',
                      value: dialog.value,
                    });
                  if (okay) {
                    setDialog(null);
                    setError('');
                    redraw();
                  } else
                    setDialogError(t('稿件或编辑状态已改变，请重新打开修改。'));
                }}
              >
                {t('采纳修改')}
              </Button>
            </>
          }
        >
          <p>{t('只修改此块，原页关联和结构保留；修改后重新待核。')}</p>
          {dialogError && <p role="alert">{dialogError}</p>}
          <label>
            {t('原内容')}
            <pre>
              {dialog.block.kind === 'formula'
                ? dialog.block.latex
                : 'text' in dialog.block
                  ? dialog.block.text
                  : ''}
            </pre>
          </label>
          <label>
            {t('新内容')}
            <textarea
              value={dialog.value}
              maxLength={2_000_000}
              onChange={(event) =>
                setDialog({ ...dialog, value: event.target.value })
              }
              onCompositionStart={() =>
                setDialog((current) =>
                  current ? { ...current, composing: true } : null,
                )
              }
              onCompositionEnd={() =>
                setDialog((current) =>
                  current ? { ...current, composing: false } : null,
                )
              }
            />
          </label>
          {dialog.block.kind === 'formula' && (
            <StructuredFormulaPreview
              value={dialog.value}
              display={dialog.block.display}
              composing={dialog.composing}
              t={t}
            />
          )}
        </DialogFrame>
      )}
    </section>
  );
}
