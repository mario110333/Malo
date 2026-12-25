import { AI_SELECTION_LIMIT } from './ai-service';
import { readingSelectionMarkdown } from './ai-reading-markdown';

export type TableScope = {
  kind: 'table';
  part: 'cell-text' | 'cells' | 'whole';
  row: number;
  column: number;
  rows: number;
  columns: number;
  rowHeaders: boolean;
  columnHeaders: boolean;
  canAddRowHeaders: boolean;
  canAddColumnHeaders: boolean;
  render: (rowHeaders: boolean, columnHeaders: boolean) => string;
};
export type AiStructure =
  | TableScope
  | {
      kind: 'code' | 'mermaid';
      language: string;
      firstLine: number;
      lastLine: number;
    }
  | { kind: 'formula' | 'mixed' };
export type StructuredInput = { text: string; structure: AiStructure };
export function containingCell(node: Node) {
  return (
    (node instanceof Element
      ? node
      : node.parentElement
    )?.closest<HTMLTableCellElement>('td,th') ?? null
  );
}
export function checkStructuredLength(text: string) {
  if (text.length > AI_SELECTION_LIMIT)
    throw new Error('格式化选区超过 12,000 字符，请缩小范围。');
  return text;
}
type TablePick =
  | { kind: 'whole' }
  | { kind: 'cells'; first: HTMLTableCellElement; last: HTMLTableCellElement }
  | { kind: 'range'; range: Range; cellText?: string };
type Slot = { cell: HTMLTableCellElement; row: number; column: number };

/** Snapshots only the selected cells and eligible headings. Header switches never read a live table. */
export function captureTableInput(
  table: HTMLTableElement,
  pick: TablePick,
): StructuredInput | null {
  const first =
    pick.kind === 'range'
      ? containingCell(pick.range.startContainer)
      : pick.kind === 'cells'
        ? pick.first
        : null;
  const last =
    pick.kind === 'range'
      ? containingCell(pick.range.endContainer)
      : pick.kind === 'cells'
        ? pick.last
        : null;
  if (
    pick.kind !== 'whole' &&
    (!first ||
      !last ||
      first.closest('table') !== table ||
      last.closest('table') !== table)
  )
    return null;
  const singleText =
    pick.kind === 'range' && first === last
      ? (pick.cellText ?? pick.range.toString())
      : null;
  const rowOf = (cell: HTMLTableCellElement) =>
    (cell.parentElement as HTMLTableRowElement).rowIndex;
  const lastRowOf = (cell: HTMLTableCellElement) =>
    Math.min(
      table.rows.length - 1,
      rowOf(cell) + (cell.rowSpan || table.rows.length) - 1,
    );
  const stopRow =
    first && last
      ? Math.max(lastRowOf(first), lastRowOf(last))
      : table.rows.length - 1;
  const slots: Slot[][] = [];
  const positions = new Map<HTMLTableCellElement, Slot>();
  let width = 0;
  const merged = !!table.querySelector(
    '[rowspan]:not([rowspan="1"]),[colspan]:not([colspan="1"])',
  );
  let allocated = 0;
  for (let r = 0; merged && r <= stopRow; r++) {
    const occupied = (slots[r] ??= []);
    let c = 0;
    for (const cell of table.rows[r].cells) {
      while (occupied[c]) c++;
      const slot = { cell, row: r, column: c };
      positions.set(cell, slot);
      const bottom = Math.min(
        stopRow + 1,
        cell.rowSpan ? r + cell.rowSpan : stopRow + 1,
      );
      allocated += (bottom - r) * cell.colSpan;
      if (allocated > 120_000) throw new Error('表格范围过大，请缩小范围。');
      for (let y = r; y < bottom; y++) {
        const row = (slots[y] ??= []);
        for (let x = c; x < c + cell.colSpan; x++) row[x] = slot;
      }
      c += cell.colSpan;
    }
    width = Math.max(width, occupied.length);
  }
  const at = (r: number, c: number): Slot | undefined => {
    if (merged) return slots[r]?.[c];
    const cell = table.rows[r]?.cells[c];
    return cell ? { cell, row: r, column: c } : undefined;
  };
  const positionOf = (cell: HTMLTableCellElement) =>
    merged
      ? positions.get(cell)
      : { cell, row: rowOf(cell), column: cell.cellIndex };
  const a = first && positionOf(first),
    b = last && positionOf(last);
  if (pick.kind !== 'whole' && (!a || !b)) return null;
  const top = a && b ? Math.min(a.row, b.row) : 0;
  const bottom = stopRow;
  const linear = pick.kind === 'range' && top !== bottom;
  if (!merged && (linear || pick.kind === 'whole')) {
    for (let r = top; r <= bottom; r++)
      width = Math.max(width, table.rows[r].cells.length);
  }
  const left = a && b && !linear ? Math.min(a.column, b.column) : 0;
  const right =
    a && b && !linear
      ? Math.max(a.column + a.cell.colSpan - 1, b.column + b.cell.colSpan - 1)
      : width - 1;
  const columns = right - left + 1;
  const rows = bottom - top + 1;
  if (columns <= 0 || rows <= 0) return null;
  if (columns * rows > AI_SELECTION_LIMIT)
    throw new Error('表格范围过大，请缩小范围。');
  const cellText = (
    slot: Slot | undefined,
    r: number,
    c: number,
    partial: boolean,
  ) => {
    if (!slot || slot.row !== r || slot.column !== c) return '';
    const range = document.createRange();
    range.selectNodeContents(slot.cell);
    if (partial && pick.kind === 'range') {
      const selection = pick.range;
      if (!selection.intersectsNode(slot.cell)) return '';
      if (selection.compareBoundaryPoints(Range.START_TO_START, range) > 0)
        range.setStart(selection.startContainer, selection.startOffset);
      if (selection.compareBoundaryPoints(Range.END_TO_END, range) < 0)
        range.setEnd(selection.endContainer, selection.endOffset);
    }
    // Keep cell boundaries and units. A literal pipe cannot introduce a new column.
    const raw = range.toString();
    // An oversized optional heading must not block a smaller selected cell.
    if (raw.length > AI_SELECTION_LIMIT)
      return raw.slice(0, AI_SELECTION_LIMIT + 1);
    return readingSelectionMarkdown(range, raw)
      .replaceAll('|', '\\|')
      .replace(/\r?\n/g, '<br>');
  };
  const headerRow = Array.from(table.rows[0].cells).every(
    (cell) => cell.tagName === 'TH' || cell.closest('thead'),
  );
  const canAddColumnHeaders = top > 0 && headerRow;
  const canAddRowHeaders = left > 0;
  const values: string[][] = [];
  const labels: string[] = [];
  let capturedLength = 0;
  let rowHeaderLength = 0;
  let columnHeaderLength = 0;
  for (let r = top; r <= bottom; r++) {
    const valuesRow: string[] = [];
    for (let c = left; c <= right; c++) {
      const value =
        singleText !== null
          ? r === top && c === left
            ? singleText.replaceAll('|', '\\|').replace(/\r?\n/g, '<br>')
            : ''
          : cellText(at(r, c), r, c, true);
      capturedLength += value.length;
      if (capturedLength > AI_SELECTION_LIMIT)
        throw new Error('格式化选区超过 12,000 字符，请缩小范围。');
      valuesRow.push(value);
    }
    values.push(valuesRow);
    if (canAddRowHeaders && rowHeaderLength <= AI_SELECTION_LIMIT) {
      const label = cellText(at(r, 0), r, 0, false);
      labels.push(label);
      rowHeaderLength += label.length;
    }
  }
  const columnLabels: string[] = [];
  for (
    let c = left;
    canAddColumnHeaders &&
    c <= right &&
    columnHeaderLength <= AI_SELECTION_LIMIT;
    c++
  ) {
    const label = cellText(at(0, c), 0, c, false);
    columnLabels.push(label);
    columnHeaderLength += label.length;
  }
  const corner =
    canAddRowHeaders && canAddColumnHeaders
      ? cellText(at(0, 0), 0, 0, false)
      : '';
  const render = (rowHeaders: boolean, columnHeaders: boolean) => {
    if (
      (rowHeaders && rowHeaderLength > AI_SELECTION_LIMIT) ||
      (columnHeaders && columnHeaderLength > AI_SELECTION_LIMIT)
    )
      throw new Error('格式化选区超过 12,000 字符，请缩小范围。');
    if (singleText !== null && !rowHeaders && !columnHeaders)
      return checkStructuredLength(singleText);
    const line = (items: string[]) => '| ' + items.join(' | ') + ' |';
    const lines = values.map((items, i) =>
      line(rowHeaders ? [labels[i], ...items] : items),
    );
    const count = columns + (rowHeaders ? 1 : 0);
    if (columnHeaders)
      lines.unshift(
        line(rowHeaders ? [corner, ...columnLabels] : columnLabels),
      );
    else if (!(top === 0 && headerRow))
      lines.unshift(line(Array(count).fill('')));
    lines.splice(1, 0, line(Array(count).fill('---')));
    return checkStructuredLength(lines.join('\n'));
  };
  return {
    text: render(false, false),
    structure: {
      kind: 'table',
      part:
        singleText !== null
          ? 'cell-text'
          : pick.kind === 'whole'
            ? 'whole'
            : 'cells',
      row: top + 1,
      column: left + 1,
      rows,
      columns,
      rowHeaders: false,
      columnHeaders: false,
      canAddRowHeaders,
      canAddColumnHeaders,
      render,
    },
  };
}
