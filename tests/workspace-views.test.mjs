import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spaceModule } from './space-index.modules.mjs';

const { changeWorkspace, singleWorkspace, resolveViewTarget, openViewSide } =
  await import(spaceModule('workspace-views'));

const view = (id, top = 0, viewId = id.toLowerCase()) => ({
  viewId, place: { id, top },
});
const start = (id = 'A') => singleWorkspace('one', view(id, 11), 35);
const split = (from = 'a', other = view('B')) => ({
  type: 'compare', groupId: 'two', from, side: 'right', view: other,
});
const open = (from, id) => ({ type: 'open', from, view: view(id) });
const active = (group) => group.tabs.find((tab) => tab.viewId === group.current);
const ids = (group) => group.tabs.map((tab) => tab.viewId);
const checks = {
  inputReady: true,
  canCompare: (id) => ['A', 'B', 'C', 'D', 'E'].includes(id),
  isDirty: () => false,
};
function run(state, action, overrides) {
  const changed = changeWorkspace(state, action, { ...checks, ...overrides });
  assert.equal(changed.blocked, undefined);
  return changed.state;
}
function blocked(state, action, reason, overrides) {
  const changed = changeWorkspace(state, action, { ...checks, ...overrides });
  assert.equal(changed.blocked, reason);
  assert.equal(changed.state, state);
}

test('command targeting uses the requested side and rejects stale or empty ids', () => {
  const panes = { left: 'A', right: 'B' };
  assert.deepEqual(resolveViewTarget(panes, 'right'), { side: 'right', documentId: 'B' });
  assert.equal(resolveViewTarget(panes, 'single'), undefined);
  assert.equal(resolveViewTarget(panes, 'right', 'A'), undefined);
  assert.equal(resolveViewTarget(panes, 'left', ''), undefined);
  assert.equal(resolveViewTarget({ single: '' }, 'single'), undefined);
  assert.equal(openViewSide(panes, 'right', 'A'), 'left');
  assert.equal(openViewSide(panes, 'right', 'A', true), 'right');
  const same = { left: 'A', right: 'A' };
  assert.equal(openViewSide(same, 'right', 'A'), 'right');
  assert.equal(resolveViewTarget(same, 'right', 'A').side, 'right');
});

test('opening from C keeps C until a valid choice arrives and can place D on the left', () => {
  const old = run(start(), split());
  const c = run(run(old, { type: 'exit', keep: 'left' }), open('a', 'C'));
  const choose = split('c', view('D'));
  assert.equal(run(c, { ...choose, view: undefined }), c);
  blocked(c, split('c', view('epub')), 'unavailable');
  blocked(start('epub'), split('epub'), 'unavailable');
  blocked(c, split('b', view('D')), 'unavailable');
  blocked(c, { ...choose, groupId: c.left.id }, 'unavailable');
  blocked(c, split('c', view('D', 0, 'a')), 'unavailable');
  const right = run(c, choose);
  assert.equal(right.left.current, 'c');
  assert.equal(right.right.current, 'd');
  const left = run(c, { ...choose, side: 'left' });
  assert.equal(left.left.current, 'd');
  assert.equal(left.right.current, 'c');
  assert.deepEqual(ids(left.right), ['a', 'b', 'c']);
});

test('ordinary opening locates a live or background peer, sharing needs explicit intent', () => {
  const one = start();
  const duplicate = view('A', 98, 'a2');
  assert.equal(run(one, split('a', duplicate)), one);
  const pair = run(one, split());
  const locate = run(pair, { ...open('b', 'A'), replace: true });
  assert.equal(locate.left, pair.left);
  assert.equal(locate.right, pair.right);
  assert.equal(locate.inputGroup, pair.left.id);
  const hidden = run(pair, open('a', 'C'));
  const found = run(hidden, open('b', 'A'));
  assert.equal(found.left.current, 'a');
  assert.equal(found.right, hidden.right);
  assert.deepEqual(ids(found.left), ['a', 'c']);
  const shared = run(pair, { ...open('b', 'A'), view: duplicate, shared: true });
  assert.equal(shared.left.current, 'a');
  assert.equal(shared.right.current, 'a2');
  assert.deepEqual(ids(shared.right), ['b', 'a2']);
});

test('reading and searching in a second view does not redirect input; swap twice restores both groups', () => {
  const pair = run(start(), { ...split('a', view('A', 55, 'a2')), shared: true });
  const writing = run(pair, { type: 'activate', viewId: 'a' });
  const left = run(writing, { type: 'local', viewId: 'a', zoom: 90, query: '正文' });
  const right = run(left, {
    type: 'local', viewId: 'a2', zoom: 135, query: '批注',
    place: { id: 'A', top: 700, selection: { text: '右侧', backward: true, focused: false, y: 20 } },
  }, { inputReady: false });
  assert.equal(right.inputGroup, left.left.id);
  assert.equal(right.left, left.left);
  assert.equal(active(right.left).place.top, 11);
  assert.equal(active(right.left).zoom, 90);
  assert.equal(active(right.left).query, '正文');
  assert.equal(active(right.right).zoom, 135);
  assert.equal(active(right.right).query, '批注');
  const swapped = run(right, { type: 'swap' });
  assert.equal(swapped.ratio, 35);
  assert.equal(swapped.inputGroup, swapped.right.id);
  assert.equal(active(swapped.left).place.selection.backward, true);
  assert.deepEqual(run(swapped, { type: 'swap' }), right);
  blocked(right, { type: 'local', viewId: 'a2', place: { id: 'B' } }, 'unavailable');
});

test('undo replacement brings back the old view without discarding the new tab or redirecting the peer', () => {
  const pair = run(start(), split());
  const replaced = run(pair, { ...open('a', 'C'), replace: true });
  const moved = run(replaced, { type: 'local', viewId: 'c', place: { id: 'C', top: 88 } });
  const peer = run(moved, open('b', 'D'));
  const undo = { type: 'undo-replace', from: 'c' };
  const restored = run(peer, undo, { isDirty: () => true });
  assert.equal(restored.left.current, 'a');
  assert.equal(active(restored.left).place.top, 11);
  assert.equal(restored.left.tabs[1].place.top, 88);
  assert.equal(restored.right, peer.right);
  assert.equal(restored.inputGroup, restored.right.id);
  assert.deepEqual(restored.left.trail.visits.map((visit) => visit.id), ['A', 'C', 'A']);
  blocked(restored, { ...undo, from: 'a' }, 'unavailable');
  blocked(peer, undo, 'input', { inputReady: false });
});

test('exit keeps the requested or focused tab and retains both histories when splitting again', () => {
  let pair = run(start(), split());
  pair = run(run(pair, open('a', 'C')), open('b', 'D'));
  assert.equal(run(pair, { type: 'exit' }).left.current, 'd');
  const single = run(pair, { type: 'exit', keep: 'left' });
  assert.equal(single.right, undefined);
  assert.deepEqual(ids(single.left), ['a', 'c', 'b', 'd']);
  assert.equal(single.left.current, 'c');
  assert.equal(single.left.trail, pair.left.trail);
  const reopened = run(single, split('c', view('D', 500, 'duplicate')));
  assert.deepEqual(ids(reopened.left), ['a', 'c']);
  assert.deepEqual(ids(reopened.right), ['b', 'd']);
  assert.equal(reopened.right.current, 'd');
  assert.equal(reopened.right.trail, pair.right.trail);
  const back = run(reopened, { type: 'visit', from: 'd', index: 0 });
  assert.equal(back.right.current, 'b');
  assert.equal(back.left, reopened.left);
});

test('a late visit to a closed view cannot target the other copy of the document', () => {
  const shared = run(start(), { ...split('a', view('A', 33, 'a2')), shared: true });
  const pair = run(shared, open('a2', 'B'));
  const after = run(pair, { type: 'close', viewId: 'a2' });
  blocked(after, { type: 'visit', from: 'b', index: 0 }, 'unavailable');
  blocked(after, { type: 'activate', viewId: 'a2' }, 'unavailable');
  assert.equal(after.left, shared.left);
});

test('a pending edit prevents switching, swapping, replacing, exiting and closing the active view', () => {
  const pair = run(run(start(), split()), open('b', 'C'));
  for (const action of [
    { type: 'swap' }, { type: 'exit' }, { type: 'activate', viewId: 'b' },
    { ...open('c', 'D'), replace: true }, { type: 'close', viewId: 'c' },
  ]) blocked(pair, action, 'input', { inputReady: false });
  const closed = run(pair, { type: 'close', viewId: 'b' }, { inputReady: false });
  assert.equal(closed.right.current, 'c');
  assert.equal(closed.right.trail, pair.right.trail);
  assert.equal(closed.inputGroup, pair.inputGroup);
});

test('only the last dirty view needs protection, including hidden tabs; no neighbour is guessed', () => {
  const shared = run(start(), { ...split('a', view('A', 33, 'a2')), shared: true });
  const dirty = { isDirty: (id) => id === 'A' };
  const one = run(shared, { type: 'close', viewId: 'a' }, dirty);
  assert.equal(one.left.current, 'a2');
  blocked(one, { type: 'close', viewId: 'a2' }, 'unsaved', dirty);
  const hidden = run(one, open('a2', 'C'));
  blocked(hidden, { type: 'close', viewId: 'a2' }, 'unsaved', dirty);
  blocked(hidden, { type: 'close', viewId: 'c' }, 'choose-next');
  const last = run(hidden, { type: 'close', viewId: 'c', nextViewId: 'a2' });
  assert.equal(last.left.current, 'a2');
  assert.equal(run(last, { type: 'close', viewId: 'a2' }), null);
});

test('A1 → B → A2 → C can revisit both places and branch without clipping the other pane', () => {
  let state = run(start(), split('a', view('D')));
  state = run(run(state, open('a', 'B')), open('b', 'A'));
  state = run(state, { type: 'local', viewId: 'a', place: { id: 'A', top: 222 } });
  state = run(state, open('a', 'C'));
  const other = state.right;
  for (const [index, top] of [[2, 222], [1, 0], [0, 11]]) {
    state = run(state, { type: 'visit', from: state.left.current, index });
    assert.equal(active(state.left).place.top, top);
  }
  state = run(state, open('a', 'E'));
  assert.deepEqual(state.left.trail.visits.map((visit) => visit.id), ['A', 'E']);
  assert.deepEqual(ids(state.left), ['a', 'b', 'c', 'e']);
  for (let i = 0; i < 110; i++)
    state = run(state, open(state.left.current, i % 2 ? 'B' : 'C'));
  assert.equal(state.left.trail.visits.length, 100);
  assert.equal(state.left.trail.at, 99);
  assert.equal(state.right, other);
});
