import MarkdownIt from 'markdown-it';
import { Schema, type Node as ProseNode } from 'prosemirror-model';
import {
  schema as basicSchema,
  defaultMarkdownParser,
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
} from 'prosemirror-markdown';
import { tableNodes } from 'prosemirror-tables';
import { installMathSyntax } from './markdown-math-syntax';
import { mapSelectionTokens } from './source-selection-map';
import type { SwitchSelection } from './editor-session';

let nodes = basicSchema.spec.nodes
  .append(
    tableNodes({
      tableGroup: 'block',
      cellContent: 'paragraph+',
      cellAttributes: {
        align: {
          default: null,
          getFromDOM: (element) => element.style.textAlign || null,
          setDOMAttr: (value, attrs) => {
            if (typeof value === 'string') attrs.style = `text-align:${value}`;
          },
        },
      },
    }),
  )
  .append({
    inline_math: {
      inline:true, group:'inline', atom:true, selectable:true,
      attrs:{latex:{default:''},markup:{default:'$'}},
      toDOM:node=>['span',{'data-latex':node.attrs.latex},node.attrs.latex],
    },
    preserved_block: {
      group: 'block',
      atom: true,
      selectable: true,
      attrs: { source: { default: '' } },
      toDOM: () => ['div', { class: 'preserved-markdown' }],
    },
  });
nodes.forEach((name, spec) => {
  if (spec.group === 'block' || name === 'table')
    nodes = nodes.update(name, {
      ...spec,
      attrs: { ...spec.attrs, sourceId: { default: null } },
    });
});
// Keep author spelling separate from the normalized URL used by the DOM,
// local-file permissions and link commands. Never put sourceUrl in the DOM.
const linkSpec = basicSchema.marks.link.spec;
const imageSpec = basicSchema.nodes.image.spec;
export const visualSchema = new Schema({
  nodes: nodes.update('image', {
    ...imageSpec, attrs: { ...imageSpec.attrs, sourceUrl: { default: null } },
    toDOM: ({ attrs: { src, alt, title } }) => ['img', { src, alt, title }],
  }),
  marks: basicSchema.spec.marks.update('link', {
    ...linkSpec, attrs: { ...linkSpec.attrs, sourceUrl: { default: null } },
    toDOM: ({ attrs: { href, title } }) => ['a', { href, title }, 0],
  }),
});
const tokenizer = new MarkdownIt({ html: false, linkify: false });
installMathSyntax(tokenizer);
const validateLink = tokenizer.validateLink.bind(tokenizer);
tokenizer.validateLink = href => /^file:\/\//i.test(href) || validateLink(href);
// Match the actual inline token, not a text search for the normalized URL:
// the same paragraph can use both 清单.md and its percent-encoded spelling.
for (const name of ['link', 'image'] as const) {
  const ruler = tokenizer.inline.ruler;
  const active = ruler.getRules('');
  ruler.disable([name]);
  const others = ruler.getRules('');
  ruler.enable([name]);
  const rule = active.find(candidate => !others.includes(candidate))!;
  ruler.at(name, (state, silent) => {
    const first = state.tokens.length, start = state.pos;
    const matched = rule(state, silent);
    if (!matched || silent) return matched;
    const token = state.tokens[first + Number(state.tokens[first]?.type === 'text')];
    if (!token || token.meta?.label) return matched;
    const url = token.attrGet(name === 'link' ? 'href' : 'src');
    if (typeof url !== 'string' || !url.includes('%')) return matched;
    const end = state.md.helpers.parseLinkLabel(state, start + Number(name === 'image'), name === 'link');
    if (end < 0 || state.src[end + 1] !== '(') return matched;
    const destination = state.src.slice(end + 2, state.pos - 1).trimStart();
    const parsed = state.md.helpers.parseLinkDestination(destination, 0, destination.length);
    if (parsed.ok && parsed.str !== url && parsed.str === destination.slice(0, parsed.pos)
        && /\P{ASCII}/u.test(parsed.str) && tokenizer.normalizeLink(parsed.str) === url) {
      token.meta = { ...token.meta, sourceUrl: parsed.str };
    }
    return matched;
  });
}

function savedUrl(source: unknown, current: string) {
  return typeof source === 'string' && tokenizer.normalizeLink(source) === current ? source : current;
}
tokenizer.core.ruler.after('block', 'visual_table_paragraphs', (state) => {
  const wrapped: typeof state.tokens = [];
  for (const token of state.tokens) {
    if (token.type === 'th_close' || token.type === 'td_close')
      wrapped.push(new state.Token('paragraph_close', 'p', -1));
    wrapped.push(token);
    if (token.type === 'th_open' || token.type === 'td_open')
      wrapped.push(new state.Token('paragraph_open', 'p', 1));
  }
  state.tokens = wrapped;
});
// ProseMirror declares markdown-it 14 types; the token API used here is shared by 15.
const parser = new MarkdownParser(
  visualSchema,
  tokenizer as unknown as ConstructorParameters<typeof MarkdownParser>[1],
  {
    ...defaultMarkdownParser.tokens,
    link: { mark: 'link', getAttrs: (token, stream, index) => ({
      ...defaultMarkdownParser.tokens.link.getAttrs!(token, stream, index), sourceUrl: token.meta?.sourceUrl,
    }) },
    image: { node: 'image', getAttrs: (token, stream, index) => ({
      ...defaultMarkdownParser.tokens.image.getAttrs!(token, stream, index), sourceUrl: token.meta?.sourceUrl,
    }) },
    math_inline:{node:'inline_math',getAttrs:token=>({latex:token.content,markup:token.markup})},
    table: { block: 'table' },
    tr: { block: 'table_row' },
    th: {
      block: 'table_header',
      getAttrs: (token) => ({
        align:
          token
            .attrGet('style')
            ?.match(/text-align:(left|center|right)/)?.[1] ?? null,
      }),
    },
    td: {
      block: 'table_cell',
      getAttrs: (token) => ({
        align:
          token
            .attrGet('style')
            ?.match(/text-align:(left|center|right)/)?.[1] ?? null,
      }),
    },
    thead: { ignore: true },
    tbody: { ignore: true },
    s: { mark: 'em' },
  },
);
// markdown-it table cells contain inline tokens; the schema supplies paragraphs.
const serializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    image(state, node, parent, index) {
      const src = savedUrl(node.attrs.sourceUrl, node.attrs.src);
      const image = src === node.attrs.src ? node : node.type.create({ ...node.attrs, src });
      defaultMarkdownSerializer.nodes.image(state, image, parent, index);
    },
    inline_math(state,node) {
      const opener=String(node.attrs.markup);
      const closer=opener==='\\('?'\\)':opener==='\\['?'\\]':opener;
      state.write(opener+node.attrs.latex+closer);
    },
    preserved_block(state, node) {
      state.write(node.attrs.source);
      state.closeBlock(node);
    },
    table(state, node) {
      const rows: string[] = [];
      node.forEach((row) => {
        const cells: string[] = [];
        row.forEach((cell) =>
          cells.push(
            serializer
              .serialize(visualSchema.nodes.doc.create(null, cell.content))
              // Markdown trims cell padding. Protect the outer characters so
              // the reader keeps spaces entered as content, even a blank cell.
              .replace(/^[^\S\r\n]|[^\S\r\n]$/gu, ch => `&#${ch.charCodeAt(0)};`)
              .replace(/\n/g, '<br>')
              .replace(/\|/g, '\\|'),
          ),
        );
        rows.push('| ' + cells.join(' | ') + ' |');
      });
      const alignment: string[] = [];
      node.firstChild?.forEach((cell) =>
        alignment.push(
          (
            { left: ':---', center: ':---:', right: '---:' } as Record<
              string,
              string
            >
          )[cell.attrs.align] ?? '---',
        ),
      );
      if (rows.length) rows.splice(1, 0, '| ' + alignment.join(' | ') + ' |');
      state.write(rows.join('\n'));
      state.closeBlock(node);
    },
  },
  {
    ...defaultMarkdownSerializer.marks,
    link: {
      ...defaultMarkdownSerializer.marks.link,
      close(state, mark, parent, index) {
        const href = savedUrl(mark.attrs.sourceUrl, mark.attrs.href);
        const link = href === mark.attrs.href ? mark : mark.type.create({ ...mark.attrs, href });
        const close = defaultMarkdownSerializer.marks.link.close;
        return typeof close === 'string' ? close : close(state, link, parent, index);
      },
    },
  },
);

type OriginalBlock = { node: ProseNode; raw: string; ending: string; frontMatter?: boolean };
export function serializeAiVisualSelection(doc: ProseNode, from: number, to: number) {
  if (doc.resolve(from).sameParent(doc.resolve(to))) {
    const paragraph = visualSchema.nodes.paragraph.create(null, doc.slice(from,to).content);
    return serializer.serialize(visualSchema.nodes.doc.create(null, paragraph));
  }
  const slice = doc.slice(from, to, true);
  return serializer.serialize(visualSchema.nodes.doc.create(null, slice.content));
}

export function parseAiVisualParagraph(markdown: string) {
  const node = parser.parse(markdown);
  if(node.childCount!==1 || node.firstChild?.type!==visualSchema.nodes.paragraph) return null;
  const content = node.firstChild.content;
  let safe = true;
  content.forEach(child => { if (!child.isText) safe = false; });
  return safe && content.size ? content : null;
}
export type VisualDocument = {
  doc: ProseNode;
  literal?: boolean;
  references?:Record<string,{href:string;title:string}>;
  original: string;
  blocks: Map<string, OriginalBlock>;
  prefix: string;
  newline: string;
};

// TXT has one paragraph per physical line, including an empty final line.
// Keep every original separator so editing one line cannot normalize the rest.
export function parseVisualText(source: string): VisualDocument {
  const blocks = new Map<string, OriginalBlock>();
  const children: ProseNode[] = [];
  let start = 0;
  const append = (end: number, ending: string) => {
    const id = String(children.length);
    const text = source.slice(start, end);
    const node = visualSchema.nodes.paragraph.create(
      { sourceId: id }, text ? visualSchema.text(text) : null,
    );
    start = end + ending.length;
    blocks.set(id, { node, raw: text + ending, ending });
    children.push(node);
  };
  for (const match of source.matchAll(/\r\n?|\n/g)) append(match.index, match[0]);
  append(source.length, '');
  return {
    doc: visualSchema.nodes.doc.create(null, children),
    original: source, literal: true, blocks, prefix: '',
    newline: source.match(/\r\n?|\n/)?.[0] ?? '\n',
  };
}

function serializeVisualText(doc: ProseNode, initial: VisualDocument, onBlock?: (index: number, offset: number) => void) {
  const chunks: string[] = [];
  let offset = 0;
  doc.forEach((node, _, index) => {
    const text = node.textContent;
    if (node.type !== visualSchema.nodes.paragraph || node.content.size !== text.length)
      throw new Error('Unexpected non-text content in a text document');
    if (index) {
      // A split creates a new line with no sourceId. Original lines keep
      // the break *before* them, even when a line was inserted above.
      const previous = Number(node.attrs.sourceId) - 1;
      const separator = initial.blocks.get(String(previous))?.ending || initial.newline;
      chunks.push(separator);
      offset += separator.length;
    }
    onBlock?.(index, offset);
    chunks.push(text);
    offset += node.content.size;
  });
  return chunks.join('');
}

// ProseMirror positions include the opening token of every nested item and
// paragraph. Markdown's inline tokens follow the same document order.
function listParagraphs(list: ProseNode, base: number) {
  const paragraphs: { node: ProseNode; start: number }[] = [];
  let supported = true;
  list.descendants((node, pos) => {
    if (node.type === visualSchema.nodes.paragraph) {
      paragraphs.push({ node, start: base + pos + 1 });
      return false;
    }
    if (['list_item', 'bullet_list', 'ordered_list'].includes(node.type.name)) return true;
    supported = false;
    return false;
  });
  return supported ? paragraphs : undefined;
}

// Resolve by block order, never by looking for the same words in the file.
// Never infer a partial range across Markdown delimiters. An entire line
// with balanced emphasis is reversible when its source and text both match.
export function mapVisualTextSelection(
  source: VisualDocument,
  doc: ProseNode,
  selection: SwitchSelection,
  from: 'source' | 'visual',
  preferBlockEdge = false,
): SwitchSelection | undefined {
  if (doc.childCount !== source.doc.childCount) return;
  if (source.literal) {
    // CodeMirror counts one character per line break. ProseMirror counts
    // the adjacent closing and opening tokens, including on empty lines.
    const project = (pos: number) => {
      let start = 0;
      for (let i = 0; i < doc.childCount; i++) {
        const size = doc.child(i).content.size;
        const left = from === 'visual' ? start + i + 1 : start;
        if (pos >= left && pos <= left + size)
          return from === 'visual' ? pos - i - 1 : pos + i + 1;
        start += size + 1;
      }
    };
    const anchor = project(selection.anchor), head = project(selection.head);
    return anchor === undefined || head === undefined ? undefined : { anchor, head };
  }
  const start = Math.min(selection.anchor, selection.head);
  const end = Math.max(selection.anchor, selection.head);
  let visual = 1;
  let markdown = source.prefix.replace(/\r\n/g, '\n').length;
  for (let index = 0; index < doc.childCount; index++) {
    const node = doc.child(index);
    const block = source.blocks.get(source.doc.child(index).attrs.sourceId);
    if (!block) return;
    const raw = block.raw.replace(/\r\n?/g, '\n');
    if (from === 'visual' ? start < visual + node.nodeSize :
      start < markdown + raw.length || (preferBlockEdge && index === doc.childCount - 1 && start === markdown + raw.length)) {
      if (node.type !== block.node.type || !node.content.eq(block.node.content)) return;
      const simple = node.type === visualSchema.nodes.paragraph || node.type === visualSchema.nodes.heading;
      const list = node.type === visualSchema.nodes.bullet_list || node.type === visualSchema.nodes.ordered_list;
      if (!simple && !list) return;
      const translate = (body: number, code: number, size: number) => {
        const left = from === 'visual' ? body : code;
        if (start < left || end > left + size) return;
        const delta = (from === 'visual' ? code : body) - left;
        return { anchor: selection.anchor + delta, head: selection.head + delta };
      };
      if (simple) {
        const text = node.textContent;
        if (node.content.size !== text.length &&
            !node.content.content.every(child => child.isText || child.type.name === 'hard_break')) return;
        // A caret at the paragraph boundary stays outside leading/trailing
        // markup on Save As. A selected word still excludes those markers.
        if (preferBlockEdge && start === end) {
          const rawEnd = markdown + raw.replace(/\n+$/, '').length;
          if (start === (from === 'visual' ? visual : markdown)) {
            const pos = from === 'visual' ? markdown : visual;
            return { anchor: pos, head: pos };
          }
          if (start === (from === 'visual' ? visual + text.length : rawEnd)) {
            const pos = from === 'visual' ? rawEnd : visual + text.length;
            return { anchor: pos, head: pos };
          }
        }
        if (raw.startsWith(text) && !raw.slice(text.length).trim())
          return translate(visual, markdown, text.length);
      }
      // The source token mapper skips larger inputs. Avoid parsing them twice.
      if (raw.length > 400000) return;
      const paragraphs = list ? listParagraphs(node, visual) : [{ node, start: visual }];
      if (!paragraphs) return;
      // Only tokenize the selected block, with the same parser as the editor.
      const tokens = tokenizer.parse(raw, {});
      const inlines = tokens.filter(token => token.type === 'inline');
      if (inlines.length !== paragraphs.length) return;
      const listLines = list ? raw.split('\n') : undefined;
      mapSelectionTokens(tokenizer, raw, tokens);
      let match: SwitchSelection | undefined;
      for (const [i, paragraph] of paragraphs.entries()) {
        const inline = inlines[i];
        const children = inline.children;
        const text = paragraph.node.textBetween(0, paragraph.node.content.size, '', '\n');
        const spelling = (token: typeof inline) => token.type === 'softbreak' ? ' ' : token.type === 'hardbreak' ? '\n' : token.content;
        if (!children || text.length !== paragraph.node.content.size ||
            children.map(spelling).join('') !== text) return;
        if (simple && node.type === visualSchema.nodes.paragraph && start !== end && inline.content === raw.replace(/\n+$/, '')) {
          let first = 0, visualStart = paragraph.start, lineStart = 0, outer = 0;
          for (let k = 0; k <= children.length; k++) {
            const token = children[k];
            if (token && token.type !== 'softbreak' && token.type !== 'hardbreak') continue;
            const line = children.slice(first, k);
            const rawEnd = raw.indexOf('\n', lineStart);
            const last = rawEnd < 0 ? raw.length : rawEnd;
            const size = line.reduce((sum, child) => sum + child.content.length, 0);
            const outside = outer === 0;
            for (const part of line) outer += part.nesting;
            if (outside && outer === 0 && line.filter(child => child.content).length > 1 &&
                line.every(child => /^(text|(?:strong|em)_(open|close))$/.test(child.type)) &&
                !/^\s|\s$/.test(raw.slice(lineStart, last))) {
              const code = markdown + lineStart;
              const [a,b,x,y] = from === 'visual' ? [visualStart,visualStart + size,code,markdown + last] :
                [code,markdown + last,visualStart,visualStart + size];
              if (start === a && end === b)
                return selection.anchor === start ? {anchor:x,head:y} : {anchor:y,head:x};
            }
            visualStart += size + 1;
            lineStart = last + 1;
            first = k + 1;
          }
        }
        if (listLines) {
          // In "1. 1" the first match for the inline text is the list marker.
          // Leave ambiguous lines to viewport restoration in either direction.
          const line = inline.map && listLines[inline.map[0]];
          const first = inline.content.split('\n', 1)[0];
          if (!line || !first || line.indexOf(first) !== line.lastIndexOf(first)) continue;
        }
        let position = paragraph.start;
        for (const token of children) {
          const positions = (token.meta?.sourceSelection as { from: number[] } | undefined)?.from;
          if (positions?.length && raw.slice(positions[0], positions[0] + token.content.length) === token.content) {
            const mapped = translate(position, markdown + positions[0], token.content.length);
            // A caret between different marks can refer to either side of the syntax.
            if (mapped && match && mapped.head !== match.head) return;
            if (mapped) match = mapped;
          }
          position += spelling(token).length;
        }
      }
      return match;
    }
    markdown += raw.length;
    visual += node.nodeSize;
  }
}

export function parseVisualMarkdown(source: string): VisualDocument {
  const lines =
    source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(Boolean) ?? [];
  const offsets = [0];
  for (const line of lines) offsets.push(offsets.at(-1)! + line.length);
  const env:{references?:Record<string,{href:string;title:string}>}={};
  const tokens = tokenizer.parse(source, env);
  const referenceLines=tokens.filter(token=>token.map && token.children?.some(child=>child.type==='image' && child.meta?.label)).map(token=>offsets[token.map![0]]);
  let referenceIndex=0;
  // The full-document pass has already parsed each inline. Keep its text
  // only for top-level paragraphs without any marks, breaks or other nodes.
  const paragraphs = new Map<number, string | undefined>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.level !== 0 || !token.map || token.nesting === -1) continue;
    const inline = token.type === 'paragraph_open' ? tokens[i + 1]?.children : null;
    const plain = inline?.length === 1 && inline[0].type === 'text' ? inline[0].content : undefined;
    paragraphs.set(offsets[token.map[0]], plain);
  }
  const starts = [...paragraphs.keys()].sort((a, b) => a - b);
  // YAML is metadata, never interpret its delimiters as editable headings/rules.
  const front = source.match(
    /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/,
  )?.[0];
  if (front) {
    for (let i = starts.length - 1; i >= 0; i--)
      if (starts[i] < front.length) starts.splice(i, 1);
    starts.unshift(0);
    // Blank lines before the next token belong to the metadata's original
    // ending. A synthetic paragraph here would add a second separator on edit.
    if (source.slice(front.length, starts[1]).trim())
      starts.push(front.length);
    starts.sort((a, b) => a - b);
  }
  if (!starts.length && source.trim()) starts.push(0);
  const blocks = new Map<string, OriginalBlock>(),
    children: ProseNode[] = [];
  const prefix = source.slice(0, starts[0] ?? source.length);
  starts.forEach((start, index) => {
    const end=starts[index+1]??source.length;
    const raw = source.slice(start,end);
    while(referenceIndex<referenceLines.length && referenceLines[referenceIndex]<start)referenceIndex++;
    const hasReferenceImage=referenceIndex<referenceLines.length && referenceLines[referenceIndex]<end;
    const ending = raw.match(/\s*$/)?.[0] ?? '';
    const language=/^\s*(?:`{3,}|~{3,})\s*([^\s`~]*)/.exec(raw)?.[1];
    const codeFence=language!==undefined && language.toLowerCase()!=='mermaid';
    const special =
      hasReferenceImage || (front && start === 0) ||
      !codeFence && /\[\^[^\]]+\]|^\s*\[[^\]]+\]:|\[[^\]]*\]\s*\[[^\]]*\]|^\s*>\s*\[!|^\s*[-*+]\s+\[[ xX]\]|==|~~|```\s*mermaid|~~~\s*mermaid|<\/?[A-Za-z]/m.test(
        raw,
      );
    const id = String(index);
    const plain = paragraphs.get(start);
    let node: ProseNode;
    if (!special && plain && plain === raw.slice(0, raw.length - ending.length)) {
      node = visualSchema.nodes.paragraph.create({ sourceId: id }, visualSchema.text(plain));
    } else {
      try {
        const parsed = special ? null : parser.parse(raw);
        node =
          parsed?.childCount === 1
            ? parsed.firstChild!
            : visualSchema.nodes.preserved_block.create({ source: raw });
      } catch {
        node = visualSchema.nodes.preserved_block.create({ source: raw });
      }
      node = node.type.create(
        { ...node.attrs, sourceId: id },
        node.content,
        node.marks,
      );
    }
    blocks.set(id, { node, raw, ending, frontMatter: !!front && start === 0 });
    children.push(node);
  });
  return {
    doc: visualSchema.nodes.doc.create(
      null,
      children.length ? children : [visualSchema.nodes.paragraph.create()],
    ),
    original: source,
    references:env.references,
    blocks,
    prefix,
    newline: source.includes('\r\n')
      ? '\r\n'
      : source.includes('\r')
        ? '\r'
        : '\n',
  };
}

// Read only the trailing boundary. A regex on the accumulated document
// flattens and scans a growing string once per block on each keystroke.
// Keep the original rule, including a CR and LF acting as two line breaks.
function hasBlockSeparator(chunks: string[]) {
  let finalBreak = false;
  for (let part = chunks.length - 1; part >= 0; part--) {
    const value = chunks[part];
    for (let i = value.length - 1; i >= 0; i--) {
      const ch = value[i];
      if (ch === '\n' || ch === '\r') {
        if (finalBreak) return true;
        finalBreak = true;
      } else if (!finalBreak || (ch !== ' ' && ch !== '\t')) return false;
    }
  }
  return false;
}

export function serializeVisualMarkdown(
  doc: ProseNode,
  initial: VisualDocument,
  onBlock?: (index: number, offset: number) => void,
): string {
  if (doc.eq(initial.doc)) {
    if (onBlock) { let offset = initial.prefix.length; doc.forEach((node, _, index) => { onBlock(index, offset); offset += initial.blocks.get(node.attrs.sourceId)?.raw.length ?? 0; }); }
    return initial.original;
  }
  if (initial.literal) return serializeVisualText(doc, initial, onBlock);
  const chunks = [initial.prefix];
  const separator = initial.newline.repeat(2);
  let length = initial.prefix.length;
  let followsMetadata = false;
  doc.forEach((node, _, index) => {
    const original = initial.blocks.get(node.attrs.sourceId);
    let raw: string;
    if (original?.node.eq(node)) raw = original.raw;
    else if (node.type.name === 'preserved_block') raw = node.attrs.source;
    else
      raw =
        serializer
          .serialize(visualSchema.nodes.doc.create(null, node))
          .replace(/\n/g, initial.newline) + (original?.ending ?? '');
    if (index && length && !followsMetadata && !hasBlockSeparator(chunks)) {
      chunks.push(separator);
      length += separator.length;
    }
    onBlock?.(index, length);
    followsMetadata = !!original?.frontMatter && original.raw === raw && raw.endsWith('\n');
    if (raw) {
      chunks.push(raw);
      length += raw.length;
    }
  });
  return chunks.join('');
}
