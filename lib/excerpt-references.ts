import MarkdownIt from 'markdown-it';
import { markdownExtensions } from './markdown-extensions';

type Token = ReturnType<InstanceType<typeof MarkdownIt>['parse']>[number];
type Definition = { from: number; end: number; tokens: Token[] };

function collectLabels(tokens: Token[], labels: Set<string>) {
  for (const token of tokens) {
    const label = token.meta?.label;
    if (typeof label === 'string') {
      if (token.type === 'footnote_ref') labels.add('note:' + label);
      if (token.type === 'link_open' || token.type === 'image') labels.add('ref:' + label);
    }
    if (token.children) collectLabels(token.children, labels);
  }
}

const incomplete = '选区截断了引用或无法确认引用位置，请选完整链接、脚注或定义后再导出。';

// Markdown-it reports line ranges for blocks only. Keep the offsets consumed by
// its own inline rules, so a literal inside code cannot borrow the label of a
// real link elsewhere on the same line.
function trackReferences(md: InstanceType<typeof MarkdownIt>) {
  const spans = new WeakMap<Token, { start: number; end: number }>();
  const ruler = md.inline.ruler;
  for (const name of ['link', 'image', 'footnote_ref']) {
    const all = ruler.getRules('');
    ruler.disable([name]);
    const rest = ruler.getRules('');
    ruler.enable([name]);
    const rule = all.find(item => !rest.includes(item))!;
    ruler.at(name, (state, silent) => {
      const start = state.pos, first = state.tokens.length;
      const matched = rule(state, silent);
      if (matched && !silent) {
        const token = state.tokens[first + Number(state.tokens[first]?.type === 'text')];
        if (token) spans.set(token, { start, end: state.pos });
      }
      return matched;
    });
  }
  return spans;
}

function lineStarts(source: string) {
  const starts = [0];
  for (const match of source.matchAll(/\r\n?|\n/g)) starts.push(match.index + match[0].length);
  return starts;
}

type Parser = InstanceType<typeof MarkdownIt>;

function mapTableColumns(md: Parser, exact: boolean) {
  // Table cells have no line map of their own. Inherit the enclosing row
  // before collecting references in either the source or the excerpt.
  const tableColumns = new WeakMap<Token, number>();
  md.core.ruler.after('block', 'excerpt_rows', state => {
    let row: Token['map'] = null, next = 0, lines: string[] | undefined;
    for (const token of state.tokens) {
      if (token.type === 'tr_open') { row = token.map; next = 0; }
      else if (token.type === 'tr_close') row = null;
      else if (row && token.type === 'inline' && !token.map) {
        token.map = row;
        if (!exact) continue;
        lines ??= state.src.split('\n');
        const column = next < 0 ? -1 : lines[row[0]].indexOf(token.content, next);
        tableColumns.set(token, column);
        next = column < 0 ? -1 : column + token.content.length;
      }
    }
  });
  return tableColumns;
}

// Compute each line's offset only once, even in a paragraph with many links.
// Markdown-it strips list and blockquote prefixes from the inline content.
function inlineOffset(token: Token, text: string, offsets: number[], cell?: number) {
  let locations: { start: number; end: number; raw: number }[] | undefined;
  return (pos: number) => {
    if (!locations) {
      let start = 0;
      locations = token.content.split('\n').map((content, i) => {
        const row = token.map![0] + i;
        const line = text.slice(offsets[row], offsets[row + 1]);
        const column = cell ?? line.indexOf(content);
        const valid = column >= 0 && (cell !== undefined || line.lastIndexOf(content) === column);
        const span = { start, end: start + content.length, raw: valid ? offsets[row] + column : -1 };
        start = span.end + 1;
        return span;
      });
    }
    let low = 0, high = locations.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (locations[mid].end < pos) low = mid + 1;
      else high = mid;
    }
    const line = locations[low];
    if (line.raw < 0) throw new Error(incomplete);
    return line.raw + pos - line.start;
  };
}

function checkSelectionReferences(md: Parser, tableColumns: WeakMap<Token, number>, source: string,
  body: string, from: number, starts: number[], fromLine: number, toLine: number) {
  const spans = trackReferences(md);
  const selected = new Set<string>();
  let original = true;
  md.core.ruler.before('footnote_tail', 'excerpt_positions', state => {
    const text = original ? source : body;
    const offsets = original ? starts : lineStarts(body);
    for (const token of state.tokens) {
      if (token.type !== 'inline' || !token.map || !token.children ||
          (original && (token.map[1] < fromLine || token.map[0] >= toLine))) continue;
      const absolute = inlineOffset(token, text, offsets, tableColumns.get(token));
      const shift = original ? from : 0;
      for (const child of token.children) {
        const span = spans.get(child);
        if (!span) continue;
        const start = absolute(span.start) - shift, end = absolute(span.end) - shift;
        if (end <= 0 || start >= body.length) continue;
        if (start < 0 || end > body.length) throw new Error(incomplete);
        const key = JSON.stringify([child.type, child.meta?.label, start, end]);
        if (original) selected.add(key);
        else if (!selected.delete(key)) throw new Error(incomplete);
      }
    }
    if (!original && selected.size) throw new Error(incomplete);
    original = false;
  });
}

/** The slice can start inside a line. Resolve only labels used in both the
 * original block and the delivered slice. Equal URLs do not imply equal labels. */
export function excerptReferences(source: string, body: string, fromLine: number, toLine: number, starts?: number[], from?: number) {
  const sourceLines = body.split(/\r\n?|\n/).map((_, i) => fromLine + i);
  if (!body.includes('[') || !source.includes(']:')) return { value: body, definitions: 0, sourceLines };
  const md = new MarkdownIt({ html: false });
  markdownExtensions(md, text => text);
  const tableColumns = mapTableColumns(md, from !== undefined);
  if (from !== undefined) {
    source = source.replace(/\r\n?/g, '\n'); // CodeMirror uses LF offsets.
    if (!Number.isSafeInteger(from) || from < 0 || !source.startsWith(body, from)) throw new Error(incomplete);
    starts = lineStarts(source);
    checkSelectionReferences(md, tableColumns, source, body, from, starts, fromLine, toLine);
  }
  const definitions = new Map<string, Definition>();
  const available = new Set<string>();
  md.core.ruler.after('block', 'excerpt_links', state => {
    for (const token of state.tokens) {
      if (token.type !== 'reference_definition' || !token.map || typeof token.meta?.label !== 'string') continue;
      const key = 'ref:' + token.meta.label;
      if (!definitions.has(key)) definitions.set(key, { from: token.map[0], end: token.map[1], tokens: [] });
    }
  });
  md.core.ruler.before('footnote_tail', 'excerpt_notes', state => {
    let note: Definition | undefined, label: string | undefined;
    for (const token of state.tokens) {
      if (token.type === 'footnote_reference_open') {
        label = typeof token.meta?.label === 'string' ? token.meta.label : undefined;
        note = { from: Infinity, end: 0, tokens: [] };
      } else if (token.type === 'footnote_reference_close') {
        if (label && note && note.end) {
          // An empty marker line has no child token of its own.
          starts ??= lineStarts(source);
          const marker = '[^' + label + ']:';
          const line = (i: number) => source.slice(starts![i], starts![i+1]).trim();
          if (!line(note.from).includes(marker)) {
            let header = note.from - 1;
            while (header >= 0 && !line(header)) header--;
            if (header >= 0 && line(header).endsWith(marker)) note.from = header;
          }
          definitions.set('note:' + label, note);
        }
        note = undefined;
      } else if (token.map) {
        if (note) {
          note.from = Math.min(note.from, token.map[0]);
          note.end = Math.max(note.end, token.map[1]);
          note.tokens.push(token);
        }
        if (token.map[1] >= fromLine && token.map[0] < toLine) collectLabels([token], available);
      }
    }
  });
  const env: { references?: Record<string, { href: string; title: string }>; footnotes?: { refs?: Record<string, number> } } = {};
  md.parse(source, env);
  const needed = new Set<string>();
  if (available.size || from !== undefined) {
    md.core.ruler.disable(['excerpt_links', 'excerpt_notes']);
    const refs = Object.fromEntries(Object.keys(env.footnotes?.refs ?? {}).map(key => [key, -1]));
    const used = new Set<string>();
    collectLabels(md.parse(body, { references: env.references, footnotes: { refs } }), used);
    for (const key of used) if (available.has(key)) needed.add(key);
  }
  const external: Definition[] = [];
  for (const key of needed) {
    if (needed.size > 128) throw new Error('引用过多，请缩小范围后导出。');
    const definition = definitions.get(key);
    if (!definition) continue;
    if (from === undefined) {
      if (definition.from < fromLine - 1 || definition.end > toLine) external.push(definition);
    } else {
      const start = starts![definition.from], end = (starts![definition.end] ?? source.length + 1) - 1;
      const until = from + body.length;
      if (until <= start || from >= end) external.push(definition);
      else if (from > start || until < end) throw new Error(incomplete);
    }
    collectLabels(definition.tokens, needed);
  }
  const newline = source.match(/\r\n?|\n/)?.[0] ?? '\n';
  let value = body;
  if (external.length) starts ??= lineStarts(source);
  for (const { from, end } of external.sort((a, b) => a.from - b.from)) {
    const text = source.slice(starts![from], starts![end] ?? source.length);
    if (!/[\r\n]$/.test(value)) { value += newline; sourceLines.push(0); }
    value += newline + text;
    text.split(/\r\n?|\n/).forEach((_, i) => sourceLines.push(from + i + 1));
  }
  return { value, definitions: external.length, sourceLines };
}
