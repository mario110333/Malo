import type { ReaderDocument } from './documents';
import type { StructuredBlock } from './document-intelligence';
import { checkedDraftResource, validateDraftRecord, type DraftResource } from './structured-draft-store';
import type { ExportPreparation } from './document-export';
import type { ExportResourceIssue } from './export-resource-issue';

export class StructuredExportError extends Error {
  constructor(message: string, readonly issue: ExportResourceIssue) {
    super(message); this.name = 'StructuredExportError';
  }
}

export function structuredExportSummary(doc: ReaderDocument) {
  let tables = 0, unreviewed = 0, formulas = 0, images = 0;
  function visit(blocks: StructuredBlock[]) {
    for (const block of blocks) {
      if (block.review !== 'reviewed') unreviewed++;
      if (block.kind === 'formula') formulas++;
      if (block.kind === 'image') images++;
      if (block.kind === 'table') { tables++; for (const cell of block.cells) visit(cell.blocks); }
    }
  }
  const snapshot = doc.structured?.working ?? doc.structured?.saved;
  if (snapshot) visit(snapshot.content.blocks);
  return { tables, unreviewed, formulas, images };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const textHtml = (value: string) => escapeHtml(value).replace(/\r\n|\r|\n/g, '<br>');
// Escape literal text before adding Markdown syntax; never parse structured text as Markdown.
const textMarkdown = (value: string) => value.replace(/([\\`*_{}[\]<>()#+.!|~$-])/g, '\\$1').replace(/\r\n|\r|\n/g, '  \n');

/** Direct object conversion, using only the selected snapshot and checked owned resources. */
export async function structuredExportBody(doc: ReaderDocument, format: 'html' | 'markdown',
  resources: readonly DraftResource[], preparation: ExportPreparation = {}, htmlTables = false): Promise<string> {
  const { signal, onResource } = preparation;
  signal?.throwIfAborted();
  const record = structuredClone(doc.structured);
  validateDraftRecord(record);
  if (record.materialId !== doc.id) throw new Error('structured-library-target-changed');
  const snapshot = record.working ?? record.saved!;
  if (JSON.stringify(snapshot).length > 8 * 1024 * 1024) throw new Error('export-content-limit');
  const byId = new Map(resources.map(resource => [resource.id, { ...resource }]));
  if (byId.size !== resources.length) throw new Error('duplicate-draft-resource');
  const imageCache = new Map<string, string>();
  let resourceBytes = 0;
  function issue(block: StructuredBlock, message: string): StructuredExportError {
    return new StructuredExportError(message, { source: 'malo-structured-block:' + encodeURIComponent(block.id), locations: [],
      structured: { materialId: doc.id, blockId: block.id, sources: structuredClone(block.sources) } });
  }
  async function image(block: Extract<StructuredBlock, { kind: 'image' }>) {
    const cached = imageCache.get(block.resourceId); if (cached) return cached;
    let bytes: Blob;
    try {
      const resource = byId.get(block.resourceId);
      if (!resource || !snapshot.resourceIds.includes(resource.id) || resource.role !== 'owned' || !/^image\/(png|jpeg|gif|webp|bmp)$/.test(resource.mediaType)) throw new Error('图片资源不可用或格式不支持');
      const checked = await checkedDraftResource(resource, 20 * 1024 * 1024);
      signal?.throwIfAborted(); bytes = new Blob([checked.bytes], { type: resource.mediaType });
    } catch (error) {
      signal?.throwIfAborted(); throw issue(block, error instanceof Error ? error.message : '图片资源无法读取');
    }
    resourceBytes += bytes.size;
    if (resourceBytes > 32 * 1024 * 1024) throw new Error('export-resource-byte-limit');
    await onResource?.('image', 'malo-structured-resource:' + encodeURIComponent(block.resourceId), bytes);
    signal?.throwIfAborted();
    const data = new Uint8Array(await bytes.arrayBuffer());
    let binary = ''; for (let at = 0; at < data.length; at += 8192) binary += String.fromCharCode(...data.subarray(at, at + 8192));
    const url = 'data:' + byId.get(block.resourceId)!.mediaType + ';base64,' + btoa(binary);
    try { const probe = new Image(); probe.src = url; await probe.decode(); if (!probe.naturalWidth || !probe.naturalHeight || probe.naturalWidth * probe.naturalHeight > 40_000_000) throw new Error('image-size-limit'); }
    catch { signal?.throwIfAborted(); throw issue(block, '图片字节无法解码，请返回对应对象修复。'); }
    imageCache.set(block.resourceId, url); return url;
  }
  async function blocks(values: StructuredBlock[], mode: 'html' | 'markdown', sourceMath = false): Promise<string> {
    const result: string[] = [];
    let list: Extract<StructuredBlock, { kind: 'list-item' }>[] = [];
    function flushList() {
      let cursor = 0;
      function group(depth: number): string {
        const ordered = list[cursor].ordered, tag = ordered ? 'ol' : 'ul', items: string[] = [];
        while (cursor < list.length && list[cursor].depth === depth && list[cursor].ordered === ordered) {
          const item = list[cursor++]; let nested = '';
          while (cursor < list.length && list[cursor].depth > depth) {
            if (list[cursor].depth > depth + 1) throw issue(list[cursor], '列表跳过了中间层级，请调整此列表或改用Word。');
            nested += group(depth + 1);
          }
          items.push(`<li data-malo-block="${escapeHtml(item.id)}">${textHtml(item.text)}${nested}</li>`);
        }
        return `<${tag} data-malo-depth="${depth}">${items.join('')}</${tag}>`;
      }
      while (cursor < list.length) result.push(group(list[cursor].depth));
      list = [];
    }
    for (const block of values) {
      signal?.throwIfAborted();
      if (mode === 'html' && block.kind !== 'list-item') flushList();
      const anchor = ` data-malo-block="${escapeHtml(block.id)}"`;
      switch (block.kind) {
        case 'paragraph': result.push(mode === 'html' ? `<p${anchor}>${textHtml(block.text)}</p>` : textMarkdown(block.text)); break;
        case 'heading': result.push(mode === 'html' ? `<h${block.level}${anchor}>${textHtml(block.text)}</h${block.level}>` : '#'.repeat(block.level) + ' ' + textMarkdown(block.text)); break;
        case 'list-item':
          if (mode === 'html') {
            list.push(block);
          } else result.push('  '.repeat(block.depth) + (block.ordered ? '1. ' : '- ') + textMarkdown(block.text));
          break;
        case 'formula':
          if (mode === 'markdown') {
            if (/\$/.test(block.latex)) throw issue(block, '公式源含有Markdown分隔符，请修复或改用HTML、PDF或Word。');
            result.push(block.display ? '$$\n' + block.latex + '\n$$' : '$' + block.latex + '$');
          } else if (sourceMath) {
            result.push(`<code${anchor}>${textHtml(block.latex)}</code>`);
          } else {
            try {
              const { renderStructuredFormula } = await import('./structured-formula-renderer');
              result.push(`<div${anchor}>${renderStructuredFormula(block.latex, block.display)}</div>`);
            } catch (error) { throw issue(block, error instanceof Error ? error.message : '公式无法绘制'); }
          }
          break;
        case 'image': {
          const src = await image(block);
          result.push(mode === 'html' ? `<figure${anchor}><img src="${src}" data-malo-resource="malo-structured-resource:${encodeURIComponent(block.resourceId)}" alt="${escapeHtml(block.caption)}">${block.caption ? '<figcaption>' + textHtml(block.caption) + '</figcaption>' : ''}</figure>` : `![${textMarkdown(block.caption)}](${src})`);
          break;
        }
        case 'table': {
          if (mode === 'markdown' && !htmlTables) throw issue(block, 'Markdown表格使用内嵌HTML保留合并及嵌套结构；请明确接受兼容性差异或改用其他格式。');
          const rows: string[] = [];
          for (let row = 0; row < block.rows; row++) {
            const cells: string[] = [];
            for (const cell of block.cells.filter(cell => cell.row === row).sort((a, b) => a.column - b.column)) {
              cells.push(`<td rowspan="${cell.rowSpan}" colspan="${cell.columnSpan}">${await blocks(cell.blocks, 'html', sourceMath || mode === 'markdown')}</td>`);
            }
            rows.push('<tr>' + cells.join('') + '</tr>');
          }
          result.push(`<table${anchor}><tbody>${rows.join('')}</tbody></table>`); break;
        }
      }
    }
    flushList();
    return result.join(mode === 'html' ? '\n' : '\n\n');
  }
  const result = await blocks(snapshot.content.blocks, format);
  signal?.throwIfAborted();
  if (result.length > 48 * 1024 * 1024) throw new Error('export-content-limit');
  return result;
}
