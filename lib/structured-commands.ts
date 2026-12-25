import { closeHistory } from 'prosemirror-history';
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Transaction,
} from 'prosemirror-state';
import {
  validateStructuredContent,
  type SourceLocation,
  type StructuredBlock,
  type StructuredContent,
} from './document-intelligence';
import {
  captureStructuredEdit,
  structuredToVisual,
  structuredVisualSchema,
  visualToStructured,
} from './structured-visual';

import { convertParagraphs, type StructureConversion } from './structured-conversion';

export type StructuredCommand =
  | StructureConversion
  | { kind: 'insert-row' | 'delete-row'; index: number }
  | { kind: 'insert-column' | 'delete-column'; index: number }
  | {
      kind: 'merge-cells';
      top: number;
      left: number;
      bottom: number;
      right: number;
    }
  | { kind: 'split-cell'; cellId: string }
  | { kind: 'split-block'; offset: number }
  | { kind: 'merge-block' }
  | { kind: 'move-block'; beforeId: string | null };

export type StructuredCommandTarget = {
  state: EditorState;
  materialId: string;
  blockId: string;
  pos: number;
};
type CommandContext = {
  block: StructuredBlock;
  siblings: StructuredBlock[];
  parentTableId?: string;
};
type Table = Extract<StructuredBlock, { kind: 'table' }>;
type Cell = Table['cells'][number];
type TextBlock = Extract<
  StructuredBlock,
  { kind: 'paragraph' | 'heading' | 'list-item' }
>;
const commandMeta = 'malo-structured-command';

/** IDs belong to this draft only. No recognition-result ID matching is used. */
export function commandContext(
  content: StructuredContent,
  blockId: string,
): CommandContext | null {
  let visited = 0;
  const find = (
    siblings: StructuredBlock[],
    depth: number,
    parentTableId?: string,
  ): CommandContext | null => {
    if (depth > 8) return null;
    for (const block of siblings) {
      if (++visited > 10_000) return null;
      if (block.id === blockId) return { block, siblings, parentTableId };
      if (block.kind === 'table') {
        for (const cell of block.cells) {
          const result = find(cell.blocks, depth + 1, block.id);
          if (result) return result;
        }
      }
    }
    return null;
  };
  return find(content.blocks, 0);
}

export function captureStructuredCommand(
  state: EditorState,
  blockId: string,
): StructuredCommandTarget | null {
  if (state.doc.type.schema !== structuredVisualSchema) return null;
  return captureStructuredEdit(state, blockId);
}

export function isStructuredCommandTransaction(
  transaction: Transaction,
): boolean {
  return transaction.getMeta(commandMeta) === true;
}

function identities(content: StructuredContent): () => string {
  const used = new Set<string>();
  const collect = (blocks: StructuredBlock[]) => {
    for (const block of blocks) {
      used.add(block.id);
      if (block.kind === 'table')
        for (const cell of block.cells) {
          used.add(cell.id);
          collect(cell.blocks);
        }
    }
  };
  collect(content.blocks);
  return () => {
    // A deleted identity must not be recycled into an unrelated block in a later
    // saved version. UUIDs keep that history distinct; collision retries and ID
    // length remain bounded, and full-content validation limits generated count.
    if (used.size >= 10_000) throw new Error('structured-command-id-budget');
    for (let attempt = 0; attempt < 32; attempt++) {
      const id = `manual-command-${crypto.randomUUID()}`;
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
    throw new Error('structured-command-id-budget');
  };
}

function emptyCell(row: number, column: number, nextId: () => string): Cell {
  return {
    id: nextId(),
    row,
    column,
    rowSpan: 1,
    columnSpan: 1,
    blocks: [
      {
        id: nextId(),
        kind: 'paragraph',
        text: '',
        provenance: 'manual',
        sources: [],
        review: 'unreviewed',
      },
    ],
  };
}

function occupied(table: Table): Uint8Array {
  const grid = new Uint8Array(table.rows * table.columns);
  for (const cell of table.cells) {
    for (let row = cell.row; row < cell.row + cell.rowSpan; row++) {
      for (
        let column = cell.column;
        column < cell.column + cell.columnSpan;
        column++
      ) {
        grid[row * table.columns + column] = 1;
      }
    }
  }
  return grid;
}

function changeAxis(
  table: Table,
  axis: 'row' | 'column',
  index: number,
  insert: boolean,
  nextId: () => string,
): boolean {
  const count = axis === 'row' ? table.rows : table.columns;
  const limit = axis === 'row' ? 500 : 100;
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index > count - (insert ? 0 : 1) ||
    (insert ? count >= limit : count <= 1)
  )
    return false;
  const span = axis === 'row' ? 'rowSpan' : 'columnSpan';
  const kept: Cell[] = [];
  for (const cell of table.cells) {
    const start = cell[axis],
      end = start + cell[span];
    if (insert) {
      if (start >= index) cell[axis]++;
      else if (end > index) cell[span]++;
    } else if (start <= index && end > index) {
      // A spanning cell's payload remains, including when its anchor is deleted.
      // Only a cell wholly contained in the deleted strip is removed.
      if (cell[span] === 1) continue;
      cell[span]--;
    } else if (start > index) cell[axis]--;
    kept.push(cell);
  }
  table.cells = kept;
  if (axis === 'row') table.rows += insert ? 1 : -1;
  else table.columns += insert ? 1 : -1;
  if (insert) {
    const grid = occupied(table);
    const across = axis === 'row' ? table.columns : table.rows;
    for (let at = 0; at < across; at++) {
      const row = axis === 'row' ? index : at;
      const column = axis === 'column' ? index : at;
      if (!grid[row * table.columns + column])
        table.cells.push(emptyCell(row, column, nextId));
    }
  }
  return true;
}

function mergeCells(
  table: Table,
  command: Extract<StructuredCommand, { kind: 'merge-cells' }>,
): boolean {
  const { top, left, bottom, right } = command;
  if (
    ![top, left, bottom, right].every(Number.isSafeInteger) ||
    top < 0 ||
    left < 0 ||
    bottom < top ||
    right < left ||
    bottom >= table.rows ||
    right >= table.columns
  )
    return false;
  const selected: Cell[] = [];
  for (const cell of table.cells) {
    const endRow = cell.row + cell.rowSpan - 1,
      endColumn = cell.column + cell.columnSpan - 1;
    if (
      cell.row > bottom ||
      endRow < top ||
      cell.column > right ||
      endColumn < left
    )
      continue;
    // A rectangle may contain complete spans, but must never cut through one.
    if (
      cell.row < top ||
      endRow > bottom ||
      cell.column < left ||
      endColumn > right
    )
      return false;
    selected.push(cell);
  }
  if (selected.length < 2) return false;
  selected.sort((a, b) => a.row - b.row || a.column - b.column);
  const anchor = selected[0];
  if (anchor.row !== top || anchor.column !== left) return false;
  const blocks = selected.flatMap((cell) => cell.blocks);
  const removed = new Set(selected.slice(1).map((cell) => cell.id));
  anchor.rowSpan = bottom - top + 1;
  anchor.columnSpan = right - left + 1;
  anchor.blocks = blocks;
  table.cells = table.cells.filter((cell) => !removed.has(cell.id));
  return true;
}

function splitCell(
  table: Table,
  cellId: string,
  nextId: () => string,
): boolean {
  const cell = table.cells.find((item) => item.id === cellId);
  if (!cell || (cell.rowSpan === 1 && cell.columnSpan === 1)) return false;
  const endRow = cell.row + cell.rowSpan,
    endColumn = cell.column + cell.columnSpan;
  // The complete original payload remains in its original top-left cell.
  cell.rowSpan = 1;
  cell.columnSpan = 1;
  for (let row = cell.row; row < endRow; row++) {
    for (let column = cell.column; column < endColumn; column++) {
      if (row !== cell.row || column !== cell.column)
        table.cells.push(emptyCell(row, column, nextId));
    }
  }
  return true;
}

function isTextBlock(block: StructuredBlock): block is TextBlock {
  return (
    block.kind === 'paragraph' ||
    block.kind === 'heading' ||
    block.kind === 'list-item'
  );
}

function sourceKey(source: SourceLocation): string {
  const geometry = source.geometry;
  // Field order in imported JSON is not source identity. Keep the original
  // location object, and only use this canonical key for deduplicating aliases.
  return JSON.stringify([
    source.sourceId,
    source.byteVersion,
    source.byteLength,
    source.pageIndex,
    geometry.width,
    geometry.height,
    geometry.unit,
    geometry.origin,
    geometry.rotation,
    source.polygon?.map((point) => [point.x, point.y]) ?? null,
  ]);
}

function textBlockChange(
  context: CommandContext,
  command: Extract<StructuredCommand, { kind: 'split-block' | 'merge-block' }>,
  nextId: () => string,
): {
  blocks: StructuredBlock[];
  cursorIndex: number;
  cursorOffset: number;
} | null {
  const block = context.block;
  if (!isTextBlock(block)) return null;
  const blocks = context.siblings.slice();
  const index = blocks.findIndex((sibling) => sibling.id === block.id);
  if (command.kind === 'split-block') {
    const offset = command.offset;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > block.text.length ||
      (offset > 0 &&
        offset < block.text.length &&
        /[\uD800-\uDBFF]/.test(block.text[offset - 1]) &&
        /[\uDC00-\uDFFF]/.test(block.text[offset]))
    )
      return null;
    const identity = {
      id: nextId(),
      provenance: 'manual' as const,
      review: 'needs-review' as const,
      sources: structuredClone(block.sources),
    };
    const right: TextBlock =
      block.kind === 'heading'
        ? { ...identity, kind: 'paragraph', text: block.text.slice(offset) }
        : {
            ...structuredClone(block),
            ...identity,
            text: block.text.slice(offset),
          };
    blocks.splice(
      index,
      1,
      { ...block, text: block.text.slice(0, offset), review: 'needs-review' },
      right,
    );
    return { blocks, cursorIndex: index + 1, cursorOffset: 0 };
  }
  const following = blocks[index + 1];
  if (
    !following ||
    !isTextBlock(following) ||
    block.kind !== following.kind ||
    (block.kind === 'heading' &&
      following.kind === 'heading' &&
      block.level !== following.level) ||
    (block.kind === 'list-item' &&
      following.kind === 'list-item' &&
      (block.ordered !== following.ordered || block.depth !== following.depth))
  )
    return null;
  const sources: SourceLocation[] = [],
    seen = new Set<string>();
  for (const source of [...block.sources, ...following.sources]) {
    const key = sourceKey(source);
    if (seen.has(key)) continue;
    if (sources.length >= 32) return null;
    seen.add(key);
    sources.push(source);
  }
  blocks.splice(index, 2, {
    ...block,
    text: `${block.text}\n${following.text}`,
    sources,
    review: 'needs-review',
    provenance:
      block.provenance === following.provenance ? block.provenance : 'manual',
  });
  return { blocks, cursorIndex: index, cursorOffset: block.text.length + 1 };
}

/** Failed bounds, coverage, capacity or stale approval never install partial data. */
export function structuredCommandTransaction(
  state: EditorState,
  target: StructuredCommandTarget,
  command: StructuredCommand,
): Transaction | null {
  if (
    state !== target.state ||
    state.doc.attrs.materialId !== target.materialId ||
    state.doc.type.schema !== structuredVisualSchema
  )
    return null;
  const node = state.doc.nodeAt(target.pos);
  if (!node || node.attrs.meta?.id !== target.blockId) return null;
  try {
    const content = visualToStructured(state.doc);
    const context = commandContext(content, target.blockId);
    if (!context) return null;
    let transaction = closeHistory(state.tr).setMeta(commandMeta, true);
    if (command.kind === 'convert-table' || command.kind === 'convert-formula') {
      const converted = convertParagraphs(state, context.siblings, target.blockId, command, identities(content));
      if (!converted) return null;
      const parent = state.doc.resolve(target.pos);
      if (!['doc', 'table_cell'].includes(parent.parent.type.name)) return null;
      const replacement = structuredToVisual({
        schema: 1, materialId: target.materialId, blocks: [converted.block],
      }).firstChild!;
      let end = target.pos;
      for (let index = 0; index < converted.count; index++) end += parent.parent.child(parent.index() + index).nodeSize;
      transaction = transaction.replaceWith(target.pos, end, replacement);
      transaction.setSelection(NodeSelection.create(transaction.doc, target.pos));
    } else if (command.kind === 'split-block' || command.kind === 'merge-block') {
      const result = textBlockChange(context, command, identities(content));
      if (!result) return null;
      const parent = state.doc.resolve(target.pos);
      if (!['doc', 'table_cell'].includes(parent.parent.type.name)) return null;
      const replacement = structuredToVisual({
        schema: 1,
        materialId: target.materialId,
        blocks: result.blocks,
      });
      transaction = transaction.replaceWith(
        parent.start(),
        parent.end(),
        replacement.content,
      );
      let cursor = parent.start() + 1 + result.cursorOffset;
      for (let index = 0; index < result.cursorIndex; index++)
        cursor += replacement.child(index).nodeSize;
      transaction.setSelection(TextSelection.create(transaction.doc, cursor));
    } else if (command.kind === 'move-block') {
      const siblings = context.siblings;
      const from = siblings.findIndex((block) => block.id === target.blockId);
      if (
        command.beforeId === target.blockId ||
        (command.beforeId !== null &&
          !siblings.some((block) => block.id === command.beforeId))
      )
        return null;
      const reordered = siblings.filter((block) => block.id !== target.blockId);
      const to =
        command.beforeId === null
          ? reordered.length
          : reordered.findIndex((block) => block.id === command.beforeId);
      if (from === to) return null;
      reordered.splice(to, 0, { ...context.block, review: 'needs-review' });
      const parent = state.doc.resolve(target.pos);
      if (!['doc', 'table_cell'].includes(parent.parent.type.name)) return null;
      const replacement = structuredToVisual({
        schema: 1,
        materialId: target.materialId,
        blocks: reordered,
      });
      transaction = transaction.replaceWith(
        parent.start(),
        parent.end(),
        replacement.content,
      );
    } else {
      if (context.block.kind !== 'table') return null;
      const table = context.block;
      const nextId = identities(content);
      let changed: boolean;
      if (command.kind === 'insert-row' || command.kind === 'delete-row')
        changed = changeAxis(
          table,
          'row',
          command.index,
          command.kind === 'insert-row',
          nextId,
        );
      else if (
        command.kind === 'insert-column' ||
        command.kind === 'delete-column'
      )
        changed = changeAxis(
          table,
          'column',
          command.index,
          command.kind === 'insert-column',
          nextId,
        );
      else if (command.kind === 'merge-cells')
        changed = mergeCells(table, command);
      else if (command.kind === 'split-cell')
        changed = splitCell(table, command.cellId, nextId);
      else return null;
      if (!changed) return null;
      table.review = 'needs-review';
      validateStructuredContent(content);
      const replacement = structuredToVisual({
        schema: 1,
        materialId: target.materialId,
        blocks: [table],
      }).firstChild!;
      transaction = transaction.replaceWith(
        target.pos,
        target.pos + node.nodeSize,
        replacement,
      );
    }
    visualToStructured(transaction.doc);
    return transaction;
  } catch {
    return null;
  }
}
