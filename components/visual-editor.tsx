import { isCompositionKey } from '@/lib/keyboard-composition';
import { MaloIcon } from './malo-icon';
import { ReadingEnd } from './reading-edge-tools';
import { selectedFormat, VisualEditorToolbar } from './visual-editor-toolbar';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import { codeActions, objectAction, tableActions } from '@/lib/reader-object-tools';
import { bindVisualSummarySlot } from '@/lib/visual-summary-slot';
import { VisualEditorDialog } from './visual-editor-dialog';
import type {
  VisualEditorProps,
  VisualInsertDialogState,
} from './visual-editor-types';
import {
  baselineFor,
  changeVisualFormat,
  branchVisualHistory,
  visualHistory,
  fromFormatHistory,
  sourceDocumentForViewport,
  visualSourceLine,
  restoreVisualSourceLine,
  reconcileVisualSession,
  initialDocument,
  type Session,
} from '@/lib/visual-editor-session';
import { safeAddress, safeImageAddress } from '@/lib/visual-editor-address';
import { requestLocalLinkCommand } from '@/lib/local-link-events';
export { prepareVisualDocument } from '@/lib/visual-editor-session';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useImageResources } from '@/hooks/use-image-resources';
import { DocumentResourceNotice } from './document-resource-notice';
import { MediaViewer, type ReaderMedia } from './media-viewer';
import {
  EditorState,
  NodeSelection,
  TextSelection,
  type Command,
  type SelectionBookmark,
} from 'prosemirror-state';
import {
  Bold,
  Italic,
  Undo2,
  Redo2,
  Type,
  List,
  ListOrdered,
  Quote,
  Code,
  Trash2,
  Rows3,
  Columns3,
} from 'lucide-react';
import {
  captureEditingViewport,
  restoreEditingViewport,
  followTypedCaret,
  stabilizeEditingViewport,
  type EditingViewport,
} from '@/lib/editing-viewport';
import { resolveParagraphCaret } from '@/lib/reading-anchor';
import { createPortal } from 'react-dom';
import { MenuItem, SelectionBubble } from './workspace-controls';

import { ToolButton } from './operation-hint';

import { SelectionMore } from './reading-selection-format';
import { SelectionAnnotations } from './selection-annotations';
import { AiSelectionButton } from './selection-ai';
import { captureAiSelection, registerAiSelection } from '@/lib/ai-selection';
import { captureProseAiSelection } from '@/lib/ai-prosemirror';
import { SelectionCopyButton, SelectionExportButton } from './selection-context';
import { serializeAiVisualSelection, parseAiVisualParagraph } from '@/lib/visual-markdown';
import { useAnnotations } from '@/hooks/use-annotations';
import { annotationText, resolveAnnotationRange, resolveReadingSelection } from '@/lib/annotations';
import * as ProseMirrorView from 'prosemirror-view';
type EditorView = ProseMirrorView.EditorView;
const { EditorView } = ProseMirrorView;
// The pinned PM bundle exports this DOM-observer flush, but omits its type.
// Call it only after a browser completion fact, never to guess that IME ended.
const flushProseComposition = (ProseMirrorView as typeof ProseMirrorView & {
  __endComposition: (editor: EditorView) => boolean;
}).__endComposition;
import { DOMSerializer, Fragment, Slice } from 'prosemirror-model';
import {
  baseKeymap,
  toggleMark,
  setBlockType,
  exitCode,
} from 'prosemirror-commands';
import { history, closeHistory, isHistoryTransaction } from 'prosemirror-history';
import { keymap, keydownHandler } from 'prosemirror-keymap';
import {
  splitListItem,
  liftListItem,
  sinkListItem,
} from 'prosemirror-schema-list';
import { CellSelection, isInTable, selectedRect, tableEditing, goToNextCell, handlePaste as pasteCells } from 'prosemirror-tables';
import { clipboardMarkdown, isCellText, selectionClipboard, tableClipboard, writeClipboard, writeCopyEvent } from '@/lib/structured-clipboard';
import { bindEditableImage } from '@/lib/editable-image-reference';
import {
  mapVisualTextSelection,
  parseVisualMarkdown,
  serializeVisualMarkdown,
  visualSchema,
} from '@/lib/visual-markdown';
import { toggleBlock, insertVisualRule, insertVisualTable } from '@/lib/visual-commands';
import { imageSource, renderDocument, renderMathFormula, restrictedMarkdownImage } from '@/lib/markdown';
import { useDiagrams } from '@/hooks/use-diagrams';
import {
  getEditorState,
  getEditorHistorySeed,
  markEditorReady,
  pendingSwitchSelection,
  registerEditorSession,
  notifyEditorCommands,
  saveEditorState,
  createEditorComposition,
} from '@/lib/editor-session';
import { updateVisualOutline } from '@/lib/visual-outline';
import { chapterScope } from '@/lib/chapter-fold-state';
import {
  removeVisualChapterFolds,
  resetVisualChapterFolds,
  visualChapterFolds,
  visualChapterFoldKey,
} from '@/lib/visual-chapter-folds';

import { visualInputRules } from '@/lib/visual-input-rules';
import 'prosemirror-view/style/prosemirror.css';
import 'prosemirror-tables/style/tables.css';
import './visual-editor.css';

function cellClipboard(selected:CellSelection) {
  const dom=DOMSerializer.fromSchema(visualSchema).serializeFragment(selected.content().content);
  const table=dom.firstElementChild;
  if(table instanceof HTMLTableElement)return tableClipboard(table);
  const wrapped=document.createElement('table');wrapped.append(dom);return tableClipboard(wrapped);
}

// Home/End can move the browser caret before selectionchange reaches the
// editor. A native delete across non-editable blocks can erase all of them.
// Let the regular keymap handle one object at the actual caret instead.
function syncBlockDeleteCaret(editor: EditorView, forward: boolean) {
  const { selection, doc } = editor.state;
  if (!(selection instanceof TextSelection) || !selection.empty) return;
  const caret = editor.dom.ownerDocument.getSelection();
  if (!caret?.isCollapsed || !caret.anchorNode || !editor.dom.contains(caret.anchorNode)) return;
  const pos = editor.posAtDOM(caret.anchorNode, caret.anchorOffset);
  if (pos === selection.head || pos < 0 || pos > doc.content.size) return;
  const next = doc.resolve(pos);
  if (!next.parent.isTextblock) return;
  const besideObject = (point: typeof next) => {
    if (!point.depth || point.parentOffset !== (forward ? point.parent.content.size : 0)) return false;
    const sibling = point.node(-1).maybeChild(point.index(-1) + (forward ? 1 : -1));
    return sibling?.type === visualSchema.nodes.preserved_block;
  };
  if (besideObject(next) || besideObject(selection.$head))
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, pos)));
}

// A native Shift selection can finish before selectionchange. Preserve it
// before the editor's deferred focus correction restores the old caret.
function syncKeyboardTextRange(editor: EditorView) {
  const { selection, doc } = editor.state;
  if (!(selection instanceof TextSelection) || !selection.empty || !editor.hasFocus()) return;
  const native = editor.dom.ownerDocument.getSelection();
  if (!native || native.isCollapsed || !native.anchorNode || !native.focusNode ||
      !editor.dom.contains(native.anchorNode) || !editor.dom.contains(native.focusNode)) return;
  const anchor = editor.posAtDOM(native.anchorNode, native.anchorOffset);
  const head = editor.posAtDOM(native.focusNode, native.focusOffset);
  if (anchor === head || anchor < 0 || head < 0 ||
      !doc.resolve(anchor).parent.inlineContent || !doc.resolve(head).parent.inlineContent) return;
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, anchor, head)));
}

function visualPlugins(literal: boolean) {
  return [
    history(),
    ...(literal ? [] : [visualInputRules()]),
    keymap({
      'Mod-b': literal ? () => true : toggleMark(visualSchema.marks.strong),
      'Mod-i': literal ? () => true : toggleMark(visualSchema.marks.em),
      'Mod-Enter': exitCode,
      Enter: splitListItem(visualSchema.nodes.list_item),
      Tab: (state, dispatch, editor) =>
        goToNextCell(1)(state, dispatch, editor) ||
        sinkListItem(visualSchema.nodes.list_item)(
          state,
          dispatch,
          editor,
        ),
      'Shift-Tab': (state, dispatch, editor) =>
        goToNextCell(-1)(state, dispatch, editor) ||
        liftListItem(visualSchema.nodes.list_item)(
          state,
          dispatch,
          editor,
        ),
    }),
    keymap(baseKeymap),
    tableEditing(),
  ];
}

function insertLiteralText(state: EditorState, text: string) {
  const lines = text.split(/\r\n?|\n/);
  if (lines.length === 1) return state.tr.insertText(text);
  const paragraphs = lines.map(line =>
    visualSchema.nodes.paragraph.create(null, line ? visualSchema.text(line) : null),
  );
  return state.tr.replaceSelection(new Slice(Fragment.fromArray(paragraphs), 1, 1));
}

const defersBlockLayout = (value: string) => value.length > 100_000;

export default function VisualEditor(props: VisualEditorProps) {
  const host = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null);
  const latest = useRef(props),
    sessionRef = useRef<{ id: string; session: Session; reconcile: (value: string) => void } | null>(null);
  const compositionRef = useRef<ReturnType<typeof createEditorComposition> | null>(null);
  const busyRef = useRef({ dialog: false, imageBusy: false });
  const [error, setError] = useState('');
  const { message: foldNotice, showForSelection: showFoldNotice, ref: foldNoticeRef } = useTransientNotice();
  const [dialog, setDialog] = useState<VisualInsertDialogState | null>(null);
  const dialogAnchor = useRef<{
    id: string;
    bookmark: SelectionBookmark;
    doc: unknown;
  } | null>(null);
  const restoredSourceAnchor = useRef<EditingViewport | null>(null);
  const restoredDomAnchor =
    useRef<ReturnType<typeof restoreEditingViewport>>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [media, setMedia] = useState<ReaderMedia | null>(null);
  const imageResources = useImageResources(
    host,
    props.documentId,
    props.t,
    props.active,
    false,
    !props.locked,
  );
  const outlineSignature = useRef('');
  const insertCommand = useRef<
    ((kind: 'link' | 'image' | 'code') => void) | null
  >(null);
  const [commandState, setCommandState] = useState<EditorState | null>(null);
  const restoreDialogFocus = useRef(false);
  const [selection, setSelection] = useState(false);
  const [cellsRange,setCellsRange]=useState<Range|null>(null);
  const registerDiagramContent = useDiagrams(host, props.documentId, props.dark, props.t, props.active);
  useLayoutEffect(() => {
    busyRef.current = { dialog: !!dialog, imageBusy };
  }, [dialog, imageBusy]);
  useLayoutEffect(() => {
    const previous = latest.current;
    latest.current = props;
    // Crossing the layout threshold can move the caret by many screens even
    // though the scroll container itself never resized.
    if (previous.documentId === props.documentId && previous.active && props.active &&
        defersBlockLayout(previous.value) !== defersBlockLayout(props.value)) {
      const editor = view.current;
      if (editor?.hasFocus() && !editor.composing && !compositionRef.current?.busy())
        editor.dispatch(editor.state.tr.scrollIntoView());
    }
  });
  useEffect(() => {
    // DialogFrame closes the native modal and restores its trigger in cleanup.
    // Restore editor focus after that cleanup so its existing selection remains
    // ready for typing or undo, rather than focusing an inert editor too early.
    if (!dialog && restoreDialogFocus.current) {
      restoreDialogFocus.current = false;
      view.current?.focus();
    }
  }, [dialog]);
  useLayoutEffect(() => {
    if (!host.current || !props.active) return;
    const id = props.documentId;
    const literal = latest.current.markdownEnabled === false;
    let session = getEditorState<Session>('visual', id)?.state;
    if (!session) {
      const seed = getEditorHistorySeed('visual', id, latest.current.value);
      const initial = initialDocument(seed ?? latest.current.value, literal);
      session = {
        initial,
        value: seed ?? latest.current.value,
        receivedValue: seed ?? latest.current.value,
        handoffs: [],
        state: EditorState.create({
          doc: initial.doc,
          plugins: visualPlugins(literal),
        }),
      };
    }
    session = { ...session, handoffs: [...session.handoffs] };
    session.state = removeVisualChapterFolds(session.state);
    if (!!session.initial.literal !== literal)
      changeVisualFormat(session, literal, visualPlugins(literal));
    reconcileVisualSession(session, latest.current.value);
    const incoming = pendingSwitchSelection('visual', id, session.value);
    const mapped = incoming && mapVisualTextSelection(
      sourceDocumentForViewport(session), session.state.doc, incoming, 'source', incoming.anchor === incoming.head,
    );
    if (mapped) {
      const selection = TextSelection.create(session.state.doc, mapped.anchor, mapped.head);
      session.state = session.state.apply(session.state.tr.setSelection(selection));
    }
    session.state = session.state.reconfigure({
      plugins: [
        ...session.state.plugins,
        visualChapterFolds(
          chapterScope(id, props.foldContext ?? 'single:body'),
          {
            documentId: id,
            chapterIdentity: (state, index) => {
              let offset = -1;
              const sourceValue = serializeVisualMarkdown(state.doc, baselineFor(session!, state.doc), (current, from) => { if (current === index) offset = from; });
              return { sourceLine: offset < 0 ? 0 : 1 + [...sourceValue.slice(0, offset).matchAll(/\r\n|\r|\n/g)].length, sourceValue: sourceValue.replace(/\r\n|\r/g, '\n') };
            },
            isComposing: () => compositionRef.current?.busy() ?? false,
            onFeedback: showFoldNotice,
            t: (key) => latest.current.t(key),
          },
        ),
      ],
    });
    saveEditorState('visual', id, session.value, { ...session });
    const current = session;
    const undo = visualHistory(current, 'undo');
    const redo = visualHistory(current, 'redo');
    let liveValue = current.value;
    let committedState = current.state;
    let caretFollow: ReturnType<typeof followTypedCaret> | undefined;
    const commit = () => {
      committedState = editor.state;
      current.state = committedState;
      if (current.value !== liveValue) {
        current.value = liveValue;
        caretFollow?.edited();
        latest.current.onChange(liveValue, id);
      }
    };
    const syncOutline = (state: EditorState) => {
      const toc = updateVisualOutline(editor.dom, latest.current.outlinePrefix, state.doc);
      const signature = JSON.stringify(toc);
      if (signature !== outlineSignature.current) {
        outlineSignature.current = signature;
        latest.current.onOutline?.(toc);
      }
    };
    let preedit: {
      state: EditorState;
      undo: Session['undo'];
      redo: Session['redo'];
      initial: typeof current.initial;
      value: string;
      cancelled: boolean;
    } | undefined;
    const composition = createEditorComposition(() => {
      if (view.current !== editor) return;
      flushProseComposition(editor);
      const before = preedit;
      preedit = undefined;
      // Chromium can cancel by deleting both the preedit and the range it
      // replaced. Only undo that exact deletion, never an unrelated change.
      if (before?.cancelled && (before.state.doc.eq(editor.state.doc) ||
          (!before.state.selection.empty &&
            before.state.tr.deleteSelection().doc.eq(editor.state.doc)))) {
        current.initial = before.initial;
        current.undo = before.undo;
        current.redo = before.redo;
        liveValue = before.value;
        editor.updateState(before.state);
        syncOutline(before.state);
      }
      commit();
      editor.dispatch(closeHistory(editor.state.tr));
      committedState = editor.state;
      refreshFormat();
    });
    compositionRef.current = composition;
    const wireImage = (dom:HTMLImageElement) => {
      dom.tabIndex = 0;
      dom.draggable = false;
      dom.setAttribute('role','button');
      dom.ariaLabel = latest.current.t('查看图片') + ' ' + dom.alt;
      const viewImage = (event:MouseEvent | KeyboardEvent) => {
        if (!dom.naturalWidth || editor.composing || composition.busy()) return;
        event.preventDefault(); event.stopPropagation();
        dom.focus({preventScroll:true});
        setMedia({kind:'image',src:dom.currentSrc || dom.src,alt:dom.alt});
      };
      dom.onclick = viewImage;
      dom.onkeydown = event => {
        if (!isCompositionKey(event) && (event.key==='Enter'||event.key===' ')) viewImage(event);
      };
    };
    // Measure the viewport before inserting all the paragraphs. A read after
    // mounting forces a full layout immediately before the first keystroke.
    const scroll = host.current.closest<HTMLElement>('.reader-scroll');
    let previousMargin = -1;
    function caretInsets() {
      if (!scroll) return;
      const height = scroll.clientHeight;
      // Fixed margins can overlap the fade in a short window.
      const fade = Math.min(64, height * 0.18);
      const margin = Math.min(fade + 8, height / 3);
      if (margin === previousMargin) return;
      previousMargin = margin;
      scroll.style.setProperty('--editor-caret-margin', `${margin}px`);
      return {
        scrollThreshold: { top: fade, bottom: fade, left: 0, right: 0 },
        scrollMargin: { top: margin, bottom: margin, left: 0, right: 0 },
      };
    }
    const editor = new EditorView(host.current, {
      state: current.state,
      ...caretInsets(),
      handleKeyDown: keydownHandler({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo }),
      editable: () => latest.current.active && !latest.current.locked,
      attributes: {
        role: 'textbox',
        'aria-label': latest.current.t('可视化文档编辑'),
        'aria-multiline': 'true',
        spellcheck: 'false',
      },
      handleDOMEvents: {
        copy(editor,event){
          const selected=editor.state.selection;
          if (current.initial.literal && !selected.empty)
            return writeCopyEvent(event, { plain: editor.state.doc.textBetween(selected.from, selected.to, '\n') });
          if(selected instanceof CellSelection)return writeCopyEvent(event,cellClipboard(selected));
          const selection=window.getSelection();
          if(!selection?.rangeCount||selection.isCollapsed)return false;
          const value=selectionClipboard(selection.getRangeAt(0));
          return (!!value.html||isCellText(selection.getRangeAt(0)))&&writeCopyEvent(event,value);
        },
        keydown(editor, event) {
          const key = event as KeyboardEvent;
          // Bypass ProseMirror's keymaps without preventing native IME input.
          if (isCompositionKey(key)) return true;
          if ((key.key === 'Delete' || key.key === 'Backspace') &&
              !editor.composing && !composition.busy() && editor.editable)
            syncBlockDeleteCaret(editor, key.key === 'Delete');
          // Resolve the selection in the document before the next input.
          // A DOM-only move can be overwritten by the initial focus handoff,
          // or stop early at a deferred paragraph. Leave object navigation alone.
          if (key.ctrlKey && !key.altKey && !key.metaKey && (key.key === 'Home' || key.key === 'End') &&
              !editor.composing && !composition.busy() &&
              editor.state.selection instanceof TextSelection) {
            const { doc, selection, tr } = editor.state;
            const edge = key.key === 'Home' ? TextSelection.atStart(doc) : TextSelection.atEnd(doc);
            if (edge instanceof TextSelection) {
              event.preventDefault();
              const target = key.shiftKey ? TextSelection.create(doc, selection.anchor, edge.head) : edge;
              editor.dispatch(tr.setSelection(target).scrollIntoView());
              return true;
            }
          }
          const menu = key.key === 'ContextMenu' || key.shiftKey && key.key === 'F10';
          if ((!menu && !(key.ctrlKey && key.key === 'Enter')) || editor.composing || composition.busy()) return false;
          const resolved = editor.state.selection.$from, type = visualSchema.marks.link;
          const mark = type.isInSet(resolved.marks()) ?? type.isInSet(resolved.nodeAfter?.marks ?? []);
          if (!mark) return false;
          const point = editor.domAtPos(resolved.pos), node = point.node.nodeType === Node.ELEMENT_NODE ? point.node.childNodes[point.offset] ?? point.node : point.node;
          const element = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest('a[href]') ?? undefined;
          event.preventDefault();
          requestLocalLinkCommand({ documentId: id, descriptor: { href: String(mark.attrs.href), element }, intent: menu ? 'menu' : 'follow', userEvent: event });
          return true;
        },
        compositionstart(editor) {
          preedit = { state: editor.state, initial: current.initial, undo: current.undo, redo: current.redo, value: liveValue, cancelled: false };
          composition.start();
          editor.dispatch(closeHistory(editor.state.tr));
          return false;
        },
        compositionend(_, event) {
          if (preedit) preedit.cancelled = event.data === '';
          composition.end();
          return false;
        },
        input(_, event) {
          composition.input((event as InputEvent).isComposing);
          return false;
        },
        keyup(editor, event) {
          const key = event as KeyboardEvent;
          if (key.shiftKey && !isCompositionKey(key) && !editor.composing && !composition.busy() && editor.editable &&
              ['Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(key.key))
            syncKeyboardTextRange(editor);
          if (preedit && !key.isComposing && key.key === 'Escape') preedit.cancelled = true;
          composition.keyup(key.key, key.isComposing);
          return false;
        },
      },
      dispatchTransaction(transaction) {
        const restored = fromFormatHistory(transaction);
        const changed = transaction.docChanged || !!restored;
        if (changed && latest.current.locked) return;
        const next = restored?.state ?? editor.state.apply(transaction);
        let value = liveValue;
        let baseline = current.initial;
        if (restored) {
          Object.assign(current, restored, { value: current.value });
          value = restored.value;
          baseline = restored.initial;
        } else if (transaction.docChanged) {
          try {
            baseline = baselineFor(current, next.doc);
            value = serializeVisualMarkdown(next.doc, baseline);
            if (!isHistoryTransaction(transaction)) branchVisualHistory(current, next);
          } catch {
            setError(
              latest.current.t('无法转换此修改，请撤销或使用源码编辑。'),
            );
            return;
          }
        }
        editor.updateState(next);
        current.state = next;
        current.initial = baseline;
        liveValue = value;
        if (dialogAnchor.current?.id === id)
          dialogAnchor.current.bookmark = dialogAnchor.current.bookmark.map(
            transaction.mapping,
          );
        setCommandState(next);
        notifyEditorCommands();
        setSelection(!next.selection.empty || next.selection instanceof CellSelection);
        if(next.selection instanceof CellSelection){
          const cell=editor.nodeDOM(next.selection.$headCell.pos);
          if(cell){const rect=document.createRange();rect.selectNode(cell);setCellsRange(rect);}
        }else setCellsRange(null);
        if (changed) {
          syncOutline(next);
          setError('');
        }
        if (!composition.busy() && !editor.composing) commit();
      },
      handleClickOn: (view, _pos, node, nodePos, event, direct) => {
        if (!direct || node.type.name !== 'image') return false;
        event.preventDefault();
        view.dispatch(
          view.state.tr.setSelection(
            NodeSelection.create(view.state.doc, nodePos),
          ),
        );
        view.focus();
        return true;
      },
      handleClick: (_, __, event) => {
        if ((event.target as HTMLElement).closest('a')) {
          event.preventDefault();
          return true;
        }
        return false;
      },
      handlePaste(editor, event) {
        const data=event.clipboardData;
        if(!data||!editor.editable||editor.composing||composition.busy())return false;
        const text=data.getData('text/plain');
        if (current.initial.literal) {
          if (text) editor.dispatch(closeHistory(insertLiteralText(editor.state, text)).setMeta('uiEvent', 'paste').scrollIntoView());
          return true;
        }
        const markdown=latest.current.markdownEnabled!==false&&!editor.state.selection.$from.parent.type.spec.code?clipboardMarkdown(data):undefined;
        if(markdown){
          const nodes=parseVisualMarkdown(markdown).doc.content.content.map(node=>
            node.type.create({...node.attrs,sourceId:null},node.content,node.marks));
          const only=nodes.length===1?nodes[0]:null;
          const inline=only?.type===visualSchema.nodes.paragraph && editor.state.selection.$from.parent.inlineContent;
          let slice=new Slice(inline?only.content:Fragment.fromArray(nodes),0,0);
          if(isInTable(editor.state)){
            if(only?.type===visualSchema.nodes.table){
              // GFM has a header at the top of the destination table. The first
              // row of a copied rectangle need not be a header at its new position.
              const rect=selectedRect(editor.state);
              const height=editor.state.selection instanceof CellSelection?rect.bottom-rect.top:only.childCount;
              const rows=Array.from({length:height},(_,i)=>{
                const row=only.child(i%only.childCount);
                const cellType=rect.top+i===0?visualSchema.nodes.table_header:visualSchema.nodes.table_cell;
                return row.copy(Fragment.fromArray(row.content.content.map(cell=>cellType.create(cell.attrs,cell.content,cell.marks))));
              });
              slice=new Slice(Fragment.from(only.copy(Fragment.fromArray(rows))),0,0);
            }
            editor.dispatch(closeHistory(editor.state.tr));
            if(pasteCells(editor,event,slice))return true;
          }
          editor.dispatch(closeHistory(editor.state.tr).replaceSelection(slice).setMeta('uiEvent','paste').scrollIntoView());
        }else if(text)editor.dispatch(closeHistory(editor.state.tr).insertText(text).setMeta('uiEvent','paste').scrollIntoView());
        return true;
      },
      nodeViews: {
        heading(node) {
          // The outline assigns ids after mount. Treating those as user edits
          // redraws the paragraphs between headings and detaches live ranges.
          const dom = document.createElement(`h${node.attrs.level}`);
          return {
            dom, contentDOM: dom,
            ignoreMutation: change => change.type === 'attributes' &&
              change.target === dom && change.attributeName === 'id',
          };
        },
        inline_math(node, _, getPos) {
          const dom=document.createElement('span');
          dom.className='visual-inline-math';
          dom.contentEditable='false';
          dom.dataset.latex=node.attrs.latex;
          dom.innerHTML=renderMathFormula(node.attrs.latex,['$$','\\['].includes(node.attrs.markup));
          const formula=dom.firstElementChild!;
          const ai = objectAction(formula, id, key=>latest.current.t(key));
          const edit=document.createElement('button');
          edit.type='button'; edit.className='reader-tool'; edit.dataset.readerTool='special-editor';
          edit.textContent=latest.current.t('编辑公式');
          edit.onclick=()=>{
            const pos=getPos();
            if(pos!==undefined && !latest.current.locked)setDialog({kind:'special',inlineFormula:true,pos,original:node.attrs.latex,value:node.attrs.latex});
          };
          dom.append(ai,edit);
          return {dom,stopEvent:event=>(event.target as Element).closest?.('button')!=null,ignoreMutation:()=>true};
        },
        table(node, editor, getPos) {
          // CSS size containment does not apply to the table box itself. Keep
          // the schema's table/tbody and ProseMirror-owned editable descendants
          // inside a transparent block; no extra editor or cloned content.
          const { dom: table, contentDOM } = DOMSerializer.renderSpec(
            document,
            node.type.spec.toDOM!(node),
          );
          const dom = document.createElement('div');
          dom.className = 'tableWrapper table-wrap visual-table-block';
          dom.append(table);
          const {row,dispose} = tableActions(table as HTMLTableElement, id, key=>latest.current.t(key), setMedia, ()=>{
            const pos = getPos();
            if (pos === undefined || editor.isDestroyed) return '';
            const state = editor.state.doc, selected = state.nodeAt(pos);
            if (!selected || selected.type.name!=='table') return '';
            const initial = baselineFor(current,state);
            const original = initial.blocks.get(selected.attrs.sourceId);
            if (original?.node.eq(selected)) return original.raw.trimEnd();
            const index = state.resolve(pos).index(0);
            let start = -1, end: number | undefined;
            const value = serializeVisualMarkdown(state, initial, (i,offset)=>{
              if (index===i) start=offset;
              if (index+1===i) end=offset;
            });
            return start < 0 ? '' : value.slice(start,end).trimEnd();
          });
          return {
            dom, contentDOM,
            stopEvent: event=>row.contains(event.target as Node),
            ignoreMutation: mutation=>row.contains(mutation.target),
            destroy: dispose,
          };
        },
        code_block(node) {
          const dom = document.createElement('pre');
          const contentDOM = document.createElement('code');
          const language = String(node.attrs.params ?? '')
            .trim()
            .split(/\s+/)[0];
          if (language) contentDOM.className = `language-${language}`;
          dom.append(contentDOM);
          const {row,dispose} = codeActions(dom,contentDOM,id,key=>latest.current.t(key));
          return {
            dom, contentDOM,
            stopEvent: event=>row.contains(event.target as Node),
            ignoreMutation: mutation=>row.contains(mutation.target),
            destroy: dispose,
          };
        },
        image(node, editor, getPos) { // Preserve the original image node on return from the viewer.
          const dom = document.createElement('img');
          const shell = document.createElement('span');
          shell.dataset.imageShell = '';
          shell.contentEditable = 'false';
          shell.append(dom);
          const source=imageSource(String(node.attrs.src),latest.current.assetRoot);
          if (restrictedMarkdownImage(String(node.attrs.src))) dom.dataset.imageRestricted='';
          else if (source && safeImageAddress(source)) dom.src = source;
          dom.dataset.markdownImage=String(node.attrs.src);
          const unbind=bindEditableImage(dom,editor,getPos,doc=>serializeVisualMarkdown(doc,baselineFor(current,doc)));
          dom.alt = node.attrs.alt ?? '';
          dom.title = node.attrs.title ?? '';
          wireImage(dom);
          dom.onmousedown = (event) => {
            if (event.button !== 0) return;
            const pos = getPos();
            if (pos === undefined) return;
            event.preventDefault();
            editor.dispatch(
              editor.state.tr.setSelection(
                NodeSelection.create(editor.state.doc, pos),
              ),
            );
            editor.focus();
          };
          return { dom:shell, stopEvent: (event) => event.type === 'mousedown' || (event.target instanceof Element && !!event.target.closest('[data-reader-tool]')), ignoreMutation: mutation => mutation.type !== 'selection', destroy:unbind };
        },
        preserved_block(node, _, getPos) {
          const dom = document.createElement('div');
          dom.className = 'preserved-markdown';
          dom.contentEditable = 'false';
          const preview = document.createElement('div');
          preview.innerHTML = renderDocument(
            node.attrs.source,
            latest.current.assetRoot,
            false, false, undefined, current.initial.references,
          ).html;
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = latest.current.t('修改此内容');
          button.dataset.readerTool = 'special-editor';
          button.title = latest.current.t('编辑此内容的源码');
          button.onclick = () => {
            const pos = getPos();
            if (pos !== undefined)
              setDialog({
                kind: 'special',
                value: node.attrs.source,
                original: node.attrs.source,
                pos,
              });
          };
          dom.append(preview, button);
          preview.querySelectorAll('img').forEach(wireImage);
          preview.querySelectorAll('.mermaid-block,.katex,.math-error').forEach(source=>{
            const ai=objectAction(source,id,key=>latest.current.t(key));
            (source.closest('.katex-display')??source).after(ai);
          });
          return {
            dom,
            stopEvent: (event) => button.contains(event.target as Node)||!!(event.target as Element).closest?.('img, .reader-object-menu, .mermaid-source, .mermaid-output button'),
            ignoreMutation: () => true,
            destroy: registerDiagramContent(preview),
          };
        },
      },
    });
    view.current = editor;
    const unbindSummary = bindVisualSummarySlot(editor);
    function refreshFormat() {
      const literal = latest.current.markdownEnabled === false;
      if (!!current.initial.literal === literal) return;
      const folds = visualChapterFoldKey.get(editor.state);
      const plugins = visualPlugins(literal);
      if (folds) plugins.push(folds);
      changeVisualFormat(current, literal, plugins);
      editor.updateState(current.state);
      committedState = current.state;
      syncOutline(current.state);
      setCommandState(current.state);
      setSelection(!current.state.selection.empty);
      setCellsRange(null);
      notifyEditorCommands();
    }
    const reconcile = (value: string, explicitEdit = false) => {
      if (composition.busy() || editor.composing) return;
      refreshFormat();
      if (current.value === value) return;
      reconcileVisualSession(current, value, explicitEdit);
      editor.updateState(current.state);
      liveValue = current.value;
      committedState = current.state;
      setCommandState(current.state);
    };
    sessionRef.current = { id, session: current, reconcile };
    const toc = updateVisualOutline(
      editor.dom,
      latest.current.outlinePrefix,
      editor.state.doc,
    );
    outlineSignature.current = JSON.stringify(toc);
    latest.current.onOutline?.(toc);
    if (scroll) caretFollow = followTypedCaret(scroll, editor.dom);
    let measured = false;
    const caretViewport = new ResizeObserver(() => {
      const insets = caretInsets();
      if (insets) editor.setProps(insets);
      // The initial notification belongs to viewport restoration, not a resize.
      if (measured && !editor.composing && !composition.busy()) caretFollow?.resized();
      measured = true;
    });
    if (scroll) caretViewport.observe(scroll, { box: 'border-box' });
    const unregister = registerEditorSession('visual', id, {
      applyAiReviewDraft: (expected, next) => {
        if (!latest.current.active || latest.current.locked || editor.composing || composition.busy() || busyRef.current.dialog || busyRef.current.imageBusy || liveValue !== expected) return false;
        reconcile(next, true);
        if (liveValue !== next) return false;
        const toc = updateVisualOutline(editor.dom, latest.current.outlinePrefix, editor.state.doc);
        outlineSignature.current = JSON.stringify(toc);
        latest.current.onOutline?.(toc);
        latest.current.onChange(next, id);
        notifyEditorCommands();
        return true;
      },
      applyAiParagraph: (expected,from,to,replacement)=>{
        if(!latest.current.active || latest.current.locked || editor.composing || composition.busy() || busyRef.current.dialog || busyRef.current.imageBusy || liveValue!==expected)return false;
        const doc=editor.state.doc;
        const starts:number[]=[];
        if(serializeVisualMarkdown(doc,current.initial,(_,offset)=>starts.push(offset))!==expected)return false;
        const index=starts.indexOf(from);
        if(index<0 || to<=from || to>expected.length || expected.slice(to,starts[index+1]??expected.length).trim())return false;
        const node=doc.child(index);
        if(node.type!==visualSchema.nodes.paragraph || !node.isTextblock)return false;
        const content = current.initial.literal
          ? replacement && !/[\r\n]/.test(replacement) && Fragment.from(visualSchema.text(replacement))
          : parseAiVisualParagraph(replacement);
        if(!content)return false;
        let pos=0;
        for(let i=0;i<index;i++)pos+=doc.child(i).nodeSize;
        const tr=closeHistory(editor.state.tr).replaceWith(pos+1,pos+node.nodeSize-1,content);
        const desired=expected.slice(0,from)+replacement+expected.slice(to);
        if(serializeVisualMarkdown(tr.doc,baselineFor(current,tr.doc))!==desired)return false;
        editor.dispatch(tr);
        editor.dispatch(closeHistory(editor.state.tr));
        return liveValue===desired;
      },
      link: {
        capture: descriptor => {
          let position = editor.state.selection.from;
          if (descriptor.element && editor.dom.contains(descriptor.element)) position = editor.posAtDOM(descriptor.element, 0);
          const resolved = editor.state.doc.resolve(position), type = visualSchema.marks.link;
          const mark = type.isInSet(resolved.marks()) ?? type.isInSet(resolved.nodeAfter?.marks ?? []);
          if (!mark) return null;
          const groups: { from: number; to: number }[] = [];
          resolved.parent.forEach((node, offset) => {
            if (!node.marks.some(item => item.eq(mark))) return;
            const from = resolved.start() + offset, to = from + node.nodeSize, previous = groups.at(-1);
            if (previous?.to === from) previous.to = to; else groups.push({ from, to });
          });
          const range = groups.find(range => range.from <= position && range.to >= position);
          return range ? { href: String(mark.attrs.href), token: { ...range, mark, doc: editor.state.doc } } : null;
        },
        apply: (token, _expected, href) => {
          const saved = token as { from: number; to: number; mark: ReturnType<typeof visualSchema.marks.link.create>; doc: unknown };
          if (editor.state.doc !== saved.doc || latest.current.locked || editor.composing || composition.busy()) return false;
          editor.dispatch(closeHistory(editor.state.tr).removeMark(saved.from, saved.to, visualSchema.marks.link).addMark(saved.from, saved.to, visualSchema.marks.link.create({ ...saved.mark.attrs, href })));
          editor.dispatch(closeHistory(editor.state.tr)); return true;
        },
      },
      markdownInsert: {
        capture: () => ({ token: editor.state, value: current.value }),
        apply: (token, expected, markdown) => {
          if (current.initial.literal) return false;
          if (editor.state !== token || current.value !== expected || latest.current.locked || editor.composing || composition.busy() || busyRef.current.imageBusy || busyRef.current.dialog) return false;
          const parsed = parseVisualMarkdown(markdown), children: typeof parsed.doc[] = [];
          parsed.doc.forEach(node => children.push(node.type.create({ ...node.attrs, sourceId: null }, node.content, node.marks)));
          const fragment = visualSchema.nodes.doc.create(null, children);
          editor.dispatch(closeHistory(editor.state.tr).replaceSelection(fragment.slice(0, fragment.content.size)).scrollIntoView());
          editor.dispatch(closeHistory(editor.state.tr)); return true;
        },
      },
      history: () => ({
        undo: !latest.current.locked && undo(editor.state),
        redo: !latest.current.locked && redo(editor.state),
      }),
      command: (name, readingAnchor) => {
        if (latest.current.locked || editor.composing || composition.busy()) return false;
        if (latest.current.markdownEnabled === false && name !== 'undo' && name !== 'redo') return false;
        if (readingAnchor) {
          // The first drag belongs to the reading DOM. Resolve that exact range in the newly mounted editor.
          const selected = resolveReadingSelection(annotationText(editor.dom), readingAnchor, id);
          if (!selected) return false;
          const { range, backward } = selected;
          const from = editor.posAtDOM(range.startContainer, range.startOffset);
          const to = editor.posAtDOM(range.endContainer, range.endOffset);
          if (from >= to) return false;
          editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, backward ? to : from, backward ? from : to)));
        }
        const commands: Record<string, Command> = {
          undo,
          redo,
          bold: toggleMark(visualSchema.marks.strong),
          italic: toggleMark(visualSchema.marks.em),
          'inline-code': toggleMark(visualSchema.marks.code),
          paragraph: setBlockType(visualSchema.nodes.paragraph),
          heading: setBlockType(visualSchema.nodes.heading, { level: 1 }),
          bullet: toggleBlock('bullet_list'),
          ordered: toggleBlock('ordered_list'),
          quote: toggleBlock('blockquote'),
          indent: sinkListItem(visualSchema.nodes.list_item),
          outdent: liftListItem(visualSchema.nodes.list_item),
        };
        if (name.startsWith('heading:')) {
          const level = Number(name.split(':')[1]);
          return (
            level
              ? setBlockType(visualSchema.nodes.heading, { level })
              : setBlockType(visualSchema.nodes.paragraph)
          )(editor.state, editor.dispatch, editor);
        }
        if (
          name.startsWith('insert-') &&
          ['link', 'image', 'code'].includes(name.slice(7))
        ) {
          insertCommand.current?.(name.slice(7) as 'link' | 'image' | 'code');
          return true;
        }
        if (name.startsWith('insert-table:')) {
          const [, rows, columns] = name.split(':').map(Number);
          const inserted = insertVisualTable(rows, columns)(
            editor.state,
            editor.dispatch,
            editor,
          );
          editor.focus();
          return inserted;
        }
        if (name === 'separator')
          return insertVisualRule(editor.state, editor.dispatch, editor);
        const command = commands[name];
        if (!command) return false;
        const result = command(editor.state, editor.dispatch, editor);
        editor.focus();
        return result;
      },
      refresh: (value) => {
        const scrollRoot = host.current?.closest<HTMLElement>(
          '.reader-scroll, .compare-scroll',
        );
        const viewport = scrollRoot
          ? captureEditingViewport(scrollRoot, 0.5)
          : undefined;
        const initial = initialDocument(value, latest.current.markdownEnabled === false);
        const head = Math.min(
          editor.state.selection.head,
          initial.doc.content.size,
        );
        current.initial = initial;
        current.value = value;
        current.receivedValue = value;
        current.handoffs = [];
        current.undo = current.redo = undefined;
        current.state = resetVisualChapterFolds(
          EditorState.create({
            doc: initial.doc,
            plugins: editor.state.plugins,
            selection: TextSelection.near(initial.doc.resolve(head)),
          }),
        );
        editor.updateState(current.state);
        liveValue = value;
        committedState = current.state;
        setCommandState(current.state);
        const toc = updateVisualOutline(
          editor.dom,
          latest.current.outlinePrefix,
          current.state.doc,
        );
        outlineSignature.current = JSON.stringify(toc);
        latest.current.onOutline?.(toc);
        saveEditorState('visual', id, value, { ...current });
        if (scrollRoot && viewport)
          restoreEditingViewport(scrollRoot, viewport);
      },
      snapshot: () => {
        const live = view.current;
        if (!live) throw new Error('正文编辑器已关闭，请重试。');
        const state = composition.busy() || live.composing ? committedState : live.state;
        const value = current.value;
        const saved = { ...current, state };
        let source: ReturnType<typeof sourceDocumentForViewport> | undefined;
        const sourceForSwitch = () => source ??= sourceDocumentForViewport(saved);
        const save = () => saveEditorState('visual', id, value, saved);
        save();
        return {
          value,
          save,
          get sourceLine() {
            return visualSourceLine(live, sourceForSwitch());
          },
          get sourceSelection() {
            if (!(state.selection instanceof TextSelection)) return;
            const bounds = live.dom.closest('.reader-scroll, .compare-scroll')?.getBoundingClientRect();
            const caret = live.coordsAtPos(state.selection.head);
            if (bounds && (caret.bottom < bounds.top || caret.top > bounds.bottom)) return;
            return mapVisualTextSelection(sourceForSwitch(), state.doc, state.selection, 'visual');
          },
          undoValue: () => {
            let previous = state;
            let converted: Session | undefined;
            const reversible = undo(state, (transaction) => {
              converted = fromFormatHistory(transaction);
              if (!converted) previous = previous.apply(transaction);
            });
            if (converted) return converted.value;
            return reversible
              ? serializeVisualMarkdown(
                  previous.doc,
                  baselineFor(current, previous.doc),
                )
              : undefined;
          },
        };
      },
      revealLine: line => { if (view.current) restoreVisualSourceLine(view.current, current, line, 80); },
      busy: () =>
        editor.composing || composition.busy()
          ? 'composition'
          : busyRef.current.imageBusy
            ? 'operation'
            : busyRef.current.dialog
              ? 'dialog'
              : null,
    });
    if (incoming && !latest.current.locked) editor.focus();
    markEditorReady('visual', id, current.value);
    const unregisterAi=registerAiSelection(id,()=>captureProseAiSelection(editor,{
      ...current.initial.literal ? {} : { serializeSelection: serializeAiVisualSelection, parseParagraph: parseAiVisualParagraph },
      documentId:id,origin:'正文',available:()=>view.current===editor&&latest.current.active&&latest.current.documentId===id,
      editable:()=>!latest.current.locked,busy:()=>editor.composing||composition.busy()||!!busyRef.current.imageBusy||!!busyRef.current.dialog,
    }));
    setCommandState(editor.state);
    return () => {
      caretViewport.disconnect();
      caretFollow?.dispose();
      scroll?.style.removeProperty('--editor-caret-margin');
      unregister();
      unregisterAi();
      const state = composition.busy() || editor.composing ? committedState : editor.state;
      composition.dispose();
      current.state = removeVisualChapterFolds(state);
      saveEditorState('visual', id, current.value, current);
      unbindSummary();
      editor.destroy();
      view.current = null;
      sessionRef.current = null;
      if (compositionRef.current === composition) compositionRef.current = null;
    };
  }, [props.documentId, props.active, props.foldContext, showFoldNotice, registerDiagramContent]);
  useLayoutEffect(() => {
    const editor = view.current,
      session =
        sessionRef.current?.id === props.documentId
          ? sessionRef.current.session
          : null;
    if (!editor || !session) return;
    editor.setProps({ editable: () => props.active && !props.locked });
    notifyEditorCommands();
    sessionRef.current?.reconcile(props.value);
  }, [props.value, props.documentId, props.active, props.locked, props.markdownEnabled]);
  const annotations = useAnnotations(
    host,
    `${props.active}:${props.value}`,
    props.documentId,
    props.annotations,
    props.annotationNamespace ?? 'visual',
    props.setAnnotations, true, props.onOpenThread, props.t('查看批注'), undefined, props.value,
  );
  const { onAnnotationNavigation, documentId } = props;
  useEffect(() => {
    if (!onAnnotationNavigation) return;
    onAnnotationNavigation({ documentId, unresolved: annotations.unresolved, jump: annotations.jump, relink: annotations.relink });
    return () => onAnnotationNavigation(null);
  }, [onAnnotationNavigation, documentId, annotations.unresolved, annotations.jump, annotations.relink]);
  useLayoutEffect(() => {
    if (!props.active || !props.viewport || !host.current) return;
    const root = host.current.closest<HTMLElement>(
      '.reader-scroll, .compare-scroll',
    );
    if (!root) return;
    if (
      props.viewport.sourceLine !== undefined &&
      view.current &&
      sessionRef.current
    ) {
      restoreVisualSourceLine(
        view.current,
        sessionRef.current.session,
        props.viewport.sourceLine,
        props.viewport.y,
      );
      restoredSourceAnchor.current = captureEditingViewport(
        root,
        Math.min(1, props.viewport.y / Math.max(1, root.clientHeight)),
      );
      restoredDomAnchor.current = null;
    } else {
      restoredSourceAnchor.current = null;
      restoredDomAnchor.current = restoreEditingViewport(root, props.viewport);
    }
  }, [props.viewport, props.active, props.documentId]);
  useLayoutEffect(() => {
    if (!props.active || !props.viewport || !host.current) return;
    const root = host.current.closest<HTMLElement>(
      '.reader-scroll, .compare-scroll',
    );
    // Register load/resize observers in the same commit as the initial scroll
    // restoration, before an asynchronously decoded image can report load.
    if (root)
      return stabilizeEditingViewport(
        root,
        restoredSourceAnchor.current ?? props.viewport,
        { anchor: restoredDomAnchor.current },
      );
  }, [props.viewport, props.active, props.documentId]);
  // Close the previous group before replaying buffered input. React can
  // remount the view with that input already committed to the same session.
  const historyBaseline = useRef<{ id: string; value: VisualEditorProps['savedValue'] } | null>(null);
  useLayoutEffect(() => {
    const editor = view.current;
    const last = historyBaseline.current;
    if (!editor || (last?.id === props.documentId && last.value === props.savedValue)) return;
    historyBaseline.current = { id: props.documentId, value: props.savedValue };
    if (!compositionRef.current?.busy() && !editor.composing)
      editor.dispatch(closeHistory(editor.state.tr));
  }, [props.documentId, props.savedValue, props.active]);
  const appliedSelection = useRef<{ id: string; token: number } | null>(null);
  useLayoutEffect(() => {
    const editor = view.current,
      request = props.selectionRequest;
    if (!editor || !props.active) return;
    if (!request) {
      if (!props.locked && document.activeElement === document.body)
        editor.focus();
      return;
    }
    // Reopening an editor behind the reading pane must leave its selection alone.
    if (request.documentId !== props.documentId || request.background) return;
    if (
      appliedSelection.current?.id === props.documentId &&
      appliedSelection.current.token === request.token
    ) {
      // React development remount keeps the request but recreates the view.
      // Restore a lost body focus without replaying the already committed text.
      if (document.activeElement === document.body) editor.focus();
      return;
    }
    appliedSelection.current = { id: props.documentId, token: request.token };
    const input = document.activeElement as HTMLElement | null;
    const focus = () => {
      const intended = !request.point && !request.text && !request.anchor;
      if (
        input === document.body ||
        editor.dom.contains(input) ||
        (input?.classList.contains('body-input-buffer') &&
          input.dataset.documentId === props.documentId) ||
        (intended && !input?.classList.contains('body-input-buffer'))
      )
        editor.focus();
    };
    const range = request.anchor
      ? resolveAnnotationRange(annotationText(editor.dom), request.anchor)
      : null;
    if (range) {
      editor.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(
            editor.state.doc,
            editor.posAtDOM(range.startContainer, range.startOffset),
            editor.posAtDOM(range.endContainer, range.endOffset),
          ),
        ),
      );
      focus();
    } else if (request.point) {
      const caret = resolveParagraphCaret(editor.dom, request.point.caret);
      const hit = caret
        ? { pos: editor.posAtDOM(caret.node, caret.offset) }
        : editor.posAtCoords({ left: request.point.x, top: request.point.y });
      if (hit)
        editor.dispatch(
          editor.state.tr.setSelection(
            TextSelection.near(editor.state.doc.resolve(hit.pos)),
          ),
        );
      focus();
    } else focus();
    const text = request.readText?.() ?? request.text;
    if (text && !latest.current.locked) {
      if (latest.current.markdownEnabled === false)
        editor.dispatch(insertLiteralText(editor.state, text).scrollIntoView());
      else if (request.composed)
        editor.dispatch(editor.state.tr.insertText(text).scrollIntoView());
      else {
        // Replay only shortcut boundaries; ordinary text stays a single
        // insertion. Cold input uses the same rules and undo as live typing.
        for (const part of text.split(/([ \n])/).filter(Boolean)) {
          const { from, to } = editor.state.selection;
          const handled =
            part === '\n'
              ? editor.someProp('handleKeyDown', (handler) =>
                  handler(
                    editor,
                    new KeyboardEvent('keydown', {
                      key: 'Enter',
                      code: 'Enter',
                    }),
                  ),
                )
              : editor.someProp('handleTextInput', (handler) =>
                  handler(editor, from, to, part, () =>
                    editor.state.tr.insertText(part, from, to),
                  ),
                );
          if (!handled)
            editor.dispatch(editor.state.tr.insertText(part).scrollIntoView());
        }
      }
    }
  }, [props.selectionRequest, props.documentId, props.active, props.locked]);
  const run = (command: Command) => {
    const editor = view.current;
    if (editor && !editor.composing && !compositionRef.current?.busy() && !latest.current.locked) {
      command(editor.state, editor.dispatch, editor);
      editor.focus();
    }
  };
  const state = commandState;
  const button = (
    label: string,
    command: Command,
    pressed?: boolean | 'mixed',
    menu = false,
  ) => {
    const Icon =
      (
        {
          撤销: Undo2,
          重做: Redo2,
          正文: Type,
          加粗: Bold,
          斜体: Italic,
          加粗选中文字: Bold,
          斜体选中文字: Italic,
          无序列表: List,
          有序列表: ListOrdered,
          引用: Quote,
          删除所选图片: Trash2,
          增加行: Rows3,
          上方插入行: Rows3,
          删除行: Rows3,
          增加列: Columns3,
          左侧插入列: Columns3,
          删除列: Columns3,
          删除表格: Trash2,
        } as Record<string, typeof Bold>
      )[label] ?? Code;
    const CommandButton = menu ? MenuItem : ToolButton;
    return (
      <CommandButton
        key={label}
        label={props.t(label)}
        disabled={props.locked || !state || !command(state)}
        reason={props.t('当前位置无法执行此操作')}
        aria-pressed={pressed}
        onClick={() => run(command)}
      >
        {Icon === Bold || Icon === Italic
          ? <MaloIcon name={Icon === Bold ? 'bold' : 'italic'} />
          : <>{label==='行内代码' ? <MaloIcon name="formatMark" /> : <Icon />}{props.t(label.replace(/选中文字$/, ''))}</>}
      </CommandButton>
    );
  };
  const openInsert = (kind: 'link' | 'image' | 'code') => {
    const editor = view.current;
    if (!editor || editor.composing || compositionRef.current?.busy() || latest.current.locked) return;
    setError('');
    let selection = editor.state.selection;
    const link = visualSchema.marks.link.isInSet(selection.$from.marks());
    const code = kind==='code' && selection.empty && selection.$from.parent.type===visualSchema.nodes.code_block
      ? selection.$from.parent : null;
    if (code) selection=NodeSelection.create(editor.state.doc,selection.$from.before());
    if (kind === 'link' && selection.empty && link) {
      let from = selection.from,
        to = selection.to;
      const parent = selection.$from.parent,
        start = selection.$from.start();
      parent.forEach((node, offset) => {
        if (
          link.isInSet(node.marks) &&
          start + offset <= to &&
          start + offset + node.nodeSize >= from
        ) {
          from = Math.min(from, start + offset);
          to = Math.max(to, start + offset + node.nodeSize);
        }
      });
      selection = TextSelection.create(editor.state.doc, from, to);
    }
    dialogAnchor.current = {
      id: props.documentId,
      bookmark: selection.getBookmark(),
      doc: editor.state.doc,
    };
    const image =
      selection instanceof NodeSelection && selection.node.type.name === 'image'
        ? selection.node
        : null;
    setDialog({
      kind,
      existing: kind==='link' ? !!link : kind==='image' ? !!image : !!code,
      value:
        kind === 'image'
          ? (image?.attrs.src ?? '')
          : kind === 'link'
            ? (link?.attrs.href ?? '')
            : code?.textContent ?? editor.state.doc.textBetween(selection.from, selection.to, '\n'),
      text:
        kind === 'image'
          ? (image?.attrs.alt ?? '')
          : editor.state.doc.textBetween(selection.from, selection.to, ' '),
      language: String(code?.attrs.params ?? ''),
    });
  };
  const closeDialog = () => {
    if (imageBusy) return;
    restoreDialogFocus.current = true;
    setDialog(null);
    dialogAnchor.current = null;
    setError('');
  };
  const applyDialog = (removeLink = false) => {
    const editor = view.current;
    if (!dialog || !editor || editor.composing || compositionRef.current?.busy()) return;
    if (
      dialog.kind !== 'special' &&
      dialogAnchor.current?.id !== props.documentId
    ) {
      closeDialog();
      return;
    }
    const state = editor.state;
    if (dialog.kind !== 'special' && (latest.current.locked || dialogAnchor.current?.doc !== state.doc)) { setError(props.t('内容已变化，请重新打开修改。')); return; }
    if (dialog.kind==='code' && /[\r\n`]/.test(dialog.language ?? '')) {
      setError(props.t('请检查代码语言，不能包含反引号或换行。')); return;
    }
    const tr = state.tr;
    if (dialog.kind === 'special') {
      const node = state.doc.nodeAt(dialog.pos!);
      const field=node?.type===visualSchema.nodes.inline_math ? 'latex' : 'source';
      if (
        latest.current.locked || !node || ![visualSchema.nodes.preserved_block,visualSchema.nodes.inline_math].includes(node.type) ||
        node.attrs[field] !== dialog.original
      ) {
        setError(props.t('内容已变化，请重新打开修改。'));
        setDialog(null);
        return;
      }
      tr.setNodeMarkup(dialog.pos!, undefined, {
        ...node.attrs,
        [field]: dialog.value,
      });
    } else {
      tr.setSelection(dialogAnchor.current!.bookmark.resolve(tr.doc));
      const existingNode=dialog.existing && tr.selection instanceof NodeSelection ? tr.selection.node : null;
      if (removeLink)
        tr.removeMark(
          tr.selection.from,
          tr.selection.to,
          visualSchema.marks.link,
        );
      else if (dialog.kind === 'code')
        tr.replaceSelectionWith(
          visualSchema.nodes.code_block.create(
            { ...existingNode?.attrs,params: dialog.language?.trim() ?? '' },
            dialog.value ? visualSchema.text(dialog.value) : undefined,
          ),
        );
      else {
        if (!safeAddress(dialog.value)) {
          setError(props.t('请输入有效的链接或图片地址。'));
          return;
        }
        if (dialog.kind === 'image')
          tr.replaceSelectionWith(
            visualSchema.nodes.image.create({
              ...existingNode?.attrs,
              src: dialog.value.trim(),
              alt: dialog.text ?? '',
            }),
          );
        else {
          const text =
            dialog.text ||
            state.doc.textBetween(tr.selection.from, tr.selection.to) ||
            dialog.value;
          if (
            text === state.doc.textBetween(tr.selection.from, tr.selection.to)
          )
            tr.addMark(
              tr.selection.from,
              tr.selection.to,
              visualSchema.marks.link.create({ href: dialog.value.trim() }),
            );
          else
            tr.replaceSelectionWith(
              visualSchema.text(text, [
                visualSchema.marks.link.create({ href: dialog.value.trim() }),
              ]),
              false,
            );
        }
      }
    }
    editor.dispatch(closeHistory(tr).scrollIntoView());
    setError('');
    closeDialog();
  };
  const localImage = async () => {
    const id = props.documentId;
    if (!props.onInsertImage || imageBusy) return;
    const anchor = dialogAnchor.current;
    const editor = view.current;
    setImageBusy(true);
    try {
      const markdown = await props.onInsertImage(id);
      if (
        markdown &&
        anchor &&
        dialogAnchor.current === anchor &&
        latest.current.documentId === id &&
        view.current === editor
      ) {
        // Native insertion uses an angle-wrapped destination. The editor's
        // preservation parser deliberately treats HTML-like angle text as a
        // special block, so extract this small, safely rendered preview as the
        // source editor does rather than relying on that editable tree.
        const image = new DOMParser()
          .parseFromString(renderDocument(markdown).html, 'text/html')
          .querySelector('img');
        const src = image?.getAttribute('src');
        if (src && safeAddress(src))
          setDialog((previous) =>
            previous?.kind === 'image'
              ? {
                  ...previous,
                  value: src,
                  text: previous.text || image?.getAttribute('alt') || '',
                }
              : previous,
          );
      }
    } catch {
      if (
        dialogAnchor.current === anchor &&
        latest.current.documentId === id &&
        view.current === editor
      )
        setError(
          props.t(
            '图片插入失败，正文未被替换。请使用 PNG、JPEG、GIF、BMP 或 WebP。',
          ),
        );
    } finally {
      setImageBusy(false);
    }
  };
  useLayoutEffect(() => {
    insertCommand.current = openInsert;
  });
  const formatTools = props.markdownEnabled === false ? null : (
    <VisualEditorToolbar
      markdownEnabled={props.markdownEnabled}
      documentId={props.documentId}
      state={state}
      locked={props.locked}
      t={props.t}
      run={run}
      openInsert={openInsert}
      button={button}
    />
  );
  return (
    <div
      className={`visual-editor ${props.compact ? 'compact-editor' : ''}`}
      data-link-document={props.documentId}
      data-link-view="body"
      hidden={!props.active}
    >
      {props.active && (props.toolbarTarget
        ? createPortal(formatTools, props.toolbarTarget)
        : props.toolbarTarget === undefined && !props.compact && formatTools)}
      {error && <p role="alert">{error}</p>}
      {foldNotice && <output className="notice" ref={foldNoticeRef}>{foldNotice}</output>}
      {(selection || annotations.retainedRange) && props.active && (
        <SelectionBubble
          retainedRange={cellsRange??annotations.retainedRange}
          label={props.t('选中文字格式')}
        >
          <SelectionCopyButton key={props.documentId} t={props.t}
            title={props.t('复制')}
            copy={() => {
              const text=annotations.selection?.anchor.quote??window.getSelection()?.toString()??'';
              if(cellsRange && view.current?.state.selection instanceof CellSelection){
                return writeClipboard(cellClipboard(view.current.state.selection));
              }
              const selection=window.getSelection();
              return writeClipboard(selection?.rangeCount?selectionClipboard(selection.getRangeAt(0),text):{plain:text});
            }}
          />
          {annotations.selection && !cellsRange && (
            <SelectionAnnotations documentId={props.documentId} anchor={annotations.selection.anchor}
              canClear={annotations.coverage.any}
              appliedColor={annotations.coverage.color}
              undoLabel={annotations.undoLabel}
              onUndo={annotations.undoHighlight}
              color={props.highlightColor}
              colors={props.colors}
              t={props.t}
              onColor={props.onHighlightColor}
              onHighlight={(color, mode) => {
                const editor = view.current;
                if (!editor || editor.composing || compositionRef.current?.busy()) return;
                annotations.highlight(
                  color,
                  () =>
                    editor.dispatch(
                      editor.state.tr.setSelection(
                        TextSelection.create(
                          editor.state.doc,
                          editor.state.selection.to,
                        ),
                      ),
                    ),
                  mode,
                );
              }}
              onComment={(note) => {
                if (annotations.selection)
                  props.onComment(annotations.selection.anchor, note);
              }}
            />
          )}
          <AiSelectionButton documentId={props.documentId} t={props.t} capture={()=>{
            const target=captureAiSelection(props.documentId),selected=annotations.selection,expected=sessionRef.current?.session.value;
            if(target&&selected&&!cellsRange)target.saveNote=note=>{
              if(view.current?.isDestroyed||sessionRef.current?.session.value!==expected||!latest.current.active)return false;
              latest.current.onComment(selected.anchor,note);return true;
            };
            return target;
          }}/>
          <SelectionMore documentId={props.documentId} t={props.t} text={annotations.selection?.anchor.quote}
            marks={{bold:selectedFormat(state,'strong'),italic:selectedFormat(state,'em'),code:selectedFormat(state,'code')}}
            run={props.markdownEnabled !== false && !props.locked && selection && !cellsRange
              ? name => run(toggleMark(visualSchema.marks[name === 'bold' ? 'strong' : name === 'italic' ? 'em' : 'code']))
              : undefined}>
            <SelectionExportButton menu documentId={props.documentId} t={props.t} capture={() => {
            const editor = view.current;
            if (!editor || editor.isDestroyed || !latest.current.active || editor.composing || compositionRef.current?.busy() ||
                busyRef.current.dialog || busyRef.current.imageBusy) return null;
            const selected = editor.state.selection;
            if (selected instanceof CellSelection) return cellClipboard(selected).markdown ?? null;
            if (selected.empty || cellsRange) return null;
            const range = window.getSelection();
            if (range?.rangeCount && editor.dom.querySelector('[data-chapter-hidden="true"]')) {
              const span = range.getRangeAt(0);
              if (Array.from(editor.dom.querySelectorAll('[data-chapter-hidden="true"]')).some(node => span.intersectsNode(node)))
                throw new Error('选区含图片或隐藏内容，请在源码中选择完整片段后导出。');
            }
            return latest.current.markdownEnabled === false
              ? editor.state.doc.textBetween(selected.from, selected.to, '\n')
              : serializeAiVisualSelection(editor.state.doc, selected.from, selected.to);
          }} />
          </SelectionMore>
        </SelectionBubble>
      )}
      <DocumentResourceNotice resources={imageResources} t={props.t} />
      {media && (
        <MediaViewer media={media} documentId={props.documentId} imageDocumentPath={props.imageDocumentPath} onClose={() => setMedia(null)} t={props.t} />
      )}
      <article
        data-plain-text={props.markdownEnabled === false ? '' : undefined}
        data-blank={props.value.length === 0 || undefined}
        className={`markdown-body visual-document${defersBlockLayout(props.value) ? ' large-visual-document' : ''}`}
        style={props.style}
      >
        <div ref={host} />
      </article>
      {/* Match the reader's trailing extent, outside the editable content. */}
      {!!props.value && <ReadingEnd t={props.t} />}
      {dialog && (
        <VisualEditorDialog
          documentId={props.documentId}
          dialog={dialog}
          error={error}
          imageBusy={imageBusy}
          setDialog={setDialog}
          closeDialog={closeDialog}
          applyDialog={applyDialog}
          localImage={localImage}
          t={props.t}
          assetRoot={props.assetRoot}
          canInsertLocalImage={!!props.onInsertImage}
        />
      )}
    </div>
  );
}
