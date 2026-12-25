import { Schema, type Node as ProseNode } from 'prosemirror-model';
import { EditorState, type Transaction } from 'prosemirror-state';
import { closeHistory, isHistoryTransaction } from 'prosemirror-history';
import { validateStructuredContent, type SourceLocation, type StructuredBlock, type StructuredContent } from './document-intelligence';

// The existing ProseMirror engine, with a structured-content boundary. No
// Markdown serialization, file path, DOM provenance or inferred source boxes.
const metadata = { meta: { default: null } };
const blockDOM = (node: ProseNode) => ({
  'data-structured-block': node.attrs.meta?.id ?? '',
  'data-checked': node.attrs.meta?.review==='reviewed' ? 'true' : 'false',
});
export const structuredVisualSchema = new Schema({
  nodes: {
    doc: { content: 'block*', attrs: { materialId: {} } },
    text: { group: 'inline' },
    paragraph: { group: 'block', content: 'text*', attrs: metadata, toDOM: node => ['p', blockDOM(node), 0] },
    heading: { group: 'block', content: 'text*', attrs: { ...metadata, level: { default: 1 } }, toDOM: node => [`h${node.attrs.level}`, blockDOM(node), 0] },
    list_item: { group: 'block', content: 'text*', attrs: { ...metadata, ordered: { default: false }, depth: { default: 0 }, number: { default: 1 } },
      toDOM: node => ['p', { ...blockDOM(node), 'data-list-depth': node.attrs.depth, 'data-list-ordered': String(node.attrs.ordered), 'data-list-number': node.attrs.number, style: `padding-inline-start:${node.attrs.depth * 1.2}em`, class: 'structured-list-item' }, 0] },
    formula: { group: 'block', atom: true, attrs: { ...metadata, latex: { default: '' }, display: { default: true } },
      toDOM: node => ['div', { ...blockDOM(node), class: 'structured-formula' }, ['code', node.attrs.latex]] },
    image: { group: 'block', atom: true, attrs: { ...metadata, resourceId: {}, caption: { default: '' } },
      // The owning resource adapter supplies verified local bytes; resource IDs
      // are never treated as an external image URL.
      toDOM: node => ['figure', { ...blockDOM(node), 'data-resource-id': node.attrs.resourceId }, ['figcaption', node.attrs.caption]] },
    table: { group: 'block', content: 'table_row+', attrs: metadata, tableRole: 'table',
      toDOM: node => ['table', blockDOM(node), ['tbody', 0]] },
    table_row: { content: 'table_cell*', tableRole: 'row', toDOM: () => ['tr', 0] },
    table_cell: { content: 'block*', tableRole: 'cell', attrs: { cellId: {}, colspan: { default: 1 }, rowspan: { default: 1 }, colwidth: { default: null } },
      toDOM: node => ['td', { 'data-structured-cell': node.attrs.cellId, colspan: node.attrs.colspan, rowspan: node.attrs.rowspan }, 0] },
  },
  marks: {},
});

export function structuredToVisual(content: StructuredContent): ProseNode {
  validateStructuredContent(content);
  const schema = structuredVisualSchema;
  const convert = (block: StructuredBlock, number = 1): ProseNode => {
    const meta = structuredClone(block);
    if (block.kind === 'table') {
      const rows = Array.from({ length: block.rows }, (_, row) => schema.nodes.table_row.create(null,
        block.cells.filter(cell => cell.row === row).sort((a, b) => a.column - b.column).map(cell =>
          schema.nodes.table_cell.create({ cellId: cell.id, colspan: cell.columnSpan, rowspan: cell.rowSpan }, convertList(cell.blocks)))));
      return schema.nodes.table.create({ meta }, rows);
    }
    if (block.kind === 'formula' || block.kind === 'image') return schema.nodes[block.kind].create({ ...block, meta });
    const attrs = block.kind === 'heading' ? { level: block.level, meta } :
      block.kind === 'list-item' ? { ordered: block.ordered, depth: block.depth, number, meta } : { meta };
    return schema.nodes[block.kind === 'list-item' ? 'list_item' : block.kind].create(attrs, block.text ? schema.text(block.text) : null);
  };
  const convertList = (blocks: StructuredBlock[]): ProseNode[] => {
    const numbers = new Map<number, number>();
    return blocks.map(block => {
      let number = 1;
      if (block.kind === 'list-item' && block.ordered) {
        number = (numbers.get(block.depth) ?? 0) + 1;
        for (const depth of numbers.keys()) if (depth > block.depth) numbers.delete(depth);
        numbers.set(block.depth, number);
      } else numbers.clear();
      return convert(block, number);
    });
  };
  const doc = schema.nodes.doc.create({ materialId: content.materialId }, convertList(content.blocks));
  doc.check();
  return doc;
}

/** A review is about payload and provenance, including descendants, not just ID. */
export function structuredPayload(block: StructuredBlock): string {
  const payload = (item: StructuredBlock): unknown => {
    const { review: _review, ...rest } = item;
    return item.kind === 'table' ? { ...rest, cells: item.cells.map(cell => ({ ...cell, blocks: cell.blocks.map(payload) })) } : rest;
  };
  return JSON.stringify(payload(block));
}

export function visualToStructured(doc: ProseNode): StructuredContent {
  if (doc.type.schema !== structuredVisualSchema) throw new Error('structured-editor-schema-mismatch');
  const convert = (node: ProseNode): StructuredBlock => {
    const base = node.attrs.meta as StructuredBlock | null;
    if (!base) throw new Error('structured-edit-needs-identity');
    let block: StructuredBlock;
    if (base.kind === 'table' && node.type.name === 'table') {
      const cells: Extract<StructuredBlock, { kind: 'table' }>['cells'] = [];
      const occupied = new Set<string>(); let columns = 0;
      node.forEach((row, _offset, rowIndex) => {
        if (row.type.name !== 'table_row') throw new Error('structured-edit-unsupported');
        let column = 0;
        row.forEach(cell => {
          while (occupied.has(`${rowIndex}:${column}`)) column++;
          const rowSpan = Number(cell.attrs.rowspan), columnSpan = Number(cell.attrs.colspan);
          if (cell.type.name !== 'table_cell' || !Number.isSafeInteger(rowSpan) || !Number.isSafeInteger(columnSpan) ||
              rowSpan < 1 || rowSpan > 500 || columnSpan < 1 || columnSpan > 100 || column + columnSpan > 100) throw new Error('structured-edit-unsupported');
          for (let y = rowIndex; y < rowIndex + rowSpan; y++) for (let x = column; x < column + columnSpan; x++) {
            if (occupied.has(`${y}:${x}`)) throw new Error('overlapping-table-cells');
            occupied.add(`${y}:${x}`);
          }
          cells.push({ id: cell.attrs.cellId, row: rowIndex, column, rowSpan, columnSpan, blocks: Array.from({ length: cell.childCount }, (_, i) => convert(cell.child(i))) });
          column += columnSpan; columns = Math.max(columns, column);
        });
      });
      // Cell arrays are allowed to be unsorted. Preserve the caller's stored
      // order so a view round trip does not alter data or invalidate reviews.
      const order = new Map(base.cells.map((cell, index) => [cell.id, index]));
      cells.sort((a, b) => (order.get(a.id) ?? base.cells.length) - (order.get(b.id) ?? base.cells.length));
      block = { ...structuredClone(base), rows: node.childCount, columns, cells };
    } else if (base.kind === 'formula' && node.type.name === 'formula') block = { ...structuredClone(base), latex: node.attrs.latex, display: node.attrs.display };
    else if (base.kind === 'image' && node.type.name === 'image') block = { ...structuredClone(base), resourceId: node.attrs.resourceId, caption: node.attrs.caption };
    else if ((base.kind === 'paragraph' && node.type.name === 'paragraph') || (base.kind === 'heading' && node.type.name === 'heading') || (base.kind === 'list-item' && node.type.name === 'list_item')) {
      block = { ...structuredClone(base), text: node.textContent };
      if (block.kind === 'heading') block.level = node.attrs.level;
      if (block.kind === 'list-item') { block.ordered = node.attrs.ordered; block.depth = node.attrs.depth; }
    } else throw new Error('structured-edit-unsupported');
    if (structuredPayload(block) !== structuredPayload(base)) block.review = 'needs-review';
    return block;
  };
  const content: StructuredContent = { schema: 1, materialId: doc.attrs.materialId, blocks: Array.from({ length: doc.childCount }, (_, i) => convert(doc.child(i))) };
  validateStructuredContent(content);
  return content;
}

export type StructuredEditTarget = { state: EditorState; materialId: string; blockId: string; pos: number };
export function captureStructuredEdit(state: EditorState, blockId: string): StructuredEditTarget | null {
  let pos: number | null = null;
  state.doc.descendants((node, at) => { if (node.attrs.meta?.id === blockId) pos = at; });
  return pos === null ? null : { state, materialId: state.doc.attrs.materialId, blockId, pos };
}
export type StructuredEdit = { kind: 'text'; value: string } | { kind: 'formula'; value: string } | { kind: 'reviewed' }
  | { kind: 'associate'; location: SourceLocation };
/** Capture/approve the same state. Unsupported edits fail before the view changes. */
export function structuredEditTransaction(state: EditorState, target: StructuredEditTarget, edit: StructuredEdit): Transaction | null {
  if (state !== target.state || state.doc.attrs.materialId !== target.materialId) return null;
  const node = state.doc.nodeAt(target.pos);
  if (!node || node.attrs.meta?.id !== target.blockId) return null;
  let tr = closeHistory(state.tr);
  if (edit.kind === 'text' && ['paragraph', 'heading', 'list_item'].includes(node.type.name)) {
    tr = tr.replaceWith(target.pos + 1, target.pos + node.nodeSize - 1, edit.value ? structuredVisualSchema.text(edit.value) : []);
  } else if (edit.kind === 'formula' && node.type.name === 'formula') {
    tr = tr.setNodeMarkup(target.pos, undefined, { ...node.attrs, latex: edit.value });
  } else if (edit.kind === 'associate') {
    const sources = node.attrs.meta.sources as SourceLocation[];
    if (sources.some(item => JSON.stringify(item) === JSON.stringify(edit.location))) return null;
    tr = tr.setNodeMarkup(target.pos, undefined, { ...node.attrs, meta: {
      ...node.attrs.meta, sources: [...sources, structuredClone(edit.location)], review:'needs-review',
    } });
  } else if (edit.kind === 'reviewed') {
    // Refresh each baseline so a subsequent edit invalidates exactly this new
    // reviewed payload; checking a table explicitly checks its descendants too.
    const converted = visualToStructured(state.doc);
    const byId = new Map<string, StructuredBlock>();
    const collect = (blocks: StructuredBlock[]) => { for (const block of blocks) { byId.set(block.id, block); if (block.kind === 'table') block.cells.forEach(cell => collect(cell.blocks)); } };
    collect(converted.blocks);
    const mark = (child: ProseNode, at: number) => {
      const base = byId.get(child.attrs.meta?.id);
      if (base) tr = tr.setNodeMarkup(at, undefined, { ...child.attrs, meta: { ...base, review: 'reviewed' } });
    };
    mark(node, target.pos); node.descendants((child, at) => mark(child, target.pos + 1 + at));
  } else return null;
  visualToStructured(tr.doc); // Includes cell coverage, IDs, formulas and source geometry.
  return tr;
}

/** The boundary must run before EditorView.updateState, never after serialization. */
export function checkedStructuredState(state: EditorState, transaction: Transaction) {
  if (transaction.docChanged && !isHistoryTransaction(transaction)) {
    const previous = visualToStructured(state.doc), candidate = visualToStructured(transaction.doc);
    const byId = new Map<string, StructuredBlock>();
    const collect = (blocks: StructuredBlock[]) => { for (const block of blocks) { byId.set(block.id, block); if (block.kind === 'table') block.cells.forEach(cell => collect(cell.blocks)); } };
    collect(previous.blocks);
    const changed = new Set<string>();
    const compare = (blocks: StructuredBlock[]) => { for (const block of blocks) {
      const before = byId.get(block.id);
      if (before && structuredPayload(before) !== structuredPayload(block)) changed.add(block.id);
      if (block.kind === 'table') block.cells.forEach(cell => compare(cell.blocks));
    } };
    compare(candidate.blocks);
    // Correct metadata within the original history transaction. Replacing a
    // source/version or span cannot bypass invalidation through a new baseline.
    transaction.doc.descendants((node, pos) => {
      if (changed.has(node.attrs.meta?.id) && node.attrs.meta.review !== 'needs-review')
        transaction.setNodeMarkup(pos, undefined, { ...node.attrs, meta: { ...node.attrs.meta, review: 'needs-review' } });
    });
  }
  const next = state.apply(transaction);
  const content = transaction.docChanged ? visualToStructured(next.doc) : null;
  return { state: next, content };
}
