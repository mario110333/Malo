import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spaceModule } from './space-index.modules.mjs';

const comparison = await import(spaceModule('comparison'));
const { DEFAULT_COMPARISON, sideForDocument, panePosition, withPanePosition } =
  comparison;
const at = (scrollTop) => ({
  scrollTop,
  percent: scrollTop / 10,
  updatedAt: 1,
});
test('a shared document has two views, with one focus and one document identity', () => {
  let state = {
    ...DEFAULT_COMPARISON,
    left: 'A',
    right: 'A',
    focus: 'right',
    positions: { A: at(50) },
  };
  assert.equal(sideForDocument(state, 'A'), 'right');
  assert.equal(sideForDocument(state, 'A', 'left'), 'left');
  assert.equal(sideForDocument(state, 'missing'), undefined);
  state = withPanePosition(state, 'right', 'A', at(790));
  state = withPanePosition(state, 'left', 'A', at(20));
  assert.equal(panePosition(state, 'left').scrollTop, 20);
  assert.equal(panePosition(state, 'right').scrollTop, 790);
  assert.deepEqual(Object.keys(state.positions), ['A']);
  assert.equal(state.positions.A.scrollTop, 790);
  const split = { ...state, left: 'B' };
  assert.equal(sideForDocument(split, 'A', 'left'), 'right');
  assert.equal(panePosition(split, 'left'), undefined);
  assert.equal(panePosition(split, 'right').scrollTop, 790);
  assert.equal(withPanePosition(split, 'left', 'A', at(201)), split);
});
test('shared panes do not overwrite the peer while it is mounting', () => {
  const state = {
    ...DEFAULT_COMPARISON,
    left: 'A',
    right: 'A',
    focus: 'left',
    positions: { A: at(800) },
  };
  const changed = withPanePosition(state, 'left', 'A', at(90));
  assert.equal(panePosition(changed, 'right').scrollTop, 800);
  assert.equal(panePosition(changed, 'left').scrollTop, 90);
  const other = withPanePosition(
    { ...changed, right: 'B' },
    'right',
    'B',
    at(44),
  );
  assert.equal(panePosition(other, 'right').scrollTop, 44);
  assert.equal(panePosition(other, 'left').scrollTop, 90);
});
