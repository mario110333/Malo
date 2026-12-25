import type { ExportResourceIssue } from './export-resource-issue';
export class MissingExportResources extends Error { constructor(public resources: string[], message: string, public issues: ExportResourceIssue[] = []) { super(message); this.name = 'MissingExportResources'; } }
import { renderDocument } from './markdown';
import { renderMermaid } from './mermaid-renderer';
import type { ReaderDocument } from './documents';
import { textDocumentFormat } from './document-text-kind';
import { linkedImageData } from './export-linked-image';
import { documentAssetRoot, readOnlyDocumentSource } from './document-association';
import type { Annotation } from './annotations';
import type { Mark } from './reader-storage';
import type { FileBridge } from './native-files';
import { exportFormatSourceIdentity, type ExportContext, type ExportSnapshotResourceKind } from './export-snapshot';
import type { DraftResource } from './structured-draft-store';

export type ExportOptions = {
  paper: 'A4' | 'A5' | 'Letter';
  fontSize?: number;
  footerText?: string;
  margin: number;
  ignoreMissing: boolean;
  landscape?: boolean;
  pageNumbers?: boolean;
  headerFooter?: boolean;
};
/** Consumed subset of F's HtmlPortablePayload; source parsing remains with F. */
export type PortableHtmlSourcePayload = Readonly<{
  documentId: string;
  expectedIdentity: string;
  bytes: Blob;
  byteLength: number;
  byteVersion: string;
  missingResources: readonly string[];
}>;
export type PrepareHtmlSource = (doc: ReaderDocument, options: { signal?: AbortSignal; allowMissingResources: true }) => Promise<PortableHtmlSourcePayload>;
export function paperDimensions(paper:ExportOptions['paper']) {
  return paper === 'A4' ? {width:210,height:297} : paper === 'A5' ? {width:148,height:210} : {width:215.9,height:279.4};
}
export type ExportPreparation = {
  paged?: boolean;
  assetSource?: string;
  prepareHtmlSource?: PrepareHtmlSource;
  scope?: ExportContext['scope'];
  structuredResources?: readonly DraftResource[];
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  onResource?: (kind: ExportSnapshotResourceKind, source: string, bytes: Blob) => Promise<void>;
  onMissingResource?: (kind: ExportSnapshotResourceKind, source: string) => void;
};
export const exportPolicy =
  "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const escape = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const exportStyles = `
body{margin:0 auto;padding:24px;max-width:900px;color:#20252b;background:white;font:17px/1.75 'Noto Serif Variable','Noto Serif SC Variable','Noto Serif JP Variable','Noto Serif KR Variable','Noto Serif TC Variable','Noto Naskh Arabic Variable','Noto Serif Hebrew Variable','Noto Serif Devanagari Variable','Noto Serif Thai Variable',serif}
h1,h2,h3,h4,h5,h6{line-height:1.3;break-after:avoid}p{orphans:3;widows:3}a{color:#146963}img,svg{max-width:100%;height:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f6;padding:12px;border:1px solid #d9dfe2;border-radius:5px;font:12px/1.6 monospace}code{font-family:monospace}blockquote{margin:1em 0;padding:0 16px;border-left:3px solid #168779}table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:13px}th,td{border:1px solid #bbc5ca;padding:6px;overflow-wrap:anywhere}thead{display:table-header-group}tr{break-inside:avoid}figure{margin:18px 0;break-inside:avoid}summary{font-weight:bold}details[open]{padding:8px;border:1px solid #d9dfe2}.export-missing{border:1px dashed #a65e32;padding:12px;color:#754321}.hljs-keyword,.hljs-selector-tag{color:#7b3288}.hljs-string,.hljs-attr{color:#22613f}.hljs-number,.hljs-literal{color:#92511e}.hljs-comment{color:#58636d}.task-list-item{list-style:none}.task-checkbox{margin-right:6px}.footnotes{font-size:13px}.katex-display{overflow-wrap:normal;overflow:visible}footer{font-size:10px;margin-top:30px;color:#56616a}
@media print{body{padding:0;max-width:none;font-size:11pt}img,figure svg{max-height:220mm;object-fit:contain}a{text-decoration:none}pre{font-size:9pt}table{font-size:9pt}details{break-inside:avoid}.export-licenses{display:none}}
`;
async function dataUrl(
  url: string,
  maxBytes = 20 * 1024 * 1024,
  signal?: AbortSignal,
  captured?: (bytes: Blob) => Promise<void>,
): Promise<string> {
  signal?.throwIfAborted();
  if (url.startsWith('data:')) {
    if (url.length > maxBytes * 1.4) throw new Error('resource-limit');
    if (captured) await captured(await (await fetch(url, { signal })).blob());
    return url;
  }
  const response = await fetch(url, {
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
  if (!response.ok || !response.body) throw new Error('resource-load');
  const stream = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await stream.read();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > maxBytes) throw new Error('resource-limit');
      chunks.push(chunk.value as Uint8Array<ArrayBuffer>);
    }
  } finally {
    await stream.cancel();
  }
  const blob = new Blob(chunks, {
    type: response.headers.get('content-type') ?? 'application/octet-stream',
  });
  await captured?.(blob);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('invalid-resource'));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
function unicodeMatches(range: string, points: Set<number>) {
  if (!range) return true;
  return range.split(',').some((part) => {
    const match = part.trim().match(/^U\+([0-9A-F?]+)(?:-([0-9A-F]+))?$/i);
    if (!match) return false;
    const low = parseInt(match[1].replace(/\?/g, '0'), 16),
      high = parseInt(match[2] ?? match[1].replace(/\?/g, 'F'), 16);
    return [...points].some((point) => point >= low && point <= high);
  });
}
async function embeddedFonts(text: string, signal?: AbortSignal, captured?: ExportPreparation['onResource'], paged=false) {
  // Font unicode-range uses code points, not grapheme clusters.
  // eslint-disable-next-line typescript/no-misused-spread
  const points = new Set([...text].map((char) => char.codePointAt(0)!));
  const fonts: CSSFontFaceRule[] = [],
    math: string[] = [];
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSFontFaceRule) {
        const family = rule.style.getPropertyValue('font-family');
        if (
          ((paged ? /Noto (Sans|Naskh)/ : /Noto (Serif|Naskh)/).test(family) &&
            unicodeMatches(
              rule.style.getPropertyValue('unicode-range'),
              points,
            )) ||
          family.includes('KaTeX')
        )
          fonts.push(rule);
      } else if (
        rule instanceof CSSStyleRule &&
        rule.selectorText.includes('katex')
      )
        math.push(rule.cssText);
      else if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules);
    } catch {
      /* Cross-origin sheets are not bundled application fonts. */
    }
  }
  const cached = new Map<string, string>();
  const output: string[] = [];
  let total = 0;
  for (const rule of fonts) {
    const src = rule.style.getPropertyValue('src');
    const match = /url\(["']?([^"')]+)["']?\)/.exec(src);
    if (!match) continue;
    const url = new URL(
      match[1],
      rule.parentStyleSheet?.href ?? document.baseURI,
    ).href;
    let embedded = cached.get(url);
    if (!embedded) {
      embedded = await dataUrl(url, 5 * 1024 * 1024, signal, bytes => captured?.('font', url, bytes) ?? Promise.resolve());
      cached.set(url, embedded);
      total += embedded.length;
    }
    if (total > 32 * 1024 * 1024) throw new Error('font-limit');
    const declarations = [...rule.style]
      .filter((property) => property !== 'src')
      .map(
        (property) => `${property}:${rule.style.getPropertyValue(property)};`,
      )
      .join('');
    output.push(
      `@font-face{${declarations}src:url("${embedded}") format("woff2");}`,
    );
  }
  if (!fonts.length) throw new Error('fonts-unavailable');
  return output.join('\n') + '\n' + math.join('\n');
}
/** Shared offline font set and notices for reflowed and original-page output. */
export async function prepareExportFonts(text: string, preparation: ExportPreparation = {}) {
  const { signal, onResource } = preparation;
  const css = await embeddedFonts(text, signal, onResource, preparation.paged);
  const response = await fetch(new URL('./export-font-notices.txt', document.baseURI), {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('font-license-unavailable');
  const bytes = await response.blob();
  await onResource?.('license', response.url, bytes);
  const notices = await bytes.text(); signal?.throwIfAborted();
  return { css, notices };
}
// A compact index column is only safe for a real numbered list. Repeat a caption
// solely for a document consisting of one titled table. Never label unrelated
// pages (a long introduction, a second table, notes or running headers).
function tableCaption(body:HTMLElement, t:(key:string)=>string) {
  const table=body.querySelector<HTMLTableElement>(':scope > .table-wrap:last-child > table:only-child');
  const heading=body.firstElementChild;
  if (!table || heading?.tagName!=='H1' || (body.children.length!==2 &&
    (body.children.length!==3 || body.children[1].tagName!=='P' || (body.children[1].textContent?.length??0)>60))) return;
  const rows=Array.from(table.tBodies[0]?.rows??[]);
  if (!rows.length || table.tHead?.rows[0]?.cells.length!==4 ||
      !rows.every(row=>row.cells.length===4 && /^\d{1,5}$/.test(row.cells[0].textContent.trim()) &&
      /^[\d.,: ]{1,12}[^\d\s]{0,3}$/.test(row.cells[3].textContent.trim()))) return;
  table.classList.add('output-numbered');
  const title=heading.textContent.trim();
  if(title && title.length<=32 && rows.length>=20 && !body.querySelector('img,svg,math'))
    return title+' · '+t('续表');
}
function outputPageRules(options:ExportOptions,name:string,paged=false,caption?:string) {
  // Escape code points for the CSS string *and* the surrounding HTML style tag.
  const cssString = (value:string) => Array.from(value, c => '\\' + c.codePointAt(0)!.toString(16) + ' ').join('');
  const family = paged ? 'font-family:"Noto Sans Variable","Noto Sans SC Variable","Noto Sans JP Variable","Noto Sans KR Variable","Noto Sans TC Variable","Noto Naskh Arabic Variable","Noto Sans Hebrew Variable","Noto Sans Devanagari Variable","Noto Sans Thai Variable",sans-serif;' : '';
  const running = family+'font-size:'+Math.min(11,(options.fontSize??11)*.92,options.margin*1.55)+'pt;letter-spacing:.03em;color:#58615e';
  const continuation = caption && !options.headerFooter ? '@top-left{content:"'+cssString(caption)+'";'+running+'}' : '';
  const footer = options.footerText ? '@bottom-left{content:"'+cssString(options.footerText)+'";'+running+'}' : '';
  const heading = options.headerFooter ? '@top-center{content:"'+cssString(name)+'";'+running+'}' : '';
  const pages = options.pageNumbers ? '@bottom-right{content:counter(page) "\u2002/\u2002" counter(pages);'+running+'}' : '';
  const size = options.fontSize ?? 11;
  const sheet = paperDimensions(options.paper);
  const maxHeight = (options.landscape ? sheet.width : sheet.height) - 2 * options.margin;
  return `@page{size:${options.paper}${options.landscape ? ' landscape' : ''};margin:${options.margin}mm;${pages}${heading}${continuation}${footer}}
${continuation?'@page:first{@top-left{content:none}}':''}
@media print {
  html,body{margin:0;padding:0;max-width:none;background:white;color:#242d2b;print-color-adjust:exact}
  body{${family}font-size:${size}pt;line-height:1.65;overflow-wrap:anywhere}
  img,figure svg{max-height:${maxHeight}mm;object-fit:contain}
  article>h1:first-child{color:#203432;font-weight:650;font-size:1.85em;line-height:1.5;margin:0 0 .43em}
  article>h1:first-child+p{margin:0 0 1.7em}
  pre{font-size:.88em}
  table{font-size:1em;line-height:1.3;font-variant-numeric:tabular-nums}
  table table{font-size:.94em}
  tr{break-inside:avoid}
  th,td{height:2.31em;box-sizing:border-box;border:0;border-bottom:1px solid #d6dedb;padding:.23em .96em}
  th:not([align]){text-align:left}
  .output-numbered :is(th,td):first-child{width:15%;color:#63726c}
  .output-numbered :is(th,td):last-child{width:20%}
  .output-numbered :is(th,td):last-child:not([align]){text-align:right}
  th{border-top:1px solid #80938c;background:#e8eeeb;color:#2b433b;font-weight:600}
  thead{display:table-header-group}
}`;
}

export async function portableHtml(
  doc: ReaderDocument,
  options: ExportOptions,
  t: (key: string) => string,
  bridge?: FileBridge,
  preparation: ExportPreparation = {},
) {
  const { signal, onProgress, onResource, onMissingResource } = preparation;
  signal?.throwIfAborted();
  const formatSource = 'formatSource' in doc ? doc.formatSource : undefined;
  if (formatSource && typeof formatSource === 'object' && 'kind' in formatSource && formatSource.kind === 'html') {
    if (preparation.scope && preparation.scope.kind !== 'document') throw new Error('HTML原件便携输出仅支持整篇，请重新选择完整文档。');
    if (!preparation.prepareHtmlSource) throw new Error('HTML原件尚未接入便携输出，请从原件阅读页重新准备。');
    const identity = exportFormatSourceIdentity(doc);
    // Collect an incomplete candidate only so the existing missing-resource
    // choice can require explicit consent before any preview/download/save.
    const payload = await preparation.prepareHtmlSource(doc, { signal, allowMissingResources: true });
    signal?.throwIfAborted();
    if (payload.documentId !== doc.id || payload.expectedIdentity !== identity) throw new Error('export-source-stale');
    if (!(payload.bytes instanceof Blob) || !Number.isSafeInteger(payload.byteLength) || payload.byteLength < 1 || payload.bytes.size !== payload.byteLength || !/^[a-f0-9]{64}$/.test(payload.byteVersion)) throw new Error('HTML便携产物的长度或校验值不一致，请重新准备。');
    const data = await payload.bytes.arrayBuffer(); signal?.throwIfAborted();
    const hash = await crypto.subtle.digest('SHA-256', data); signal?.throwIfAborted();
    if ([...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('') !== payload.byteVersion) throw new Error('HTML便携产物的长度或校验值不一致，请重新准备。');
    if (payload.missingResources.length && !options.ignoreMissing) throw new MissingExportResources([...payload.missingResources], t('HTML仍有缺失资源，请修复或明确选择不含这些资源继续。'), payload.missingResources.map(source => ({ source, locations: [] })));
    for (const source of payload.missingResources) onMissingResource?.('image', source);
    // Keep a possible UTF-8 BOM so the sealed and saved bytes remain identical.
    const portable = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    if (!preparation.paged) return portable;
    if (!/<\/head>/i.test(portable)) throw new Error('export-html');
    return portable.replace(/<\/head>/i, () => '<style>' + outputPageRules(options, doc.name) + '</style></head>');
  }
  onProgress?.(t('正在排版正文与图表…'));
  const resourceIssues: ExportResourceIssue[] = [];
  const body = doc.structured
    ? await (await import('./structured-export')).structuredExportBody(doc, 'html', preparation.structuredResources ?? [], preparation)
    : textDocumentFormat(doc) === 'text'
      ? `<div style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(doc.draft ?? doc.content)}</div>`
      : renderDocument(doc.draft ?? doc.content, documentAssetRoot(doc), false, false, resourceIssues).html;
  const parsed = new DOMParser().parseFromString(body, 'text/html');
  parsed
    .querySelectorAll<HTMLElement>('[data-reader-label]')
    .forEach((element) => {
      element.textContent = t(element.dataset.readerLabel!);
    });
  parsed
    .querySelectorAll('details')
    .forEach((element) => element.setAttribute('open', ''));
  let diagramOrdinal = 0;
  for (const block of parsed.querySelectorAll<HTMLElement>('.mermaid-block')) {
    signal?.throwIfAborted();
    const source = block.querySelector('code')?.textContent ?? '';
    const identity = 'malo-diagram:' + diagramOrdinal++;
    let diagram;
    try {
      diagram = await renderMermaid(source, false);
    } catch {
      signal?.throwIfAborted();
      onMissingResource?.('diagram', identity);
      const message = parsed.createElement('p');
      message.className = 'export-missing';
      message.textContent = t('图表无法绘制，已保留源码。');
      block.prepend(message);
      continue;
    }
    await onResource?.('diagram', identity, new Blob([diagram.svg], { type: 'image/svg+xml' }));
    const figure = parsed.createElement('figure'); figure.innerHTML = diagram.svg; block.replaceWith(figure);
  }
  const resources = new Map<string, string>();
  const missingResources: string[] = [];
  const capturedImages = new Set<string>();
  let imageOrdinal = 0;
  onProgress?.(t('正在准备图片…'));
  for (const img of parsed.querySelectorAll('img')) {
    const blocked = img.hasAttribute('data-image-restricted');
    const source = img.getAttribute(blocked ? 'data-markdown-image' : 'src') ?? '';
    const identity = (doc.structured ? img.getAttribute('data-malo-resource') : null) ?? (!source || source.startsWith('data:') ? 'malo-image:' + imageOrdinal : source);
    imageOrdinal++;
    let embedded: string;
    try {
      if (blocked || !source) throw new Error('unavailable-image-source');
      const cached = resources.get(source);
      if (!cached) {
        const data=await linkedImageData(source,preparation.assetSource ?? readOnlyDocumentSource(doc).filePath,bridge,signal);
        embedded=await dataUrl(data,undefined,signal);
        resources.set(source, embedded);
      } else embedded = cached;
      const probe = new Image();
      probe.src = embedded;
      await probe.decode();
    } catch {
      signal?.throwIfAborted();
      if (!options.ignoreMissing || doc.structured) {
        missingResources.push(source);
        continue;
      }
      const missing = parsed.createElement('p');
      missing.className = 'export-missing';
      missing.textContent = `${t('图片加载失败')} ${img.alt}`;
      img.replaceWith(missing);
      onMissingResource?.('image', identity);
      continue;
    }
    // Integrity/budget failures must propagate rather than be downgraded to
    // an unreadable image that an allow-placeholders choice can swallow.
    if (onResource && !capturedImages.has(source)) {
      await onResource('image', identity, await (await fetch(embedded, { signal })).blob());
      capturedImages.add(source);
    }
    img.src = embedded;
    for (const attribute of ['loading','srcset','data-markdown-image','data-image-occurrence','data-image-total','draggable']) img.removeAttribute(attribute);
  }
  if (missingResources.length)
    throw new MissingExportResources([...new Set(missingResources)], `${t('图片无法嵌入：')}\n${[...new Set(missingResources)].join('\n')}`, [...new Set(missingResources)].map(source => resourceIssues.find(issue => issue.source === source) ?? { source, locations: [] }));
  signal?.throwIfAborted();
  onProgress?.(t('正在准备字体…'));
  const caption=preparation.paged ? tableCaption(parsed.body,t) : undefined;
  const fontSample=[parsed.body.textContent, caption, options.footerText, options.headerFooter?doc.name:'',options.pageNumbers?'0123456789 /':''].join('');
  const { css: fonts, notices: licenses } = await prepareExportFonts(fontSample, preparation);
  signal?.throwIfAborted();
  const pageRules = outputPageRules(options, doc.name, preparation.paged, caption);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${exportPolicy}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(doc.name)}</title><style>${fonts}\n${exportStyles}\n${pageRules}</style></head><body><article class="markdown-body">${parsed.body.innerHTML}</article>${options.headerFooter ? `<footer>Malo · ${escape(doc.name)}</footer>` : ''}<details class="export-licenses"><summary>${escape(t('字体许可'))}</summary><pre>${escape(licenses)}</pre></details></body></html>`;
  if (html.length > 48 * 1024 * 1024) throw new Error('export-limit');
  return html;
}
export function exportExcerpts(
  doc: ReaderDocument,
  annotations: Annotation[],
  marks: Mark[],
  t: (key: string) => string,
) {
  const lines = [
    `# ${doc.name} - ${t('批注摘录')}`,
    '',
    `${t('来源')}：${doc.filePath ?? doc.name}`,
    '',
  ];
  for (const item of annotations.filter((item) => item.documentId === doc.id)) {
    lines.push(
      `## ${t('批注')} · ${item.color}`,
      '',
      ...item.anchor.quote.split(/\r\n|\n|\r/).map((line) => `> ${line}`),
      '',
      item.note,
      '',
      `${t('定位引用')}：${item.anchor.start} · ${item.id}`,
      '',
    );
    if (item.resolved) lines.push(t('已解决'), '');
    for (const reply of item.replies ?? [])
      lines.push(`### ${t('回复批注')}`, '', reply.text, '');
  }
  for (const mark of marks.filter((mark) => mark.documentId === doc.id))
    lines.push(
      `## ${t('书签')} · ${mark.heading}`,
      '',
      `${mark.percent}%`,
      '',
      mark.note,
      '',
    );
  return lines.join('\n');
}
export function downloadExport(content: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
