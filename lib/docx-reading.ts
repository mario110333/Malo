import { inspectDocx, type DocxBlock, type DocxDiagnostic, type DocxInline, type DocxInspection, type DocxParagraph, type DocxRevision } from './docx-intake';
import { checkedReflowImage, type ReflowImage, type ReflowReadingSession } from './html-intake';
import { htmlReadingPosition, resolveHtmlPosition, parseSafeHtml, type HtmlReadingPosition, type HtmlTextSegment } from './html-reader-content';
import type { SourceVersion } from './document-intelligence';

export const DOCX_READING_PARSER_VERSION = 'docx-reflow-v1';

export type DocxParagraphAnchor = Readonly<{ part: string; paragraphPath: string; from: number; to: number; nodeId: string }>;
/** Reading progress uses the shared canonical whole-story position, never a second state model. */
export type DocxReadingPosition = HtmlReadingPosition;
export type DocxVerifiedImage = Readonly<{ byteVersion: string; width: number; height: number }>;
export type DocxReading = Readonly<{
  /** The exact selected source Blob; no regenerated DOCX or copied export artifact. */
  original: Blob;
  /** One positive record per decoded raster hash, including its checked geometry. */
  verifiedImageVersions: readonly DocxVerifiedImage[];
  inspection: DocxInspection; session: ReflowReadingSession; anchors: readonly DocxParagraphAnchor[];
  diagnostics: readonly DocxDiagnostic[]; name: string;
}>;
export type DocxSourceAnchor = Readonly<{
  source: SourceVersion; storyPart: string; paragraphPath: string; textUnit: 'utf16'; basis: 'reflow-normalized';
  from: number; to: number; quote: string; canonicalFrom: number; canonicalTo: number;
}>;
const revisionLabel: Record<string, string> = { ins: '插入', del: '删除', moveFrom: '移出', moveTo: '移入', cellIns: '插入单元格', cellDel: '删除单元格' };
const revisionTag = (kind: string) => ['del', 'moveFrom', 'cellDel'].includes(kind) ? 'del' : ['ins', 'moveTo', 'cellIns'].includes(kind) ? 'ins' : 'span';

/** Exact DOCX package -> trusted content DOM -> shared safe canonical text map.
 * No Markdown, export preview, generated HTML source identity, or original-page claim. */
export async function openDocxReading(bytes: Blob, options: { sourceId: string; name?: string; signal?: AbortSignal }): Promise<DocxReading> {
  options.signal?.throwIfAborted();
  if (!options.sourceId || options.sourceId.length > 200 || (options.name?.length ?? 0) > 1000) throw new Error('invalid-docx-reading-source');
  const inspection = await inspectDocx(bytes, { signal: options.signal, auditQuickPreview: true });
  const source: SourceVersion = { sourceId: options.sourceId, ...inspection.source };
  const diagnostics: DocxDiagnostic[] = [...inspection.diagnostics], reported = new Set<string>();
  const report = (code: string, detail: string) => { if (!reported.has(code)) { reported.add(code); diagnostics.push({ code, severity: 'warning', detail }); } };
  report('reflow-formatting-limited', '此内容视图保留段落、标题与表格顺序；原字体、字号、粗斜体、列表编号和页面排版尚未恢复。');
  const available = new Map<string, { path: string; image: ReflowImage }>();
  const verifiedImageVersions = new Map<string, DocxVerifiedImage>();
  const neededImages = new Set(inspection.paragraphs.flatMap(paragraph => paragraph.inlines.flatMap(item => item.kind === 'image' && item.resourceId ? [item.resourceId] : [])));
  let imageIndex = 0;
  for (const image of inspection.images) {
    if (!neededImages.has(image.id)) continue;
    options.signal?.throwIfAborted();
    if (image.mediaType === 'image/gif') { report('reflow-gif-placeholder', 'GIF当前显示图片占位，未按静态栅格直接开放。'); continue; }
    try {
      const checked = await checkedReflowImage(image.bytes, options.signal);
      if (checked.byteVersion !== image.byteVersion) throw new Error('docx-reading-image-changed');
      verifiedImageVersions.set(checked.byteVersion, Object.freeze({ byteVersion: checked.byteVersion, width: checked.width, height: checked.height }));
      available.set(image.id, { path: `docx-images/image-${imageIndex++}.${checked.mediaType.split('/')[1]}`, image: { bytes: checked.bytes, width: checked.width, height: checked.height } });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof Error && error.message === 'docx-reading-image-changed') throw error;
      report('reflow-image-unavailable', '部分内嵌图片未通过解码／像素预算检查，已保留占位；不会补读外部资源。');
    }
  }
  // Image src attributes are assembled in a document with no browsing context.
  // Even a detached img in the live document could otherwise start a relative request.
  const owner = document.implementation.createHTMLDocument('');
  const root = owner.createElement('div'), title = owner.createElement('title');
  title.textContent = options.name ?? 'DOCX资料'; root.append(title);
  const sourceParagraphs: DocxParagraph[] = [];
  const text = (value: string) => owner.createTextNode(value);
  const placeholder = (value: string, description: string) => { const node = owner.createElement('span'); node.textContent = value; node.title = description; return node; };
  function marked(parent: Element, marks: readonly DocxRevision[]) {
    let container = parent;
    for (const mark of marks) {
      const element = owner.createElement(revisionTag(mark.kind)), label = revisionLabel[mark.kind] ?? '属性修订';
      element.title = `${label}${mark.author ? ' · ' + mark.author : ''}${mark.date ? ' · ' + mark.date : ''}`;
      element.append(text(`〔${label}〕`)); container.append(element); container = element;
    }
    return container;
  }
  function inline(parent: Element, item: DocxInline) {
    switch (item.kind) {
      case 'text': case 'tab': parent.append(text(item.text)); break;
      case 'break': parent.append(owner.createElement('br')); break;
      case 'formula':
        parent.append(placeholder('〔原生公式，暂未渲染〕', '原始OMML已保留；此处不是公式视觉结果。'));
        report('reflow-formula-placeholder', '原生公式当前显示占位，原OMML保留在来源检查结果；未把线性数学文字当成公式渲染。'); break;
      case 'image': {
        const resource = item.resourceId && available.get(item.resourceId);
        if (resource) { const image = owner.createElement('img'); image.src = resource.path; image.alt = item.alt; parent.append(image); }
        else { parent.append(placeholder(`〔图片${item.alt ? '：' + item.alt : ''}，暂不可显示〕`, '资源缺失、不支持或未通过解码预算；不请求外部资源。')); report('reflow-image-placeholder', '部分图片仅显示替代文字与占位。'); }
        break;
      }
      case 'reference': {
        const kind = item.referenceKind === 'footnote' ? '脚注' : item.referenceKind === 'endnote' ? '尾注' : '批注';
        parent.append(placeholder(`〔${kind}${item.referenceId}〕`, `${kind}已独立保留，当前尚未开放跳转。`));
        report('reflow-note-navigation-unavailable', '脚注、尾注和批注独立保留，当前尚未开放往返跳转；未混入正文。'); break;
      }
      case 'retained':
        if (item.feature === 'txbxContent' || item.feature === 'alternate-content') {
          parent.append(placeholder(`〔${item.feature === 'txbxContent' ? '文本框文字' : '替代内容'}〕${item.text}`, '只读重排的可观察文字，原对象版式未恢复。'));
        } else parent.append(placeholder('〔保留对象，暂未呈现〕', '原对象XML已保留，当前未执行或呈现。'));
        report('reflow-retained-object', '部分对象只提取可观察文字或显示占位，原XML保留，未恢复原布局。'); break;
      case 'link-start':
        report('reflow-hyperlink-unavailable', 'DOCX超链接当前仅保留文字与关系，未开放跳转。'); break;
      case 'marker': case 'link-end': break;
    }
  }
  function blocks(parent: Element, content: readonly DocxBlock[]) {
    for (const block of content) {
      options.signal?.throwIfAborted();
      if (block.kind === 'paragraph') {
        const element = owner.createElement(block.headingLevel === undefined ? 'p' : `h${Math.min(6, block.headingLevel)}`);
        if ((block.headingLevel ?? 0) > 6) report('reflow-heading-level-limited', '源文档第7—9级标题在本重排视图中按第6级显示，原级别仍留在来源结构。');
        sourceParagraphs.push(block); element.id = 'docx-paragraph-' + sourceParagraphs.length;
        let group = '', container: Element = element;
        for (const item of block.inlines) {
          // Group adjacent runs so a revision is visibly labelled once per contiguous span.
          const key = JSON.stringify(item.revisions);
          if (key !== group) { container = marked(element, item.revisions); group = key; }
          inline(container, item);
        }
        parent.append(element);
      } else {
        const table = owner.createElement('table'), body = owner.createElement('tbody'); table.append(body);
        for (const row of block.rows) {
          const tr = owner.createElement('tr'); body.append(tr);
          for (const cell of row.cells) {
            const td = owner.createElement('td'); tr.append(td);
            if (cell.gridSpan > 1) td.colSpan = Math.min(9999, cell.gridSpan);
            if (cell.verticalMerge) { td.title = '原表含纵向合并；当前按保留单元格重排。'; report('reflow-table-merge-limited', '纵向合并仅保留单元格内容与声明，当前未恢复合并网格或跨页布局。'); }
            blocks(td, cell.blocks);
          }
        }
        parent.append(table);
      }
    }
  }
  blocks(root, inspection.blocks);
  const content = parseSafeHtml(root.innerHTML, { chapterId: inspection.mainPart, signal: options.signal });
  const images = new Map<string, ReflowImage>(), byPath = new Map([...available.values()].map(value => [value.path, value.image]));
  for (const reference of content.resources) { const image = reference.path && byPath.get(reference.path); if (image) images.set(reference.key, image); }
  const byNode = new WeakMap<Node, HtmlTextSegment>(), walker = document.createTreeWalker(content.fragment, NodeFilter.SHOW_TEXT);
  let node: Node | null, index = 0;
  while ((node = walker.nextNode())) byNode.set(node, content.segments[index++]);
  const paragraphs = Array.from(content.fragment.querySelectorAll<HTMLElement>('p,h1,h2,h3,h4,h5,h6'));
  if (paragraphs.length !== sourceParagraphs.length) throw new Error('docx-reflow-structure-mismatch');
  const anchors: DocxParagraphAnchor[] = [];
  for (let index = 0; index < paragraphs.length; index++) {
    const paragraph = paragraphs[index], source = sourceParagraphs[index], textNodes = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    let first: HtmlTextSegment | undefined, last: HtmlTextSegment | undefined;
    while ((node = textNodes.nextNode())) { const segment = byNode.get(node); if (segment) { first ??= segment; last = segment; } }
    // Empty/image-only paragraphs have no text caret; do not invent a persisted offset for them.
    if (first && last) anchors.push(Object.freeze({ part: source.part, paragraphPath: source.path, from: first.from, to: last.to, nodeId: paragraph.dataset.maloNode! }));
  }
  if (inspection.stories.some(value => value.kind !== 'main')) report('reflow-auxiliary-stories-unavailable', '页眉脚、脚尾注与批注故事已独立提取；本视图仅显示主文，辅助内容阅读／跳转尚未开放。');
  options.signal?.throwIfAborted();
  return Object.freeze({ original: bytes, verifiedImageVersions: Object.freeze([...verifiedImageVersions.values()]), inspection, session: { source: Object.freeze(source), content, images }, anchors: Object.freeze(anchors), diagnostics: Object.freeze(diagnostics), name: options.name ?? 'DOCX资料' });
}

export function docxReadingPosition(reading: DocxReading, utf16Offset: number): DocxReadingPosition {
  return htmlReadingPosition(reading.session.content, reading.session.source.byteVersion, utf16Offset);
}
export function resolveDocxReadingPosition(reading: DocxReading, position: DocxReadingPosition): number | null {
  return resolveHtmlPosition(reading.session.content, reading.session.source.byteVersion, position);
}
/** Source evidence maps from canonical ranges; it does not pretend to be an original OOXML text offset. */
export function docxSourceAnchors(reading: DocxReading, from: number, to = from): readonly DocxSourceAnchor[] | null {
  const { content, source } = reading.session;
  try { htmlReadingPosition(content, source.byteVersion, from); htmlReadingPosition(content, source.byteVersion, to); } catch { return null; }
  if (to < from) return null;
  const matches = reading.anchors.filter(anchor => from === to ? anchor.from <= from && anchor.to >= from : anchor.from < to && anchor.to > from);
  if (!matches.length) return null;
  return matches.map(anchor => {
    const start = Math.max(from, anchor.from), end = Math.min(to, anchor.to);
    return Object.freeze({ source: { ...source }, storyPart: anchor.part, paragraphPath: anchor.paragraphPath, textUnit: 'utf16' as const, basis: 'reflow-normalized' as const,
      from: start - anchor.from, to: end - anchor.from, quote: content.text.slice(start, end), canonicalFrom: start, canonicalTo: end });
  });
}
