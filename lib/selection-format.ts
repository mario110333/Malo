/** A reading drag can exist before the editing chunk has even loaded. */
export type MarkState = boolean | 'mixed';
export type SelectionFormat = { bold: MarkState; italic: MarkState; code: MarkState; list: boolean; ordered: boolean; quote: boolean; level: number };
export function readingFormat(range: Range): SelectionFormat {
  const start = range.startContainer;
  const parent = start instanceof Element ? start : start.parentElement;
  const common = range.commonAncestorContainer;
  let seen = 0, missing = 0;
  const examine = (node: Node) => {
    if (!node.textContent || !range.intersectsNode(node) ||
        node === start && range.startOffset === node.textContent.length ||
        node === range.endContainer && range.endOffset === 0) return;
    const element = node.parentElement;
    if (!element || element.closest('button,[aria-hidden=true],[data-reader-tool]')) return;
    const mask = (element.closest('b,strong') ? 1 : 0) |
      (element.closest('i,em') ? 2 : 0) | (element.closest('code:not(pre code)') ? 4 : 0);
    seen |= mask;
    missing |= ~mask & 7;
  };
  if (common.nodeType === Node.TEXT_NODE) examine(common);
  else {
    const walker = document.createTreeWalker(common,NodeFilter.SHOW_TEXT);
    // Skip the prefix of the article when the range only spans two late paragraphs.
    if (start.nodeType === Node.TEXT_NODE) { walker.currentNode = start; examine(start); }
    let next: Node | null;
    while ((seen & missing) !== 7 && (next = walker.nextNode())) {
      if (range.comparePoint(next, 0) > 0) break;
      examine(next);
      if (next === range.endContainer) break;
    }
  }
  const state = (mask: number) => seen & mask ? missing & mask ? 'mixed' : true : false;
  return {
    bold: state(1), italic: state(2), code: state(4),
    list: !!parent?.closest('li'), ordered: parent?.closest('li')?.parentElement?.tagName === 'OL',
    quote: !!parent?.closest('blockquote'), level: Number(parent?.closest('h1,h2,h3,h4,h5,h6')?.tagName[1] ?? 0),
  };
}
