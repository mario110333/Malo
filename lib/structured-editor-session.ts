import { EditorState, TextSelection, NodeSelection, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import {
  history,
  undo,
  redo,
  closeHistory,
  isHistoryTransaction,
} from 'prosemirror-history';
import { keymap, keydownHandler } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
import type { Chapter } from './chapter-fold-state';
import {
  visualChapterFolds,
  removeVisualChapterFolds,
} from './visual-chapter-folds';
import type { StructuredContent } from './document-intelligence';
import {
  captureStructuredEdit,
  checkedStructuredState,
  structuredEditTransaction,
  structuredToVisual,
  type StructuredEditTarget,
  type StructuredEdit,
} from './structured-visual';
import {
  captureRecognitionApproval,
  recognitionApprovalTransaction,
  type RecognitionApprovalTarget,
  type RecognitionApprovalAction,
} from './recognition-comparison';
import type { StructuredBlock } from './document-intelligence';
import type { StructuredSelectionBookmark } from './structured-workspace-state';
import type { SearchMatch } from './compact-search';
import {
  captureStructuredReplacement,
  isStructuredReplacement,
  structuredReplacementTransaction,
  type StructuredReplacement,
} from './structured-replace';
import {
  captureStructuredCommand,
  structuredCommandTransaction,
  isStructuredCommandTransaction,
  type StructuredCommandTarget,
  type StructuredCommand,
} from './structured-commands';

function selectionBookmark(
  state: EditorState,
): StructuredSelectionBookmark | null {
  const selection = state.selection;
  if (selection instanceof NodeSelection && selection.node.attrs.meta?.id) {
    const point = {
      blockId: selection.node.attrs.meta.id as string,
      offset: 0,
    };
    return { kind: 'node', anchor: point, head: { ...point } };
  }
  const point = (pos: typeof selection.$anchor) => {
    for (let depth = pos.depth; depth > 0; depth--)
      if (pos.node(depth).isTextblock && pos.node(depth).attrs.meta?.id)
        return {
          blockId: pos.node(depth).attrs.meta.id as string,
          offset: pos.pos - pos.start(depth),
        };
    return null;
  };
  const anchor = point(selection.$anchor),
    head = point(selection.$head);
  return anchor && head ? { kind: 'text', anchor, head } : null;
}

export type StructuredEditorSession = {
  state: EditorState;
  content: StructuredContent;
};
export function createStructuredEditorSession(
  content: StructuredContent,
): StructuredEditorSession {
  return {
    content: structuredClone(content),
    state: EditorState.create({
      doc: structuredToVisual(content),
      plugins: [
        history(),
        keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo }),
        keymap(baseKeymap),
      ],
    }),
  };
}
type Options = {
  scope: string;
  editing: () => boolean;
  locked: () => boolean;
  t: (key: string) => string;
  resources?: ReadonlyMap<string, string>;
  onChange: (content: StructuredContent) => void;
  onSelectBlock: (id: string) => void;
  onSelectionChange?: (value: StructuredSelectionBookmark | null) => void;
  onFeedback: (message: string) => void;
  onChapterDelivery: (
    content: StructuredContent,
    headingId: string,
    action: 'copy-current' | 'export-current',
  ) => void;
};
/** The caller owns this one active view. Unmount keeps only immutable state/history. */
export function attachStructuredEditor(
  host: HTMLElement,
  session: StructuredEditorSession,
  options: Options,
) {
  let disposed = false;
  session.state = removeVisualChapterFolds(session.state);
  session.state = session.state.reconfigure({
    plugins: [
      ...session.state.plugins,
      visualChapterFolds(options.scope, {
        blockIdentity: (node) => node.attrs.meta?.id,
        isComposing: () => view.composing,
        onFeedback: options.onFeedback,
        t: options.t,
        onChapterDelivery: (state, chapter: Chapter, action) => {
          const block = state.doc.child(chapter.index);
          options.onChapterDelivery(
            structuredClone(session.content),
            block.attrs.meta.id,
            action,
          );
        },
      }),
    ],
  });
  function commitApproval(transaction: Transaction | null) {
    if (!transaction) return false;
    const before = view.state;
    view.dispatch(transaction);
    if (view.state === before) return false;
    view.dispatch(closeHistory(view.state.tr));
    return true;
  }
  function applyCommand(
    target: StructuredCommandTarget,
    command: StructuredCommand,
  ) {
    if (disposed || view.composing || !options.editing() || options.locked())
      return false;
    return commitApproval(structuredCommandTransaction(view.state, target, command));
  }
  let focusedBlock='';
  let decoration: {doc:EditorState['doc']; id:string; set:DecorationSet} | undefined;
  const view = new EditorView(host, {
    decorations(state) {
      if (!focusedBlock) return null;
      if (decoration?.doc===state.doc && decoration.id===focusedBlock) return decoration.set;
      const block=captureStructuredEdit(state,focusedBlock);
      const node=block && state.doc.nodeAt(block.pos);
      if (!block || !node) return null;
      const set=DecorationSet.create(state.doc,[Decoration.node(block.pos,block.pos+node.nodeSize,
        {'data-review-focus':'true'})]);
      decoration={doc:state.doc,id:focusedBlock,set};
      return set;
    },
    state: session.state,
    editable: () => options.editing() && !options.locked(),
    attributes: {
      role: 'textbox',
      'aria-label': options.t('结构化校订稿'),
      'aria-multiline': 'true',
      spellcheck: 'false',
    },
    handleDOMEvents: {
      focus(editor, event) {
        // A remounted contenteditable initially places its native caret at the
        // document start. Sync the saved selection before the first input can
        // reach it. Preserve an explicit range and let pointer presses choose
        // their own insertion point.
        if (
          event.target === editor.dom &&
          editor.editable &&
          !editor.composing &&
          !editor.dom.matches(':active') &&
          editor.dom.ownerDocument.getSelection()?.isCollapsed &&
          editor.hasFocus()
        ) editor.focus();
        return false;
      },
    },
    handleKeyDown: keydownHandler({
      Enter: (state) => {
        if (
          disposed ||
          view.composing ||
          !options.editing() ||
          options.locked()
        )
          return true;
        const selection = state.selection;
        if (
          !(selection instanceof TextSelection) ||
          !selection.empty ||
          !selection.$from.parent.isTextblock
        )
          return true;
        const blockId = selection.$from.parent.attrs.meta?.id;
        const target = blockId && captureStructuredCommand(state, blockId);
        if (
          !target ||
          !applyCommand(target, {
            kind: 'split-block',
            offset: selection.$from.parentOffset,
          })
        )
          options.onFeedback(options.t('此结构操作尚未支持，稿件保持原样。'));
        return true;
      },
      Backspace: (state) =>
        state.selection instanceof TextSelection &&
        state.selection.empty &&
        state.selection.$from.parent.isTextblock &&
        state.selection.$from.parentOffset === 0,
      Delete: (state) =>
        state.selection instanceof TextSelection &&
        state.selection.empty &&
        state.selection.$from.parent.isTextblock &&
        state.selection.$from.parentOffset ===
          state.selection.$from.parent.content.size,
      'Mod-z': (state, dispatch) => {
        if (
          disposed ||
          view.composing ||
          !options.editing() ||
          options.locked()
        )
          return true;
        return undo(state, dispatch);
      },
      'Mod-y': (state, dispatch) => {
        if (
          disposed ||
          view.composing ||
          !options.editing() ||
          options.locked()
        )
          return true;
        return redo(state, dispatch);
      },
      'Shift-Mod-z': (state, dispatch) => {
        if (
          disposed ||
          view.composing ||
          !options.editing() ||
          options.locked()
        )
          return true;
        return redo(state, dispatch);
      },
    }),
    nodeViews: {
      image(node) {
        const dom = document.createElement('figure');
        dom.dataset.structuredBlock = node.attrs.meta.id;
        const url = options.resources?.get(node.attrs.resourceId);
        if (url) {
          const image = document.createElement('img');
          image.src = url;
          image.alt = node.attrs.caption;
          dom.append(image);
        } else {
          const missing = document.createElement('span');
          missing.textContent = options.t('图片资源不可用，原关联保留。');
          dom.append(missing);
        }
        const caption = document.createElement('figcaption');
        caption.textContent = node.attrs.caption;
        dom.append(caption);
        return { dom, ignoreMutation: () => true };
      },
      formula(node) {
        const dom = document.createElement('div');
        dom.dataset.structuredBlock = node.attrs.meta.id;
        dom.className = 'structured-formula';
        const raw = document.createElement('code');
        raw.textContent = node.attrs.latex;
        dom.append(raw);
        let gone = false;
        void import('./structured-formula-renderer')
          .then(({ renderStructuredFormula }) => {
            if (gone || disposed) return;
            try {
              if (node.attrs.latex.length > 8192)
                throw new Error('formula-preview-budget');
              dom.innerHTML = renderStructuredFormula(node.attrs.latex, node.attrs.display);
            } catch {
              dom.title = options.t('公式暂不能预览，源内容已保留。');
            }
          })
          .catch(() => {
            if (!gone) dom.title = options.t('公式暂不能预览，源内容已保留。');
          });
        return {
          dom,
          ignoreMutation: () => true,
          destroy: () => {
            gone = true;
          },
        };
      },
    },
    dispatchTransaction(transaction) {
      if (
        disposed ||
        (view.composing &&
          (isStructuredCommandTransaction(transaction) ||
            isStructuredReplacement(transaction) ||
            isHistoryTransaction(transaction)))
      )
        return;
      if (transaction.docChanged && (!options.editing() || options.locked()))
        return;
      try {
        const next = checkedStructuredState(view.state, transaction);
        view.updateState(next.state);
        session.state = next.state;
        if (transaction.selectionSet || transaction.docChanged) {
          const bookmark = selectionBookmark(next.state);
          options.onSelectionChange?.(bookmark);
          if (bookmark) options.onSelectBlock(bookmark.anchor.blockId);
        }
        if (next.content) {
          session.content = next.content;
          options.onChange(structuredClone(next.content));
        }
      } catch {
        // Enter/split/merge that duplicates metadata is not committed or saved.
        options.onFeedback(options.t('此结构操作尚未支持，稿件保持原样。'));
      }
    },
    handleClickOn(activeView, _pos, node, nodePos, _event, direct) {
      // An editable text click belongs to the browser until ProseMirror has
      // read the DOM selection. Updating node decorations during mouseup can
      // otherwise restore the old caret before that transaction is dispatched.
      if (direct && node.isTextblock && activeView.editable) return false;
      if (direct && node.attrs.meta?.id)
        options.onSelectBlock(node.attrs.meta.id);
      else if (direct && ['table_cell', 'table_row'].includes(node.type.name)) {
        // Empty cells have no block metadata. Select their nearest owning table
        // without inserting a placeholder or changing the stored cell payload.
        const point = activeView.state.doc.resolve(nodePos);
        for (let depth = point.depth; depth > 0; depth--) {
          const parent = point.node(depth);
          if (parent.type.name === 'table' && parent.attrs.meta?.id) {
            options.onSelectBlock(parent.attrs.meta.id);
            break;
          }
        }
      }
      return false;
    },
    handlePaste(_view, event) {
      if (view.composing || !options.editing() || options.locked()) return true;
      // Plain text stays in this object; untrusted clipboard HTML never creates
      // table/source metadata. Newlines are literal text, not invented blocks.
      const text = event.clipboardData?.getData('text/plain');
      if (text === undefined) return true;
      if (
        !['paragraph', 'heading', 'list_item'].includes(
          view.state.selection.$from.parent.type.name,
        )
      )
        return true;
      event.preventDefault();
      view.dispatch(closeHistory(view.state.tr.insertText(text)));
      return true;
    },
  });
  return {
    view,
    selectionBookmark: () => selectionBookmark(view.state),
    restoreSelection(bookmark: StructuredSelectionBookmark | null) {
      if (!bookmark || disposed || view.composing) return false;
      const anchor = captureStructuredEdit(view.state, bookmark.anchor.blockId),
        head = captureStructuredEdit(view.state, bookmark.head.blockId);
      if (!anchor || !head) return false;
      const node = view.state.doc.nodeAt(anchor.pos),
        headNode = view.state.doc.nodeAt(head.pos);
      if (!node || !headNode) return false;
      let selection;
      if (bookmark.kind === 'node') {
        if (anchor.pos !== head.pos || !NodeSelection.isSelectable(node))
          return false;
        selection = NodeSelection.create(view.state.doc, anchor.pos);
      } else {
        if (!node.isTextblock || !headNode.isTextblock) return false;
        selection = TextSelection.create(
          view.state.doc,
          anchor.pos + 1 + Math.min(bookmark.anchor.offset, node.content.size),
          head.pos + 1 + Math.min(bookmark.head.offset, headNode.content.size),
        );
      }
      view.dispatch(
        view.state.tr.setSelection(selection).setMeta('addToHistory', false),
      );
      return true;
    },
    capture: (blockId: string) => captureStructuredEdit(view.state, blockId),
    captureCommand: (blockId: string) =>
      disposed || view.composing || !options.editing() || options.locked()
        ? null
        : captureStructuredCommand(view.state, blockId),
    applyCommand,
    captureReplacement(matches: SearchMatch[], replacement: string, regexp: boolean, expectedText: string) {
      if (disposed || view.composing || !options.editing() || options.locked()) return null;
      return captureStructuredReplacement(view.state, matches, replacement, regexp, expectedText);
    },
    applyReplacement(target: StructuredReplacement) {
      if (disposed || view.composing || !options.editing() || options.locked()) return false;
      try { return commitApproval(structuredReplacementTransaction(view.state, target)); }
      catch { return false; }
    },
    captureRecognition: (blockId: string | null) =>
      captureRecognitionApproval(view.state, blockId),
    applyRecognition(
      target: RecognitionApprovalTarget,
      block: StructuredBlock,
      action: RecognitionApprovalAction,
    ) {
      if (disposed || view.composing || !options.editing() || options.locked())
        return false;
      try {
        return commitApproval(recognitionApprovalTransaction(
          view.state,
          target,
          block,
          action,
        ));
      } catch {
        return false;
      }
    },
    apply(target: StructuredEditTarget, edit: StructuredEdit) {
      if (disposed || view.composing || !options.editing() || options.locked())
        return false;
      try {
        return commitApproval(structuredEditTransaction(view.state, target, edit));
      } catch {
        return false;
      }
    },
    undo: () =>
      !disposed &&
      options.editing() &&
      !options.locked() &&
      !view.composing &&
      undo(view.state, (tr) => view.dispatch(tr)),
    redo: () =>
      !disposed &&
      options.editing() &&
      !options.locked() &&
      !view.composing &&
      redo(view.state, (tr) => view.dispatch(tr)),
    reveal(blockId: string) {
      const target = captureStructuredEdit(view.state, blockId);
      if (!target) return false;
      const node = view.state.doc.nodeAt(target.pos);
      if (!node) return false;
      const selection = node.isTextblock
        ? TextSelection.create(view.state.doc, target.pos + 1)
        : NodeSelection.create(view.state.doc, target.pos);
      view.dispatch(view.state.tr.setSelection(selection));
      const dom = view.nodeDOM(target.pos);
      if (!(dom instanceof HTMLElement)) return false;
      dom.dispatchEvent(
        new CustomEvent('malo-chapter-reveal', {
          detail: { target: dom },
          bubbles: true,
        }),
      );
      dom.scrollIntoView({ block: 'nearest' });
      options.onSelectBlock(blockId);
      return true;
    },
    focusBlock(id:string) {
      if (disposed || focusedBlock===id) return;
      focusedBlock=id;
      view.setProps({});
    },
    refresh: () =>
      view.setProps({ editable: () => options.editing() && !options.locked() }),
    destroy() {
      disposed = true;
      session.state = removeVisualChapterFolds(view.state);
      view.destroy();
    },
  };
}
