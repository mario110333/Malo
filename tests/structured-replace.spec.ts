import { expect, test } from '@playwright/test';
import { EditorState, TextSelection } from 'prosemirror-state';
import {
  closeHistory,
  history,
  redo,
  undo,
  undoDepth,
} from 'prosemirror-history';
import { DEFAULT_MATCH_OPTIONS, searchTarget } from '../lib/compact-search';
import { structuredFindText } from '../lib/structured-find';
import {
  captureStructuredReplacement,
  structuredReplacementTransaction,
} from '../lib/structured-replace';
import {
  checkedStructuredState,
  structuredToVisual,
  visualToStructured,
} from '../lib/structured-visual';
import { commandContext } from '../lib/structured-commands';
import { structuredCommandsSample } from './support/structured-commands-fixture';

function setup() {
  const content = structuredCommandsSample();
  const state = EditorState.create({
    doc: structuredToVisual(content),
    plugins: [history()],
  });
  const text = structuredFindText(content).text;
  const find = (query: string, regexp = false) =>
    searchTarget(
      { id: 'body', documentId: content.materialId, object: 'body', text },
      query,
      { ...DEFAULT_MATCH_OPTIONS, regexp },
    ).matches;
  return { content, state, text, find };
}

test('one approval replaces repeated hits in separate cells, preserves spans/sources and has one isolated undo', () => {
  const { content, state: initial, text, find } = setup();
  const target = captureStructuredReplacement(
    initial,
    find('合并'),
    '已修',
    false,
    text,
  )!;
  expect(target.blocks.map((block) => block.blockId)).toEqual([
    'vertical-text',
    'horizontal-text',
  ]);
  let state = checkedStructuredState(
    initial,
    structuredReplacementTransaction(initial, target)!,
  ).state;
  state = state.apply(closeHistory(state.tr));
  expect(undoDepth(state)).toBe(1);
  const current = visualToStructured(state.doc);
  for (const id of ['vertical-text', 'horizontal-text']) {
    expect(commandContext(current, id)?.block).toMatchObject({
      review: 'needs-review',
      sources: commandContext(content, id)!.block.sources,
    });
  }
  const before = commandContext(content, 'table')!.block,
    after = commandContext(current, 'table')!.block;
  if (before.kind !== 'table' || after.kind !== 'table')
    throw new Error('fixture-table');
  expect(
    after.cells.map(({ id, row, column, rowSpan, columnSpan }) => ({
      id,
      row,
      column,
      rowSpan,
      columnSpan,
    })),
  ).toEqual(
    before.cells.map(({ id, row, column, rowSpan, columnSpan }) => ({
      id,
      row,
      column,
      rowSpan,
      columnSpan,
    })),
  );
  expect(commandContext(current, 'image')!.block).toEqual(
    commandContext(content, 'image')!.block,
  );
  expect(
    undo(state, (transaction) => {
      state = checkedStructuredState(state, transaction).state;
    }),
  ).toBe(true);
  expect(visualToStructured(state.doc)).toEqual(content);
  expect(
    redo(state, (transaction) => {
      state = checkedStructuredState(state, transaction).state;
    }),
  ).toBe(true);
  expect(visualToStructured(state.doc)).toEqual(current);
  const lead = target.blocks[0].pos + 1;
  state = checkedStructuredState(
    state,
    state.tr.insertText('后续输入', lead),
  ).state;
  expect(undoDepth(state)).toBe(2);
  undo(state, (transaction) => {
    state = checkedStructuredState(state, transaction).state;
  });
  expect(visualToStructured(state.doc)).toEqual(current);
});

test('formula source and image caption use their own payload fields without changing resource identity', () => {
  const { content, state, text, find } = setup();
  const matches = find('frac|资源', true);
  const target = captureStructuredReplacement(
    state,
    matches,
    '$&X',
    true,
    text,
  )!;
  const current = checkedStructuredState(
    state,
    structuredReplacementTransaction(state, target)!,
  ).content!;
  expect(commandContext(current, 'formula')!.block).toMatchObject({
    latex: '\\fracX{a}{b}',
    display: true,
    sources: commandContext(content, 'formula')!.block.sources,
  });
  expect(commandContext(current, 'image')!.block).toMatchObject({
    resourceId: 'owned-exact-bytes',
    caption: '完整资源X关联',
    sources: commandContext(content, 'image')!.block.sources,
  });
  expect(target.count).toBe(2);
});

test('cross-block hits, overlapping offsets, empty regex hits and mismatched original are refused atomically', () => {
  const { state, text, find } = setup();
  for (const matches of [
    find('😀\n纵'),
    find('(?=合)', true),
    [find('合并')[0], find('合并')[0]],
    [{ from: -1, to: 3, line: 1, snippet: '' }],
  ])
    expect(
      captureStructuredReplacement(state, matches, '', false, text),
    ).toBeNull();
  expect(
    captureStructuredReplacement(
      state,
      find('合并'),
      '',
      false,
      text + 'changed',
    ),
  ).toBeNull();
  expect(undoDepth(state)).toBe(0);
});

test('document changes invalidate approval; selection-only changes retain the captured version', () => {
  const { state, text, find } = setup();
  const target = captureStructuredReplacement(
    state,
    find('😀'),
    '🧪',
    false,
    text,
  )!;
  const selected = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, 1)),
  );
  expect(structuredReplacementTransaction(selected, target)).not.toBeNull();
  const updated = checkedStructuredState(
    state,
    state.tr.insertText('新稿', 1),
  ).state;
  expect(structuredReplacementTransaction(updated, target)).toBeNull();
  expect(target.blocks[0]).toMatchObject({
    before: '正文前段 😀',
    after: '正文前段 🧪',
  });
});

test('literal replacement preserves Markdown characters and deletion keeps an empty identified block', () => {
  const { state, text, find } = setup();
  const target = captureStructuredReplacement(
    state,
    find('正文前段 😀'),
    '**$1**\\n',
    false,
    text,
  )!;
  const changed = checkedStructuredState(
    state,
    structuredReplacementTransaction(state, target)!,
  ).content!;
  expect(commandContext(changed, 'lead')!.block).toMatchObject({
    text: '**$1**\n',
  });
  const empty = captureStructuredReplacement(
    state,
    find('正文前段 😀'),
    '',
    false,
    text,
  )!;
  const deleted = checkedStructuredState(
    state,
    structuredReplacementTransaction(state, empty)!,
  ).content!;
  expect(commandContext(deleted, 'lead')!.block).toMatchObject({
    id: 'lead',
    kind: 'paragraph',
    text: '',
    review: 'needs-review',
  });
});

test('invalid oversized result never changes the original document or history', () => {
  const { state, text, find } = setup();
  const target = captureStructuredReplacement(
    state,
    find('合并'),
    'a'.repeat(1_100_000),
    false,
    text,
  )!;
  expect(() => structuredReplacementTransaction(state, target)).toThrow(
    'structured-content-too-large',
  );
  expect(undoDepth(state)).toBe(0);
  expect(visualToStructured(state.doc)).toEqual(setup().content);
});
