import {
  anchorFromSelection,
  annotationText,
  resolveAnnotationRange,
  type TextAnchor,
} from './annotations';
import {
  loadAnchor,
  storeAnchor,
  type StoredReadingAnchor,
} from './reading-anchor';

export type ReadingSelection = {
  backward: boolean;
  focused: boolean;
  y: number;
  text: string;
  anchor?: TextAnchor;
  first?: StoredReadingAnchor;
  last?: StoredReadingAnchor;
};

// Scope the selection to one article. Editor selections belong to their
// respective editor states and are never replayed as global DOM offsets.
export function captureReadingSelection(
  view: HTMLElement,
): ReadingSelection | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const article = view.querySelector('article');
  if (!article?.contains(range.commonAncestorContainer)) return;
  const focused = document.activeElement === article;
  const text = range.toString();
  if (!text) return;
  const y =
    range.getBoundingClientRect().top - view.getBoundingClientRect().top;
  const backward =
    selection.anchorNode === range.endContainer &&
    selection.anchorOffset === range.endOffset;
  const anchor = anchorFromSelection(article, range, annotationText(article));
  if (anchor) return { text, y, backward, focused, anchor };
  // Code and preformatted text are excluded from the annotation model.
  const first = storeAnchor(view, {
    node: range.startContainer,
    offset: range.startOffset,
    y,
  });
  const last =
    range.endOffset > 0
      ? storeAnchor(view, {
          node: range.endContainer,
          offset: range.endOffset - 1,
          y,
        })
      : undefined;
  if (first && last) return { text, y, backward, focused, first, last };
}

export function locateReadingSelection(
  view: HTMLElement,
  saved: ReadingSelection,
) {
  const article = view.querySelector('article');
  if (!article) return null;
  let range: Range | null;
  if (saved.anchor) {
    range = resolveAnnotationRange(annotationText(article), saved.anchor);
  } else {
    const first = loadAnchor(view, saved.first),
      last = loadAnchor(view, saved.last);
    if (!first || !last) return null;
    range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset + 1);
  }
  return range?.toString() === saved.text ? range : null;
}

// A restored drag selection must keep keyboard input in the article.
// Keyboard entry via Tab still arms the cold input buffer as usual.
const focusingSelection = new WeakSet<HTMLElement>();

export function isFocusingReadingSelection(article: HTMLElement) {
  return focusingSelection.has(article);
}

export function selectReadingRange(
  range: Range,
  saved: Pick<ReadingSelection, 'backward' | 'focused'>,
  article: HTMLElement,
) {
  if (!article.isConnected || !article.contains(range.commonAncestorContainer))
    return;
  if (saved.focused && document.activeElement === document.body) {
    focusingSelection.add(article);
    try {
      article.focus({ preventScroll: true });
    } finally {
      focusingSelection.delete(article);
    }
  }
  if (document.activeElement !== document.body && document.activeElement !== article)
    return;
  const {
    startContainer: a,
    startOffset: i,
    endContainer: b,
    endOffset: j,
  } = range;
  const selection = window.getSelection();
  if (saved.backward) selection?.setBaseAndExtent(b, j, a, i);
  else selection?.setBaseAndExtent(a, i, b, j);
}
