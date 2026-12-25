import {
  AlignmentType, Bookmark, BorderStyle, Document, ExternalHyperlink, Footer,
  FootnoteReferenceRun, Header, HeadingLevel, ImageRun, InternalHyperlink, LevelFormat,
  Packer, PageNumber, Paragraph, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
  type FileChild, type ILevelsOptions, type IRunOptions, type ParagraphChild,
} from 'docx';
import type { ReaderDocument } from './documents';
import { textDocumentFormat } from './document-text-kind';
import { documentAssetRoot, readOnlyDocumentSource } from './document-association';
import { renderDocument } from './markdown';
import { renderMermaid } from './mermaid-renderer';
import { MissingExportResources, paperDimensions, type ExportOptions, type ExportPreparation } from './document-export';
import { linkedImageData } from './export-linked-image';
import type { FileBridge } from './native-files';
import type { ExportResourceIssue } from './export-resource-issue';
import { docxMath, DocxFormulaError } from './docx-math';
import type { DraftResource } from './structured-draft-store';

export type DocxArtifact = Readonly<{ bytes: Blob; byteVersion: string; byteLength: number; diagnostics?: readonly { code: 'structured-draft-reflow' | 'structured-unreviewed'; blockIds: readonly string[] }[] }>;
export type DocxPreparation = ExportPreparation & { structuredResources?: readonly DraftResource[] };
export const DOCX_ENGINE = 'malo-md-docx-1/docx-9.6.1';
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_BYTES = 32 * 1024 * 1024, MAX_IMAGE = 20 * 1024 * 1024;
const mm = (value: number) => Math.round(value * 1440 / 25.4);

async function readResource(reference: string, origin:string|undefined, bridge?: FileBridge, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const source=await linkedImageData(reference,origin,bridge,signal);
  if (source.length > MAX_IMAGE * 1.4) throw new Error('图片超过容量');
  const response = await fetch(source, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
  if (!response.ok || !response.body) throw new Error('图片无法读取');
  const reader = response.body.getReader(), chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      if ((length += chunk.value.length) > MAX_IMAGE) throw new Error('图片超过容量');
      chunks.push(chunk.value as Uint8Array<ArrayBuffer>);
    }
  } finally { await reader.cancel(); }
  return new Blob(chunks, { type: response.headers.get('content-type') ?? '' });
}

async function pngImage(bytes: Blob, width: number, height: number, alt: string, signal?: AbortSignal): Promise<ImageRun> {
  const url = URL.createObjectURL(bytes), image = new Image();
  try {
    image.src = url; await image.decode(); signal?.throwIfAborted();
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('图片尺寸超出范围');
    const scale = Math.min(1, width / image.naturalWidth, height / image.naturalHeight);
    const w = Math.max(1, image.naturalWidth * scale), h = Math.max(1, image.naturalHeight * scale);
    const canvas = document.createElement('canvas'); canvas.width = Math.ceil(w * 2); canvas.height = Math.ceil(h * 2);
    const context = canvas.getContext('2d'); if (!context) throw new Error('无法绘制图片');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('无法生成PNG图片')), 'image/png'));
    if (png.size > MAX_IMAGE) throw new Error('图片超过容量');
    signal?.throwIfAborted();
    return new ImageRun({ type: 'png', data: new Uint8Array(await png.arrayBuffer()), transformation: { width: w, height: h }, altText: { title: alt, description: alt, name: alt || '图片' } });
  } finally { image.src = ''; URL.revokeObjectURL(url); }
}

/** Product parser → native Word structure and immutable bytes, with no target-file effects. */
export async function generateDocx(doc: ReaderDocument, options: ExportOptions & { fontSize: number }, bridge?: FileBridge, preparation: DocxPreparation = {}): Promise<DocxArtifact> {
  const { signal, onProgress, onResource, onMissingResource } = preparation;
  signal?.throwIfAborted();
  if (doc.structured) {
    const captured = structuredClone(doc);
    const capturedOptions = { ...options };
    const fixed = { ...preparation, structuredResources: preparation.structuredResources?.map(resource => ({ ...resource, bytes: new Blob([resource.bytes], { type: resource.mediaType }) })) };
    const { generateStructuredDocx } = await import('./structured-docx');
    return generateStructuredDocx(captured, capturedOptions, fixed, pngImage);
  }
  const source = doc.draft ?? doc.content;
  if (source.length > 8 * 1024 * 1024) throw new Error('export-content-limit');
  onProgress?.('正在生成Word结构…');
  const issues: ExportResourceIssue[] = [];
  const plainText = textDocumentFormat(doc) === 'text';
  const parsed = new DOMParser().parseFromString(plainText ? '' : renderDocument(source, documentAssetRoot(doc), false, false, issues).html, 'text/html');
  if (plainText) {
    for (const line of source.split(/\r\n|\r|\n/)) { const p = parsed.createElement('p'); p.textContent = line; parsed.body.append(p); }
  }
  const lineOf = (node: Element) => Number(node.closest('[data-source-line]')?.getAttribute('data-source-line')) || undefined;
  const badMath = parsed.querySelector('.math-error');
  if (badMath) {
    const error = new DocxFormulaError(badMath.textContent ?? '', '公式语法有误或含不支持的命令', lineOf(badMath));
    error.issue = issues.find(item => item.source === 'malo-formula:' + error.formula); throw error;
  }
  const {width,height} = paperDimensions(options.paper);
  const contentWidth = ((options.landscape ? height : width) - 2 * options.margin) * 96 / 25.4;
  const contentHeight = ((options.landscape ? width : height) - 2 * options.margin) * 96 / 25.4;
  const images = new Map<Element, ImageRun>(), captured = new Map<string, Blob>(), missing: string[] = [];
  let ordinal = 0;
  for (const node of parsed.querySelectorAll('img, .mermaid-block')) {
    signal?.throwIfAborted(); onProgress?.('正在准备Word图片与图表…');
    const diagram = node.classList.contains('mermaid-block');
    const blocked = node.hasAttribute('data-image-restricted');
    const source = diagram ? 'malo-diagram:' + ordinal++ : node.getAttribute(blocked ? 'data-markdown-image' : 'src') ?? '';
    const identity = source.startsWith('data:') || !source ? 'malo-image:' + ordinal++ : source;
    let bytes: Blob;
    try {
      if (blocked) throw new Error('unavailable-image-source');
      bytes = captured.get(source) ?? (diagram ? new Blob([(await renderMermaid(node.querySelector('code')?.textContent ?? '', false)).svg], { type: 'image/svg+xml' }) : await readResource(source, preparation.assetSource ?? readOnlyDocumentSource(doc).filePath, bridge, signal));
      const cell = node.closest('table'), columns = cell?.querySelector('tr')?.children.length ?? 1;
      images.set(node, await pngImage(bytes, contentWidth / columns, contentHeight * .8, diagram ? 'Mermaid流程图（图形）' : node.getAttribute('alt') ?? '', signal));
    } catch {
      signal?.throwIfAborted();
      if (!options.ignoreMissing || diagram) { missing.push(source); continue; }
      const p = parsed.createElement('p'); p.textContent = `图片加载失败：${node.getAttribute('alt') ?? source}`; node.replaceWith(p);
      onMissingResource?.('image', identity); continue;
    }
    if (!captured.has(source)) { await onResource?.(diagram ? 'diagram' : 'image', identity, bytes); captured.set(source, bytes); }
  }
  if (missing.length) throw new MissingExportResources([...new Set(missing)], 'Word图片或图表无法嵌入，请返回修复。', missing.map(source => issues.find(item => item.source === source) ?? { source, locations: [] }));
  const bookmarks = new Map(Array.from(parsed.querySelectorAll('[id]')).map((node, i) => [node.id, 'malo_' + i]));
  const footnotes: Record<string, { children: Paragraph[] }> = {};
  const numbering: { reference: string; levels: ILevelsOptions[] }[] = [];
  const notes = new Map(Array.from(parsed.querySelectorAll('.footnote-item')).map((node, index) => [node.id, index + 1]));
  type Format = Pick<IRunOptions, 'bold' | 'italics' | 'strike' | 'font' | 'style'>;
  async function inline(parent: Node, format: Format = {}): Promise<ParagraphChild[]> {
    const result: ParagraphChild[] = [];
    for (const node of Array.from(parent.childNodes)) {
      signal?.throwIfAborted();
      if (node.nodeType === Node.TEXT_NODE) { if (node.textContent) result.push(new TextRun({ text: node.textContent, ...format })); continue; }
      if (!(node instanceof Element)) continue;
      const tag = node.tagName.toLowerCase();
      if (node.classList.contains('footnote-backref')) continue;
      if (images.has(node)) { result.push(images.get(node)!); continue; }
      if (tag === 'br') { result.push(new TextRun({ break: 1 })); continue; }
      if (tag === 'input' && node.classList.contains('task-checkbox')) { result.push(new TextRun(node.hasAttribute('checked') ? '☑ ' : '☐ ')); continue; }
      if (node.classList.contains('katex')) {
        const math = node.querySelector('math'); if (!math) throw new DocxFormulaError(node.textContent ?? '', '公式缺少MathML', lineOf(node));
        try { result.push(docxMath(math, lineOf(node))); }
        catch (error) { if (error instanceof DocxFormulaError) error.issue = issues.find(item => item.source === 'malo-formula:' + error.formula); throw error; }
        continue;
      }
      if (node.classList.contains('footnote-ref')) {
        const id = node.querySelector('a')?.getAttribute('href')?.slice(1), number = id && notes.get(id);
        if (!number) throw new Error('脚注引用失配');
        result.push(new FootnoteReferenceRun(number)); continue;
      }
      if (tag === 'a') {
        const link = node.getAttribute('href') ?? '', children = await inline(node, format);
        if (link.startsWith('#') && bookmarks.has(link.slice(1))) result.push(new InternalHyperlink({ anchor: bookmarks.get(link.slice(1))!, children }));
        else if (link && !link.startsWith('#')) result.push(new ExternalHyperlink({ link, children }));
        else result.push(...children);
        continue;
      }
      result.push(...await inline(node, { ...format, ...(tag === 'strong' ? { bold: true } : {}), ...(tag === 'em' ? { italics: true } : {}), ...(tag === 's' ? { strike: true } : {}), ...(tag === 'code' ? { font: 'Consolas' } : {}) }));
    }
    return result;
  }
  type List = { reference: string; level: number };
  async function blocks(parent: Element, list?: List, quote = false): Promise<FileChild[]> {
    const output: FileChild[] = [];
    // markdown-it's tight lists contain inline DOM directly under <li>.
    if (parent.tagName === 'LI') {
      const loose = Array.from(parent.childNodes).filter(node => node.nodeType === Node.TEXT_NODE || node instanceof Element && !['P', 'UL', 'OL', 'DIV', 'BLOCKQUOTE', 'TABLE', 'PRE'].includes(node.tagName));
      if (loose.some(node => node.textContent?.trim() || node instanceof Element && ['IMG', 'INPUT'].includes(node.tagName))) {
        const paragraph = parsed.createElement('p'); parent.prepend(paragraph); loose.forEach(node => paragraph.append(node));
      }
    }
    for (const node of Array.from(parent.children)) {
      signal?.throwIfAborted();
      const tag = node.tagName.toLowerCase();
      if (node.classList.contains('footnotes') || node.classList.contains('footnotes-sep') || node.classList.contains('footnote-backref')) continue;
      if (tag === 'ul' || tag === 'ol') {
        const level = list ? list.level + 1 : 0; if (level > 8) throw new Error('Word列表超过9层');
        const reference = 'list_' + numbering.length;
        numbering.push({ reference, levels: Array.from({ length: 9 }, (_, level) => ({ level, format: tag === 'ol' ? LevelFormat.DECIMAL : LevelFormat.BULLET, text: tag === 'ol' ? `%${level + 1}.` : '•', start: Number(node.getAttribute('start')) || 1, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 240 } } } })) });
        for (const item of Array.from(node.children)) output.push(...await blocks(item, { reference, level }, quote));
        continue;
      }
      if (tag === 'table') {
        const rows = Array.from(node.querySelectorAll(':scope > thead > tr, :scope > tbody > tr, :scope > tr'));
        const columns = rows[0]?.children.length ?? 1;
        output.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
          columnWidths: Array.from({ length: columns }, () => Math.floor(contentWidth * 15 / columns)),
          rows: await Promise.all(rows.map(async row => new TableRow({ tableHeader: row.parentElement?.tagName === 'THEAD', cantSplit: false,
            children: await Promise.all(Array.from(row.children).map(async cell => new TableCell({ width: { size: 100 / columns, type: WidthType.PERCENTAGE }, margins: { top: 80, bottom: 80, left: 100, right: 100 },
              shading: cell.tagName === 'TH' ? { fill: 'F1F3F5' } : undefined,
              children: [new Paragraph({ children: await inline(cell, cell.tagName === 'TH' ? { bold: true } : {}), spacing: { after: 0 } })],
            }))) }))),
        })); continue;
      }
      if (['div', 'section', 'blockquote', 'details', 'figure'].includes(tag) && !node.classList.contains('math-block') && !images.has(node)) {
        output.push(...await blocks(node, list, quote || tag === 'blockquote')); continue;
      }
      if (tag === 'pre') {
        for (const line of (node.textContent ?? '').replace(/\n$/, '').split('\n')) output.push(new Paragraph({ style: 'MaloCode', children: [new TextRun({ text: line, font: 'Consolas', size: 18 })], spacing: { after: 0 }, shading: { fill: 'F3F5F6' } }));
        continue;
      }
      let children = images.has(node) ? [images.get(node)!] : await inline(node);
      const bookmark = bookmarks.get(node.id); if (bookmark) children = [new Bookmark({ id: bookmark, children })];
      const heading = /^h[1-6]$/.test(tag) ? Object.values(HeadingLevel)[Number(tag[1]) - 1] : undefined;
      output.push(new Paragraph({ children, heading, keepNext: !!heading,
        numbering: list && !output.some(item => item instanceof Paragraph) ? { reference: list.reference, level: list.level } : undefined,
        indent: quote ? { left: 360 } : undefined,
        alignment: node.classList.contains('math-block') || images.has(node) ? AlignmentType.CENTER : undefined,
        border: tag === 'hr' ? { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'B0B0B0' } } : undefined,
        spacing: { after: 120 },
      }));
    }
    return output;
  }
  for (const node of parsed.querySelectorAll('.footnote-item')) {
    const content = await blocks(node);
    if (content.some(item => !(item instanceof Paragraph))) throw new Error('脚注内的表格暂不支持Word输出，请返回修复。');
    footnotes[String(notes.get(node.id)!)] = { children: content as Paragraph[] };
  }
  const children = await blocks(parsed.body);

  const document = new Document({ creator: 'Malo', title: doc.name, description: DOCX_ENGINE,
    styles: { default: { document: { run: { font: { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '宋体' }, size: options.fontSize * 2, color: '20252B' }, paragraph: { spacing: { line: 300, after: 120 } } } },
      paragraphStyles: [...[1, 2, 3, 4, 5, 6].map(level => ({ id: 'Heading' + level, name: 'Heading ' + level, basedOn: 'Normal', next: 'Normal', run: { bold: true, color: '20252B', size: [36, 30, 26, 24, 22, 22][level - 1] }, paragraph: { keepNext: true, spacing: { before: 200, after: 100 }, outlineLevel: level - 1 } })), { id: 'MaloCode', name: 'Code', basedOn: 'Normal', run: { font: 'Consolas', size: 18 }, paragraph: { spacing: { after: 0, line: 240 } } }] },
    numbering: { config: numbering }, footnotes,
    sections: [{ properties: { page: { size: { width: mm(width), height: mm(height), orientation: options.landscape ? 'landscape' : 'portrait' }, margin: { top: mm(options.margin), bottom: mm(options.margin), left: mm(options.margin), right: mm(options.margin) } } },
      headers: options.headerFooter ? { default: new Header({ children: [new Paragraph({ text: doc.name, style: 'Header' })] }) } : undefined,
      footers: options.pageNumbers || options.headerFooter || options.footerText ? { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [...(options.footerText ? [new TextRun(options.footerText+'  ')] : []), ...(options.headerFooter ? [new TextRun('Malo · ' + doc.name + '  ')] : []), ...(options.pageNumbers ? [new TextRun({ children: [PageNumber.CURRENT] })] : [])] })] }) } : undefined,
      children: children.length ? children : [new Paragraph('')],
    }],
  });
  onProgress?.('正在封装DOCX…');
  const bytes = await Packer.toBlob(document); signal?.throwIfAborted();
  if (bytes.size > MAX_BYTES) throw new Error('export-content-limit');
  const version = await crypto.subtle.digest('SHA-256', await bytes.arrayBuffer()); signal?.throwIfAborted();
  return Object.freeze({ bytes: new Blob([bytes], { type: MIME }), byteLength: bytes.size, byteVersion: Array.from(new Uint8Array(version), byte => byte.toString(16).padStart(2, '0')).join('') });
}
