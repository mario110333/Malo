export const ANNOTATION_QUOTE_LIMIT = 5000;
export const ANNOTATION_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange'] as const;
export type AnnotationColor = typeof ANNOTATION_COLORS[number] | `#${string}`;
export const colorLabels: Record<string, string> = { yellow: '黄色', green: '绿色', blue: '蓝色', pink: '粉色', purple: '紫色', orange: '橙色' };
const colorValues: Record<string, string> = { yellow: '#f6d365', green: '#8ed6a4', blue: '#91c5f8', pink: '#f4aac8', purple: '#c2a3ee', orange: '#f7b16b' };
export const validAnnotationColor = (value: unknown): value is AnnotationColor => typeof value === 'string' && (ANNOTATION_COLORS.some(color => color === value) || /^#[0-9a-f]{6}$/i.test(value));
export const annotationColorValue = (color: string) => colorValues[color] ?? (/^#[0-9a-f]{6}$/i.test(color) ? color : '#f6d365');
export function annotationTextColor(color: string) {
  const rgb = annotationColorValue(color).slice(1).match(/../g)!.map(value => { const c = parseInt(value, 16) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2] > .179 ? '#000000' : '#ffffff';
}
export type CustomAnnotationColor = { name: string; value: `#${string}` };
export type TextAnchor = {
  quote: string; prefix: string; suffix: string; start: number; fingerprint: string; occurrences: number;
  /** Optional version and exact selection binding. Older anchors have only a rendered text fingerprint. */
  source?: string;
};
export type Annotation = {
  id: string; documentId: string; anchor: TextAnchor; color: AnnotationColor; note: string; createdAt: number;
  kind?: 'highlight' | 'comment'; noteOrigin?: 'human'|'ai'; resolved?: boolean;
  author?: string;
  replies?: { id: string; text: string; createdAt: number; author?: string }[];
};

export function highlightCoverage(items: Annotation[], documentId: string, anchor: TextAnchor, model?: TextModel) {
  if (!items.length) return { any: false, color: null as AnnotationColor | null };
  const start=model?resolveTextAnchor(model.text,anchor,model.fingerprint):anchor.start;
  if(start===null)return {any:false,color:null as AnnotationColor|null};
  const end=start+anchor.quote.length;
  const spans=items.filter(item=>item.documentId===documentId&&item.kind!=='comment').flatMap(item=>{const at=model?resolveTextAnchor(model.text,item.anchor,model.fingerprint):item.anchor.start;return at!==null&&at<end&&at+item.anchor.quote.length>start?[{from:Math.max(start,at),to:Math.min(end,at+item.anchor.quote.length),color:item.color}]:[];}).sort((a,b)=>a.from-b.from);
  let covered=start;const color=spans[0]?.color??null;
  for(const span of spans){if(span.from>covered||span.color!==color)return {any:true,color:null};covered=Math.max(covered,span.to);}
  return {any:spans.length>0,color:covered>=end?color:null};
}

export function changeHighlight(items: Annotation[], documentId: string, anchor: TextAnchor, color: AnnotationColor | null, model?: TextModel, mode: 'toggle' | 'set' = 'toggle'): Annotation[] {
  const start = model ? resolveTextAnchor(model.text, anchor, model.fingerprint) : anchor.start;
  const end = start === null ? null : start + anchor.quote.length;
  const same = (item: Annotation) => item.documentId === documentId && item.kind !== 'comment' && item.anchor.quote === anchor.quote && item.anchor.start === anchor.start;
  const existing = items.find(same);
  const coverage=highlightCoverage(items,documentId,anchor,model);
  if(start===null || (color===null&&!coverage.any) || (mode==='set'&&color!==null&&coverage.color===color))return items;
  const toggleOff = mode==='toggle' && color !== null && coverage.color===color;
  const result = items.flatMap(item => {
    if (item.documentId !== documentId || item.kind === 'comment') return [item];
    const at = model ? resolveTextAnchor(model.text, item.anchor, model.fingerprint) : null;
    if (model && at !== null && start !== null && end !== null && at < end && at + item.anchor.quote.length > start) {
      const fragments = [[at, Math.min(start, at + item.anchor.quote.length)], [Math.max(end, at), at + item.anchor.quote.length]].filter(([a,b])=>b>a);
      const highlights: Annotation[] = fragments.map(([a,b],index)=>({...item,id:index ? crypto.randomUUID() : item.id,kind:'highlight',note:'',anchor:createTextAnchor(model.text,a,b,model.fingerprint)}));
      if (item.note.trim()) highlights.push({...item,id:crypto.randomUUID(),kind:'comment'});
      return highlights;
    }
    return same(item) ? (item.note.trim() ? [{...item,kind:'comment' as const}] : []) : [item];
  });
  if (color !== null && !toggleOff) result.push({id:existing ? existing.id : crypto.randomUUID(),documentId,anchor,color,note:'',createdAt:existing?.createdAt??Date.now(),kind:'highlight'});
  return result;
}
type TextSegment = { node: Text; start: number; end: number };
export type TextModel = { text: string; segments: TextSegment[]; readonly fingerprint?: string };
type DomTextModel = TextModel & { byNode: WeakMap<Node, TextSegment>; readonly fingerprint: string };
export const annotationExcluded = 'pre,code,.katex,.mermaid-block,.front-matter,.footnotes,button,[data-reader-tool],script,style';
const chapterDecoration = '.chapter-fold-toggle[data-reader-tool],.chapter-fold-label[data-reader-tool]';

export function textFingerprint(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}:${hash >>> 0}`;
}
export function matchesAnnotationText(text:string, anchor:Pick<TextAnchor,'start'|'quote'|'fingerprint'>, signature = textFingerprint(text)):boolean {
  return signature === anchor.fingerprint && text.slice(anchor.start, anchor.start + anchor.quote.length) === anchor.quote;
}
function occurrences(text: string, quote: string) {
  const found: number[] = [];
  for (let at = text.indexOf(quote); at >= 0 && found.length < 1001; at = text.indexOf(quote, at + 1)) found.push(at);
  return found;
}
export function createTextAnchor(text: string, start: number, end: number, signature = textFingerprint(text)): TextAnchor {
  const quote = text.slice(start, end);
  return { quote, prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64), start, fingerprint: signature, occurrences: quote ? occurrences(text, quote).length : 0 };
}
function isRepeatedParagraph(anchor: TextAnchor) {
  return anchor.occurrences > 1 && !anchor.quote.includes('\n') &&
    anchor.prefix.endsWith('\n') && anchor.suffix.startsWith('\n');
}

// Keep live selection metadata out of saved annotations. The reading renderer
// adds layout newlines between blocks and after the last block. For repeated
// paragraphs, carry an exact offset only into the matching editor text.
const readingSelections = new WeakMap<TextAnchor, {
  documentId: string;
  backward: boolean;
  readingText?: string;
}>();

export function rememberReadingSelection(anchor: TextAnchor, documentId: string, text: string, backward: boolean) {
  const wholeRepeat = anchor.occurrences > 1 && !anchor.quote.includes('\n') &&
    (!anchor.prefix || anchor.prefix.endsWith('\n')) && (!anchor.suffix || anchor.suffix.startsWith('\n'));
  // Reuse the model string. Don't normalize a long document while selecting.
  readingSelections.set(anchor, { documentId, backward, readingText: wholeRepeat ? text : undefined });
}

export function forgetReadingSelection(anchor: TextAnchor) {
  readingSelections.delete(anchor);
}

export function resolveReadingSelection(model: TextModel, anchor: TextAnchor, documentId: string) {
  const live = readingSelections.get(anchor);
  if (live && live.documentId !== documentId) return null;
  const source = live?.readingText;
  let range: Range | null;
  if (source !== undefined) {
    const project = (text: string) => text.replace(/\n+/g, '\n');
    if (model.text !== source && model.text !== project(source).replace(/\n$/, '')) return null;
    const start = model.text === source ? anchor.start : project(source.slice(0, anchor.start)).length;
    if (!model.text.startsWith(anchor.quote, start)) return null;
    range = annotationRange(model, start, anchor.quote.length);
  } else {
    range = resolveAnnotationRange(model, anchor);
  }
  return range && !range.collapsed ? { range, backward: live?.backward ?? false } : null;
}

export function resolveTextAnchor(text: string, anchor: TextAnchor, signature?: string): number | null {
  if (!anchor.quote) return null;
  if (matchesAnnotationText(text,anchor,signature)) return anchor.start;
  const found = occurrences(text, anchor.quote);
  if (!found.length || found.length > 1000) return null;
  if (anchor.occurrences > 1 && found.length !== anchor.occurrences) return null;
  // A one-sided match may pick an untouched copy after the intended paragraph
  // gains text. Resolve all copies together for both painting and editing.
  const paragraph = isRepeatedParagraph(anchor);
  if (paragraph && found.some(at => text[at + anchor.quote.length] !== '\n'))
    return repeatedParagraphStart(text, anchor, found);
  const matching = found.filter(start => {
    const prefix = text.slice(Math.max(0, start - anchor.prefix.length), start);
    const suffix = text.slice(start + anchor.quote.length, start + anchor.quote.length + anchor.suffix.length);
    return (anchor.prefix.length > 0 || anchor.suffix.length > 0) && prefix === anchor.prefix && suffix === anchor.suffix;
  });
  if (matching.length === 1) return matching[0];
  if (matching.length > 1) return null;
  const contextual = found.filter(start =>
    (anchor.prefix.length >= 24 && text.slice(Math.max(0, start - anchor.prefix.length), start) === anchor.prefix) ||
    (anchor.suffix.length >= 24 && text.slice(start + anchor.quote.length, start + anchor.quote.length + anchor.suffix.length) === anchor.suffix));
  if (contextual.length === 1) return contextual[0];
  if (paragraph) return repeatedParagraphStart(text, anchor, found);
  // A long, originally unique quotation can survive edits to its neighbours.
  if (found.length === 1 && anchor.occurrences === 1 && anchor.quote.length >= 24) return found[0];
  return null;
}

export function annotationText(article: HTMLElement): DomTextModel {
  const segments: TextModel['segments'] = [];
  const byNode = new WeakMap<Node, TextSegment>();
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let length = 0, previous: Element | null = null;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || parent.closest(annotationExcluded) || !node.textContent) continue;
    const block = parent.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,blockquote') ?? parent;
    if (previous && previous !== block) { parts.push('\n'); length++; }
    previous = block;
    const text = node.textContent;
    const segment = { node: node as Text, start: length, end: length + text.length };
    segments.push(segment);
    byNode.set(node, segment);
    parts.push(text); length += text.length;
  }
  const text = parts.join('');
  let signature: string | undefined;
  return { text, segments, byNode, get fingerprint() { return signature ??= textFingerprint(text); } };
}
// Replacing a text node invalidates DOM offsets even if its text is unchanged.
// Watch only while a model exists. Mutation callbacks never walk the document.
export function annotationTextCache(article: HTMLElement) {
  let model: DomTextModel | undefined;
  let observer: MutationObserver | undefined;
  function clear() {
    observer?.disconnect();
    model = undefined;
  }
  function read() {
    // Selection can be read in the same task as an editor transaction.
    if (observer?.takeRecords().length) clear();
    if (!model) {
      model = annotationText(article);
      observer ??= new MutationObserver(clear);
      observer.observe(article, { childList: true, characterData: true, subtree: true });
    }
    return model;
  }
  return { read, clear };
}

export function anchorFromSelection(article: HTMLElement, range: Range, model: DomTextModel): TextAnchor | null {
  if (!article.contains(range.startContainer) || !article.contains(range.endContainer) || range.collapsed) return null;
  const common = range.commonAncestorContainer;
  const parent = common.nodeType === Node.ELEMENT_NODE ? common as Element : common.parentElement;
  const excluded = parent?.closest(annotationExcluded);
  if (!parent || (excluded && !excluded.matches(chapterDecoration))) return null;
  if (common.nodeType === Node.ELEMENT_NODE && [...parent.querySelectorAll(annotationExcluded)].some(element => !element.matches(chapterDecoration) && range.intersectsNode(element))) return null;
  const first = model.byNode.get(range.startContainer), last = model.byNode.get(range.endContainer);
  let start = -1, end = -1;
  if (first && last && range.startOffset < first.node.length && range.endOffset > 0) {
    start = first.start + range.startOffset;
    end = last.start + range.endOffset;
  } else {
    // Element boundaries and excluded decoration nodes may have no segment.
    // Locate the first candidate in the DOM-ordered index before walking the range.
    let low = 0, high = model.segments.length;
    while (low < high) {
      const mid = (low + high) >>> 1, { node } = model.segments[mid];
      // An explicitly retained older index must not compare points in a
      // detached tree or silently skip a replaced segment.
      if (!article.contains(node)) return null;
      if (range.comparePoint(node, node.length) < 0) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < model.segments.length; i++) {
      const { node, start: offset } = model.segments[i];
      if (!article.contains(node)) return null;
      if (range.comparePoint(node, 0) > 0) break;
      if (!range.intersectsNode(node)) continue;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.length;
      if (from === to) continue;
      if (start < 0) start = offset + from;
      end = offset + to;
    }
  }
  if (start < 0 || end <= start || end - start > ANNOTATION_QUOTE_LIMIT || !model.text.slice(start, end).trim()) return null;
  return createTextAnchor(model.text, start, end, model.fingerprint);
}
export function annotationRange(model: TextModel, start: number, length: number): Range | null {
  const first = model.segments.find(segment => segment.end > start);
  const last = model.segments.find(segment => segment.end >= start + length);
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, Math.max(0, start - first.start));
  range.setEnd(last.node, Math.min(last.node.length, start + length - last.start));
  return range;
}

// Reading HTML has extra line breaks between blocks. Keep the boundary itself:
// only a short addition on the quoted line may separate it from the old suffix.
function repeatedParagraphStart(text: string, anchor: TextAnchor, starts: number[]) {
  const normalize = (s: string) => s.replace(/\n+/g, '\n');
  const prefix = normalize(anchor.prefix), suffix = normalize(anchor.suffix);
  const maxAddition = 64;
  const matches = starts.filter((start, i) => {
    const end = start + anchor.quote.length;
    const addition = text.slice(end, end + maxAddition + 1).indexOf('\n');
    if (addition < 0 || (i + 1 < starts.length && starts[i + 1] < end + addition)) return false;
    // Each boundary can contain both block separators and a layout newline.
    const before = text.slice(Math.max(0, start - prefix.length * 3), start);
    const after = text.slice(end + addition, end + addition + suffix.length * 3);
    return normalize(before).endsWith(prefix) && normalize(after).startsWith(suffix);
  });
  if (matches.length !== 1) return null;
  const [start] = matches;
  const changed = text[start + anchor.quote.length] !== '\n';
  if (changed && (prefix.trim().length < 24 || suffix.trim().length < 24)) return null;
  return start;
}

// Rendered HTML contains layout whitespace that editable DOMs do not. Keep the
// original anchor format, and map a whitespace-insensitive fallback to real nodes.
export function resolveAnnotationRange(model: TextModel, anchor: TextAnchor): Range | null {
  const exact = resolveTextAnchor(model.text, anchor, model.fingerprint);
  if (exact !== null) return annotationRange(model, exact, anchor.quote.length);
  // Removing all whitespace would erase the paragraph boundaries checked above.
  if (isRepeatedParagraph(anchor)) return null;
  const indices: number[] = [], chars: string[] = [];
  for (let i = 0; i < model.text.length; i++) if (!/\s/.test(model.text[i])) { chars.push(model.text[i]); indices.push(i); }
  const compact = chars.join(''), quote = anchor.quote.replace(/\s/g, '');
  if (!quote) return null;
  const candidates = occurrences(compact, quote), prefix = anchor.prefix.replace(/\s/g, ''), suffix = anchor.suffix.replace(/\s/g, '');
  const contextual = candidates.filter(at => compact.slice(Math.max(0, at - prefix.length), at) === prefix && compact.slice(at + quote.length, at + quote.length + suffix.length) === suffix);
  const at = contextual.length === 1 ? contextual[0] : candidates.length === 1 && anchor.occurrences === 1 && quote.length >= 24 ? candidates[0] : null;
  return at === null ? null : annotationRange(model, indices[at], indices[at + quote.length - 1] - indices[at] + 1);
}
