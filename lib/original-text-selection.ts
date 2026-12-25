import type {
  RecognitionPage,
  SourceLocation,
  SourceVersion,
} from './document-intelligence';
import { validateSourceVersion } from './document-intelligence';

export type OriginalTextLocator = {
  documentId: string;
  source: SourceVersion;
  pageIndex: number;
  from: number;
  to: number;
  quote: string;
};
export function validOriginalTextLocator(target: OriginalTextLocator): boolean {
  try {
    validateSourceVersion(target.source);
    return typeof target.documentId === 'string' && !!target.documentId && target.documentId.length <= 200 &&
      Number.isSafeInteger(target.pageIndex) && target.pageIndex >= 0 &&
      Number.isSafeInteger(target.from) && target.from >= 0 && Number.isSafeInteger(target.to) && target.to > target.from &&
      typeof target.quote === 'string' && !!target.quote.trim() && target.quote.length <= 12_000 && target.to - target.from === target.quote.length;
  } catch { return false; }
}

export type OriginalTextSelection = {
  materialId: string;
  source: SourceVersion;
  pageIndex: number;
  method: RecognitionPage['method'];
  from: number;
  to: number;
  text: string;
  locations: SourceLocation[];
};
export const originalTextPageKey = (page: RecognitionPage) =>
  JSON.stringify([
    page.materialId,
    page.source.sourceId,
    page.source.byteVersion,
    page.source.byteLength,
    page.pageIndex,
  ]);

/** Reverse only the same immutable run mapping used by selection capture.
 * Exact source/page/UTF-16 text is required; repeated phrases are never searched.
 */
export function originalTextRange(root: HTMLElement, page: RecognitionPage, target: OriginalTextLocator): Range | null {
  if (!validOriginalTextLocator(target) || page.state !== 'complete' || target.documentId !== page.materialId ||
    target.source.sourceId !== page.source.sourceId || target.source.byteVersion !== page.source.byteVersion || target.source.byteLength !== page.source.byteLength ||
    target.pageIndex !== page.pageIndex || root.dataset.originalTextPage !== originalTextPageKey(page) ||
    page.rawText.slice(target.from, target.to) !== target.quote || target.to > page.rawText.length) return null;
  for (const offset of [target.from, target.to]) if (offset > 0 && /[\uD800-\uDBFF]/u.test(page.rawText[offset - 1]) && /[\uDC00-\uDFFF]/u.test(page.rawText[offset] ?? '')) return null;
  const point = (offset: number) => {
    const block = page.blocks.find(block => block.range && offset >= block.range.start && offset <= block.range.start + block.range.length);
    if (!block?.range) return null;
    const span = [...root.querySelectorAll<HTMLElement>('[data-original-text-run]')].find(span => span.dataset.originalTextRun === block.id);
    if (!span || span.textContent !== page.rawText.slice(block.range.start, block.range.start + block.range.length)) return null;
    let remaining = offset - block.range.start;
    const walker = root.ownerDocument.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (remaining <= length) return { node, offset: remaining };
      remaining -= length;
    }
    return null;
  };
  const start = point(target.from), end = point(target.to);
  if (!start || !end) return null;
  const range = root.ownerDocument.createRange();
  try { range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset); return range.collapsed ? null : range; }
  catch { return null; }
}

/** Map only the reliable spans rendered for this immutable original page.
 * Browser display whitespace is never used to reconstruct source offsets.
 */
export function originalTextSelection(
  root: HTMLElement,
  page: RecognitionPage,
  selection: Selection | null = root.ownerDocument.defaultView?.getSelection() ??
    null,
): OriginalTextSelection | null {
  if (
    !selection ||
    selection.rangeCount !== 1 ||
    selection.isCollapsed ||
    page.state !== 'complete' ||
    root.dataset.originalTextPage !== originalTextPageKey(page)
  )
    return null;
  const point = (node: Node | null, offset: number) => {
    const span = (
      node instanceof Element ? node : node?.parentElement
    )?.closest<HTMLElement>('[data-original-text-run]');
    if (!span || !root.contains(span) || !node || !span.contains(node))
      return null;
    const block = page.blocks.find(
      (block) => block.id === span.dataset.originalTextRun,
    );
    if (!block?.range || block.range.unit !== 'utf16') return null;
    const expected = page.rawText.slice(
      block.range.start,
      block.range.start + block.range.length,
    );
    if (span.textContent !== expected) return null;
    const range = root.ownerDocument.createRange();
    range.selectNodeContents(span);
    try {
      range.setEnd(node, offset);
    } catch {
      return null;
    }
    const local = range.toString().length;
    return local <= block.range.length ? block.range.start + local : null;
  };
  const anchor = point(selection.anchorNode, selection.anchorOffset),
    head = point(selection.focusNode, selection.focusOffset);
  if (anchor === null || head === null || anchor === head) return null;
  const from = Math.min(anchor, head),
    to = Math.max(anchor, head);
  for (const offset of [from, to]) {
    if (
      offset > 0 &&
      /[\uD800-\uDBFF]/u.test(page.rawText[offset - 1]) &&
      /[\uDC00-\uDFFF]/u.test(page.rawText[offset] ?? '')
    )
      return null;
  }
  const locations = page.blocks
    .filter(
      (block) =>
        block.range &&
        block.range.start < to &&
        block.range.start + block.range.length > from,
    )
    .map((block) => structuredClone(block.location));
  return {
    materialId: page.materialId,
    source: structuredClone(page.source),
    pageIndex: page.pageIndex,
    method: page.method,
    from,
    to,
    text: page.rawText.slice(from, to),
    locations,
  };
}
