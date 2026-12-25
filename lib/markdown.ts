import type { ExportResourceIssue } from './export-resource-issue';
import MarkdownIt from 'markdown-it';
import katex from 'katex';
import { mermaidMarkup } from './mermaid-markup';
import { installMathSyntax } from './markdown-math-syntax';
import { markdownExtensions } from './markdown-extensions';
import { installSelectionMap } from './source-selection-map';

export type TocItem = { id: string; title: string; level: number };

export function documentLanguage(text: string) {
  if (/[\uac00-\ud7af]/u.test(text)) return 'ko';
  if (/[\u3040-\u30ff]/u.test(text)) return 'ja';
  if (/[\u0600-\u06ff]/u.test(text)) return 'ar';
  if (/[\u0590-\u05ff]/u.test(text)) return 'he';
  if (/[\u0900-\u097f]/u.test(text)) return 'hi';
  if (/[\u0e00-\u0e7f]/u.test(text)) return 'th';
  if (/[\u0400-\u04ff]/u.test(text)) return 'ru';
  if (/[\u0370-\u03ff]/u.test(text)) return 'el';
  if (/[體讀書語這個與來學習]/u.test(text)) return 'zh-Hant';
  if (/[\u3400-\u9fff]/u.test(text)) return 'zh-Hans';
  return 'und';
}

export function renderMathFormula(source: string, displayMode: boolean) {
  try {
    return katex.renderToString(source, {
      displayMode,
      throwOnError: true,
      trust: false,
      output: 'htmlAndMathml',
      maxExpand: 1000,
    });
  } catch {
    return `<code class="math-error" title="公式语法有误或含不支持的命令">${escapeHtml(source)}</code>`;
  }
}
function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
/**
 * Keep the original Markdown address for editing and diagnostics, but never
 * put an outside address in a loadable src, even in a detached export tree.
 * Check the reference before constructing the local, permission-gated bridge
 * URL. An address typed into a document cannot impersonate that bridge.
 */
export function restrictedMarkdownImage(reference:string) {
  if (/^data:image\/(?:png|gif|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i.test(reference)) return false;
  if (/^blob:/i.test(reference)) return false;
  let path = reference;
  try { path = decodeURIComponent(reference); } catch { /* literal filename */ }
  const normalized = path.trim().replace(/\\/g,'/').replace(/[\n\r\t]/g,'');
  return normalized.startsWith('//') ||
    (/^[a-z][a-z\d+.-]*:/i.test(normalized) && !/^[a-z]:\/(?!\/)/i.test(normalized));
}

export function imageSource(source: string, root?: string) {
  let path = source.replace(/\\/g, '/');
  if (/^(?:https?:|data:|blob:)/i.test(path)) return path;
  try { path = decodeURIComponent(path); } catch { /* Keep malformed escapes as literal filename text. */ }
  const local = /^[A-Za-z]:\//.test(path)
    ? path
    : root
      ? `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/${path}`
      : '';
  return local
    ? `https://moon-file.local/image?path=${encodeURIComponent(local)}`
    : path;
}

// TXT lines correspond one-to-one with editor paragraphs. Normalise only
// the preview coordinates, like the source selection adapter.
export function renderTextPreview(source: string, selectionMap: boolean, readingChunks: boolean): ReturnType<typeof renderDocument> {
  const lines = source.split(/\r\n?|\n/);
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (readingChunks && i % 20 === 0) parts.push('<div class="reading-chunk">');
    const line = lines[i];
    const end = start + line.length;
    const text = escapeHtml(line);
    const body = selectionMap && text
      ? `<span data-source-from="${start}" data-source-to="${end}">${text}</span>`
      : text || '<br>';
    parts.push(`<p data-source-line="${i + 1}" data-source-end="${i + 1}" dir="auto" lang="${documentLanguage(line)}">${body}</p>`);
    if (readingChunks && (i % 20 === 19 || i + 1 === lines.length)) parts.push('</div>');
    start = end + 1;
  }
  return { html: parts.join(''), toc: [], imagePaths: [] };
}

export function renderDocument(source: string, assetRoot?: string, selectionMap = false, readingChunks = false, captureResources?: ExportResourceIssue[], documentReferences?:Record<string,{href:string;title:string}>) {
  const imagePaths = new Set<string>();
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
  const validateLink = md.validateLink.bind(md);
  md.validateLink = href => /^file:\/\//i.test(href) || validateLink(href);
  markdownExtensions(md, escapeHtml);
  const sourceAttrs = (map: [number, number] | null) => map ? ` data-source-line="${map[0] + 1}" data-source-end="${map[1]}"` : '';
  md.renderer.rules.table_open = (tokens, index) => `<div class="table-wrap"${sourceAttrs(tokens[index].map)}><table>`;
  md.renderer.rules.table_close = () => '</table></div>';
  for (const type of ['fence', 'code_block']) {
    const original = md.renderer.rules[type]!;
    md.renderer.rules[type] = (tokens, index, options, env, self) => {
      if (type === 'fence' && tokens[index].info.trim().toLowerCase() === 'mermaid')
        return mermaidMarkup(escapeHtml(tokens[index].content),sourceAttrs(tokens[index].map));
      return original(tokens, index, options, env, self).replace('<pre>', `<pre${sourceAttrs(tokens[index].map)}>`);
    };
  }
  installMathSyntax(md);
  md.renderer.rules.math_inline = (tokens, index) =>
    renderMathFormula(tokens[index].content, ['$$','\\['].includes(tokens[index].markup));
  md.renderer.rules.math_block = (tokens, index) =>
    `<div class="math-block"${sourceAttrs(tokens[index].map)}>${renderMathFormula(tokens[index].content, true)}</div>\n`;
  const originalImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index];
    const originalSource = String(token.attrGet('src') ?? '');
    token.attrSet('data-markdown-image', /^data:/i.test(originalSource) ? '' : originalSource);
    token.attrSet('draggable', 'false');
    imagePaths.add(String(token.attrGet('src') ?? ''));
    if (restrictedMarkdownImage(originalSource)) {
      token.attrs = token.attrs?.filter(([name])=>name!=='src') ?? null;
      token.attrSet('data-image-restricted','');
    } else token.attrSet('src',imageSource(originalSource, assetRoot));
    token.attrSet('loading', 'lazy');
    return originalImage(tokens, index, options, env, self);
  };
  // A restricted resource is identified by its exact reference. Decoding it
  // here would lose the match to the placeholder and the return-to-source line.
  const imageIdentity = (href:string) => restrictedMarkdownImage(href) ? href : imageSource(href,assetRoot);
  const definitions: { source: string; line: number }[] = [];
  if (captureResources) md.core.ruler.after('block', 'export_reference_positions', state => {
    for (const token of state.tokens) {
      const href = token.type === 'reference_definition' && typeof token.meta?.label === 'string' && state.env.references?.[token.meta.label]?.href;
      if (typeof href === 'string' && token.map) definitions.push({ source: imageIdentity(href), line: token.map[0] + 1 });
    }
  });
  const env = documentReferences ? { references:source.includes(']:')?{...documentReferences}:documentReferences } : {};
  const tokens = md.parse(source,env);
  const images = tokens.flatMap(token => token.children ?? []).filter(token => token.type === 'image');
  const imageTotals = new Map<string, number>(), imageOccurrences = new Map<string, number>();
  for (const image of images) {
    const href = String(image.attrGet('src') ?? '');
    imageTotals.set(href,(imageTotals.get(href) ?? 0)+1);
  }
  for (const image of images) {
    const href = String(image.attrGet('src') ?? ''), occurrence = imageOccurrences.get(href) ?? 0;
    image.attrSet('data-image-occurrence',String(occurrence));
    image.attrSet('data-image-total',String(imageTotals.get(href)));
    imageOccurrences.set(href,occurrence+1);
  }
  const links = tokens.flatMap(token => token.children ?? []).filter(token => token.type === 'link_open');
  const totals = new Map<string, number>(), occurrences = new Map<string, number>();
  for (const token of links) { const href = String(token.attrGet('href') ?? ''); totals.set(href, (totals.get(href) ?? 0) + 1); }
  for (const token of links) {
    const href = String(token.attrGet('href') ?? ''), occurrence = occurrences.get(href) ?? 0;
    token.attrSet('data-link-occurrence', String(occurrence)); token.attrSet('data-link-total', String(totals.get(href)));
    occurrences.set(href, occurrence + 1);
  }
  const resourceIssues = captureResources ?? [];
  if (captureResources) for (const token of tokens) {
    const addFormula = (formula: string, line: number) => {
      const source = 'malo-formula:' + formula;
      let issue = resourceIssues.find(item => item.source === source);
      if (!issue) { issue = { source, locations: [] }; resourceIssues.push(issue); }
      if (!issue.locations.some(location => location.kind === 'formula' && location.line === line)) issue.locations.push({ line, kind: 'formula' });
    };
    if (token.type === 'math_block' && token.map) addFormula(token.content, token.map[0] + 1);
    if (token.type !== 'inline' || !token.map) continue;
    let line = token.map[0] + 1;
    for (const child of token.children ?? []) {
      if (child.type === 'softbreak' || child.type === 'hardbreak') line++;
      if (child.type === 'math_inline') { addFormula(child.content, line); line += (child.content.match(/\n/g) ?? []).length; }
      if (child.type !== 'image') continue;
      const source = imageIdentity(String(child.attrGet('src') ?? ''));
      let issue = resourceIssues.find(item => item.source === source);
      if (!issue) { issue = { source, locations: [] }; resourceIssues.push(issue); }
      if (!issue.locations.some(location => location.kind === 'image' && location.line === line)) issue.locations.push({ line, kind: 'image' });
      for (const definition of definitions.filter(item => item.source === source))
        if (!issue.locations.some(location => location.kind === 'definition' && location.line === definition.line)) issue.locations.push({ line: definition.line, kind: 'definition' });
    }
  }
  const toc: TocItem[] = [];
  const used = new Map<string, number>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.map && token.nesting === 1) {
      token.attrSet('data-source-line', String(token.map[0] + 1));
      token.attrSet('data-source-end', String(token.map[1]));
    }
    if (token.nesting === 1 && tokens[i + 1]?.type === 'inline') {
      token.attrSet('lang', documentLanguage(tokens[i + 1].content));
      token.attrSet('dir', 'auto');
      // Only a standalone, automatic URL takes the compact reading style.
      // Labeled links and links in running text keep their paragraph metrics.
      const run = tokens[i + 1].children;
      if (token.type === 'paragraph_open' && run?.length === 3 && run[0].type === 'link_open'
          && run[0].markup === 'linkify' && /^https?:\/\//i.test(run[1].content))
        token.attrSet('data-standalone-url', '');
    }
    if (token.type !== 'heading_open') continue;
    const title = (tokens[i + 1].children ?? [])
      .filter(
        (t) =>
          t.type === 'text' ||
          t.type === 'code_inline' ||
          t.type === 'math_inline',
      )
      .map((t) => t.content)
      .join('');
    const base =
      title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '') || 'section';
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    const id = count === 1 ? base : `${base}-${count}`;
    token.attrSet('id', id);
    toc.push({ id, title, level: Number(token.tag.slice(1)) });
  }
  if (selectionMap) installSelectionMap(md, source, tokens);
  let html: string;
  if (!readingChunks) {
    html = md.renderer.render(tokens, md.options, {});
  } else {
    // Keep every nested token sequence intact. In particular, lists, tables and
    // the generated footnote section must be rendered as complete top-level blocks.
    const blocks: { start: number; end: number; paragraph: boolean }[] = [];
    for (let start = 0; start < tokens.length;) {
      let end = start + 1;
      if (tokens[start].nesting === 1) {
        let depth = 1;
        while (end < tokens.length && depth > 0) depth += tokens[end++].nesting;
      }
      blocks.push({
        start,
        end,
        paragraph: tokens[start].type === 'paragraph_open' && !tokens[start].hidden,
      });
      start = end;
    }
    const env = {};
    const parts: string[] = [];
    for (let i = 0; i < blocks.length;) {
      let lastParagraph = i;
      if (blocks[i].paragraph) {
        for (let next = i + 1; next < Math.min(i + 20, blocks.length); next++) {
          if (tokens[blocks[next].start].type === 'heading_open') break;
          if (blocks[next].paragraph) lastParagraph = next;
        }
      }
      const rendered = md.renderer.render(
        tokens.slice(blocks[i].start, blocks[lastParagraph].end), md.options, env,
      );
      parts.push(lastParagraph > i
        ? `<div class="reading-chunk">${rendered}</div>`
        : rendered);
      i = lastParagraph + 1;
    }
    html = parts.join('');
  }
  return { html, toc, imagePaths: [...imagePaths] };
}
