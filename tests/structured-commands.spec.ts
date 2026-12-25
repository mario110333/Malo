import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { previewFormulaConversion } from '../lib/structured-conversion';
import { EditorState, TextSelection } from 'prosemirror-state';
import {
  closeHistory,
  history,
  redo,
  undo,
  undoDepth,
} from 'prosemirror-history';
import {
  validateStructuredContent,
  type StructuredBlock,
  type StructuredContent,
} from '../lib/document-intelligence';
import {
  captureStructuredCommand,
  commandContext,
  structuredCommandTransaction,
  type StructuredCommand,
} from '../lib/structured-commands';
import {
  captureStructuredEdit,
  checkedStructuredState,
  structuredToVisual,
  visualToStructured,
} from '../lib/structured-visual';
import {
  structuredCommandsSample,
  type mountStructuredCommands,
} from './support/structured-commands-fixture';

declare global {
  interface Window {
    structuredCommandsHarness: ReturnType<typeof mountStructuredCommands>;
  }
}
type Table = Extract<StructuredBlock, { kind: 'table' }>;
const table = (content: StructuredContent, id = 'table'): Table => {
  const block = commandContext(content, id)?.block;
  if (block?.kind !== 'table') throw new Error('fixture-table');
  return block;
};
const stateFor = (content = structuredCommandsSample()) =>
  EditorState.create({
    doc: structuredToVisual(content),
    plugins: [history()],
  });
function apply(
  state: EditorState,
  blockId: string,
  command: StructuredCommand,
) {
  const transaction = structuredCommandTransaction(
    state,
    captureStructuredCommand(state, blockId)!,
    command,
  );
  expect(transaction).not.toBeNull();
  const next = checkedStructuredState(state, transaction!).state;
  return next.apply(closeHistory(next.tr));
}
function payloads(blocks: StructuredBlock[]): StructuredBlock[] {
  return blocks.flatMap((block) => [
    structuredClone(block),
    ...(block.kind === 'table'
      ? block.cells.flatMap((cell) => payloads(cell.blocks))
      : []),
  ]);
}
function sourcePayloads(content: StructuredContent) {
  return payloads(content.blocks)
    .filter((block) => block.kind !== 'table')
    .sort((a, b) => a.id.localeCompare(b.id));
}

test('manual structures refuse stale, partial and cross-cell conversions, and keep exact prior rows for undo', async () => {
  const initial = structuredCommandsSample();
  const typed = initial.blocks[1];
  if (typed.kind !== 'paragraph') throw new Error('fixture');
  typed.text = '金额 1200\r\n';
  initial.blocks.splice(2, 0, { ...typed, id: 'next', text: '数量 36\n' });
  const state = stateFor(initial);
  const target = captureStructuredCommand(state, 'lead')!;
  const command = { kind: 'convert-table' as const, delimiter: ' ' as const, rows: [{ id: 'lead', text: '金额 1200' }, { id: 'next', text: '数量 36' }] };
  const accepted = apply(state, 'lead', command);
  const result = visualToStructured(accepted.doc).blocks[1];
  if (result.kind !== 'table') throw new Error('table');
  expect(result.cells[0].blocks[0].sources).toEqual(typed.sources);
  expect(result.cells[1].blocks[0]).toMatchObject({ text: '1200', review: 'needs-review', provenance: 'manual' });
  expect(result.cells[0].blocks[0].id).not.toBe(typed.id);
  expect(undoDepth(accepted)).toBe(1);
  undo(accepted, tr => expect(visualToStructured(accepted.apply(tr).doc)).toEqual(initial));
  expect(structuredCommandTransaction(accepted, target, command)).toBeNull();
  expect(structuredCommandTransaction(state, target, { ...command, rows: [command.rows[0], { id: 'next', text: '数量 360' }] })).toBeNull();
  expect(structuredCommandTransaction(state, target, { kind: 'convert-formula', latex: 'x' })).toBeNull();
  await expect(previewFormulaConversion('\\frac{')).rejects.toThrow();
  const preview = await previewFormulaConversion('\\frac{a}{b}');
  const formula = visualToStructured(apply(state, 'lead', preview.command).doc).blocks[1];
  expect(formula).toMatchObject({ kind: 'formula', sources: typed.sources, review: 'needs-review' });
  for (const to of [target.pos + 3, captureStructuredCommand(state, 'inner-next')!.pos + 2]) {
    const range = state.apply(state.tr.setSelection(TextSelection.create(state.doc, target.pos + 1, to)));
    expect(structuredCommandTransaction(range, captureStructuredCommand(range, 'lead')!, command)).toBeNull();
  }
});

test('span insertion expands only crossing cells; deleting anchors retains payload and exact sources', () => {
  const initial = structuredCommandsSample();
  let state = stateFor(initial);
  state = apply(state, 'table', { kind: 'insert-row', index: 1 });
  let current = table(visualToStructured(state.doc));
  expect(current.rows).toBe(4);
  expect(current.cells.find((cell) => cell.id === 'vertical')).toMatchObject({
    row: 0,
    rowSpan: 3,
  });
  expect(current.cells.find((cell) => cell.id === 'lower-span')).toMatchObject({
    row: 2,
    rowSpan: 2,
  });
  expect(current.cells.find((cell) => cell.id === 'empty-span')).toMatchObject({
    row: 0,
    rowSpan: 4,
    blocks: [],
  });
  const added = current.cells.filter(
    (cell) => !table(initial).cells.some((before) => before.id === cell.id),
  );
  expect(added).toHaveLength(2);
  expect(
    added.every(
      (cell) =>
        cell.blocks.length === 1 &&
        cell.blocks[0].provenance === 'manual' &&
        cell.blocks[0].sources.length === 0,
    ),
  ).toBe(true);
  state = apply(state, 'table', { kind: 'delete-row', index: 1 });
  const restored = visualToStructured(state.doc);
  expect(sourcePayloads(restored)).toEqual(sourcePayloads(initial));
  expect(table(restored)).toEqual({
    ...table(initial),
    review: 'needs-review',
  });
  state = apply(state, 'table', { kind: 'delete-row', index: 0 });
  current = table(visualToStructured(state.doc));
  expect(current.cells.find((cell) => cell.id === 'vertical')).toMatchObject({
    row: 0,
    rowSpan: 1,
    blocks: table(initial).cells[0].blocks,
  });
  expect(current.cells.some((cell) => cell.id === 'horizontal')).toBe(false);
  expect(current.cells.find((cell) => cell.id === 'empty-span')).toMatchObject({
    row: 0,
    rowSpan: 2,
    blocks: [],
  });
  expect(
    visualToStructured(structuredToVisual(visualToStructured(state.doc))),
  ).toEqual(visualToStructured(state.doc));
});

test('column insertion and deletion preserve spans and only remove cells wholly in the deleted column', () => {
  const initial = structuredCommandsSample();
  let state = apply(stateFor(initial), 'table', {
    kind: 'insert-column',
    index: 2,
  });
  let current = table(visualToStructured(state.doc));
  expect(current.columns).toBe(5);
  expect(current.cells.find((cell) => cell.id === 'horizontal')).toMatchObject({
    column: 1,
    columnSpan: 3,
  });
  expect(current.cells.find((cell) => cell.id === 'image-cell')).toMatchObject({
    column: 3,
    columnSpan: 1,
  });
  expect(current.cells.find((cell) => cell.id === 'empty-span')).toMatchObject({
    column: 4,
    blocks: [],
  });
  state = apply(state, 'table', { kind: 'delete-column', index: 2 });
  expect(table(visualToStructured(state.doc))).toEqual({
    ...table(initial),
    review: 'needs-review',
  });
  state = apply(state, 'table', { kind: 'delete-column', index: 1 });
  current = table(visualToStructured(state.doc));
  expect(current.cells.find((cell) => cell.id === 'horizontal')).toMatchObject({
    column: 1,
    columnSpan: 1,
    blocks: table(initial).cells[1].blocks,
  });
  expect(current.cells.some((cell) => cell.id === 'lower-span')).toBe(false);
  expect(current.cells.find((cell) => cell.id === 'image-cell')).toMatchObject({
    column: 1,
  });
  validateStructuredContent(visualToStructured(state.doc));
});

test('rectangular merge and split preserve all rich blocks, IDs, resources and provenance with one undo and redo each', () => {
  const initial = structuredCommandsSample(),
    beforeTable = table(initial);
  let state = stateFor(initial);
  const forbidden = structuredCommandTransaction(
    state,
    captureStructuredCommand(state, 'table')!,
    { kind: 'merge-cells', top: 0, left: 0, bottom: 0, right: 1 },
  );
  expect(forbidden).toBeNull();
  expect(visualToStructured(state.doc)).toEqual(initial);
  state = apply(state, 'table', {
    kind: 'merge-cells',
    top: 0,
    left: 0,
    bottom: 2,
    right: 3,
  });
  const merged = visualToStructured(state.doc),
    mergedTable = table(merged);
  expect(mergedTable.cells).toHaveLength(1);
  expect(mergedTable.cells[0]).toMatchObject({
    id: 'vertical',
    rowSpan: 3,
    columnSpan: 4,
  });
  expect(mergedTable.cells[0].blocks).toEqual(
    beforeTable.cells.flatMap((cell) => cell.blocks),
  );
  expect(sourcePayloads(merged)).toEqual(sourcePayloads(initial));
  expect(visualToStructured(structuredToVisual(merged))).toEqual(merged);
  expect(undoDepth(state)).toBe(1);
  expect(
    undo(state, (transaction) => {
      state = checkedStructuredState(state, transaction).state;
    }),
  ).toBe(true);
  expect(visualToStructured(state.doc)).toEqual(initial);
  expect(
    redo(state, (transaction) => {
      state = checkedStructuredState(state, transaction).state;
    }),
  ).toBe(true);
  expect(visualToStructured(state.doc)).toEqual(merged);
  state = apply(state, 'table', { kind: 'split-cell', cellId: 'vertical' });
  const split = visualToStructured(state.doc),
    splitTable = table(split);
  expect(splitTable.cells).toHaveLength(12);
  expect(splitTable.cells[0]).toMatchObject({
    id: 'vertical',
    rowSpan: 1,
    columnSpan: 1,
    blocks: mergedTable.cells[0].blocks,
  });
  expect(
    splitTable.cells
      .slice(1)
      .every(
        (cell) =>
          cell.blocks.length === 1 &&
          cell.blocks[0].kind === 'paragraph' &&
          cell.blocks[0].text === '' &&
          cell.blocks[0].sources.length === 0 &&
          cell.blocks[0].provenance === 'manual',
      ),
  ).toBe(true);
  const originalIds = new Set(
    payloads(initial.blocks).map((block) => block.id),
  );
  expect(
    sourcePayloads(split).filter((block) => originalIds.has(block.id)),
  ).toEqual(sourcePayloads(initial));
  expect(visualToStructured(structuredToVisual(split))).toEqual(split);
  undo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(merged);
  redo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(split);
});

test('nested table commands invalidate owning tables while empty cells and untouched payload stay exact', () => {
  const initial = structuredCommandsSample();
  expect(commandContext(initial, 'inner-table')?.parentTableId).toBe('table');
  expect(commandContext(initial, 'inner-text')?.parentTableId).toBe(
    'inner-table',
  );
  expect(
    commandContext(initial, 'inner-text')?.siblings.map((block) => block.id),
  ).toEqual(['inner-text', 'inner-next']);
  expect(commandContext(initial, 'empty-span')).toBeNull();
  const state = apply(stateFor(initial), 'inner-table', {
    kind: 'split-cell',
    cellId: 'inner-span',
  });
  const current = visualToStructured(state.doc);
  expect(table(current).review).toBe('needs-review');
  expect(table(current, 'inner-table').review).toBe('needs-review');
  expect(commandContext(current, 'inner-text')!.block).toEqual(
    commandContext(initial, 'inner-text')!.block,
  );
  expect(
    table(current).cells.find((cell) => cell.id === 'empty-span')!.blocks,
  ).toEqual([]);
  expect(commandContext(current, 'lead')!.block).toEqual(
    commandContext(initial, 'lead')!.block,
  );
});

test('block movement changes real sibling order, isolates containers, and invalidates only moved payload and owning tables', () => {
  const initial = structuredCommandsSample();
  let state = apply(stateFor(initial), 'lead', {
    kind: 'move-block',
    beforeId: 'tail',
  });
  let current = visualToStructured(state.doc);
  expect(current.blocks.map((block) => block.id)).toEqual([
    'heading',
    'table',
    'lead',
    'tail',
  ]);
  expect(commandContext(current, 'lead')!.block).toEqual({
    ...commandContext(initial, 'lead')!.block,
    review: 'needs-review',
  });
  expect(table(current)).toEqual(table(initial));
  const target = captureStructuredCommand(state, 'lead')!;
  expect(
    structuredCommandTransaction(state, target, {
      kind: 'move-block',
      beforeId: 'vertical-text',
    }),
  ).toBeNull();
  expect(
    structuredCommandTransaction(state, target, {
      kind: 'move-block',
      beforeId: 'lead',
    }),
  ).toBeNull();
  expect(
    structuredCommandTransaction(state, target, {
      kind: 'move-block',
      beforeId: 'tail',
    }),
  ).toBeNull();
  state = apply(state, 'inner-next', {
    kind: 'move-block',
    beforeId: 'inner-text',
  });
  current = visualToStructured(state.doc);
  expect(
    table(current, 'inner-table').cells[0].blocks.map((block) => block.id),
  ).toEqual(['inner-next', 'inner-text']);
  expect(commandContext(current, 'inner-next')!.block).toEqual({
    ...commandContext(initial, 'inner-next')!.block,
    review: 'needs-review',
  });
  expect(commandContext(current, 'inner-text')!.block).toEqual(
    commandContext(initial, 'inner-text')!.block,
  );
  expect(table(current).review).toBe('needs-review');
  expect(table(current, 'inner-table').review).toBe('needs-review');
  expect(
    structuredCommandTransaction(
      state,
      captureStructuredCommand(state, 'inner-next')!,
      { kind: 'move-block', beforeId: 'formula' },
    ),
  ).toBeNull();
  state = apply(state, 'heading', { kind: 'move-block', beforeId: null });
  expect(visualToStructured(state.doc).blocks.at(-1)!.id).toBe('heading');
});

test('invalid indices, final row or column, capacity and stale targets reject without installing or mutating input', () => {
  const initial = structuredCommandsSample(),
    state = stateFor(initial),
    target = captureStructuredCommand(state, 'table')!;
  for (const command of [
    { kind: 'insert-row', index: -1 },
    { kind: 'insert-column', index: 0.5 },
    { kind: 'delete-row', index: 3 },
    { kind: 'delete-column', index: 4 },
    { kind: 'split-cell', cellId: 'inner-span' },
    { kind: 'split-cell', cellId: 'missing' },
  ] as StructuredCommand[])
    expect(structuredCommandTransaction(state, target, command)).toBeNull();
  const changedSelection = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, 2)),
  );
  expect(
    structuredCommandTransaction(changedSelection, target, {
      kind: 'insert-row',
      index: 0,
    }),
  ).toBeNull();
  expect(
    structuredCommandTransaction(
      state,
      { ...target, materialId: 'other-draft' },
      { kind: 'insert-row', index: 0 },
    ),
  ).toBeNull();
  expect(
    structuredCommandTransaction(
      state,
      captureStructuredCommand(state, 'lead')!,
      { kind: 'insert-row', index: 0 },
    ),
  ).toBeNull();
  expect(visualToStructured(state.doc)).toEqual(initial);
  const empty: Table = {
    ...table(initial),
    rows: 1,
    columns: 1,
    cells: [
      { id: 'only', row: 0, column: 0, rowSpan: 1, columnSpan: 1, blocks: [] },
    ],
  };
  const one = stateFor({ ...initial, blocks: [empty] }),
    only = captureStructuredCommand(one, 'table')!;
  expect(
    structuredCommandTransaction(one, only, { kind: 'delete-row', index: 0 }),
  ).toBeNull();
  expect(
    structuredCommandTransaction(one, only, {
      kind: 'delete-column',
      index: 0,
    }),
  ).toBeNull();
  const huge: Table = {
    ...empty,
    rows: 500,
    columns: 100,
    cells: [{ ...empty.cells[0], rowSpan: 500, columnSpan: 100 }],
  };
  const atLimit = stateFor({ ...initial, blocks: [huge] }),
    full = captureStructuredCommand(atLimit, 'table')!;
  expect(
    structuredCommandTransaction(atLimit, full, {
      kind: 'insert-row',
      index: 500,
    }),
  ).toBeNull();
  expect(
    structuredCommandTransaction(atLimit, full, {
      kind: 'insert-column',
      index: 100,
    }),
  ).toBeNull();
  expect(
    structuredCommandTransaction(atLimit, full, {
      kind: 'split-cell',
      cellId: 'only',
    }),
  ).toBeNull();
  expect(visualToStructured(atLimit.doc)).toEqual({
    ...initial,
    blocks: [huge],
  });
  const budget: StructuredContent = {
    ...initial,
    blocks: [
      empty,
      ...Array.from(
        { length: 9998 },
        (_, index): StructuredBlock => ({
          id: `budget-${index}`,
          kind: 'paragraph',
          text: '',
          provenance: 'manual',
          sources: [],
          review: 'reviewed',
        }),
      ),
    ],
  };
  const budgetState = stateFor(budget);
  expect(
    structuredCommandTransaction(
      budgetState,
      captureStructuredCommand(budgetState, 'table')!,
      { kind: 'insert-row', index: 1 },
    ),
  ).toBeNull();
  expect(
    structuredCommandTransaction(
      budgetState,
      captureStructuredCommand(budgetState, 'budget-0')!,
      { kind: 'split-block', offset: 0 },
    ),
  ).toBeNull();
  expect(visualToStructured(budgetState.doc)).toEqual(budget);
});

test('new IDs remain bounded and unique despite existing manual IDs; commands stay separate from adjacent typing', () => {
  const initial = structuredCommandsSample();
  initial.blocks.push({
    id: 'manual-command-1',
    kind: 'paragraph',
    text: '已有ID',
    provenance: 'manual',
    sources: [],
    review: 'reviewed',
  });
  let state = stateFor(initial);
  let lead = captureStructuredEdit(state, 'lead')!;
  state = checkedStructuredState(
    state,
    state.tr.insertText('前', lead.pos + 1),
  ).state;
  const beforeCommand = visualToStructured(state.doc);
  state = apply(state, 'table', { kind: 'insert-row', index: 3 });
  const afterCommand = visualToStructured(state.doc);
  validateStructuredContent(afterCommand);
  expect(
    table(afterCommand)
      .cells.slice(-3)
      .flatMap((cell) => [cell.id, ...cell.blocks.map((block) => block.id)])
      .every((id) => id !== 'manual-command-1' && id.length <= 200),
  ).toBe(true);
  lead = captureStructuredEdit(state, 'lead')!;
  state = checkedStructuredState(
    state,
    state.tr.insertText('后', lead.pos + 1),
  ).state;
  expect(undoDepth(state)).toBe(3);
  undo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(afterCommand);
  undo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(beforeCommand);
  undo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(initial);
});

test('text splitting preserves every character and source association for paragraph, heading and cell list blocks with exact history', () => {
  const initial = structuredCommandsSample();
  for (const id of ['lead', 'heading', 'list']) {
    const before = commandContext(initial, id)!.block;
    if (!('text' in before)) throw new Error('fixture-text');
    const original = stateFor(initial),
      captured = captureStructuredCommand(original, id)!;
    let state = apply(original, id, { kind: 'split-block', offset: 1 });
    const split = visualToStructured(state.doc);
    const context = commandContext(split, id)!;
    const index = context.siblings.findIndex((block) => block.id === id);
    const left = context.block,
      right = context.siblings[index + 1];
    if (!('text' in left) || !('text' in right)) throw new Error('split-text');
    expect(left.id).toBe(id);
    expect(left.text + right.text).toBe(before.text);
    expect(left.review).toBe('needs-review');
    expect(left.provenance).toBe(before.provenance);
    expect(right.id).not.toBe(id);
    expect(right).toMatchObject({
      kind: before.kind === 'heading' ? 'paragraph' : before.kind,
      provenance: 'manual',
      review: 'needs-review',
      sources: before.sources,
    });
    expect(left.sources).toEqual(before.sources);
    if (before.kind === 'list-item') {
      expect(right).toMatchObject({
        ordered: before.ordered,
        depth: before.depth,
      });
      expect(table(split).review).toBe('needs-review');
      expect(commandContext(split, 'formula')!.block).toEqual(
        commandContext(initial, 'formula')!.block,
      );
    }
    expect(state.selection.$from.parent.attrs.meta.id).toBe(right.id);
    expect(state.selection.$from.parentOffset).toBe(0);
    expect(visualToStructured(structuredToVisual(split))).toEqual(split);
    expect(
      structuredCommandTransaction(state, captured, {
        kind: 'split-block',
        offset: 0,
      }),
    ).toBeNull();
    expect(undoDepth(state)).toBe(1);
    undo(state, (transaction) => {
      state = checkedStructuredState(state, transaction).state;
    });
    expect(visualToStructured(state.doc)).toEqual(initial);
    redo(state, (transaction) => {
      state = checkedStructuredState(state, transaction).state;
    });
    expect(visualToStructured(state.doc)).toEqual(split);
  }
  const lead = commandContext(initial, 'lead')!.block;
  if (!('text' in lead)) throw new Error('lead');
  for (const offset of [0, lead.text.length]) {
    const state = apply(stateFor(initial), 'lead', {
      kind: 'split-block',
      offset,
    });
    const siblings = commandContext(
      visualToStructured(state.doc),
      'lead',
    )!.siblings;
    const index = siblings.findIndex((block) => block.id === 'lead');
    expect(
      siblings
        .slice(index, index + 2)
        .map((block) => ('text' in block ? block.text : ''))
        .join(''),
    ).toBe(lead.text);
  }
  const state = stateFor(initial),
    target = captureStructuredCommand(state, 'lead')!;
  for (const offset of [
    -1,
    0.5,
    lead.text.length + 1,
    lead.text.indexOf('😀') + 1,
  ])
    expect(
      structuredCommandTransaction(state, target, {
        kind: 'split-block',
        offset,
      }),
    ).toBeNull();
  expect(
    structuredCommandTransaction(
      state,
      captureStructuredCommand(state, 'formula')!,
      { kind: 'split-block', offset: 0 },
    ),
  ).toBeNull();
  expect(visualToStructured(state.doc)).toEqual(initial);
});

test('adjacent text merging keeps source unions, rejects incompatible kinds and capacity, and restores exact payload with undo', () => {
  const sample = structuredCommandsSample(),
    original = commandContext(sample, 'lead')!.block;
  if (original.kind !== 'paragraph') throw new Error('paragraph');
  const firstSource = { ...structuredClone(original.sources[0]), pageIndex: 0 };
  const secondSource = { ...structuredClone(firstSource), pageIndex: 1 };
  const alias = {
    geometry: structuredClone(firstSource.geometry),
    polygon: structuredClone(firstSource.polygon),
    pageIndex: firstSource.pageIndex,
    byteLength: firstSource.byteLength,
    byteVersion: firstSource.byteVersion,
    sourceId: firstSource.sourceId,
  };
  const left: StructuredBlock = {
    ...original,
    id: 'left',
    text: '甲😀',
    sources: [firstSource],
  };
  const right: StructuredBlock = {
    ...original,
    id: 'right',
    text: '乙\n原换行',
    provenance: 'manual',
    sources: [alias, secondSource],
  };
  const content: StructuredContent = {
    ...sample,
    blocks: [left, right, original],
  };
  let state = apply(stateFor(content), 'left', { kind: 'merge-block' });
  const merged = visualToStructured(state.doc);
  expect(merged.blocks).toEqual([
    {
      ...left,
      text: '甲😀\n乙\n原换行',
      provenance: 'manual',
      sources: [firstSource, secondSource],
      review: 'needs-review',
    },
    original,
  ]);
  expect(undoDepth(state)).toBe(1);
  undo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(content);
  redo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(merged);
  const atLimit = {
    ...content,
    blocks: [
      {
        ...left,
        sources: Array.from({ length: 32 }, (_, pageIndex) => ({
          ...structuredClone(firstSource),
          pageIndex,
        })),
      },
      { ...right, sources: [{ ...secondSource, pageIndex: 32 }] },
    ],
  };
  const limited = stateFor(atLimit);
  expect(
    structuredCommandTransaction(
      limited,
      captureStructuredCommand(limited, 'left')!,
      { kind: 'merge-block' },
    ),
  ).toBeNull();
  expect(visualToStructured(limited.doc)).toEqual(atLimit);
  const withinLimit = {
    ...atLimit,
    blocks: [atLimit.blocks[0], { ...right, sources: [alias] }],
  };
  const unionState = apply(stateFor(withinLimit), 'left', {
    kind: 'merge-block',
  });
  expect(visualToStructured(unionState.doc).blocks[0].sources).toHaveLength(32);
  const heading: StructuredBlock = { ...original, kind: 'heading', level: 2 };
  const list: StructuredBlock = {
    ...original,
    kind: 'list-item',
    ordered: true,
    depth: 1,
  };
  for (const block of [heading, list]) {
    const compatible = apply(
      stateFor({
        ...sample,
        blocks: [
          { ...block, id: 'first' },
          { ...block, id: 'second' },
        ],
      }),
      'first',
      { kind: 'merge-block' },
    );
    expect(visualToStructured(compatible.doc).blocks).toEqual([
      {
        ...block,
        id: 'first',
        text: `${original.text}\n${original.text}`,
        review: 'needs-review',
      },
    ]);
  }
  for (const [first, second] of [
    [left, heading],
    [heading, { ...heading, level: 3 }],
    [list, { ...list, depth: 2 }],
    [list, { ...list, ordered: false }],
    [
      commandContext(sample, 'formula')!.block,
      commandContext(sample, 'formula')!.block,
    ],
  ] as [StructuredBlock, StructuredBlock][]) {
    const incompatible = stateFor({
      ...sample,
      blocks: [
        { ...first, id: 'first' },
        { ...second, id: 'second' },
      ],
    });
    expect(
      structuredCommandTransaction(
        incompatible,
        captureStructuredCommand(incompatible, 'first')!,
        { kind: 'merge-block' },
      ),
    ).toBeNull();
  }
  const cell = stateFor(sample);
  expect(
    structuredCommandTransaction(
      cell,
      captureStructuredCommand(cell, 'inner-next')!,
      { kind: 'merge-block' },
    ),
  ).toBeNull();
  const nested = apply(cell, 'inner-text', { kind: 'merge-block' });
  const nestedContent = visualToStructured(nested.doc);
  expect(commandContext(nestedContent, 'inner-text')!.block).toMatchObject({
    text: '嵌套保留\n嵌套阅读顺序',
    review: 'needs-review',
  });
  expect(table(nestedContent).review).toBe('needs-review');
  expect(table(nestedContent, 'inner-table').review).toBe('needs-review');
  const textLimit: StructuredContent = {
    ...sample,
    blocks: [
      { ...left, text: 'a'.repeat(1_000_000) },
      { ...right, text: 'b'.repeat(1_000_000) },
    ],
  };
  const large = stateFor(textLimit);
  expect(
    structuredCommandTransaction(
      large,
      captureStructuredCommand(large, 'left')!,
      { kind: 'merge-block' },
    ),
  ).toBeNull();
  expect(visualToStructured(large.doc)).toEqual(textLimit);
});

test('ordinary row conversion respects editor locks, composition and stale approvals; both kinds undo to exact source payloads', async ({ page }) => {
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  const url = (name: string) => '/@fs/' + resolve(name).replace(/\\/g, '/');
  const values = await page.evaluate(async ([fixtureUrl, conversionUrl]) => {
    const { mountStructuredCommands } = await import(/* @vite-ignore */ fixtureUrl) as typeof import('./support/structured-commands-fixture');
    const { previewFormulaConversion } = await import(/* @vite-ignore */ conversionUrl) as typeof import('../lib/structured-conversion');
    const value = mountStructuredCommands(), { editor } = value;
    try {
      value.placeCursor('lead', 0);
      const table = { kind: 'convert-table' as const, delimiter: ' ' as const, rows: [{ id: 'lead', text: '正文前段 😀' }] };
      const formula = (await previewFormulaConversion('\\frac{a}{b}')).command;
      const original = value.content();
      const old = editor.captureCommand('lead')!;
      value.placeCursor('lead', 1);
      const stale = editor.applyCommand(old, formula);
      const current = editor.captureCommand('lead')!;
      value.setLocked(true);
      const locked = [editor.applyCommand(current, table), value.dispatchRaw('lead', formula)];
      value.setLocked(false);
      editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      const composing = [editor.view.composing, value.apply('lead', formula), value.dispatchRaw('lead', table)];
      editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      const unchanged = value.changes();
      const converted: unknown[] = [];
      for (const command of [table, formula]) {
        const applied = value.apply('lead', command);
        const result = value.content().blocks[1];
        const restored = editor.undo();
        converted.push({ applied, kind: result.kind, sources: result.sources, restored, exact: JSON.stringify(value.content()) === JSON.stringify(original) });
      }
      return { stale, locked, composing, unchanged, converted, sources: original.blocks[1].sources };
    } finally { value.destroy(); }
  }, [url('tests/support/structured-commands-fixture.ts'), url('lib/structured-conversion.ts')]);
  expect(values).toMatchObject({ stale: false, locked: [false, false], composing: [true, false, false], unchanged: 0 });
  expect(values.converted).toEqual(['table', 'formula'].map(kind => ({ kind, sources: values.sources, applied: true, restored: true, exact: true })));
});

test('real Enter splits a body or cell text block once, isolates typing, and respects composition, reading and locked states', async ({
  page,
}) => {
  await page.route('**/main.tsx*', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  );
  await page.goto('/');
  const fixtureUrl =
    '/@fs/' +
    resolve('tests/support/structured-commands-fixture.ts').replace(/\\/g, '/');
  await page.evaluate(async (fixtureUrl) => {
    const module = (await import(
      /* @vite-ignore */ fixtureUrl
    )) as typeof import('./support/structured-commands-fixture');
    window.structuredCommandsHarness = module.mountStructuredCommands();
  }, fixtureUrl);
  const input = page.getByRole('textbox', { name: '结构化校订稿' });
  const before = await page.evaluate(() =>
    window.structuredCommandsHarness.content(),
  );
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.placeCursor('lead', 2),
    ),
  ).toBe(true);
  await input.press('Enter');
  const split = await page.evaluate(() =>
    window.structuredCommandsHarness.content(),
  );
  const leadIndex = split.blocks.findIndex((block) => block.id === 'lead'),
    right = split.blocks[leadIndex + 1];
  expect(split.blocks[leadIndex]).toMatchObject({
    id: 'lead',
    text: '正文',
    review: 'needs-review',
  });
  expect(right).toMatchObject({
    kind: 'paragraph',
    text: '前段 😀',
    provenance: 'manual',
    review: 'needs-review',
    sources: before.blocks[1].sources,
  });
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.editor.selectionBookmark(),
    ),
  ).toMatchObject({ anchor: { blockId: right.id, offset: 0 } });
  await input.press('Backspace');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.placeCursor('lead', 2),
    ),
  ).toBe(true);
  await input.press('Delete');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  await page.evaluate(
    (id) => window.structuredCommandsHarness.placeCursor(id, 0),
    right.id,
  );
  await page.keyboard.insertText('新');
  await input.press('Control+z');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  await input.press('Control+z');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(before);
  await input.press('Control+y');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  await page.evaluate(() =>
    window.structuredCommandsHarness.placeCursor('list', 1),
  );
  await input.press('Enter');
  const cellSplit = await page.evaluate(() =>
    window.structuredCommandsHarness.content(),
  );
  const listContext = commandContext(cellSplit, 'list')!;
  expect(listContext.siblings).toHaveLength(2);
  expect(listContext.siblings[1]).toMatchObject({
    kind: 'list-item',
    text: '表原文',
    ordered: true,
    depth: 2,
    provenance: 'manual',
  });
  expect(table(cellSplit).review).toBe('needs-review');
  await input.press('Control+z');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  await page.evaluate(() =>
    window.structuredCommandsHarness.placeCursor('lead', 1),
  );
  await input.dispatchEvent('compositionstart');
  await input.dispatchEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
  });
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.apply('lead', {
        kind: 'split-block',
        offset: 1,
      }),
    ),
  ).toBe(false);
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.dispatchRaw('lead', {
        kind: 'split-block',
        offset: 1,
      }),
    ),
  ).toBe(false);
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  await input.dispatchEvent('compositionend');
  await expect
    .poll(() =>
      page.evaluate(
        () => window.structuredCommandsHarness.editor.view.composing,
      ),
    )
    .toBe(false);
  await page.evaluate(() => window.structuredCommandsHarness.setLocked(true));
  await input.press('Enter');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  await page.evaluate(() => {
    window.structuredCommandsHarness.setLocked(false);
    window.structuredCommandsHarness.setEditing(false);
  });
  await input.press('Enter');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(split);
  await page.evaluate(() => window.structuredCommandsHarness.destroy());
});

test('real editor selects empty cells and guards structural commands plus keyboard history during composition or locks', async ({
  page,
}) => {
  await page.route('**/main.tsx*', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  );
  await page.goto('/');
  const fixtureUrl =
    '/@fs/' +
    resolve('tests/support/structured-commands-fixture.ts').replace(/\\/g, '/');
  await page.evaluate(async (fixtureUrl) => {
    const module = (await import(
      /* @vite-ignore */ fixtureUrl
    )) as typeof import('./support/structured-commands-fixture');
    window.structuredCommandsHarness = module.mountStructuredCommands();
  }, fixtureUrl);
  const input = page.getByRole('textbox', { name: '结构化校订稿' });
  await expect(input).toBeVisible();
  const before = await page.evaluate(() =>
    window.structuredCommandsHarness.content(),
  );
  await page.locator('[data-structured-cell="empty-span"]').click();
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.selected()),
  ).toBe('table');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(before);
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.apply('table', {
        kind: 'insert-row',
        index: 1,
      }),
    ),
  ).toBe(true);
  const edited = await page.evaluate(() =>
    window.structuredCommandsHarness.content(),
  );
  await input.dispatchEvent('compositionstart');
  expect(
    await page.evaluate(
      () => window.structuredCommandsHarness.editor.view.composing,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.editor.captureCommand('table'),
    ),
  ).toBeNull();
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.dispatchRaw('table', {
        kind: 'delete-row',
        index: 0,
      }),
    ),
  ).toBe(false);
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.editor.undo()),
  ).toBe(false);
  await input.press('Control+z');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(edited);
  await input.dispatchEvent('compositionend');
  await expect
    .poll(() =>
      page.evaluate(
        () => window.structuredCommandsHarness.editor.view.composing,
      ),
    )
    .toBe(false);
  await page.evaluate(() => window.structuredCommandsHarness.setLocked(true));
  await input.press('Control+z');
  expect(
    await page.evaluate(() =>
      window.structuredCommandsHarness.editor.captureCommand('table'),
    ),
  ).toBeNull();
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(edited);
  await page.evaluate(() => {
    window.structuredCommandsHarness.setLocked(false);
    window.structuredCommandsHarness.setEditing(false);
  });
  await input.press('Control+z');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(edited);
  await page.evaluate(() => window.structuredCommandsHarness.setEditing(true));
  await input.press('Control+z');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(before);
  await input.dispatchEvent('compositionstart');
  await input.press('Control+y');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(before);
  await input.dispatchEvent('compositionend');
  await expect
    .poll(() =>
      page.evaluate(
        () => window.structuredCommandsHarness.editor.view.composing,
      ),
    )
    .toBe(false);
  await input.press('Control+y');
  expect(
    await page.evaluate(() => window.structuredCommandsHarness.content()),
  ).toEqual(edited);
  expect(await page.locator('.ProseMirror').count()).toBe(1);
  await page.evaluate(() => window.structuredCommandsHarness.destroy());
  expect(await page.locator('.ProseMirror').count()).toBe(0);
});
