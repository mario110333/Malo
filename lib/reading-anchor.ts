import { revealFoldedElement } from './chapter-fold-state';
export type ReadingAnchor = {
  node: Node;
  offset: number;
  y: number;
  element?: Element;
};
export type StoredReadingAnchor = {
  block: number;
  textIndex: number;
  offset: number;
  y: number;
  quote: string;
};

// The visual editor wraps its blocks in ProseMirror. Use those blocks directly,
// both for portable block indices and to skip offscreen text during capture.
function readingRoot(view: HTMLElement) {
  return (
    view.querySelector<HTMLElement>(
      '.visual-editor:not([hidden]) .ProseMirror',
    ) ??
    view.querySelector<HTMLElement>(
      'article,.structured-draft-body .ProseMirror',
    )
  );
}

// Reading-only layout groups are transparent to stored block indices. Skip a
// whole offscreen group before inspecting its children during anchor capture.
export function* readingBlocks(
  root: Element,
  viewportTop?: number,
): Generator<Element> {
  for (const child of root.children) {
    if (!child.classList.contains('reading-chunk')) {
      yield child;
      continue;
    }
    if (
      viewportTop !== undefined &&
      child.getBoundingClientRect().bottom <= viewportTop
    )
      continue;
    yield* child.children;
  }
}

// A newly mounted large editor may still be using estimated block heights.
// Keep the exact paragraph and UTF-16 offset from the rendered reading text.
// Never search by quotation alone: the same sentence can occur in two chapters.
export type ParagraphCaret = { block: number; text: string; offset: number };

export function captureParagraphCaret(
  article: HTMLElement,
  target: Element,
  x: number,
  y: number,
): ParagraphCaret | undefined {
  const paragraph = target.closest('p');
  if (
    !paragraph ||
    !article.contains(paragraph) ||
    paragraph.querySelector('img,br,button,.katex')
  )
    return;
  const point = document.caretPositionFromPoint?.(x, y);
  if (
    !point ||
    point.offsetNode.nodeType !== Node.TEXT_NODE ||
    !paragraph.contains(point.offsetNode)
  )
    return;
  const prefix = document.createRange();
  prefix.selectNodeContents(paragraph);
  prefix.setEnd(point.offsetNode, point.offset);
  let block = 0;
  for (const candidate of readingBlocks(article)) {
    if (candidate === paragraph)
      return {
        block,
        text: paragraph.textContent ?? '',
        offset: prefix.toString().length,
      };
    block++;
  }
}

export function resolveParagraphCaret(
  editor: HTMLElement,
  caret?: ParagraphCaret,
) {
  if (!caret) return null;
  const paragraph = editor.children.item(caret.block);
  if (!paragraph?.matches('p') || paragraph.textContent !== caret.text)
    return null;
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let offset = caret.offset;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (offset <= length) return { node, offset };
    offset -= length;
  }
  return null;
}

export function storeAnchor(
  view: HTMLElement,
  anchor: ReadingAnchor | null,
): StoredReadingAnchor | undefined {
  const article = readingRoot(view);
  if (!article || !anchor || anchor.element || !anchor.node.isConnected) return;
  let block = anchor.node.parentElement;
  while (
    block &&
    block.parentElement !== article &&
    !block.parentElement?.classList.contains('reading-chunk')
  )
    block = block.parentElement;
  if (!block) return;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let index = 0,
    node: Node | null;
  while ((node = walker.nextNode())) {
    if (node === anchor.node)
      return {
        block: Array.from(readingBlocks(article)).indexOf(block),
        textIndex: index,
        offset: anchor.offset,
        y: anchor.y,
        quote: node.textContent!.slice(anchor.offset, anchor.offset + 32),
      };
    index++;
  }
}

export function loadAnchor(
  view: HTMLElement,
  saved?: StoredReadingAnchor,
): ReadingAnchor | null {
  if (!saved) return null;
  const root = readingRoot(view);
  const block = root && Array.from(readingBlocks(root))[saved.block];
  if (!block) return null;
  revealFoldedElement(block);
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let index = 0,
    node: Node | null;
  while ((node = walker.nextNode())) {
    if (index++ !== saved.textIndex) continue;
    const text = node.textContent ?? '';
    if (
      saved.offset >= text.length ||
      text.slice(saved.offset, saved.offset + 32) !== saved.quote
    )
      return null;
    return { node, offset: saved.offset, y: saved.y };
  }
  return null;
}

export function readingAnchorRect(anchor: ReadingAnchor) {
  if (anchor.element) return anchor.element.getBoundingClientRect();
  const range = document.createRange();
  range.setStart(anchor.node, anchor.offset);
  range.setEnd(anchor.node, anchor.offset + 1);
  return range.getBoundingClientRect();
}

// Retain a character, not a percentage or paragraph: paragraphs reflow when resized.
export function captureAnchor(
  view: HTMLElement,
  focusOffset = 0,
): ReadingAnchor | null {
  const article = readingRoot(view);
  if (!article) return null;
  const viewportTop = view.getBoundingClientRect().top;
  const top = viewportTop + focusOffset;
  // Inspect block boxes first; asking for text ranges inside an offscreen
  // content-visibility block would force it to lay out and defeat containment.
  for (const block of readingBlocks(article, top)) {
    const box = block.getBoundingClientRect();
    if (box.bottom <= top || box.width === 0) continue;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (
        !node.textContent?.trim() ||
        node.parentElement?.closest('.katex-mathml,annotation')
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const bounds = range.getBoundingClientRect();
      if (bounds.bottom <= top || bounds.width === 0) continue;
      // Binary search locates the first visible line without scanning every character.
      let lo = 0;
      let hi = node.textContent.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        range.setStart(node, mid);
        range.setEnd(node, mid + 1);
        if (range.getBoundingClientRect().bottom <= top) lo = mid + 1;
        else hi = mid;
      }
      const anchor: ReadingAnchor = { node, offset: lo, y: 0 };
      anchor.y = readingAnchorRect(anchor).top - viewportTop;
      const image = Array.from(article.querySelectorAll('img')).find((img) => {
        const r = img.getBoundingClientRect();
        return r.top <= top && r.bottom > top;
      });
      if (image)
        return {
          node: image,
          element: image,
          offset: 0,
          y: image.getBoundingClientRect().top - viewportTop,
        };
      return anchor;
    }
  }
  return null;
}
export function canMeasureReadingViewport(view: HTMLElement) {
  // At 20% in a 470px window, a visible 82px pane leaves 76px for scrolling.
  // Recording and restoring must agree, including while one pane is hidden.
  const width = view.clientWidth;
  return !view.hidden && view.clientHeight >= 40 &&
    (width >= 80 || (width >= 40 && view.classList.contains('compare-scroll')));
}

export function restoreAnchor(view: HTMLElement, anchor: ReadingAnchor | null) {
  const foldTarget = anchor?.element ?? anchor?.node.parentElement;
  if (foldTarget?.closest('[data-chapter-hidden="true"]')) return;
  if (
    !anchor?.node.isConnected ||
    !canMeasureReadingViewport(view) ||
    !view.getClientRects().length
  )
    return;
  const space = parseFloat(view.style.getPropertyValue('--anchor-space')) || 0;
  const delta = readingAnchorRect(anchor).top - view.getBoundingClientRect().top - anchor.y;
  const target = view.scrollTop + delta - space;
  // At the beginning of a document scrolling cannot become negative. Preserve
  // the same line by supplying only the necessary temporary space above it.
  const nextSpace = Math.min(view.clientHeight, Math.max(0, -target));
  if (Math.abs(nextSpace - space) > 0.25)
    view.style.setProperty('--anchor-space', `${nextSpace}px`);
  const nextTop = Math.max(0, target);
  if (Math.abs(nextTop - view.scrollTop) > 0.25)
    view.scrollTo({ top: nextTop, behavior: 'instant' });
}
