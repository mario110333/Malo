import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spaceModule } from './space-index.modules.mjs';

const { DEFAULT_COMPARISON, swapPanes } = await import(spaceModule('comparison'));
const { comparisonEditor, editingSide } = await import(spaceModule('comparison-editor'));
const views = { left: 'first', right: 'second' };
const swapped = { left: views.right, right: views.left };
const pair = { ...DEFAULT_COMPARISON, left: 'A', right: 'A' };
const right = { viewId: views.right, documentId: 'A' };
const enter = (target, mode) => ({ type: 'enter', target, mode });
const mode = (target, mode) => ({ type: 'mode', target, mode });

test('the source editor follows its view across a shared-draft swap, not focus or its old column', () => {
  const editor = comparisonEditor(null, enter(right, 'source'));
  assert.equal(editingSide(editor, pair, views), 'right');
  assert.equal(editingSide(editor, { ...pair, focus: 'right' }, views), 'right');
  assert.equal(editingSide(editor, swapPanes(pair), swapped), 'left');
  assert.equal(editingSide(editor, { ...pair, right: 'B' }, swapped), 'left');
  assert.equal(editingSide(editor, { ...pair, left: 'B' }, swapped), null);
});

test('a peer must acquire the editor before entering and a late exit cannot release the new owner', () => {
  const left = { viewId: views.left, documentId: 'A' };
  const visual = comparisonEditor(null, enter(left, 'visual'));
  assert.equal(comparisonEditor(visual, mode(right, 'source')), visual);
  const released = comparisonEditor(visual, mode(left, 'read'));
  assert.equal(released, null);
  const source = comparisonEditor(released, enter(right, 'source'));
  assert.deepEqual(comparisonEditor(visual, enter(right, 'source')), source);
  assert.equal(comparisonEditor(released, mode(left, 'visual')), null);
  assert.equal(comparisonEditor(source, mode(left, 'read')), source);
  assert.equal(comparisonEditor(source, mode({ ...right, documentId: 'B' }, 'read')), source);
  assert.equal(comparisonEditor(source, mode(right, 'visual')).mode, 'visual');
});

test('reading in the editor can resume linking, while a peer scroll and source mode keep it paused', () => {
  const read = viewId => ({ type: 'resume', viewId });
  const editor = comparisonEditor(null, enter(right, 'visual'));
  assert.equal(editor.paused, true);
  assert.equal(comparisonEditor(editor, read(views.left)), editor);
  const resumed = comparisonEditor(editor, read(views.right));
  assert.equal(resumed.paused, false);
  assert.equal(comparisonEditor(resumed, read(views.right)), resumed);
  assert.deepEqual(comparisonEditor(resumed, { type: 'input' }), editor);
  assert.deepEqual(comparisonEditor(editor, read()), resumed);
  const source = comparisonEditor(resumed, mode(right, 'source'));
  assert.equal(source.paused, true);
  assert.equal(comparisonEditor(source, read()), source);
  assert.equal(comparisonEditor(source, read(views.right)), source);
  assert.equal(comparisonEditor(source, mode(right, 'visual')).paused, true);
});
