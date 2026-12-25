/** Local HTML is data, never a browsing context. Rebuild an allowlisted tree
 * from inert template contents; do not serialize/reparse it in the reader. */
import { htmlResourcePathKey } from './format-source';
export const HTML_READER_PARSER_VERSION = 'safe-reflow-v1';
export const HTML_READER_MAX_BYTES = 8 * 1024 * 1024;
const MAX_NODES = 100_000, MAX_DEPTH = 128, MAX_TEXT = 2_000_000;
const HTML_NS = 'http://www.w3.org/1999/xhtml';
const MATH_NS = 'http://www.w3.org/1998/Math/MathML';
const HTML_TAGS = new Set(('a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr').split(' '));
const MATH_TAGS = new Set(('math mi mn mo ms mtext mrow mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mtd semantics annotation').split(' '));
const DROP_CONTENT = new Set(('script style iframe frame frameset object embed applet base link meta template noscript canvas audio video source track svg foreignobject').split(' '));
const BLOCKS = new Set(('address article aside blockquote caption dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul').split(' '));

export type HtmlDiagnostic = { code: 'active-content-removed' | 'style-removed' | 'attribute-removed' | 'unsupported-element' | 'external-link-blocked' | 'resource-blocked' | 'resource-missing'; count: number; path?: string };
export type HtmlResourceReference = { key: string; path: string | null; original: string };
export type HtmlTextSegment = { index: number; from: number; to: number };
export type SafeHtmlContent = {
  fragment: DocumentFragment;
  text: string;
  title: string;
  language: string;
  direction?: 'ltr' | 'rtl' | 'auto';
  chapterId: string;
  headings: { id: string; title: string; level: number; from: number }[];
  segments: HtmlTextSegment[];
  resources: HtmlResourceReference[];
  anchors: { id: string; nodeId: string; from: number }[];
  diagnostics: HtmlDiagnostic[];
};
export type ReflowLink = { chapterId: string; fragment: string };

/** Only an explicitly selected relative resource can be resolved by the host.
 * Decode each path component once; encoded separators/traversal remain invalid. */
export function htmlResourcePath(input: string): string | null {
  const path = input.trim().split(/[?#]/, 1)[0];
  try { return htmlResourcePathKey(path.replace(/^(?:\.\/)+/, '')); } catch { return null; }
}

export function decodeHtmlBytes(bytes: Uint8Array, requestedEncoding?: string): { html: string; encoding: string } {
  if (bytes.byteLength > HTML_READER_MAX_BYTES) throw new Error('html-source-budget');
  let encoding = requestedEncoding;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) encoding = 'utf-8';
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  if (!encoding) {
    // Prescan metadata only. It is never inserted as live HTML or a resource URL.
    const prescan = document.createElement('template');
    prescan.innerHTML = new TextDecoder('windows-1252').decode(bytes.subarray(0, 1024));
    for (const meta of prescan.content.querySelectorAll('meta')) {
      const charset = meta.getAttribute('charset') ?? (meta.getAttribute('http-equiv')?.toLowerCase() === 'content-type' ? /\bcharset\s*=\s*["']?\s*([\w-]+)/i.exec(meta.getAttribute('content') ?? '')?.[1] : undefined);
      if (charset) { encoding = /^utf-16(?:le|be)?$/i.test(charset.trim()) ? 'utf-8' : charset; break; }
    }
  }
  const decoder = new TextDecoder(encoding ?? 'utf-8', { fatal: true });
  if (decoder.encoding === 'replacement') throw new Error('html-unsupported-encoding');
  return { html: decoder.decode(bytes), encoding: decoder.encoding };
}

export function parseSafeHtml(html: string, options: { chapterId?: string; signal?: AbortSignal; document?: Document; resolveResource?: (reference: string) => string | null; resolveLink?: (reference: string) => ReflowLink | null } = {}): SafeHtmlContent {
  const owner = options.document ?? document;
  if (html.length > HTML_READER_MAX_BYTES) throw new Error('html-source-budget');
  options.signal?.throwIfAborted();
  const template = owner.createElement('template');
  template.innerHTML = html;
  const fragment = owner.createDocumentFragment();
  const result: SafeHtmlContent = { fragment, text: '', title: '', language: '', chapterId: options.chapterId ?? 'html', headings: [], segments: [], resources: [], anchors: [], diagnostics: [] };
  // The fragment parser intentionally discards html/body wrappers. Preserve only
  // the document's language/direction, never its other attributes or handlers.
  let preamble = html.trimStart();
  for (let count = 0; count < 128; count++) {
    const end = preamble.startsWith('<!--') ? preamble.indexOf('-->') + 3 : /^<!doctype\b/i.test(preamble) ? preamble.indexOf('>') + 1 : /^<\?xml\s/i.test(preamble) ? preamble.indexOf('?>') + 2 : 0;
    if (end <= 0 || preamble.startsWith('<!--') && end === 2 || /^<\?xml\s/i.test(preamble) && end === 1) break;
    preamble = preamble.slice(end).trimStart();
  }
  const wrapper = /^<html\b[^>]*>/i.exec(preamble)?.[0];
  if (wrapper) {
    const metadata = owner.createElement('template'); metadata.innerHTML = wrapper.replace(/^<html/i, '<div') + '</div>';
    const language = metadata.content.firstElementChild?.getAttribute('lang') ?? metadata.content.firstElementChild?.getAttribute('xml:lang');
    const direction = metadata.content.firstElementChild?.getAttribute('dir');
    if (language && /^[a-z\d-]{1,35}$/i.test(language)) result.language = language;
    if (direction === 'ltr' || direction === 'rtl' || direction === 'auto') result.direction = direction;
  }
  const diagnosticCounts = new Map<string, HtmlDiagnostic>();
  function report(code: HtmlDiagnostic['code'], path?: string) {
    const key = `${code}:${path ?? ''}`;
    const previous = diagnosticCounts.get(key);
    if (previous) previous.count++;
    else { const item = { code, count: 1, ...(path ? { path } : {}) }; diagnosticCounts.set(key, item); result.diagnostics.push(item); }
  }
  const ids = new Map<string, string>(), links: { element: Element; target: string }[] = [];
  let visited = 0, elementIndex = 0;
  const newline = () => { if (result.text && !result.text.endsWith('\n')) result.text += '\n'; };
  function copy(source: Node, parent: Node, depth: number) {
    if (++visited > MAX_NODES || depth > MAX_DEPTH) throw new Error('html-tree-budget');
    if ((visited & 255) === 0) options.signal?.throwIfAborted();
    if (source.nodeType === 3) {
      const text = source.textContent ?? '';
      if (result.text.length + text.length > MAX_TEXT) throw new Error('html-text-budget');
      result.segments.push({ index: result.segments.length, from: result.text.length, to: result.text.length + text.length });
      result.text += text; parent.appendChild(owner.createTextNode(text)); return;
    }
    if (source.nodeType !== 1) return;
    const input = source as Element, tag = input.localName.toLowerCase();
    if (tag === 'title' && input.namespaceURI === HTML_NS) { result.title ||= (input.textContent ?? '').trim().slice(0, 500); return; }
    if (DROP_CONTENT.has(tag)) { report(tag === 'style' ? 'style-removed' : 'active-content-removed'); return; }
    const math = input.namespaceURI === MATH_NS;
    if (!(math ? MATH_TAGS.has(tag) : input.namespaceURI === HTML_NS && HTML_TAGS.has(tag))) {
      report('unsupported-element');
      for (const child of input.childNodes) copy(child, parent, depth + 1);
      return;
    }
    if (BLOCKS.has(tag)) newline();
    const element = math ? owner.createElementNS(MATH_NS, tag) : owner.createElement(tag);
    const id = `malo-html-${elementIndex++}`;
    element.setAttribute('data-malo-node', id);
    const originalId = input.getAttribute('id') || input.getAttribute('name');
    if (originalId) { if (!ids.has(originalId)) { ids.set(originalId, id); result.anchors.push({ id: originalId, nodeId: id, from: result.text.length }); } element.id = id; }
    for (const attribute of input.attributes) {
      const name = attribute.name.toLowerCase(), value = attribute.value;
      if (name === 'lang' && /^[a-z\d-]{1,35}$/i.test(value)) element.setAttribute('lang', value);
      else if (name === 'dir' && ['ltr', 'rtl', 'auto'].includes(value)) element.setAttribute(name, value);
      else if (['title', 'alt'].includes(name)) element.setAttribute(name, value.slice(0, 2000));
      else if (math && tag === 'math' && name === 'alttext') element.setAttribute(name, value.slice(0, 2000));
      else if (name === 'role' && ['doc-noteref', 'doc-footnote', 'doc-endnote', 'doc-backlink', 'note'].includes(value)) element.setAttribute(name, value);
      else if (['colspan', 'rowspan', 'span', 'start', 'value'].includes(name) && /^\d{1,4}$/.test(value) && Number(value) > 0) element.setAttribute(name, value);
      else if (tag === 'th' && name === 'scope' && ['row', 'col', 'rowgroup', 'colgroup'].includes(value)) element.setAttribute(name, value);
      else if (tag === 'ol' && name === 'reversed') element.setAttribute(name, '');
      else if (math && ['display', 'mathvariant', 'stretchy', 'fence', 'separator', 'accent', 'accentunder', 'columnalign', 'rowalign', 'notation', 'linethickness'].includes(name) && /^[\w .+-]{1,60}$/.test(value)) element.setAttribute(name, value);
      else if (!['id', 'name', 'href', 'src'].includes(name)) report(name === 'style' || name === 'class' ? 'style-removed' : 'attribute-removed');
    }
    if (tag === 'a') {
      const href = input.getAttribute('href');
      if (href && options.resolveLink) {
        let destination: ReflowLink | null = null;
        try { destination = options.resolveLink(href); } catch { /* A blocked/missing package path remains plain text. */ }
        if (destination?.chapterId === result.chapterId && destination.fragment) links.push({ element, target: destination.fragment });
        else if (destination) { element.setAttribute('href', '#'); element.setAttribute('data-malo-chapter', destination.chapterId); element.setAttribute('data-malo-fragment', destination.fragment); }
        else report('external-link-blocked');
      } else if (href?.startsWith('#')) {
        try { links.push({ element, target: decodeURIComponent(href.slice(1)) }); } catch { report('external-link-blocked'); }
      } else if (href) report('external-link-blocked');
    }
    if (tag === 'img') {
      const original = input.getAttribute('src') ?? '';
      let path: string | null = null;
      try { const candidate = options.resolveResource ? options.resolveResource(original) : original; path = candidate === null ? null : htmlResourcePath(candidate); } catch { /* Never fall back to an unapproved URL. */ }
      const key = `resource-${result.resources.length}`;
      if (result.resources.length >= 999) throw new Error('html-resource-count-budget');
      result.resources.push({ key, path, original });
      element.setAttribute('data-malo-resource', key);
      if (!path && !/^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/=\s]+$/i.test(original)) report('resource-blocked');
      element.setAttribute('alt', input.getAttribute('alt')?.slice(0, 2000) ?? '');
      // A src is assigned only from a verified owned raster Blob at mount time.
    }
    const headingFrom = result.text.length;
    parent.appendChild(element);
    for (const child of input.childNodes) copy(child, element, depth + 1);
    if (/^h[1-6]$/.test(tag)) {
      element.id = id;
      result.headings.push({ id, title: element.textContent ?? '', level: Number(tag[1]), from: headingFrom });
    }
    if (BLOCKS.has(tag) || tag === 'br') newline();
  }
  for (const child of template.content.childNodes) copy(child, fragment, 0);
  for (const { element, target } of links) {
    const id = ids.get(target);
    if (id) element.setAttribute('href', `#${id}`);
    else report('external-link-blocked');
  }
  options.signal?.throwIfAborted();
  return result;
}

export type HtmlReadingPosition = { chapterId: string; byteVersion: string; utf16Offset: number; quote: string };
function utf16Boundary(text: string, offset: number) {
  return !(offset > 0 && offset < text.length && text.charCodeAt(offset - 1) >= 0xd800 && text.charCodeAt(offset - 1) <= 0xdbff && text.charCodeAt(offset) >= 0xdc00 && text.charCodeAt(offset) <= 0xdfff);
}
function positionQuote(text: string, offset: number) {
  let end = Math.min(text.length, offset + 64);
  if (!utf16Boundary(text, end)) end--;
  return text.slice(offset, end);
}
export function htmlReadingPosition(content: SafeHtmlContent, byteVersion: string, utf16Offset: number): HtmlReadingPosition {
  if (!Number.isSafeInteger(utf16Offset) || utf16Offset < 0 || utf16Offset > content.text.length || !utf16Boundary(content.text, utf16Offset)) throw new Error('html-position-out-of-range');
  return { chapterId: content.chapterId, byteVersion, utf16Offset, quote: positionQuote(content.text, utf16Offset) };
}
export function resolveHtmlPosition(content: SafeHtmlContent, byteVersion: string, position: HtmlReadingPosition): number | null {
  return position.byteVersion === byteVersion && position.chapterId === content.chapterId && Number.isSafeInteger(position.utf16Offset) && position.utf16Offset >= 0 && position.utf16Offset <= content.text.length && utf16Boundary(content.text, position.utf16Offset) && position.quote === positionQuote(content.text, position.utf16Offset) ? position.utf16Offset : null;
}
// A generated label may share a text node with the first run of a DOCX revision.
// Only the mounted node changes. Progress, quotes and the source stay in canonical UTF-16.
const displayedLabels = new WeakMap<Text, { original: string; shown: string }>();
export function displayReflowLabel(node: Text, original: string, shown: string) {
  if (!original || !shown || original === shown || !node.data.startsWith(original)) return;
  displayedLabels.set(node, { original, shown });
  node.replaceData(0, original.length, shown);
}
function matchesSegment(node: Node, expected: string) {
  const label = displayedLabels.get(node as Text);
  if (!label) return node.textContent === expected;
  return expected.startsWith(label.original) && node.textContent === label.shown + expected.slice(label.original.length);
}
// Treat the label as a unit. Offsets in the author's text remain exact in both directions.
function labelOffset(node: Node, offset: number, toSource: boolean, end: boolean) {
  const label = displayedLabels.get(node as Text);
  if (!label || !offset) return offset;
  const from = (toSource ? label.shown : label.original).length;
  const to = (toSource ? label.original : label.shown).length;
  return offset < from ? (end ? to : 0) : offset - from + to;
}
export function reflowSourceOffset(node: Node, offset: number) {
  return labelOffset(node, offset, true, false);
}
export function htmlTextRange(root: Node, content: SafeHtmlContent, from: number, to = from): Range | null {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > content.text.length || !utf16Boundary(content.text, from) || !utf16Boundary(content.text, to)) return null;
  const owner = root.ownerDocument ?? document;
  const walker = owner.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Node[] = []; let node: Node | null;
  while ((node = walker.nextNode())) nodes.push(node);
  if (nodes.length !== content.segments.length) return null;
  const start = content.segments.findIndex(segment => segment.to >= from && segment.from <= from);
  const end = content.segments.findIndex(segment => segment.to >= to && segment.from <= to);
  if (start < 0 || end < 0 || !matchesSegment(nodes[start], content.text.slice(content.segments[start].from, content.segments[start].to)) || !matchesSegment(nodes[end], content.text.slice(content.segments[end].from, content.segments[end].to))) return null;
  const range = owner.createRange();
  range.setStart(nodes[start], labelOffset(nodes[start], from - content.segments[start].from, false, false));
  range.setEnd(nodes[end], labelOffset(nodes[end], to - content.segments[end].from, false, to !== from));
  return range;
}

export function htmlRangeOffsets(root: HTMLElement, content: SafeHtmlContent, range: Range): { from: number; to: number; quote: string } | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null, index = 0, from: number | undefined, to: number | undefined;
  while ((node = walker.nextNode())) {
    const segment = content.segments[index++];
    if (!segment || !matchesSegment(node, content.text.slice(segment.from, segment.to))) return null;
    const length = node.textContent?.length ?? 0;
    if (range.comparePoint(node, length) < 0) continue;
    if (range.comparePoint(node, 0) > 0) break;
    from ??= segment.from + (range.startContainer === node ? reflowSourceOffset(node, range.startOffset) : 0);
    to = range.endContainer === node ? segment.from + labelOffset(node, range.endOffset, true, !range.collapsed) : segment.to;
  }
  return from !== undefined && to !== undefined ? { from, to, quote: content.text.slice(from, to) } : null;
}
