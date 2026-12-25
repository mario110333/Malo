import type { EditorView } from '@codemirror/view';

export type ScrollEdge = 'start' | 'end';
export type ScrollTail = { line: number; progress: number };
export type SourceViewport = {
  line: number;
  endLine: number;
  edge?: ScrollEdge;
  tail?: ScrollTail;
};

// Join the last semantic viewport to the real endpoint continuously. Source and
// rendered Markdown have different heights, so an endpoint-only snap can skip
// an entire preview screen even when the source moves just one pixel.
export function scrollTail(root: HTMLElement, lineAtOffset: (offset: number) => number): ScrollTail | undefined {
  const maximum = Math.max(0, root.scrollHeight - root.clientHeight);
  const start = Math.max(0, maximum - root.clientHeight);
  if (!maximum || root.scrollTop < start) return;
  return {
    line: lineAtOffset(20 + start - root.scrollTop),
    progress: Math.max(0, Math.min(1, (root.scrollTop - start) / Math.max(1, maximum - start))),
  };
}

export function sourceViewport(editor: EditorView): SourceViewport {
  const scroller = editor.scrollDOM,
    bounds = scroller.getBoundingClientRect();
  const contentInset = Math.max(0, editor.documentTop - bounds.top + scroller.scrollTop);
  const atStart = scroller.scrollTop <= contentInset + 1;
  const at = (y: number) => {
    const block = editor.lineBlockAtHeight(Math.max(0, y - editor.documentTop));
    return (
      editor.state.doc.lineAt(block.from).number +
      Math.max(
        0,
        Math.min(
          0.99999,
          (y - editor.documentTop - block.top) / Math.max(1, block.height),
        ),
      )
    );
  };
  return {
    line: atStart ? 1 : at(bounds.top + 20),
    endLine: at(bounds.bottom - 20),
    tail: scrollTail(scroller, offset => at(bounds.top + offset)),
    edge:
      atStart
        ? 'start'
        : scroller.scrollTop >=
            scroller.scrollHeight - scroller.clientHeight - 2
          ? 'end'
          : undefined,
  };
}

export function sourceLineOffset(editor: EditorView, line: number) {
  const number = Math.max(
    1,
    Math.min(editor.state.doc.lines, Math.floor(line)),
  );
  const block = editor.lineBlockAt(editor.state.doc.line(number).from);
  return block.top + block.height * Math.max(0, line - number);
}

// Virtualized lines above the viewport may have a different estimated height
// after remount. A scrollTop by itself cannot identify the reader's sentence.
export type SourceReturnPoint = {
  doc: EditorView['state']['doc'];
  snapshot: ReturnType<EditorView['scrollSnapshot']>;
  offset: number;
  y: number;
};

export function captureSourceReturn(editor: EditorView): SourceReturnPoint {
  const bounds = editor.scrollDOM.getBoundingClientRect();
  const head = editor.state.selection.main.head;
  const caret = editor.coordsAtPos(head);
  const offset = caret && caret.bottom >= bounds.top && caret.top <= bounds.bottom
    ? head
    : editor.posAtCoords({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }, false);
  return {
    doc: editor.state.doc,
    snapshot: editor.scrollSnapshot(),
    offset,
    y: (editor.coordsAtPos(offset)?.top ?? bounds.top) - bounds.top,
  };
}

export function restoreSourceReturn(editor: EditorView, place: SourceReturnPoint, signal: AbortSignal, focus: boolean) {
  const { scrollDOM: view } = editor;
  if (signal.aborted || !view.isConnected || !editor.state.doc.eq(place.doc)) return false;
  if (focus) editor.focus();
  editor.dispatch({ effects: place.snapshot });
  const doc = editor.state.doc;
  const valid = () => !signal.aborted && view.isConnected && editor.state.doc === doc;
  const until = performance.now() + 300;
  let stable = 0;
  const measure = () => {
    if (!valid() || performance.now() >= until) return;
    editor.requestMeasure({
      read: () => {
        if (!valid()) return;
        const p = editor.coordsAtPos(place.offset);
        if (p) return p.top - view.getBoundingClientRect().top - place.y;
      },
      write: delta => {
        if (!valid()) return;
        if (delta !== undefined && Math.abs(delta) > 0.5) view.scrollTop += delta;
        stable = delta !== undefined && Math.abs(delta) <= 0.5 ? stable + 1 : 0;
        if (stable < 2) requestAnimationFrame(measure);
      },
    });
  };
  requestAnimationFrame(measure);
  return true;
}
