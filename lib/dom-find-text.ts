/** A read-only visible-text index. Offsets are UTF-16, as in the search worker. */
export type BodyTextIndex = {
  text: string;
  spans: { node: Text; from: number; to: number }[];
  chapters: { from: number; title: string }[];
};
const blocks = new Set([
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'P',
  'PRE',
  'LI',
  'TD',
  'TH',
]);
export function indexBodyText(root: HTMLElement): BodyTextIndex {
  const parts: string[] = [];
  let length = 0,
    lastCharacter = '';
  const append = (value: string) => {
    parts.push(value);
    length += value.length;
    if (value) lastCharacter = value[value.length - 1];
  };
  const spans: BodyTextIndex['spans'] = [];
  const chapters: BodyTextIndex['chapters'] = [];
  let pendingBoundary = false;
  const visit = (node: Node, inside = false, pre = false) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? '';
      if (!value || !inside) return;
      if (pendingBoundary && /^[\t\r\n ]*[\r\n][\t\r\n ]*$/.test(value) && !pre)
        return;
      if (pendingBoundary && length && lastCharacter !== '\n') append('\n');
      pendingBoundary = false;
      spans.push({
        node: node as Text,
        from: length,
        to: length + value.length,
      });
      append(value);
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (
      node.matches(
        'button,input,select,textarea,script,style,[data-reader-tool],[data-reader-label],.katex-mathml,.footnote-ref,.footnote-backref,[hidden]',
      )
    )
      return;
    if (node.tagName === 'DETAILS' && !node.hasAttribute('open')) return;
    const block =
      blocks.has(node.tagName) || node.classList.contains('math-block');
    if (/^H[1-6]$/.test(node.tagName))
      chapters.push({
        from: length + (length && lastCharacter !== '\n' ? 1 : 0),
        title: [...node.childNodes].filter(child => !(child instanceof Element && child.matches('[data-reader-tool]'))).map(child => child.textContent ?? '').join(''),
      });
    if (block && length) pendingBoundary = true;
    if (node.tagName === 'BR') {
      append('\n');
      pendingBoundary = false;
    } else
      node.childNodes.forEach((child) =>
        visit(child, inside || block, pre || node.tagName === 'PRE'),
      );
    if (block) pendingBoundary = true;
  };
  root.childNodes.forEach((child) => visit(child));
  return { text: parts.join(''), spans, chapters };
}
export function bodyMatchRange(
  index: BodyTextIndex,
  from: number,
  to: number,
): Range | null {
  let start = 0,
    end = index.spans.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    if (index.spans[mid].to <= from) start = mid + 1;
    else end = mid;
  }
  const first = index.spans[start];
  let low = 0,
    high = index.spans.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (index.spans[mid].from < to) low = mid + 1;
    else high = mid;
  }
  const last = index.spans[low - 1];
  if (!first || !last || !first.node.isConnected || !last.node.isConnected)
    return null;
  const range = new Range();
  range.setStart(first.node, Math.max(0, from - first.from));
  range.setEnd(last.node, Math.min(last.node.length, to - last.from));
  return range;
}
