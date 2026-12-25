import {
  AlignmentType, Bookmark, Document, Footer, Header, HeadingLevel, LevelFormat,
  Packer, PageNumber, Paragraph, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
  type FileChild, type ImageRun, type ILevelsOptions,
} from 'docx';
import katex from 'katex';
import type { ReaderDocument } from './documents';
import type { SourceLocation, StructuredBlock } from './document-intelligence';
import { validateDraftRecord, checkedDraftResource } from './structured-draft-store';
import { MissingExportResources, paperDimensions, type ExportOptions } from './document-export';
import type { ExportResourceIssue } from './export-resource-issue';
import type { DocxArtifact, DocxPreparation } from './document-docx';
import { docxMath, DocxFormulaError } from './docx-math';

export type StructuredDocxIssue = ExportResourceIssue & { structured: { materialId: string; blockId: string; sources: SourceLocation[] } };
export class StructuredDocxError extends Error {
  readonly issue: StructuredDocxIssue;
  readonly sources: SourceLocation[];
  constructor(readonly materialId: string, readonly blockId: string, readonly reason: string, sources: SourceLocation[], source = 'malo-structured-block:' + encodeURIComponent(blockId)) {
    super(`结构稿对象「${blockId}」无法导出Word：${reason}`);
    this.name = 'StructuredDocxError'; this.sources = structuredClone(sources);
    this.issue = { source, locations: [], structured: { materialId, blockId, sources: this.sources } };
  }
}

type PrepareImage = (bytes: Blob, width: number, height: number, alt: string, signal?: AbortSignal) => Promise<ImageRun>;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024;
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ENGINE = 'malo-structured-docx-1/docx-9.6.1';
const mm = (value: number) => Math.round(value * 1440 / 25.4);

/** Map the captured structured objects directly. Never serialize through Markdown. */
export async function generateStructuredDocx(doc: ReaderDocument, options: ExportOptions & { fontSize: number }, preparation: DocxPreparation, prepareImage: PrepareImage): Promise<DocxArtifact> {
  const { signal, onProgress, onResource } = preparation;
  signal?.throwIfAborted();
  // Capture synchronously before resource hashing/decoding yields to editing.
  const record = structuredClone(doc.structured);
  validateDraftRecord(record);
  if (record.materialId !== doc.id) throw new Error('structured-library-target-changed');
  const snapshot = record.working ?? record.saved!;
  if (JSON.stringify(snapshot).length > 8 * 1024 * 1024) throw new Error('export-content-limit');
  const resources = new Map((preparation.structuredResources ?? []).map(resource => [resource.id, { ...resource }]));
  if (resources.size !== (preparation.structuredResources?.length ?? 0)) throw new Error('duplicate-draft-resource');
  const {width,height} = paperDimensions(options.paper);
  const contentWidth = ((options.landscape ? height : width) - 2 * options.margin) * 96 / 25.4;
  const contentHeight = ((options.landscape ? width : height) - 2 * options.margin) * 96 / 25.4;
  if (contentWidth <= 0 || contentHeight <= 0) throw new Error('invalid-export-parameters');
  const numbering: { reference: string; levels: ILevelsOptions[] }[] = [];
  const imageBytes = new Map<string, Blob>();
  const sourceMap: { blockId: string; kind: StructuredBlock['kind']; sources: SourceLocation[]; review: StructuredBlock['review']; latex?: string; resourceId?: string; bookmark?: string }[] = [];
  const pendingReview: string[] = [], missing: StructuredDocxIssue[] = [];
  const issue = (block: StructuredBlock, reason: string, source?: string) => new StructuredDocxError(doc.id, block.id, reason, block.sources, source);
  let bookmark = 0;
  const paragraph = (block: StructuredBlock, children: ConstructorParameters<typeof Paragraph>[0]) => {
    const result = typeof children === 'string' ? { text: children } : children;
    const { text, ...rest } = result, anchor = 'malo_structured_' + bookmark++;
    sourceMap.find(item => item.blockId === block.id)!.bookmark = anchor;
    const runs = (text ?? '').split(/\r\n|\r|\n/).map((line, index) => new TextRun({ text: line, ...(index ? { break: 1 } : {}) }));
    return new Paragraph({ ...rest, children: [new Bookmark({ id: anchor, children: result.children ?? runs })] });
  };
  const numberingFor = (ordered: boolean) => {
    const reference = 'structured_list_' + numbering.length;
    numbering.push({ reference, levels: Array.from({ length: 9 }, (_, level) => ({ level, format: ordered ? LevelFormat.DECIMAL : LevelFormat.BULLET,
      text: ordered ? `%${level + 1}.` : '•', alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 240 } } } })) });
    return reference;
  };
  async function blocks(values: StructuredBlock[], availableWidth: number): Promise<FileChild[]> {
    const output: FileChild[] = [];
    let list: { ordered: boolean; reference: string } | undefined;
    for (const block of values) {
      signal?.throwIfAborted();
      sourceMap.push({ blockId: block.id, kind: block.kind, sources: block.sources, review: block.review,
        ...(block.kind === 'formula' ? { latex: block.latex } : {}), ...(block.kind === 'image' ? { resourceId: block.resourceId } : {}) });
      if (block.review !== 'reviewed') pendingReview.push(block.id);
      if (block.kind !== 'list-item') list = undefined;
      switch (block.kind) {
        case 'paragraph': output.push(paragraph(block, { text: block.text })); break;
        case 'heading': output.push(paragraph(block, { text: block.text, heading: Object.values(HeadingLevel)[block.level - 1], keepNext: true })); break;
        case 'list-item': {
          if (block.depth > 8) throw issue(block, 'Word列表最多支持9层，请调整此列表的层级。');
          if (!list || list.ordered !== block.ordered) list = { ordered: block.ordered, reference: numberingFor(block.ordered) };
          output.push(paragraph(block, { text: block.text, numbering: { reference: list.reference, level: block.depth } })); break;
        }
        case 'formula': {
          try {
            const html = katex.renderToString(block.latex, { displayMode: block.display, output: 'mathml', throwOnError: true, strict: 'error', trust: false, maxExpand: 1000 });
            const math = new DOMParser().parseFromString(html, 'text/html').querySelector('math');
            if (!math) throw new Error('公式缺少MathML');
            output.push(paragraph(block, { children: [docxMath(math)], alignment: block.display ? AlignmentType.CENTER : AlignmentType.LEFT }));
          } catch (error) {
            signal?.throwIfAborted();
            throw issue(block, error instanceof DocxFormulaError ? error.reason : error instanceof Error ? error.message : '公式无法转换', 'malo-formula:' + block.latex);
          }
          break;
        }
        case 'image': {
          const identity = 'malo-structured-resource:' + encodeURIComponent(block.resourceId);
          let bytes = imageBytes.get(block.resourceId);
          try {
            if (!bytes) {
              const resource = resources.get(block.resourceId);
              if (!resource || !snapshot.resourceIds.includes(resource.id)) throw new Error('图片资源未留存');
              if (resource.role !== 'owned' || !resource.mediaType.startsWith('image/')) throw new Error('资源不是校订稿图片');
              const checked = await checkedDraftResource(resource, MAX_IMAGE); signal?.throwIfAborted();
              bytes = new Blob([await checked.bytes.arrayBuffer()], { type: checked.mediaType });
              signal?.throwIfAborted(); imageBytes.set(resource.id, bytes);
              await onResource?.('image', identity, bytes);
            }
            const image = await prepareImage(bytes, Math.max(1, availableWidth - 14), contentHeight * .8, block.caption, signal);
            output.push(paragraph(block, { children: [image], alignment: AlignmentType.CENTER }));
            if (block.caption) output.push(new Paragraph({ text: block.caption, alignment: AlignmentType.CENTER }));
          } catch (error) {
            signal?.throwIfAborted();
            // A broken owned reference/hash cannot be accepted as a missing external image.
            if (imageBytes.has(block.resourceId)) throw issue(block, error instanceof Error ? error.message : '图片无法嵌入', identity);
            missing.push(issue(block, error instanceof Error ? error.message : '图片资源无法读取', identity).issue);
          }
          break;
        }
        case 'table': {
          const rows: TableRow[] = [];
          // docx creates vertical continuation cells from rowSpan; only origin cells belong here.
          for (let row = 0; row < block.rows; row++) {
            const cells: TableCell[] = [];
            for (const cell of block.cells.filter(cell => cell.row === row).sort((a, b) => a.column - b.column)) {
              const children = await blocks(cell.blocks, availableWidth * cell.columnSpan / block.columns);
              // Word requires a final paragraph after any nested table, including empty cells.
              if (!children.length || children.at(-1) instanceof Table) children.push(new Paragraph(''));
              cells.push(new TableCell({ columnSpan: cell.columnSpan, rowSpan: cell.rowSpan,
                width: { size: 100 * cell.columnSpan / block.columns, type: WidthType.PERCENTAGE },
                margins: { top: 80, bottom: 80, left: 100, right: 100 }, children }));
            }
            rows.push(new TableRow({ children: cells, cantSplit: false }));
          }
          output.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
            columnWidths: Array.from({ length: block.columns }, () => Math.floor(availableWidth * 15 / block.columns)), rows }));
          break;
        }
      }
    }
    return output;
  }
  onProgress?.('正在生成结构稿Word对象…');
  const children = await blocks(snapshot.content.blocks, contentWidth);
  if (missing.length) throw new MissingExportResources(missing.map(item => item.source), '校订稿图片资源无法嵌入，请返回对应对象修复；不会省略后继续输出。', missing);
  signal?.throwIfAborted();
  const manifest = { schema: 1, engine: ENGINE, materialId: doc.id, draftId: record.id, revision: record.revision,
    state: record.working ? 'working' : 'saved', output: 'editable-reflow', sources: snapshot.sources,
    resources: [...imageBytes.keys()].map(id => { const resource = resources.get(id)!; return { id, role: resource.role, mediaType: resource.mediaType, byteVersion: resource.byteVersion, byteLength: resource.bytes.size }; }),
    blocks: sourceMap };
  const document = new Document({ creator: 'Malo', title: doc.name, description: ENGINE,
    customProperties: [{ name: 'MaloStructuredSource', value: JSON.stringify(manifest) }],
    styles: { default: { document: { run: { font: { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: '宋体' }, size: options.fontSize * 2, color: '20252B' }, paragraph: { spacing: { line: 300, after: 120 } } } },
      paragraphStyles: [1, 2, 3, 4, 5, 6].map(level => ({ id: 'Heading' + level, name: 'Heading ' + level, basedOn: 'Normal', next: 'Normal', run: { bold: true, color: '20252B', size: [36, 30, 26, 24, 22, 22][level - 1] }, paragraph: { keepNext: true, spacing: { before: 200, after: 100 }, outlineLevel: level - 1 } })) },
    numbering: { config: numbering },
    sections: [{ properties: { page: { size: { width: mm(width), height: mm(height), orientation: options.landscape ? 'landscape' : 'portrait' }, margin: { top: mm(options.margin), bottom: mm(options.margin), left: mm(options.margin), right: mm(options.margin) } } },
      headers: options.headerFooter ? { default: new Header({ children: [new Paragraph({ text: doc.name, style: 'Header' })] }) } : undefined,
      footers: options.pageNumbers || options.headerFooter || options.footerText ? { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [...(options.footerText ? [new TextRun(options.footerText+'  ')] : []), ...(options.headerFooter ? [new TextRun('Malo · ' + doc.name + '  ')] : []), ...(options.pageNumbers ? [new TextRun({ children: [PageNumber.CURRENT] })] : [])] })] }) } : undefined,
      children: children.length ? children : [new Paragraph('')],
    }],
  });
  onProgress?.('正在封装DOCX…');
  const bytes = await Packer.toBlob(document); signal?.throwIfAborted();
  if (bytes.size > MAX_BYTES) throw new Error('export-content-limit');
  const hash = await crypto.subtle.digest('SHA-256', await bytes.arrayBuffer()); signal?.throwIfAborted();
  return Object.freeze({ bytes: new Blob([bytes], { type: MIME }), byteLength: bytes.size,
    byteVersion: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''),
    diagnostics: [{ code: 'structured-draft-reflow' as const, blockIds: [] }, ...(pendingReview.length ? [{ code: 'structured-unreviewed' as const, blockIds: pendingReview }] : [])] });
}
