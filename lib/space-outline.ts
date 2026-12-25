import MarkdownIt, { type Token } from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { paragraphPhrases } from './space-phrases';
import { installMathSyntax } from './markdown-math-syntax';
import { resolveSpaceLink, spaceKey } from './space-path';

export type SpaceRef = {
  href: string;
  label: string;
  /** Plain display text for the same physical source line. */
  context?: string;
  contextOffset?: number;
  fragment: string;
  heading: string;
  line: number;
  /** One-based UTF-16 source column of the opening bracket when verifiable. */
  column?: number;
  /** Zero-based occurrence of this href, following data-link-occurrence. */
  occurrence?: number;
  total?: number;
  /** A verified destination in the version actually previewed. */
  anchorLine?: number;
  quote?: string;
  passage?: string;
  version?: string;
};
export type SpacePhrase = { line: number; key: string };
export type SpaceAnchor = {
  anchorHeading?: string;
  anchorId?: string;
  anchorLine?: number;
  anchorState?: 'exact' | 'compatible' | 'missing' | 'ambiguous';
};
export type SpaceOutline = SpaceAnchor & {
  title: string;
  summary: string;
  links: { path: string; ref: SpaceRef }[];
  phrases?: SpacePhrase[];
  phrasesLimited?: boolean;
  verifiedPassage?: string;
  truncated?: boolean;
};
export type OutlineInput = {
  source: string;
  path: string;
  fragment?: string;
  links: boolean;
  verifyPhrase?: SpacePhrase;
};
export type OutlineResult = { outline?: SpaceOutline; error?: string };

// Tokenize with the reader's syntax. No HTML rendering, math typesetting, syntax
// highlighting, image resolution or editor creation is needed to discover links.
const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
const validate = md.validateLink.bind(md);
md.validateLink = (href) => /^file:\/\//i.test(href) || validate(href);
md.use(footnote);
installMathSyntax(md);
// Markdown-it maps blocks, not inline tokens. Capture the actual rule offset
// before it consumes a label, reference definition or multi-line destination.
const linkStarts = new WeakMap<Token, number>();
const cells = new WeakMap<Token, number>();
const originals = new WeakMap<Token, string>();
for (const name of ['link', 'autolink']) {
  const ruler = md.inline.ruler;
  const active = ruler.getRules('');
  ruler.disable([name]);
  const rest = ruler.getRules('');
  ruler.enable([name]);
  const rule = active.find((candidate) => !rest.includes(candidate))!;
  ruler.at(name, (state, silent) => {
    const start = state.pos,
      first = state.tokens.length;
    const matched = rule(state, silent);
    if (matched && !silent) {
      const token =
        state.tokens[first + Number(state.tokens[first]?.type === 'text')];
      if (token?.type === 'link_open') linkStarts.set(token, start);
    }
    return matched;
  });
}

function locateLinks(token: Token, source: string[]) {
  const lines = (originals.get(token) ?? token.content).split('\n');
  const base = token.map![0];
  let row = 0,
    start = 0;
  const columns = new Map<number, number>();
  return (link: Token) => {
    const offset = linkStarts.get(link);
    if (offset === undefined) return;
    while (row < lines.length - 1 && offset > start + lines[row].length)
      start += lines[row++].length + 1;
    const raw = source[base + row] ?? '';
    let prefix = columns.get(row);
    if (prefix === undefined) {
      prefix = cells.get(token) ?? raw.indexOf(lines[row]);
      if (!cells.has(token) && raw.lastIndexOf(lines[row]) !== prefix)
        prefix = -1;
      columns.set(row, prefix);
    }
    return {
      line: base + row + 1,
      column: prefix < 0 ? undefined : prefix + offset - start + 1,
    };
  };
}
// Reader treats HTML as text. Never follow examples hidden in comments.
// Operate on inline blocks, so fences do not start a comment in the next block.
md.core.ruler.before('inline', 'space_comments', ({ tokens, src }) => {
  let hidden = false;
  let tableRow: Token['map'] = null;
  let next = 0,
    lines: string[] | undefined;
  for (const token of tokens) {
    if (token.type === 'tr_open') {
      tableRow = token.map;
      next = 0;
    } else if (token.type === 'tr_close') tableRow = null;
    if (token.type !== 'inline') continue;
    const content = token.content;
    if (tableRow && !token.map) {
      token.map = tableRow;
      lines ??= src.split('\n');
      const column = next < 0 ? -1 : lines[tableRow[0]].indexOf(content, next);
      cells.set(token, column);
      next = column < 0 ? -1 : column + content.length;
    }
    if (!hidden && !content.includes('<!--')) continue;
    originals.set(token, content);
    let cursor = 0;
    let visible = '';
    while (cursor < content.length) {
      const pos = content.indexOf(hidden ? '-->' : '<!--', cursor);
      const end = pos < 0 ? content.length : pos;
      const chunk = content.slice(cursor, end);
      visible += hidden ? chunk.replace(/[^\n]/g, ' ') : chunk;
      if (pos < 0) break;
      visible += hidden ? '   ' : '    ';
      cursor = pos + (hidden ? 3 : 4);
      hidden = !hidden;
    }
    token.content = visible;
  }
});
md.block.ruler.before('hr', 'space_metadata', (state, start, end, silent) => {
  if (
    start !== 0 ||
    state.src.slice(state.bMarks[0], state.eMarks[0]).trim() !== '---'
  )
    return false;
  for (let i = 1; i < end; i++) {
    if (
      !/^(---|\.\.\.)\s*$/.test(
        state.src.slice(state.bMarks[i], state.eMarks[i]),
      )
    )
      continue;
    if (!silent) state.line = i + 1;
    return true;
  }
  return false;
});

function plain(inline: Token[], title = false) {
  let value = '';
  for (const token of inline) {
    switch (token.type) {
      case 'text':
      case 'math_inline':
      case 'code_inline':
        value += token.content;
        break;
      case 'softbreak':
      case 'hardbreak':
        if (!title) value += ' ';
    }
  }
  return value;
}
function short(s: string, n: number) {
  const text = s
    .slice(0, 2 * n + 2)
    .trim()
    .replace(/\s+/gu, ' ');
  if (text.length <= n) return text;
  return text.slice(0, n).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

// Markdown-it emits one inline token per cell. The first column heading by
// itself rarely identifies a table. Quote the headings and one row, keeping
// the actual section anchor and per-cell source positions independent.
function tableExcerpt(tokens: Token[], start: number) {
  const rows: string[] = [];
  let row = '';
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'table_close') break;
    if (t.type === 'tr_close') {
      rows.push(short(row, 118));
      if (rows.length === 2) break;
      row = '';
    } else if (t.type === 'inline' && t.children && row.length <= 118) {
      const first = tokens[i - 2]?.type === 'tr_open';
      row += (first ? '' : ' | ') + short(plain(t.children), 118);
    }
  }
  return rows.join('\n').trim();
}

/** Build rows once, even for a very long list of inline links. Record each
 * opening token's position so repeated labels point at the correct occurrence. */
function sourceRows(children: Token[]) {
  const rows: string[] = [];
  const offsets = new Map<number, number>();
  let current = '';
  for (const [i, child] of children.entries()) {
    if (child.type === 'softbreak' || child.type === 'hardbreak') {
      rows.push(current);
      current = '';
    } else if (child.type === 'link_open') offsets.set(i, current.length);
    else if (
      child.type === 'text' ||
      child.type === 'code_inline' ||
      child.type === 'math_inline'
    )
      current += child.content;
  }
  rows.push(current);
  return (line: number, index: number) => {
    const value = rows[line] ?? '';
    const pos = offsets.get(index) ?? 0;
    const start = Math.max(0, Math.min(pos - 54, value.length - 190));
    return {
      context:
        (start ? '…' : '') +
        value.slice(start, start + 190) +
        (value.length > start + 190 ? '…' : ''),
      contextOffset: pos - start + (start ? 1 : 0),
    };
  };
}

/** Preserve the renderer's actual id and line. A colliding compatibility alias
 * never silently selects a different same-named heading. */
function anchorProbe(fragment: string) {
  const ids = new Map<string, number>();
  const aliases = new Set<string>(),
    nextAlias = new Map<string, number>();
  const hits: SpaceAnchor[] = [];
  let aliasMatches = 0,
    baseMatches = 0;
  const explicit =
    /<a\s+(?:id|name)\s*=\s*["']([^"']{1,1024})["']\s*>\s*<\/a>/gi;
  return {
    heading(title: string, line: number) {
      const lower = title.toLowerCase();
      const base =
        lower.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') ||
        'section';
      const count = (ids.get(base) ?? 0) + 1;
      if (base === fragment) baseMatches++;
      ids.set(base, count);
      const id = count === 1 ? base : base + '-' + count;
      const slug = lower
        .replace(/[^\p{L}\p{M}\p{N} _-]/gu, '')
        .replace(/ /g, '-');
      if (slug === fragment) aliasMatches++;
      let alias = slug,
        n = nextAlias.get(slug) ?? 1;
      while (aliases.has(alias)) alias = slug + '-' + n++;
      nextAlias.set(slug, n);
      aliases.add(alias);
      if (fragment === id || fragment === alias || fragment === title) {
        hits.push({
          anchorHeading: short(title, 120),
          anchorLine: line,
          anchorId: id,
          anchorState: fragment === id ? 'exact' : 'compatible',
        });
      }
    },
    literal(text: string, line: number, source: string) {
      if (!text.includes('<')) return;
      for (const m of text.matchAll(explicit)) {
        if (m[1] !== fragment) continue;
        const raw = source.indexOf(m[0]);
        if (raw < 0 || source[raw - 1] === '\\') continue;
        hits.push({ anchorLine: line, anchorState: 'exact' });
      }
    },
    result(): SpaceAnchor {
      if (hits.length !== 1 || baseMatches > 1 || aliasMatches > 1)
        return { anchorState: hits.length ? 'ambiguous' : 'missing' };
      return hits[0];
    },
  };
}

export function parseOutline(input: OutlineInput): SpaceOutline {
  const { path, source, fragment } = input;
  const probe = fragment ? anchorProbe(fragment) : null;
  const tokens = md.parse(source, {});
  const key = spaceKey(path);
  let heading = '',
    title = '',
    summary = '',
    firstHeading = '',
    reachedNextHeading = false,
    excerpt = '';
  const links: SpaceOutline['links'] = [];
  const phrases: SpacePhrase[] = [];
  let phrasesLimited = false;
  let verifiedPassage: string | undefined;
  const occurrences = new Map<string, number>();
  let sourceLines: string[] | undefined;
  let truncated = false,
    budget = 1024 * 1024,
    line = 1;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.map) line = t.map[0] + 1;
    if (t.type !== 'inline' || !t.children) continue;
    const children = t.children;
    const headingToken = tokens[i - 1];
    if (headingToken?.type === 'heading_open') {
      if (probe?.result().anchorLine) reachedNextHeading = true;
      const full = plain(children, true);
      heading = short(full, 120);
      if (!firstHeading) firstHeading = heading;
      if (headingToken.tag === 'h1' && !title) title = heading;
      probe?.heading(full, line);
    } else if (!summary || (probe && !excerpt)) {
      const value =
        headingToken?.type === 'th_open' && tokens[i - 2]?.type === 'tr_open'
          ? tableExcerpt(tokens, i)
          : short(plain(children), 240);
      if (!summary) summary = value;
      if (probe?.result().anchorLine && !reachedNextHeading && !excerpt)
        excerpt = value;
    }
    if (
      t.map &&
      headingToken?.type === 'paragraph_open' &&
      !phrasesLimited &&
      (input.links || (input.verifyPhrase &&
        t.map[0] < input.verifyPhrase.line && input.verifyPhrase.line <= t.map[1]))
    ) {
      for (const phrase of paragraphPhrases(children, t.map[0] + 1)) {
        if (input.verifyPhrase) {
          if (phrase.key === input.verifyPhrase.key && phrase.line === input.verifyPhrase.line) {
            verifiedPassage = phrase.quote;
            break;
          }
          continue;
        }
        if (phrases.length >= 384) {
          phrasesLimited = true;
          break;
        }
        phrases.push({ line: phrase.line, key: phrase.key });
      }
    }
    if (!input.links && !probe && title && summary && (!input.verifyPhrase || verifiedPassage)) break;
    const firstLine = line;
    let rows: ReturnType<typeof sourceRows> | undefined;
    let locate: ReturnType<typeof locateLinks> | undefined;
    let start = -1,
      linkLine = line;
    for (let j = 0; j < children.length; j++) {
      const child = children[j];
      if (child.type === 'softbreak' || child.type === 'hardbreak') line++;
      if (probe && child.type === 'text')
        probe.literal(child.content, line, t.content);
      if (!input.links || truncated) continue;
      if (child.type === 'link_open') {
        start = j;
        linkLine = line;
        continue;
      }
      if (child.type !== 'link_close' || start < 0) continue;
      const index = start;
      start = -1;
      const href = String(children[index].attrGet('href') ?? '');
      const target = resolveSpaceLink(path, href);
      if (!target || spaceKey(target.path) === key) continue;
      const label = short(plain(children.slice(index + 1, j)), 120);
      budget -=
        href.length +
        target.path.length +
        label.length +
        heading.length +
        target.fragment.length;
      if (links.length >= 10000 || budget < 0) {
        truncated = true;
        continue;
      }
      rows ??= sourceRows(children);
      if (t.map)
        locate ??= locateLinks(t, (sourceLines ??= source.split(/\r\n?|\n/)));
      const context = rows(linkLine - firstLine, index);
      const position = locate?.(children[index]);
      const occurrence = occurrences.get(href) ?? 0;
      occurrences.set(href, occurrence + 1);
      links.push({
        path: target.path,
        ref: {
          href,
          fragment: target.fragment,
          label,
          ...context,
          heading,
          line: position?.line ?? linkLine,
          column: position?.column,
          occurrence,
        },
      });
    }
  }
  // The reader may render more links (for example inside a comment).
  // Keep the count so a different ordinal can never masquerade as this one.
  for (const { ref } of links) ref.total = occurrences.get(ref.href);
  const anchor = probe?.result();
  return {
    title: title || firstHeading,
    summary: anchor?.anchorLine ? excerpt : summary,
    links,
    phrases,
    phrasesLimited,
    verifiedPassage,
    truncated,
    ...anchor,
  };
}
