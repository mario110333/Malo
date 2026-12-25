/* eslint-disable react/react-compiler -- This editor coordinates immutable CM states and imperative view leases. */
import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { clipboardMarkdown } from '@/lib/structured-clipboard';
import { ParagraphStyles, TablePicker } from './editor-controls';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import {
  sourceViewport,
  sourceLineOffset,
  captureSourceReturn,
  restoreSourceReturn,
  type ScrollEdge,
  type SourceViewport,
  type ScrollTail,
} from '@/lib/source-viewport';
import { ActionMenu, MenuItem } from './workspace-controls';
import {
  IndentIncrease,
  IndentDecrease,
  Link,
  List,
  ListOrdered,
  Quote,
  Code,
  Image,
} from 'lucide-react';
import { basicSetup, EditorView } from 'codemirror';
import { sourceChapterCommands, revealSourceChapter } from '@/lib/source-chapter-folds';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import {
  Compartment,
  EditorState,
  EditorSelection,
  StateEffect,
  StateField,
  Prec,
  type SelectionRange,
} from '@codemirror/state';
import {
  keymap,
  Decoration,
  ViewPlugin,
  type DecorationSet,
} from '@codemirror/view';
import type { SourceRange } from '@/hooks/use-source-selection';
import { registerAiSelection, validAiText, type AiUndo } from '@/lib/ai-selection';
import { SelectionExportButton } from './selection-context';
import { AiSelectionButton } from './selection-ai';
import {
  undo,
  redo,
  undoDepth,
  redoDepth,
  historyField,
  indentMore,
  indentLess,
  indentWithTab,
  isolateHistory,
} from '@codemirror/commands';
import { useWorkspaceFind, type SourceFindAdapter } from './workspace-find';
import { expandReplacement, unquoteReplacement, type SearchMatch } from '@/lib/compact-search';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { markdownLinkRange, markdownLinkReplacement, type MarkdownLinkRange } from '@/lib/markdown-link-target';
import { requestLocalLinkCommand } from '@/lib/local-link-events';
import { LocalLinkPicker } from './local-links';
import { MaloIcon } from './malo-icon';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { tags } from '@lezer/highlight';
function sourceLinkEvent(editor: EditorView, event: MouseEvent | KeyboardEvent, documentId: string, intent: 'follow' | 'menu') {
  if (!usesMarkdown(editor.state) || editor.composing || ('isComposing' in event && isCompositionKey(event))) return false;
  const position = 'clientX' in event ? editor.posAtCoords({ x: event.clientX, y: event.clientY }) : editor.state.selection.main.head;
  if (position == null) return false;
  const text = editor.state.doc.toString(), descriptor = { position };
  const range = markdownLinkRange(text, markdownLanguage.parser.parse(text), descriptor);
  if (!range) return false;
  event.preventDefault();
  requestLocalLinkCommand({ documentId, descriptor: { ...descriptor, href: range.href }, intent, userEvent: event });
  return true;
}
import { preserveSource, rawSource, setHandoffSource } from '@/lib/editor-history';
import {
  createEditorComposition,
  getEditorState,
  getEditorHistorySeed,
  markEditorReady,
  pendingSwitchSelection,
  pruneEditorSessions,
  registerEditorSession,
  registerCachedSourceBoundary,
  notifyEditorCommands,
  saveEditorState,
} from '@/lib/editor-session';
import {
  formatMarkdown,
  sourceParagraphLevel,
  insertMarkdownTable,
  insertMarkdown,
} from '@/lib/editor-commands';
import { renderDocument } from '@/lib/markdown';
import { sourceFormAt,sourceMarkup,type SourceForm } from '@/lib/source-insertion';
import { InsertImagePreview } from './insert-image-preview';
import { validateMarkdownPatches } from '@/lib/markdown-diagnostics';
import { FormatCheckCommand, TextCheckTools } from './format-check-command';

export type EditorActions = {
  find: () => void;
  selectedRange: (documentId:string) => SourceRange|null;
  markRange: (range: SourceRange | null) => void;
  revealMark: () => void;
  visibleLine: () => number;
  scrollToLine: (line: number, edge?: ScrollEdge, tail?: ScrollTail) => void;
  scroller: () => HTMLElement | null;
  viewport: () => SourceViewport | null;
  showViewport: (from: number | null, to?: number) => void;
};
type SourceSession = { state: EditorState; top: number; label: string };
type SourcePreedit = {
  before: EditorState;
  group: ReturnType<typeof createEditorComposition>;
  cancelled: boolean;
};

// Never retain an unconfirmed replacement in a draft, even on teardown.
function endSourceSession(editor: EditorView, pending: { current: SourcePreedit | null }) {
  const draft = pending.current;
  pending.current = null;
  draft?.group.dispose();
  return draft?.before ?? editor.state;
}

registerCachedSourceBoundary(id => {
  const cached = getEditorState<SourceSession>('source', id)?.state;
  if (cached) saveEditorState('source',id,cached.state.field(rawSource),{
    ...cached, state: cached.state.update({annotations:isolateHistory.of('full')}).state,
  });
});
const mappedSelection = StateEffect.define<SourceRange | null>();
const findMatches = StateEffect.define<{matches: SearchMatch[]; current: SearchMatch | null}>();
const findState = StateField.define<{matches: SearchMatch[]; current: SearchMatch | null}>({
  create: () => ({matches: [], current: null}),
  update(value,tr) { if (tr.docChanged) value = {matches: [],current:null}; for(const effect of tr.effects) if(effect.is(findMatches)) value=effect.value; return value; },
});
const findMarks = ViewPlugin.fromClass(class {
  decorations: DecorationSet = Decoration.none;
  constructor(view: EditorView) { this.paint(view); }
  update(update: import('@codemirror/view').ViewUpdate) { if(update.viewportChanged || update.docChanged || update.transactions.some(tr=>tr.effects.some(effect=>effect.is(findMatches)))) this.paint(update.view); }
  paint(view: EditorView) {
    const {matches,current}=view.state.field(findState), marks: import('@codemirror/state').Range<Decoration>[]=[];
    for(const visible of view.visibleRanges) {
      let lo=0,hi=matches.length;
      while(lo<hi){const mid=(lo+hi)>>>1;if(matches[mid].to<visible.from)lo=mid+1;else hi=mid;}
      for(let i=lo;i<matches.length && matches[i].from<=visible.to;i++) {
        const match=matches[i];if(match.to<=match.from)continue;
        marks.push(Decoration.mark({class: current?.from===match.from && current.to===match.to ? 'cm-workspace-find cm-workspace-find-current' : 'cm-workspace-find'}).range(match.from,match.to));
      }
    }
    this.decorations=Decoration.set(marks,true);
  }
},{decorations: value=>value.decorations});
// Explicit semantic colors supersede basicSetup's light-only fallback. The
// editor inherits day/moon tokens without reconfiguring its state or history.
const sourceHighlight = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.link, class: 'cm-source-link' },
  { tag: tags.url, class: 'cm-source-url' },
  { tag: tags.heading, class:'cm-source-heading' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '550' },
  { tag: tags.monospace, color: 'var(--foreground)' },
  { tag: [tags.meta, tags.comment, tags.processingInstruction], color: 'var(--muted-foreground)' },
  { tag: [tags.keyword, tags.atom, tags.bool, tags.number, tags.string, tags.attributeName, tags.typeName, tags.className], color: 'var(--primary)' },
]));
// Save As may change the file kind without changing the document ID or text.
// Swap CodeMirror's parser, list continuation and paste rules in place, so the
// same selection and history survive and long-lived handlers see the new kind.
const sourceSyntax = new Compartment();
const markdownSyntax = [markdown(), sourceHighlight];
function usesMarkdown(state: EditorState) {
  return sourceSyntax.get(state) === markdownSyntax;
}
function reconcileSourceState(state: EditorState, value: string) {
  if (state.field(rawSource) === value) return state;
  const before = state.doc.toString();
  const normalized = value.replace(/\r\n|\r/g, '\n');
  let from = 0;
  while (from < before.length && from < normalized.length && before[from] === normalized[from]) from++;
  let oldEnd = before.length, newEnd = normalized.length;
  while (oldEnd > from && newEnd > from && before[oldEnd - 1] === normalized[newEnd - 1]) {
    oldEnd--; newEnd--;
  }
  return state.update({
    changes: from === oldEnd && from === newEnd ? undefined : { from, to: oldEnd, insert: normalized.slice(from, newEnd) },
    effects: setHandoffSource.of(value),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.handoff',
  }).state;
}
const mappedDecoration = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) return Decoration.none;
    for (const effect of tr.effects)
      if (effect.is(mappedSelection)) {
        const r = effect.value;
        return r && r.to > r.from
          ? Decoration.set([
              Decoration.mark({ class: 'cm-preview-selection' }).range(
                Math.max(0, r.from),
                Math.min(tr.newDoc.length, r.to),
              ),
            ])
          : Decoration.none;
      }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
const previewViewport = StateEffect.define<{
  from: number;
  to: number;
} | null>();
const viewportState = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, transaction) {
    if (transaction.docChanged) return null;
    for (const effect of transaction.effects)
      if (effect.is(previewViewport)) return effect.value;
    return value;
  },
});
function viewportDecoration(editor: EditorView) {
  const range = editor.state.field(viewportState);
  if (!range) return Decoration.none;
  const lines = [];
  for (const visible of editor.visibleRanges) {
    let number = Math.max(
      Math.floor(range.from),
      editor.state.doc.lineAt(visible.from).number,
      1,
    );
    const last = Math.min(
      Math.ceil(range.to),
      editor.state.doc.lineAt(visible.to).number,
      editor.state.doc.lines,
    );
    for (; number <= last; number++)
      lines.push(
        Decoration.line({ class: 'cm-preview-viewport' }).range(
          editor.state.doc.line(number).from,
        ),
      );
  }
  return Decoration.set(lines, true);
}
const viewportPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(editor: EditorView) {
      this.decorations = viewportDecoration(editor);
    }
    update(update: import('@codemirror/view').ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(previewViewport)),
        )
      )
        this.decorations = viewportDecoration(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
const setImageAnchor = StateEffect.define<SelectionRange | null>();
const imageAnchor = StateField.define<SelectionRange | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setImageAnchor)) return effect.value;
    return value?.map(transaction.changes) ?? null;
  },
});

export default function MarkdownEditor({
  value,
  onChange,
  label,
  documentId,
  documentIds,
  active,
  locked = false,
  t,
  ref,
  onInsertImage,
  assetRoot,
  toolbarTarget,
  onSelection,
  initialLine,
  zoom = 100,
  wrap = true,
  onZoom,
  foldContext = 'single:source',
  markdownEnabled = true,
}: {
  assetRoot?: string;
  markdownEnabled?: boolean;
  foldContext?: string;
  zoom?: number;
  wrap?: boolean;
  onZoom?: (delta: number | null) => void;
  initialLine?: number;
  onSelection?: (range: SourceRange | null) => void;
  toolbarTarget?: HTMLElement | null;
  value: string;
  onChange: (value: string, documentId: string) => void;
  label: string;
  documentId: string;
  documentIds: string[];
  active: boolean;
  locked?: boolean;
  t: (key: string) => string;
  ref?: Ref<EditorActions>;
  onInsertImage?: (documentId: string, file?: File) => Promise<string | null>;
}) {
  const workspaceFind = useWorkspaceFind();
  const findController = useRef(workspaceFind); useLayoutEffect(()=>{findController.current = workspaceFind;},[workspaceFind]);
  const registerFind=workspaceFind?.register;
  const host = useRef<HTMLDivElement>(null);
  const lockedRef = useRef(locked); useLayoutEffect(() => {lockedRef.current = locked;}, [locked]);
  const editability = useRef(new Compartment());
  const freshState = useRef<((raw: string, markdown: boolean) => EditorState) | null>(null);
  useLayoutEffect(() => { view.current?.dispatch({effects: editability.current.reconfigure([EditorState.readOnly.of(locked), EditorView.editable.of(!locked)])}); notifyEditorCommands(); }, [locked]);
  const [styles, setStyles] = useState<[boolean | 'mixed', boolean | 'mixed']>([false,false]);
  const updateStyles = (state: EditorState) => {
    const tree = syntaxTree(state);
    const { from, to, empty } = state.selection.main;
    const status = (name: string) => {
      if (empty) {
        for (let node = tree.resolveInner(from, -1); node; node = node.parent!) {
          if (node.name === name && from > node.from && from < node.to) return true;
        }
        return false;
      }
      let until = from, gap = false, seen = false;
      tree.iterate({ from, to, enter(node) {
        if (node.name !== name || node.from >= to || node.to <= from) return;
        if (node.from > until) gap = true;
        until = Math.max(until,node.to);
        seen = true;
        return false;
      } });
      return seen && (gap || until < to) ? 'mixed' as const : seen;
    };
    const bold = status('StrongEmphasis'), italic = status('Emphasis');
    setStyles(old => old[0] === bold && old[1] === italic ? old : [bold, italic]);
  };
  const [level, setLevel] = useState(0),
    [, setHistoryState] = useState('0:0');
  const zoomCallback = useRef(onZoom);
  useLayoutEffect(() => {
    zoomCallback.current = onZoom;
  }, [onZoom]);
  const appearance = useRef(new Compartment());
  const appliedAppearance = useRef({ documentId, zoom, wrap });
  const displaySettings = useRef({ zoom, wrap });
  useLayoutEffect(() => {
    displaySettings.current = { zoom, wrap };
  }, [zoom, wrap]);
  const [insertDialog, setInsertDialog] = useState<(SourceForm & {id:string; snapshot:string}) | null>(null);
  const [insertError, setInsertError] = useState('');
  const { message: foldNotice, showForSelection: showFoldNotice, ref: foldNoticeRef, style: foldNoticeStyle } = useTransientNotice();
  const [imageBusy, setImageBusy] = useState(false);
  const insertSession = useRef(0);
  const restoreInsertFocus = useRef(false);
  const linkPointer = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  const selectionCallback = useRef(onSelection),
    mark = useRef<SourceRange | null>(null);
  useLayoutEffect(() => {
    selectionCallback.current = onSelection;
  }, [onSelection]);
  const view = useRef<EditorView | null>(null);
  const patchRevision = useRef(0);
  const currentId = useRef('');
  const preedit = useRef<SourcePreedit | null>(null);
  useEffect(() => {
    if (!registerFind) return;
    const adapter: SourceFindAdapter = {
      view: () => view.current?.scrollDOM ?? null,
      capture: () => {
        const editor = view.current;
        if (!editor) return null;
        const position = sourceViewport(editor);
        const offset = editor.state.doc.line(Math.min(editor.state.doc.lines, Math.floor(position.line))).from;
        return { version: editor.state.doc.toString(), offset, quote: editor.state.doc.sliceString(offset, offset + 32), top: (editor.coordsAtPos(offset)?.top ?? editor.scrollDOM.getBoundingClientRect().top) - editor.scrollDOM.getBoundingClientRect().top, viewport: { width: editor.scrollDOM.clientWidth, scrollTop: editor.scrollDOM.scrollTop, font: getComputedStyle(editor.contentDOM).font, lineHeight: editor.defaultLineHeight } };
      },
      restore: saved => {
        const editor = view.current;
        if (!editor || currentId.current !== documentId || saved.offset > editor.state.doc.length || editor.state.doc.sliceString(saved.offset, saved.offset + 32) !== saved.quote) return false;
        revealSourceChapter(editor, saved.offset);
        const exact = saved.viewport && saved.viewport.width === editor.scrollDOM.clientWidth && saved.viewport.font === getComputedStyle(editor.contentDOM).font && saved.viewport.lineHeight === editor.defaultLineHeight && saved.version === editor.state.doc.toString() ? saved.viewport.scrollTop : undefined;
        // A pending scrollIntoView runs after custom measure writes. Do not queue
        // it when restoring an already validated viewport in the same layout.
        if (exact === undefined) editor.dispatch({ effects: EditorView.scrollIntoView(saved.offset, { y: 'start' }) });
        if (exact !== undefined) editor.scrollDOM.scrollTop = exact;
        editor.requestMeasure({ read: () => (editor.coordsAtPos(saved.offset)?.top ?? editor.scrollDOM.getBoundingClientRect().top) - editor.scrollDOM.getBoundingClientRect().top - saved.top, write: delta => { if (view.current === editor) editor.scrollDOM.scrollTop = exact ?? editor.scrollDOM.scrollTop + delta; } });
        return true;
      },
      revision:()=>patchRevision.current,
      text: () => view.current?.state.doc.toString() ?? '',
      anchor: () => view.current?.state.selection.main.head ?? 0,
      selection: () => { const editor=view.current; return editor ? editor.state.sliceDoc(editor.state.selection.main.from,editor.state.selection.main.to) : ''; },
      highlight: (matches,current) => { const editor=view.current;if(editor && currentId.current===documentId)editor.dispatch({effects:findMatches.of({matches,current})}); },
      reveal: match => {
        const editor=view.current;if(!editor)return;
        editor.dispatch({effects:EditorView.scrollIntoView(match.from,{y:'center'})});
      },
      replace: (matches,replacement,regexp,expectedText) => {
        if (lockedRef.current) return false;
        const editor=view.current;
        if(!editor || editor.composing || editor.compositionStarted || editor.state.readOnly || editor.state.doc.toString()!==expectedText || currentId.current!==documentId)return false;
        const changes=matches.map(match=>({from:match.from,to:match.to,insert:regexp ? expandReplacement(match,replacement) : unquoteReplacement(replacement)}));
        editor.dispatch({changes,annotations:isolateHistory.of('full'),userEvent:'input.replace'});
        return true;
      },
    };
    return registerFind(documentId,'source',adapter);
  }, [registerFind, documentId]);
  useEffect(() => {
    if (!insertDialog && restoreInsertFocus.current) {
      restoreInsertFocus.current = false;
      view.current?.focus();
    }
  }, [insertDialog]);
  const selections = useRef(new Map<string, EditorSelection>());
  const pendingImages = useRef(new Map<string, EditorState>());
  const imageRequest = useRef(onInsertImage);
  useLayoutEffect(() => {
    imageRequest.current = onInsertImage;
  }, [onInsertImage]);
  const insertImage = useCallback(async (file?: File) => {
    const editor = view.current,
      id = currentId.current;
    if (!editor || !imageRequest.current || pendingImages.current.has(id))
      return;
    editor.dispatch({
      effects: setImageAnchor.of(editor.state.selection.main),
    });
    pendingImages.current.set(id, editor.state);
    try {
      const markdown = await imageRequest.current(id, file);
      const state = pendingImages.current.get(id);
      const selection = state?.field(imageAnchor);
      if (!markdown || !state || !selection) return;
      const transaction = state.update({
        changes: { from: selection.from, to: selection.to, insert: markdown },
        selection: { anchor: selection.from + markdown.length },
        effects: setImageAnchor.of(null),
        userEvent: 'input.image',
      });
      if (currentId.current === id && view.current)
        view.current.dispatch(transaction);
      else {
        saveEditorState('source', id, transaction.state.field(rawSource), {
          state: transaction.state,
          top: getEditorState<SourceSession>('source', id)?.state.top ?? 0,
          label: getEditorState<SourceSession>('source', id)?.state.label ?? '',
        });
        change.current(transaction.state.field(rawSource), id);
      }
    } finally {
      pendingImages.current.delete(id);
    }
  }, []);
  const change = useRef(onChange);
  const scrollToLine = (line: number, edge?: ScrollEdge, tail?: ScrollTail) => {
    const editor = view.current;
    if (!editor) return;
    const mappedLine = tail && edge !== 'start' ? tail.line : line;
    const target = editor.state.doc.line(
      Math.max(1, Math.min(editor.state.doc.lines, Math.floor(mappedLine))),
    );
    revealSourceChapter(editor, target.from);
    const write = () => {
      const root = editor.scrollDOM;
      const offset =
        editor.documentTop - root.getBoundingClientRect().top + root.scrollTop;
      const maximum = Math.max(0, root.scrollHeight - root.clientHeight);
      const natural = offset + sourceLineOffset(editor, mappedLine) - 20;
      const top =
        edge === 'start'
          ? 0
          : tail
            ? Math.max(0, Math.min(maximum, natural)) * (1 - tail.progress) + maximum * tail.progress
          : edge === 'end'
            ? maximum
            : natural;
      if (Math.abs(root.scrollTop - top) > 0.75) root.scrollTop = top;
    };
    write();
    if (target.from < editor.viewport.from || target.from > editor.viewport.to)
      editor.requestMeasure({ key: host, read: () => null, write });
  };
  useImperativeHandle(
    ref,
    () => ({
      selectedRange(id) {
        const range=view.current?.state.selection.main;
        if(currentId.current!==id || !range || range.empty || preedit.current)return null;
        return {from:range.from,to:range.to,head:range.head};
      },
      markRange(range) {
        mark.current = range;
        view.current?.dispatch({ effects: mappedSelection.of(range) });
      },
      revealMark() {
        const editor = view.current,
          range = mark.current;
        if (!editor || !range) return;
        const root = editor.scrollDOM,
          box = root.getBoundingClientRect(),
          first = editor.coordsAtPos(range.from),
          last = editor.coordsAtPos(range.to);
        if (
          first &&
          last &&
          first.top >= box.top + box.height * 0.2 &&
          last.bottom <= box.bottom - box.height * 0.2
        )
          return;
        const target =
          first && last && last.bottom - first.top <= box.height * 0.6
            ? Math.floor((range.from + range.to) / 2)
            : (range.head ?? range.from);
        editor.dispatch({
          effects: EditorView.scrollIntoView(target, { y: 'center' }),
        });
        editor.requestMeasure({
          key: mark,
          read: (view) => view.coordsAtPos(target),
          write: (at) => {
            if (at) {
              const bounds = root.getBoundingClientRect();
              root.scrollTop +=
                (at.top + at.bottom) / 2 - bounds.top - bounds.height * 0.4;
            }
          },
        });
      },
      visibleLine() {
        return view.current ? sourceViewport(view.current).line : 1;
      },
      scroller: () => view.current?.scrollDOM ?? null,
      viewport: () => (view.current ? sourceViewport(view.current) : null),
      showViewport(from, to = from ?? 1) {
        const editor = view.current;
        if (!editor) return;
        const range = from === null ? null : { from, to };
        editor.dispatch({ effects: previewViewport.of(range) });
      },
      find: () => findController.current?.open(currentId.current, 'source'),
      scrollToLine,
    }),
    [],
  );
  const language = useRef(new Compartment());
  useLayoutEffect(() => {
    change.current = onChange;
  }, [onChange]);
  useLayoutEffect(() => {
    pruneEditorSessions(documentIds);
    for (const id of selections.current.keys())
      if (!documentIds.includes(id)) selections.current.delete(id);
    if (!active) {
      if (view.current) {
        const old = view.current;
        const state = endSourceSession(old, preedit);
        saveEditorState('source', currentId.current, state.field(rawSource), {
          state,
          top: old.scrollDOM.scrollTop,
          label: old.contentDOM.getAttribute('aria-label') ?? '',
        });
        old.destroy();
        view.current = null;
      }
      return;
    }
    const phrases = Object.fromEntries(
      Object.entries({
        Find: '查找',
        Replace: '替换',
        next: '下一个',
        previous: '上一个',
        all: '全部匹配',
        'match case': '区分大小写',
        regexp: '正则表达式',
        'by word': '全词匹配',
        replace: '替换',
        'replace all': '全部替换',
        close: '关闭',
        'Go to line': '跳转到行',
        go: '跳转',
        'current match': '当前匹配',
        'on line': '所在行',
        'replaced match on line $': '已替换第 $ 行的匹配',
        'replaced $ matches': '已替换 $ 处匹配',
      }).map(([key, text]) => [key, t(text)]),
    );
    const localeExtensions = [
      EditorView.contentAttributes.of({ 'aria-label': label }),
      EditorState.phrases.of(phrases),
    ];
    const updateLanguage = (target: EditorView) => {
      target.dispatch({
        effects: language.current.reconfigure(localeExtensions),
      });
    };
    const editor = view.current;
    if (
      editor &&
      currentId.current === documentId &&
      (preedit.current?.before ?? editor.state).field(rawSource) === value
    ) {
      if (usesMarkdown(editor.state) !== markdownEnabled)
        editor.dispatch({ effects: sourceSyntax.reconfigure(markdownEnabled ? markdownSyntax : []) });
      if (editor.contentDOM.getAttribute('aria-label') !== label)
        updateLanguage(editor);
      return;
    }
    const previous = editor && endSourceSession(editor, preedit);
    if (editor && previous && documentIds.includes(currentId.current)) {
      saveEditorState('source', currentId.current, previous.field(rawSource), {
        state: previous,
        top: editor.scrollDOM.scrollTop,
        label: editor.contentDOM.getAttribute('aria-label') ?? '',
      });
      selections.current.set(currentId.current, previous.selection);
    }
    const cached = getEditorState<SourceSession>('source', documentId)?.state;
    const rebased = cached ? reconcileSourceState(cached.state, value) : null;
    const selection = selections.current.get(documentId);
    const initialValue = rebased?.field(rawSource) ?? getEditorHistorySeed('source', documentId, value) ?? value;
    const normalized = initialValue.replace(/\r\n|\r/g, '\n');
    const makeState = (raw: string, enabled: boolean, fresh = false) => EditorState.create({
            doc: raw.replace(/\r\n|\r/g, '\n'),
            selection: fresh ? EditorSelection.cursor(Math.min(view.current?.state.selection.main.head ?? 0, raw.replace(/\r\n|\r/g, '\n').length)) : rebased?.selection ?? (selection
              ? {
                  anchor: Math.min(selection.main.anchor, normalized.length),
                  head: Math.min(selection.main.head, normalized.length),
                }
              : undefined),
            extensions: [
              basicSetup,
              Prec.highest(EditorView.domEventHandlers({
                compositionstart(_, editor) {
                  if (lockedRef.current) return false;
                  preedit.current?.group.dispose();
                  const group = createEditorComposition(() => {
                    const pending = preedit.current;
                    if (pending?.group !== group || editor !== view.current || currentId.current !== documentId) return;
                    preedit.current = null;
                    // Only a confirmed non-composing input or key release can
                    // reach here with CodeMirror still waiting for a lost end.
                    // Let its DOM observer unlock commands without editing text.
                    if (editor.compositionStarted) {
                      editor.contentDOM.dispatchEvent(new CompositionEvent('compositionend'));
                    }
                    const { before } = pending;
                    if (pending.cancelled) {
                      // Chromium may delete the selected text together with
                      // the preedit. Restore the exact history and line endings
                      // only if nothing else was edited.
                      const deletion = before.changes(before.selection.ranges.map(({from, to}) => ({from, to})));
                      if (editor.state.doc.eq(before.doc) || editor.state.doc.eq(deletion.apply(before.doc))) {
                        const { scrollTop, scrollLeft } = editor.scrollDOM;
                        editor.setState(before);
                        editor.scrollDOM.scrollTop = scrollTop;
                        editor.scrollDOM.scrollLeft = scrollLeft;
                      }
                    }
                    editor.dispatch({ selection: editor.state.selection, annotations: isolateHistory.of('full') });
                    const raw = editor.state.field(rawSource);
                    if (raw !== before.field(rawSource)) change.current(raw, documentId);
                  });
                  preedit.current = { before: editor.state, group, cancelled: false };
                  group.start();
                  editor.dispatch({ annotations: isolateHistory.of('full') });
                  return false;
                },
                compositionend(event) {
                  const pending = preedit.current;
                  if (pending) {
                    pending.cancelled = event.data === '';
                    pending.group.end();
                  }
                  return false;
                },
                input(event) {
                  preedit.current?.group.input((event as InputEvent).isComposing);
                  return false;
                },
                mousedown: event => { linkPointer.current = event.ctrlKey && event.button === 0 ? { x: event.clientX, y: event.clientY, dragged: false } : null; return false; },
                mousemove: event => { const pointer = linkPointer.current; if (pointer && event.buttons && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 4) pointer.dragged = true; return false; },
                click: (event, editor) => { const dragged = linkPointer.current?.dragged; linkPointer.current = null; return event.ctrlKey && event.button === 0 && !dragged ? sourceLinkEvent(editor, event, currentId.current, 'follow') : false; },
                contextmenu: (event, editor) => sourceLinkEvent(editor, event, currentId.current, 'menu'),
                keydown: (event, editor) => event.ctrlKey && event.key === 'Enter' ? sourceLinkEvent(editor, event, currentId.current, 'follow') : event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10' ? sourceLinkEvent(editor, event, currentId.current, 'menu') : false,
              })),
              editability.current.of([EditorState.readOnly.of(lockedRef.current), EditorView.editable.of(!lockedRef.current)]),
              EditorState.transactionFilter.of(tr => tr.docChanged && lockedRef.current ? [] : tr),
              findState,
              findMarks,
              Prec.highest(keymap.of([{key:'Mod-f',run:()=>{findController.current?.open(currentId.current,'source');return true;}}])),
              ...(rebased && !fresh ? [historyField.init(() => rebased.field(historyField))] : []),
              sourceSyntax.of(enabled ? markdownSyntax : []),
              preserveSource(raw),
              appearance.current.of([
                ...(displaySettings.current.wrap
                  ? [EditorView.lineWrapping]
                  : []),
                EditorView.theme({
                  '.cm-scroller': {
                    fontSize: `${(15.5 * displaySettings.current.zoom) / 100}px`,
                    lineHeight: '1.8',
                  },
                }),
              ]),
              mappedDecoration,
              viewportState,
              viewportPlugin,
              imageAnchor.init(() =>
                pendingImages.current.has(documentId)
                  ? EditorSelection.cursor(normalized.length)
                  : null,
              ),
              EditorView.domEventHandlers({
                paste(event,editor) {
                  if (!usesMarkdown(editor.state) || lockedRef.current || !event.clipboardData) return false;
                  const image = Array.from(
                    event.clipboardData.files,
                  ).find((file) => file.type.startsWith('image/'));
                  if (!image || !imageRequest.current) {
                    const source=clipboardMarkdown(event.clipboardData);
                    if(!source)return false;
                    event.preventDefault();
                    editor.dispatch({...editor.state.replaceSelection(source),userEvent:'input.paste',scrollIntoView:true});
                    return true;
                  }
                  event.preventDefault();
                  void insertImage(image);
                  return true;
                },
                keydown(event) {
                  if (isCompositionKey(event)) return false;
                  if (
                    !(event.ctrlKey || event.metaKey) ||
                    !['+', '=', '-', '0'].includes(event.key)
                  )
                    return false;
                  event.preventDefault();
                  zoomCallback.current?.(
                    event.key === '0' ? null : event.key === '-' ? -10 : 10,
                  );
                  return true;
                },
              }),
              language.current.of(localeExtensions),
              keymap.of([
                indentWithTab,
                { win: 'Ctrl-Shift-z', run: redo, preventDefault: true },
              ]),
              // The default Mod-i selects a syntax node. Formatting owns it in Markdown.
              Prec.high(keymap.of([
                {
                  key: 'Mod-b',
                  run: (editor) => lockedRef.current || !usesMarkdown(editor.state) || formatMarkdown(editor, 'bold'),
                },
                {
                  key: 'Mod-i',
                  run: (editor) => lockedRef.current || !usesMarkdown(editor.state) || formatMarkdown(editor, 'italic'),
                },
              ])),
              EditorView.theme({
                '&': { height: '100%' },
                '.cm-scroller': { overflow: 'auto', fontFamily: 'Consolas, "Noto Sans SC", "Microsoft YaHei UI", monospace' },
                '.cm-source-link': { textDecoration: 'underline', textUnderlineOffset: '2px' },
              }),
              EditorView.updateListener.of((update) => {
                if (update.docChanged) patchRevision.current++;
                const pending = preedit.current;
                if (pending) {
                  for (const tr of update.transactions) {
                    if (tr.reconfigured && !tr.docChanged)
                      pending.before = pending.before.update({ effects: tr.effects }).state;
                  }
                  if (pendingImages.current.has(currentId.current))
                    pendingImages.current.set(currentId.current, update.state);
                  return;
                }
                const rawHandoff = update.transactions.some(transaction =>
                  transaction.effects.some(effect => effect.is(setHandoffSource)));
                if (update.selectionSet || update.docChanged || rawHandoff) {
                  updateStyles(update.state);
                  setLevel(sourceParagraphLevel(update.view));
                  notifyEditorCommands();
                  setHistoryState(
                    `${undoDepth(update.state)}:${redoDepth(update.state)}`,
                  );
                  const range = update.state.selection.main;
                  selectionCallback.current?.(
                    range.empty
                      ? null
                      : { from: range.from, to: range.to, head: range.head },
                  );
                }
                if (pendingImages.current.has(currentId.current))
                  pendingImages.current.set(currentId.current, update.state);
                if (update.docChanged || rawHandoff)
                  change.current(
                    update.state.field(rawSource),
                    currentId.current,
                  );
              }),
            ],
          });
    freshState.current = (raw, enabled) => makeState(raw, enabled, true);
    let state = reconcileSourceState(makeState(initialValue, markdownEnabled), value);
    const incoming = pendingSwitchSelection('source', documentId, state.field(rawSource));
    if (incoming) state = state.update({ selection: incoming }).state;
    currentId.current = documentId;
    setLevel(
      state.doc.lineAt(state.selection.main.head).text.match(/^(#{1,6})\s/)?.[1]
        .length ?? 0,
    );
    updateStyles(state);
    setHistoryState(`${undoDepth(state)}:${redoDepth(state)}`);
    if (pendingImages.current.has(documentId))
      pendingImages.current.set(documentId, state);
    if (editor) editor.setState(state);
    else {
      const created = new EditorView({ parent: host.current!, state });
      view.current = created;
      const initialRange = created.state.selection.main;
      if (!initialRange.empty) selectionCallback.current?.({
        from:initialRange.from, to:initialRange.to, head:initialRange.head,
      });
      // CodeMirror filters keyboard events while composing, including the
      // Escape release that may be the only signal after a lost end event.
      // A final 229 keydown can arrive outside that interval. Skip keymaps
      // without preventing the browser's native IME action or the keyup below.
      created.contentDOM.addEventListener('keydown', (event) => {
        if (isCompositionKey(event)) event.stopImmediatePropagation();
      }, { capture: true });
      created.contentDOM.addEventListener('keyup', (event) => {
        const pending = preedit.current;
        if (!pending || view.current !== created || event.isComposing) return;
        if (event.key === 'Escape') pending.cancelled = true;
        pending.group.keyup(event.key, false);
      });
      created.scrollDOM.addEventListener(
        'wheel',
        (event) => {
          if (event.ctrlKey && event.deltaY) {
            event.preventDefault();
            zoomCallback.current?.(event.deltaY < 0 ? 10 : -10);
          }
        },
        { passive: false },
      );
    }
    if (cached && cached.label !== label) updateLanguage(view.current!);
    view.current!.scrollDOM.scrollTop = cached?.top ?? 0;
    if (incoming && !lockedRef.current) view.current!.focus();
    // Histories for eight recent documents; selections for every library item.
    // Eviction never affects the separately persisted draft.
  }, [value, label, documentId, documentIds, active, t, insertImage, markdownEnabled]);
  useLayoutEffect(() => {
    if (!active || !view.current) return;
    const unregister = registerEditorSession('source', documentId, {
      sourceView: {
        focus: () => view.current?.focus(),
        capture: () => view.current ? captureSourceReturn(view.current) : undefined,
        restore: (point, signal, focus) => !!view.current && restoreSourceReturn(view.current, point, signal, focus),
      },
      saveBoundary: () => view.current?.dispatch({annotations:isolateHistory.of('full')}),
      link: markdownEnabled ? {
        capture: descriptor => {
          const editor = view.current; if (!editor) return null;
          const text = editor.state.doc.toString();
          const range = markdownLinkRange(text, markdownLanguage.parser.parse(text), descriptor);
          return range ? { href: range.href, token: { range, doc: editor.state.doc } } : null;
        },
        apply: (token, _expected, href) => {
          const editor = view.current, saved = token as { range: MarkdownLinkRange; doc: unknown };
          if (!editor || editor.state.doc !== saved.doc || lockedRef.current || editor.compositionStarted || currentId.current !== documentId) return false;
          editor.dispatch({ changes: { from: saved.range.from, to: saved.range.to, insert: markdownLinkReplacement(saved.range, href) }, annotations: isolateHistory.of('full'), userEvent: 'input.link-repair' });
          return true;
        },
      } : undefined,
      markdownInsert: markdownEnabled ? {
        capture: () => ({ token: view.current!.state, value: view.current!.state.field(rawSource) }),
        apply: (token, expected, markdown) => {
          const editor = view.current;
          if (!editor || editor.state !== token || lockedRef.current || editor.compositionStarted || currentId.current !== documentId || editor.state.field(rawSource) !== expected) return false;
          editor.dispatch({ changes: { from: editor.state.selection.main.from, to: editor.state.selection.main.to, insert: markdown }, annotations: isolateHistory.of('full'), userEvent: 'input.markdown-intent' }); return true;
        },
      } : undefined,
      sourcePatches: {
        capture: () => ({value: view.current!.state.field(rawSource), revision: patchRevision.current}),
        apply: (revision, expected, patches) => {
          const editor = view.current;
          if (!editor || lockedRef.current || editor.compositionStarted || currentId.current !== documentId ||
              patchRevision.current !== revision || editor.state.field(rawSource) !== expected || !validateMarkdownPatches(expected, patches)) return false;
          editor.dispatch({changes: patches.map(patch => ({from: patch.from, to: patch.to, insert: patch.text})), annotations: isolateHistory.of('full'), userEvent: 'input.format-repair'});
          return true;
        },
        reveal: (from, to = from) => {
          const editor = view.current; if (!editor) return;
          const offset = Math.max(0, Math.min(editor.state.doc.length, from));
          const head = Math.max(offset, Math.min(editor.state.doc.length, to));
          revealSourceChapter(editor, offset);
          editor.dispatch({selection: {anchor: offset, head}, effects: EditorView.scrollIntoView(offset, {y: 'center'})}); editor.focus();
        },
      },
      history: () => ({undo: !lockedRef.current && !!view.current && undoDepth(view.current.state) > 0, redo: !lockedRef.current && !!view.current && redoDepth(view.current.state) > 0}),
      command: name => {
        if (lockedRef.current || !view.current || view.current.composing) return false;
        const result = name === 'undo' ? undo(view.current) : name === 'redo' ? redo(view.current) : false;
        view.current.focus(); return result;
      },
      refresh: raw => {
        const editor = view.current;
        if (!editor || !freshState.current) return;
        patchRevision.current++;
        const top = editor.scrollDOM.scrollTop;
        endSourceSession(editor, preedit);
        editor.setState(freshState.current(raw, markdownEnabled)); editor.scrollDOM.scrollTop = top;
        setHistoryState('0:0');
        saveEditorState('source', documentId, raw, {state: editor.state, top, label});
      },
      snapshot: () => {
        const editor = view.current;
        if (!editor) throw new Error('源码编辑器已关闭，请重试。');
        const state = preedit.current?.before ?? editor.state;
        const raw = state.field(rawSource);
        const save = () => saveEditorState('source', documentId, raw, {
          state,
          top: editor.scrollDOM.scrollTop,
          label: editor.contentDOM.getAttribute('aria-label') ?? '',
        });
        save();
        const { anchor, head } = state.selection.main;
        return { value: raw, save, literal: !usesMarkdown(state), sourceLine: sourceViewport(editor).line,
          get sourceSelection() {
            if (preedit.current || state.selection.ranges.length !== 1) return;
            const caret = editor.coordsAtPos(head);
            const bounds = editor.scrollDOM.getBoundingClientRect();
            if (caret && caret.bottom >= bounds.top && caret.top <= bounds.bottom)
              return { anchor, head };
          },
          undoValue: () => {
          let previous = state;
          const reversible = undo({
            state,
            dispatch: transaction => { previous = transaction.state; },
          });
          return reversible ? previous.field(rawSource) : undefined;
        } };
      },
      busy: () => preedit.current || view.current?.compositionStarted ? 'composition' : pendingImages.current.has(documentId) || imageBusy ? 'operation' : insertDialog ? 'dialog' : null,
    });
    markEditorReady('source', documentId, (preedit.current?.before ?? view.current.state).field(rawSource));
    let disposed = false;
    const unregisterAi = registerAiSelection(documentId, () => {
      const editor = view.current;
      if (!editor || editor.compositionStarted || imageBusy || insertDialog) return null;
      const {from,to} = editor.state.selection.main, doc = editor.state.doc;
      const text = editor.state.sliceDoc(from,to);
      if (!text.trim() || text.length > 12000) return null;
      const line=doc.lineAt(from);
      const node=syntaxTree(editor.state).resolveInner(from,1);
      const plainParagraph=!markdownEnabled || node.name==='Paragraph'&&node.parent?.name==='Document'&&node.to>=to;
      let fence='',fenceLength=0,math=false;
      const previous=doc.iterLines(1,line.number);
      while(!previous.next().done){
        const marker=previous.value.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if(marker){if(!fence){fence=marker[1][0];fenceLength=marker[1].length;}else if(marker[1][0]===fence&&marker[1].length>=fenceLength&&!marker[2].trim()){fence='';fenceLength=0;}}
        if(!fence&&/^\s*\$\$\s*$/.test(previous.value))math=!math;
      }
      const plainLine=(value:string)=>!/[`$|<>*_[\]\\]/.test(value)&&!/^\s*(?:#{1,6}\s|[-+>]\s|\d+[.)]\s| {4}|[-=_]{3,}\s*$)/.test(value);
      const supported=plainParagraph&&!fence&&!math&&doc.lineAt(to).number===line.number&&plainLine(line.text);
      const replacementReason=(result:string)=>/[\r\n]/.test(result)||!plainLine(result)?'该建议包含换行或Markdown标记，请复制结果，或进入正文编辑后重新选择。':null;
      const revision = patchRevision.current;
      const reason = () => disposed || view.current !== editor || currentId.current !== documentId ? '请返回发起建议的文档与编辑视图。'
        : editor.compositionStarted || pendingImages.current.has(documentId) || imageBusy || insertDialog ? '请完成当前输入或插入操作后再采纳。'
        : patchRevision.current !== revision || editor.state.doc !== doc ? '原文已变化，建议已保留，请重新选择并生成。'
        : lockedRef.current ? '文档已锁定，请先主动解锁。' : !supported?'源码中的复杂语法或跨行范围仅支持辅助；请在正文中选择单段文字后修改。':null;
      return {documentId,origin:'源码',text,scope:editor.dom.closest<HTMLElement>('.document-panels') ?? undefined,reason,replacementReason,replace:(result:string):AiUndo|null=>{
        if(reason() || !validAiText(result) || replacementReason(result)) return null;
        editor.dispatch({changes:{from,to,insert:result},annotations:isolateHistory.of('full'),userEvent:'input.ai-approval'});
        const approved=editor.state.doc, approvedRevision=patchRevision.current;
        const undoReason=()=>disposed||view.current!==editor||currentId.current!==documentId?'请返回发起建议的文档与编辑视图。':lockedRef.current||editor.compositionStarted||pendingImages.current.has(documentId)?'请解锁并完成输入后再撤销。':editor.state.doc!==approved||patchRevision.current!==approvedRevision?'采纳后已有其他编辑，请使用文档的撤销按顺序恢复。':null;
        return {reason:undoReason,undo:()=>!undoReason()&&undo(editor)};
      }};
    });
    return () => {disposed=true;unregisterAi();unregister();};
  }, [active, documentId, insertDialog, imageBusy, label, markdownEnabled]);
  useLayoutEffect(() => {
    const editor = view.current; if (!active || !editor) return;
    return sourceChapterCommands(editor, documentId, foldContext, reason => showFoldNotice(t(reason)));
  }, [active, documentId, foldContext, t, showFoldNotice]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (active && editor && initialLine) {
      if (initialLine === 1) editor.scrollDOM.scrollTop = 0;
      else
        editor.dispatch({
          effects: EditorView.scrollIntoView(
            editor.state.doc.line(
              Math.max(
                1,
                Math.min(editor.state.doc.lines, Math.floor(initialLine)),
              ),
            ).from,
            { y: 'start' },
          ),
        });
    }
  }, [active, documentId, initialLine]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || !active) return;
    const previous = appliedAppearance.current;
    if (
      previous.documentId === documentId &&
      previous.zoom === zoom &&
      previous.wrap === wrap
    )
      return;
    appliedAppearance.current = { documentId, zoom, wrap };
    const position = sourceViewport(editor);
    editor.dispatch({
      effects: appearance.current.reconfigure([
        ...(wrap ? [EditorView.lineWrapping] : []),
        EditorView.theme({
          '.cm-scroller': {
            fontSize: `${(15.5 * zoom) / 100}px`,
            lineHeight: '1.8',
          },
        }),
      ]),
    });
    editor.requestMeasure({
      key: appearance,
      read: () => null,
      write: () => scrollToLine(position.line, position.edge),
    });
  }, [zoom, wrap, active, documentId]);
  useLayoutEffect(
    () => () => {
      if (view.current) {
        const editor = view.current;
        const state = endSourceSession(editor, preedit);
        saveEditorState('source', currentId.current, state.field(rawSource), {
          state,
          top: editor.scrollDOM.scrollTop,
          label: editor.contentDOM.getAttribute('aria-label') ?? '',
        });
        editor.destroy();
      }
      view.current = null;
    },
    [],
  );
  const run = (command: (editor: EditorView) => boolean) => {
    if (view.current && !lockedRef.current && !view.current.composing) {
      view.current.focus();
      command(view.current);
    }
  };
  const openInsert = (kind: 'link' | 'image' | 'code') => {
    const editor = view.current;
    if (!editor || editor.composing || lockedRef.current) return;
    insertSession.current++;
    const {range,form} = sourceFormAt(editor.state,kind);
    editor.dispatch({effects:setImageAnchor.of(range)});
    setInsertError('');
    setInsertDialog({...form,id:currentId.current,snapshot:editor.state.doc.toString()});
  };
  const closeInsert = () => {
    insertSession.current++;
    restoreInsertFocus.current = true;
    setInsertDialog(null);
    setInsertError('');
  };
  const previewLocalImage = async () => {
    if (!insertDialog || !imageRequest.current || imageBusy) return;
    const id = insertDialog.id,
      session = insertSession.current;
    setImageBusy(true);
    try {
      const markdown = await imageRequest.current(id);
      if (
        !markdown ||
        session !== insertSession.current ||
        id !== currentId.current
      )
        return;
      const image = new DOMParser()
        .parseFromString(renderDocument(markdown).html, 'text/html')
        .querySelector('img');
      const address = image?.getAttribute('src');
      if (address)
        setInsertDialog((previous) =>
          previous?.kind === 'image' && previous.id === id
            ? {
                ...previous,
                address,
                text: previous.text || image?.getAttribute('alt') || '',
              }
            : previous,
        );
    } catch {
      if (session === insertSession.current)
        setInsertError(
          t('图片插入失败，正文未被替换。请使用 PNG、JPEG、GIF、BMP 或 WebP。'),
        );
    } finally {
      setImageBusy(false);
    }
  };
  const applyInsert = () => {
    const editor = view.current;
    if (
      !editor ||
      !insertDialog ||
      insertDialog.id !== currentId.current ||
      editor.composing
    )
      return;
    const anchor = editor.state.field(imageAnchor);
    const { kind, address, language } = insertDialog;
    if (!anchor || lockedRef.current || editor.state.doc.toString() !== insertDialog.snapshot) {
      setInsertError(t('内容或编辑会话已变化，请重新检查。')); return;
    }
    if (kind==='code' && /[\r\n`]/.test(language)) {
      setInsertError(t('请检查代码语言，不能包含反引号或换行。')); return;
    }
    if (
      kind !== 'code' &&
      (!address.trim() ||
        /^(?:javascript|data|vbscript):/i.test(address.trim()) ||
        address.split('').some((char) => char.charCodeAt(0) < 32))
    ) {
      setInsertError(t('请输入有效的链接或图片地址。'));
      return;
    }
    const inserted = sourceMarkup(insertDialog);
    if (insertDialog.existing?.original !== inserted) {
      editor.dispatch({ selection: anchor });
      insertMarkdown(editor,inserted);
    }
    closeInsert();
  };
  const selectionTools = <>
    <AiSelectionButton documentId={documentId} t={t}/>
    <SelectionExportButton documentId={documentId} t={t} capture={() => {
      const editor = view.current;
      if (!active || !editor || editor.compositionStarted || imageBusy || insertDialog || currentId.current !== documentId) return null;
      const { main, ranges } = editor.state.selection;
      if (ranges.length !== 1 || main.empty) return null;
      return { from: main.from, value: editor.state.sliceDoc(main.from, main.to) };
    }} />
  </>;
  const toolbar = !markdownEnabled
    ? <TextCheckTools t={t}>{selectionTools}</TextCheckTools>
    : <div className="format-toolbar editor-format-tools" role="toolbar" aria-label={t('编辑工具')}>
    <ActionMenu label={t('格式')} className="source-format-menu" icon={null}>
      <ParagraphStyles disabled={locked} level={level} t={t} onSelect={item => run(editor => formatMarkdown(editor, 'heading', item))}>
      {([['list','无序列表',List],['ordered-list','有序列表',ListOrdered],['quote','引用',Quote]] as const).map(([action,text,Icon]) =>
        <MenuItem key={action} onClick={() => run(editor => formatMarkdown(editor,action))}><Icon />{t(text)}</MenuItem>)}
      <hr />
      <MenuItem onClick={() => run(indentMore)}><IndentIncrease />{t('增加缩进')}</MenuItem>
      <MenuItem onClick={() => run(indentLess)}><IndentDecrease />{t('减少缩进')}</MenuItem>
      </ParagraphStyles>
      <MenuItem disabled={locked} aria-checked={styles[0]} role="menuitemcheckbox" onClick={() => run(editor => formatMarkdown(editor,'bold'))}><MaloIcon name="bold" />{t('加粗')}</MenuItem>
      <MenuItem disabled={locked} aria-checked={styles[1]} role="menuitemcheckbox" onClick={() => run(editor => formatMarkdown(editor,'italic'))}><MaloIcon name="italic" />{t('斜体')}</MenuItem>
      <MenuItem disabled={locked} onClick={() => run(editor => formatMarkdown(editor,'inline-code'))}><MaloIcon name="formatMark" />{t('行内代码')}</MenuItem>
      <hr />
      <FormatCheckCommand documentId={documentId} markdown={markdownEnabled} locked={locked} t={t} />
      <hr />
      {selectionTools}
    </ActionMenu>
    <ActionMenu disabled={locked} label={t('插入')} className="insert-menu" icon={<MaloIcon name="add" size={16} />}>
      <MenuItem onClick={() => openInsert('link')}><Link />{t('插入链接')}</MenuItem>
      <MenuItem onClick={() => openInsert('image')}><Image />{t('插入图片')}</MenuItem>
      <MenuItem onClick={() => openInsert('code')}><Code />{t('插入代码块')}</MenuItem>
      <TablePicker t={t} onInsert={(rows,columns) => run(editor => insertMarkdownTable(editor,rows,columns))} />
      <MenuItem onClick={() => run(editor => formatMarkdown(editor,'rule'))}>{t('插入分隔线')}</MenuItem>
    </ActionMenu>
  </div>;
  return (
    <div className="editor-workspace" data-source-document={documentId}>
      {toolbarTarget ? createPortal(toolbar, toolbarTarget) : toolbarTarget === undefined && toolbar}
      {foldNotice && <output className="notice" ref={foldNoticeRef} style={foldNoticeStyle} data-reader-tool>{foldNotice}</output>}
      <div className="source-editor-body">
        <div className="markdown-editor" ref={host} data-link-document={documentId} data-link-view="source" />
      </div>
      {insertDialog && (
        <DialogFrame
          className="editor-insert-dialog"
          title={t(
              insertDialog.kind === 'link'
                ? (insertDialog.existing ? '编辑链接' : '插入链接')
                : insertDialog.kind === 'image'
                  ? (insertDialog.existing ? '编辑图片' : '插入图片')
                  : (insertDialog.existing ? '编辑代码块' : '插入代码块'),
            )}
          closeLabel={t('关闭')}
          onClose={closeInsert}
          initialFocus="[data-source-insert-input]"
          actions={
            <>
              <Button variant="outline" onClick={closeInsert}>{t('取消')}</Button>
              <Button disabled={imageBusy} onClick={applyInsert}>{t('应用修改')}</Button>
            </>
          }
        >
          <small className="editor-insert-note">{t('将写入 Markdown 标记，可在源码中继续修改。')}</small>
          <label>
            {t(
              insertDialog.kind === 'code'
                ? '代码内容'
                : insertDialog.kind === 'image'
                  ? '替代文字'
                  : '显示文字',
            )}
            <textarea
              data-source-insert-input
              className={insertDialog.kind === 'code' ? undefined : 'editor-insert-text'}
              rows={insertDialog.kind === 'code' ? 6 : 1}
              aria-label={t(
                insertDialog.kind === 'code'
                  ? '代码内容'
                  : insertDialog.kind === 'image'
                    ? '替代文字'
                    : '显示文字',
              )}
              value={insertDialog.text}
              onChange={(event) =>
                setInsertDialog({ ...insertDialog, text: event.target.value })
              }
            />
          </label>
          {insertDialog.kind === 'code' ? (
            <label>
              {t('代码语言')}
              <input
                aria-label={t('代码语言')}
                value={insertDialog.language}
                onChange={(event) =>
                  setInsertDialog({
                    ...insertDialog,
                    language: event.target.value,
                  })
                }
              />
            </label>
          ) : (
            <label>
              {t('地址')}
              <input
                aria-label={t('地址')}
                value={insertDialog.address}
                onChange={(event) =>
                  setInsertDialog({
                    ...insertDialog,
                    address: event.target.value,
                  })
                }
              />
            </label>
          )}
          {insertDialog.kind === 'image' && onInsertImage && (
            <Button
              variant="outline"
              disabled={imageBusy}
              onClick={() => void previewLocalImage()}
            >
              <Image aria-hidden="true" />
              {t(imageBusy ? '正在导入图片，请稍候' : '选择本地图片')}
            </Button>
          )}
          {insertDialog.address &&
            !/^(?:javascript|data|vbscript):/i.test(
              insertDialog.address.trim(),
            ) &&
            (insertDialog.kind === 'image' ? (
              <InsertImagePreview address={insertDialog.address} alt={insertDialog.text} assetRoot={assetRoot} t={t}/>
            ) : insertDialog.kind === 'link' ? (
              <p className="link-preview">
                {insertDialog.text || insertDialog.address}
                <small>{insertDialog.address}</small>
              </p>
            ) : null)}
          {insertDialog.kind === 'link' && <LocalLinkPicker documentId={insertDialog.id} value={insertDialog.address} disabled={locked || imageBusy} onPicked={address => setInsertDialog(current => current ? { ...current, address } : current)} t={t} />}
          {insertError && <p className="editor-insert-error" role="alert">{insertError}</p>}
        </DialogFrame>
      )}
    </div>
  );
}
