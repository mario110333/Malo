import type { EditorState } from 'prosemirror-state';
import type { StructuredBlock } from './document-intelligence';

type TableConversion = { kind: 'convert-table'; rows: { id: string; text: string }[]; delimiter: '|' | ' ' | '\t' };
export type StructureConversion = { kind: 'convert-formula'; latex: string } | TableConversion;
type Paragraph = Extract<StructuredBlock, { kind: 'paragraph' }>;
const previewed = new WeakSet<object>();

/** Only the exact, immutable formula that passed preview can be applied.
 * Keep KaTeX on demand and outside editor transactions. */
export async function previewFormulaConversion(latex: string) {
  if (!latex.trim() || latex.length > 8192) throw new Error('invalid-formula');
  const { renderStructuredFormula } = await import('./structured-formula-renderer');
  const html = renderStructuredFormula(latex, true);
  const command = Object.freeze({ kind: 'convert-formula' as const, latex });
  previewed.add(command);
  return { command, html };
}

/** A cursor uses the full current block. A nonempty selection must comprise
 * whole consecutive paragraphs in one parent, in either drag direction. */
export function conversionSelection(state: EditorState, currentId: string) {
  const { empty, $from, $to } = state.selection;
  if (empty) return { id: currentId, count: 0 };
  if (!$from.depth || $from.depth !== $to.depth || $from.parentOffset !== 0 || $to.parentOffset !== $to.parent.content.size ||
      $from.start(-1) !== $to.start(-1)) return null;
  const start = $from.index(-1), end = $to.index(-1);
  for (let i = start; i <= end; i++) if ($from.node(-1).child(i).type.name !== 'paragraph') return null;
  return { id: $from.parent.attrs.meta.id as string, count: end - start + 1 };
}

export function consecutiveParagraphs(siblings: StructuredBlock[], id: string) {
  const index = siblings.findIndex(item => item.id === id);
  const result: Paragraph[] = [];
  for (const block of siblings.slice(index, index + 32)) {
    if (block.kind !== 'paragraph') break;
    // Tesseract includes its line terminator in some line ranges. Remove one
    // terminal separator in the preview only. Embedded lines need splitting.
    const text = block.text.replace(/(?:\r\n?|\n)$/, '');
    if (/[\r\n]/.test(text)) break;
    result.push({ ...block, text });
  }
  return result;
}

/** Edits in the conversion preview may only move column boundaries. Values
 * can be corrected after acceptance with the existing cell editor. */
export function conversionGrid(lines: Paragraph[], command: TableConversion) {
  const { rows, delimiter } = command;
  if (!rows.length || rows.length > lines.length || !['|', ' ', '\t'].includes(delimiter)) return null;
  const grid: string[][] = [];
  for (const [i, { id, text }] of rows.entries()) {
    if (id !== lines[i].id || text.length > 8192 ||
        text.split(delimiter).join('') !== lines[i].text.split(delimiter).join('')) return null;
    const values = delimiter === ' ' ? text.replace(/^ +| +$/g, '').split(/ +/) : text.split(delimiter);
    if (values.length < 2 || values.length > 100 || (i && grid[0].length !== values.length)) return null;
    grid.push(values);
  }
  return grid;
}

export function convertParagraphs(state: EditorState, siblings: StructuredBlock[], id: string, command: StructureConversion, nextId: () => string) {
  const selection = conversionSelection(state, id);
  const count = command.kind === 'convert-formula' ? 1 : command.rows.length;
  if (!selection || selection.id !== id || (selection.count && selection.count !== count)) return null;
  const lines = consecutiveParagraphs(siblings, id).slice(0, count);
  if (!lines.length || lines.length !== count) return null;
  const manual = { provenance: 'manual' as const, review: 'needs-review' as const };
  let block: StructuredBlock;
  if (command.kind === 'convert-formula') {
    if (!previewed.has(command)) return null;
    block = { ...manual, id: nextId(), kind: 'formula', sources: lines[0].sources, latex: command.latex, display: true };
  } else {
    const grid = conversionGrid(lines, command);
    if (!grid) return null;
    const sources = [...new Map(lines.flatMap(line => line.sources.map(source => [JSON.stringify(source), source] as const))).values()];
    if (sources.length > 32) return null;
    block = {
      ...manual, id: nextId(), kind: 'table', columns: grid[0].length, rows: count, sources,
      cells: grid.flatMap((values, row) => values.map((text, column) => ({
        id: nextId(), row, column, rowSpan: 1, columnSpan: 1,
        // Reuse the original line location, never manufacture a cell rectangle.
        blocks: [{ ...manual, id: nextId(), kind: 'paragraph' as const, text, sources: lines[row].sources }],
      }))),
    };
  }
  return { block, count };
}
