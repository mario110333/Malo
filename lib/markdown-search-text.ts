import MarkdownIt from 'markdown-it';
import { renderDocument } from './markdown';
import { plainTextLines, searchLineAt, type PreparedSearchText, type SearchTextLine } from './compact-search';

export const SEARCH_BODY_BLOCK_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'li', 'td', 'th']);
/** Keep DOM adapters aligned with the initial renderer text, excluding reader UI. */
export const SEARCH_BODY_EXCLUDED_SELECTOR = '[data-reader-tool],[data-reader-label],.katex-mathml,.footnote-ref,.footnote-backref,button,input,select,textarea,script,style,iframe';
export type MarkdownSearchBlock = { from: number; to: number; line: number; endLine: number; tag: string };
export type MarkdownSearchText = PreparedSearchText & { lines: SearchTextLine[]; blocks: MarkdownSearchBlock[] };

const utilities = new MarkdownIt().utils;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const EXCLUDED_TAGS = new Set(['button', 'input', 'select', 'textarea', 'script', 'style', 'iframe', 'summary']);
type LineContext = { line: number; endLine: number; tag: string };
type Frame = { tag: string; skip: boolean; content: boolean; block: boolean; context: LineContext; from: number; line: number };

function decodeText(value: string) {
  // MarkdownIt's entity decoder is already used by the renderer. Decode only
  // entities here; unescapeAll on whole code text would remove literal backslashes.
  return value.replace(/&(?:#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, entity => utilities.unescapeAll(entity));
}

function attributes(tag: string) {
  const attrs = new Map<string, string>();
  for (const match of tag.matchAll(/\s([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
    attrs.set(match[1].toLowerCase(), decodeText(match[2] ?? match[3] ?? match[4] ?? ''));
  return attrs;
}

/** The input is only HTML emitted by renderDocument (html:false), never arbitrary HTML.
 * Parsing its generated tags inside the Worker avoids DOMParser/hidden previews,
 * and preserves inline continuity and the exact renderer's entity/math behavior.
 */
export function extractRenderedSearchText(html: string, source = ''): MarkdownSearchText {
  const parts: string[] = [];
  const lines: SearchTextLine[] = [];
  const blocks: MarkdownSearchBlock[] = [];
  const stack: Frame[] = [];
  const sourceLines = source.split(/\r\n?|\n/);
  // Existing source-selection attributes use the editor's normalized LF offsets.
  const sourceOffsets = plainTextLines(source.replace(/\r\n?/g, '\n'));
  let length = 0, pendingBoundary = false, lastCharacter = '';
  const defaultContext: LineContext = { line: 1, endLine: 1, tag: '' };
  const markLine = (line: number) => {
    const last = lines[lines.length - 1];
    if (last?.from === length) last.line = line;
    else if (!last || last.line !== line) lines.push({ from: length, line });
  };
  const append = (value: string, context: LineContext) => {
    if (!value) return;
    if (pendingBoundary && length && lastCharacter !== '\n') {
      parts.push('\n'); length++; lastCharacter = '\n';
    }
    pendingBoundary = false;
    // Line contexts are shared by inline tags, so a bold/link span cannot reset
    // source line numbers after a soft line break.
    const normalized = value.replace(/\r\n?/g, '\n');
    for (let start = 0; start < normalized.length;) {
      markLine(context.line);
      const newline = normalized.indexOf('\n', start);
      const end = newline < 0 ? normalized.length : newline + 1;
      const part = normalized.slice(start, end);
      parts.push(part); length += part.length; lastCharacter = part[part.length - 1];
      if (newline >= 0) context.line = Math.min(context.line + 1, Math.max(context.line, context.endLine));
      start = end;
    }
  };
  for (const match of html.matchAll(/<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>|[^<]+|</g)) {
    const value = match[0], parent = stack[stack.length - 1];
    if (value.startsWith('<!--')) continue;
    if (!value.startsWith('<')) {
      if (pendingBoundary && /^[\t\r\n ]*[\r\n][\t\r\n ]*$/.test(value) && parent?.context.tag !== 'pre') continue;
      if (parent?.content && !parent.skip) append(decodeText(value), parent.context);
      continue;
    }
    const closing = value.startsWith('</');
    const tag = value.match(/^<\/?([\w:-]+)/)?.[1]?.toLowerCase();
    if (!tag) continue;
    if (closing) {
      const index = stack.map(frame => frame.tag).lastIndexOf(tag);
      if (index < 0) continue;
      const removed = stack.splice(index);
      for (const frame of removed) {
        if (!frame.block || frame.skip) continue;
        if (length > frame.from) blocks.push({ from: frame.from, to: length, line: frame.line, endLine: frame.context.endLine, tag: frame.tag });
        pendingBoundary = true;
      }
      continue;
    }
    const attrs = attributes(value), classes = new Set((attrs.get('class') ?? '').split(/\s+/));
    const skip = !!parent?.skip || EXCLUDED_TAGS.has(tag) || attrs.has('hidden') || attrs.has('data-reader-tool') || attrs.has('data-reader-label') ||
      classes.has('katex-mathml') || classes.has('footnote-ref') || classes.has('footnote-backref') ||
      // Initial library search indexes the renderer's collapsed state. Opened
      // metadata or failed/open Mermaid source in the live view belongs to its DOM target.
      (tag === 'details' && !attrs.has('open'));
    const block = SEARCH_BODY_BLOCK_TAGS.has(tag) || classes.has('math-block');
    const content = block || !!parent?.content;
    const mapped = Number(attrs.get('data-source-line'));
    let context = Number.isFinite(mapped) && mapped > 0
      ? { line: mapped, endLine: Number(attrs.get('data-source-end')) || mapped, tag }
      : parent?.context ?? defaultContext;
    const selectionFrom = Number(attrs.get('data-source-from'));
    if (attrs.has('data-source-from') && Number.isFinite(selectionFrom)) context = {
      line: searchLineAt(sourceOffsets, selectionFrom),
      endLine: searchLineAt(sourceOffsets, Number(attrs.get('data-source-to')) || selectionFrom),
      tag: context.tag,
    };
    if (tag === 'pre' && Number.isFinite(mapped) && mapped > 0 && /^ {0,3}(?:`{3,}|~{3,})/.test(sourceLines[mapped - 1] ?? ''))
      context = { ...context, line: mapped + 1 };
    if (block && !skip) pendingBoundary = true;
    if (tag === 'br' && !skip && content) append('\n', context);
    if (!VOID_TAGS.has(tag) && !value.endsWith('/>')) stack.push({ tag, skip, content, block, context, from: length + (pendingBoundary && length && lastCharacter !== '\n' ? 1 : 0), line: context.line });
  }
  if (!lines.length) lines.push({ from: 0, line: 1 });
  const text = parts.join('');
  return { text, lines, blocks, chapters: blocks.filter(block => /^h[1-6]$/.test(block.tag)).map(block => ({from:block.from,title:text.slice(block.from,block.to)})) };
}

export function markdownSearchText(source: string): MarkdownSearchText {
  // Reuse the renderer's existing, bounded inline source map. Ambiguous tokens
  // and sources above its 400000-character limit retain block line positions.
  return extractRenderedSearchText(renderDocument(source, undefined, true).html, source);
}
