import { EditorState, TextSelection, type Command, type Plugin, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { closeHistory, undo, redo, undoDepth, redoDepth } from 'prosemirror-history';
import { mapVisualTextSelection, parseVisualMarkdown, parseVisualText, serializeVisualMarkdown, type VisualDocument } from './visual-markdown';
import { removeVisualChapterFolds } from './visual-chapter-folds';
import {
  visualSourceBlockAtLine,
  visualSourceBlocks,
} from './editing-viewport';
import { registerPreparedDocumentCleanup } from './editor-session';
import { revealFoldedElement } from './chapter-fold-state';
type VisualState = {
  state: EditorState;
  initial: VisualDocument;
  handoffs: { before: VisualDocument; after: VisualDocument }[];
};
type HistorySpan = VisualState & { count: number };
export type Session = VisualState & {
  value: string;
  receivedValue: string;
  undo?: HistorySpan[];
  redo?: HistorySpan[];
};
let handoffMarker = 0;
export function baselineFor(session: VisualState, doc: EditorState['doc']) {
  for (let i = session.handoffs.length - 1; i >= 0; i--) {
    const handoff = session.handoffs[i];
    if (doc.eq(handoff.before.doc)) return handoff.before;
    if (doc.eq(handoff.after.doc)) return handoff.after;
  }
  return session.initial;
}
export function sourceDocumentForViewport(session: Pick<Session, 'initial' | 'value'>) {
  return session.initial.original === session.value
    ? session.initial
    : session.initial.literal ? parseVisualText(session.value) : parseVisualMarkdown(session.value);
}

const historyLimit = 100;
export function branchVisualHistory(session: Session, state: EditorState) {
  session.redo = undefined;
  // Once PM drops native events we may no longer jump to an earlier format.
  if (session.undo?.length && undoDepth(state) >= historyLimit) session.undo = undefined;
}

// A Save As can change the tree (e.g. a heading becomes a literal line).
// Never apply positional steps to the other tree or make Save As undoable.
// Retain only immutable PM state without the view plugin. Translate one
// history event when the user actually reaches it, not the full undo stack.
function remember(spans: HistorySpan[] = [], source: VisualState, count: number) {
  if (!count) return spans;
  const { state, initial, handoffs } = source;
  const saved = [{ state: removeVisualChapterFolds(state), initial, handoffs, count }];
  let remaining = historyLimit - count;
  for (const span of spans) {
    if (remaining <= 0) break;
    saved.push({ ...span, count: Math.min(remaining, span.count) });
    remaining -= span.count;
  }
  return saved;
}
function formatSelection(before: VisualState, target: VisualDocument) {
  const { doc, selection } = before.state;
  if (doc.eq(target.doc)) return selection.map(target.doc, before.state.tr.mapping);
  const source = sourceDocumentForViewport({ initial: before.initial, value: target.original });
  const project = (anchor: number, head: number, edge: boolean) => {
    const raw = mapVisualTextSelection(source, doc, { anchor, head }, 'visual', edge);
    return raw && mapVisualTextSelection(target, target.doc, raw, 'source', edge);
  };
  if (selection instanceof TextSelection) {
    const mapped = project(selection.anchor, selection.head, selection.empty);
    if (mapped) return TextSelection.create(target.doc, mapped.anchor, mapped.head);
    const head = project(selection.head, selection.head, true)?.head;
    const anchor = project(selection.anchor, selection.anchor, true)?.head;
    if (head !== undefined) return TextSelection.create(target.doc, anchor ?? head, head);
  }
  if (selection.head === TextSelection.atEnd(doc).head) return TextSelection.atEnd(target.doc);
  // An unsupported structural range must never become a guessed selection.
  return TextSelection.atStart(target.doc);
}
function withFormat(value: string, literal: boolean, before: VisualState, plugins: readonly Plugin[]) {
  const initial = initialDocument(value, literal);
  const selection = formatSelection(before, initial);
  return { initial, state: EditorState.create({ doc: initial.doc, plugins, selection }), handoffs: [] };
}
export function changeVisualFormat(session: Session, literal: boolean, plugins: readonly Plugin[]) {
  const next = withFormat(session.value, literal, session, plugins);
  session.undo = remember(session.undo, session, undoDepth(session.state));
  session.redo = remember(session.redo, session, redoDepth(session.state));
  Object.assign(session, next);
}

const formatHistory = 'malo-format-history';
export function fromFormatHistory(transaction: Transaction): Session | undefined {
  return transaction.getMeta(formatHistory);
}
export function visualHistory(session: Session, direction: 'undo' | 'redo'): Command {
  const command = direction === 'undo' ? undo : redo;
  const reverse = direction === 'undo' ? 'redo' : 'undo';
  const depth = direction === 'undo' ? redoDepth : undoDepth;
  return (state, dispatch) => {
    if (command(state, dispatch)) return true;
    const spans = session[direction];
    if (!spans?.length) return false;
    if (!dispatch) return true;
    const [span, ...remaining] = spans;
    return command(span.state, transaction => {
      const moved = span.state.apply(transaction);
      const initial = baselineFor(span, moved.doc);
      const value = serializeVisualMarkdown(moved.doc, initial);
      const snapshot = { state: moved, initial, handoffs: span.handoffs };
      if (span.count > 1) remaining.unshift({ ...snapshot, count: span.count - 1 });
      const opposite = remember(session[reverse], { ...session, state }, depth(state));
      // Adjacent events from one PM state share a single span on return.
      const contiguous = opposite[0]?.state === span.state;
      const restored: Session = {
        ...withFormat(value, !!session.initial.literal, snapshot, state.plugins),
        value, receivedValue: session.receivedValue,
        [direction]: remaining,
        [reverse]: contiguous ? remember(opposite.slice(1), snapshot, opposite[0].count + 1)
          : remember(opposite, snapshot, 1),
      };
      dispatch(state.tr.setMeta(formatHistory, restored).scrollIntoView());
    });
  };
}
function topLevelNode(view: EditorView, index: number) {
  let offset = 0;
  view.state.doc.forEach((_node, at, current) => {
    if (current === index) offset = at;
  });
  const dom = view.nodeDOM(offset);
  return dom instanceof HTMLElement ? dom : (dom?.parentElement ?? null);
}
export function visualSourceLine(view: EditorView, source: VisualDocument) {
  const root = view.dom.closest<HTMLElement>('.reader-scroll, .compare-scroll');
  const bounds =
    root?.getBoundingClientRect() ?? view.dom.getBoundingClientRect();
  const editorBounds = view.dom.getBoundingClientRect();
  const y = bounds.top + Math.min(20, bounds.height / 2);
  const pos =
    view.posAtCoords({
      left: editorBounds.left + editorBounds.width / 2,
      top: y,
    })?.pos ?? view.state.selection.from;
  let index = Math.max(0, view.state.doc.childCount - 1);
  view.state.doc.forEach((node, at, current) => {
    if (pos >= at && pos < at + node.nodeSize) index = current;
  });
  const blocks = visualSourceBlocks(source);
  const block = blocks[Math.min(index, blocks.length - 1)];
  const dom = topLevelNode(view, index);
  const box = dom?.getBoundingClientRect();
  const progress = box
    ? Math.max(0, Math.min(0.999, (y - box.top) / Math.max(1, box.height)))
    : 0;
  const end = blocks[index + 1]?.startLine ?? block.endLine;
  return block.startLine + progress * Math.max(1, end - block.startLine);
}
export function restoreVisualSourceLine(
  view: EditorView,
  session: Session,
  line: number,
  y: number,
) {
  const root = view.dom.closest<HTMLElement>('.reader-scroll, .compare-scroll');
  if (!root) return;
  const { block, progress } = visualSourceBlockAtLine(
    visualSourceBlocks(sourceDocumentForViewport(session)),
    line,
  );
  const dom = topLevelNode(
    view,
    Math.min(block.index, view.state.doc.childCount - 1),
  );
  if (!dom) return;
  revealFoldedElement(dom);
  const box = dom.getBoundingClientRect(),
    bounds = root.getBoundingClientRect();
  root.scrollTop += box.top + box.height * progress - bounds.top - y;
}
export function reconcileVisualSession(session: Session, value: string, explicitEdit = false) {
  // The view writes its session before React delivers onChange back as props.
  // A repeated setup (including StrictMode) must not treat those unchanged
  // incoming props as an external edit and undo freshly committed cold input.
  if (!explicitEdit && session.receivedValue === value) return;
  session.receivedValue = value;
  if (session.value === value) return;
  const next = initialDocument(value, session.initial.literal);
  const before = {
    ...session.initial,
    doc: session.state.doc,
    original: session.value,
  };
  // Markdown spelling can change without changing the ProseMirror tree. Give
  // that change a non-rendered sourceId marker so it still has an undo step.
  if (next.doc.eq(session.state.doc)) {
    const first = next.doc.firstChild!;
    const tagged = first.type.create(
      {
        ...first.attrs,
        sourceId: `${String(first.attrs.sourceId)}@${++handoffMarker}`,
      },
      first.content,
      first.marks,
    );
    next.blocks.set(String(tagged.attrs.sourceId), {
      node: tagged,
      raw: next.blocks.get(String(first.attrs.sourceId))?.raw ?? value,
      ending: next.blocks.get(String(first.attrs.sourceId))?.ending ?? '',
    });
    next.doc = next.doc.copy(next.doc.content.replaceChild(0, tagged));
  }
  let state = session.state.apply(closeHistory(session.state.tr));
  const start = state.doc.content.findDiffStart(next.doc.content);
  if (start === null) return;
  const end = state.doc.content.findDiffEnd(next.doc.content)!;
  let tr;
  try {
    tr = state.tr.replace(start, end.a, next.doc.slice(start, end.b));
  } catch {
    // Schema fitting may reject a narrow structural replacement (for example
    // a table). A full replacement is the safe fallback for that one switch.
    tr = state.tr.replaceWith(0, state.doc.content.size, next.doc.content);
  }
  const changed = state.apply(tr);
  state = changed.doc.eq(next.doc)
    ? changed
    : state.apply(
        state.tr.replaceWith(0, state.doc.content.size, next.doc.content),
      );
  state = state.apply(closeHistory(state.tr));
  session.state = state;
  branchVisualHistory(session, state);
  session.initial = next;
  session.value = value;
  session.handoffs.push({ before, after: next });
  if (session.handoffs.length > 8) session.handoffs.shift();
}

const preparedDocuments = new Map<string, VisualDocument>();
registerPreparedDocumentCleanup(() => preparedDocuments.clear());
export function prepareVisualDocument(value: string, force = false) {
  if ((!force && value.length > 100000) || preparedDocuments.has(value)) return;
  preparedDocuments.set(value, parseVisualMarkdown(value));
  while (preparedDocuments.size > 2)
    preparedDocuments.delete(preparedDocuments.keys().next().value!);
}
export function initialDocument(value: string, literal = false) {
  if (literal) return parseVisualText(value);
  const prepared = preparedDocuments.get(value);
  preparedDocuments.delete(value);
  return prepared ?? parseVisualMarkdown(value);
}
