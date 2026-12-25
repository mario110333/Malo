import assert from 'node:assert/strict';
import test from 'node:test';
import { spaceModule } from './space-index.modules.mjs';

const {
  changeSession, capturePlaces, emptySession, openInSession, openPair,
  pruneSession, recoverSession, serializeTabs, workspaceId,
} = await import(spaceModule('workspace-session'));
const allowed = id => ['A', 'B', 'C', 'D'].includes(id);
const originals = ['A', 'B', 'C', 'D'].map(id => ({ id, name: '同名.md', filePath: id + '/同名.md' }));
const ids = group => group.tabs.map(tab => tab.place.id);
const group = (keys, current = 0) => ({ current, tabs: keys.map((id, i) => ({ id, zoom: 100 + i })) });
const open = (state, id, side) => openInSession(state, id, { side }, allowed);

test('missing active tabs preserve explicit survivors across a second restart without substituting a file', () => {
  const { session, missing } = recoverSession({ activeId: 'A', tabSession: {
    left: group(['removed', 'A', 'C']), right: group(['D', 'gone'], 1),
  } }, originals);
  assert.ok(missing);
  assert.equal(workspaceId(session.views), '');
  const tabSession = serializeTabs(session.views, session.waiting);
  assert.equal(tabSession.left.current, -1);
  const again = recoverSession({ tabSession }, originals);
  assert.equal(again.missing, false);
  assert.equal(again.session.views, null);
  assert.equal(openInSession(again.session, 'C', { viewId: 'unknown' }, allowed), undefined);
  const next = open(again.session, 'C');
  assert.deepEqual(ids(next.views.left), ['A', 'C', 'D']);
  assert.equal(workspaceId(next.views), 'C');
  assert.equal(next.views.left.tabs[1].zoom, 102);
  assert.deepEqual(ids(open(again.session, 'B').views.left), ['A', 'C', 'D', 'B']);
});

test('a valid side survives malformed, cold and incompatible partners without silently opening another document', () => {
  const docs = [...originals, { id: 'cold', unloaded: true }, { id: 'X', structured: {} }];
  for (const [left, keys] of [[{}, ['C']], [group(['cold', 'D']), ['cold', 'D', 'C']], [group(['X']), ['X', 'C']]]) {
    const { session, missing } = recoverSession({
      comparison: { ...emptySession.comparison, focus: 'right' },
      tabSession: { left, right: group(['C']) },
    }, docs);
    assert.ok(missing);
    assert.equal(session.views.right, undefined);
    assert.equal(workspaceId(session.views), 'C');
    assert.deepEqual(ids(session.views.left), keys);
  }
  assert.equal(recoverSession({ tabSession: null, activeId: 'B' }, docs).session.views, null);
  assert.equal(recoverSession({ activeId: 'unavailable' }, docs).session.views, null);
  assert.equal(workspaceId(recoverSession({ activeId: 'B' }, docs).session.views), 'B');
});

test('serializing a same-document pair keeps only references, order and bounded per-view zoom', () => {
  const pair = openPair(emptySession, 'A', 'A', 'right', allowed);
  const saved = capturePlaces(pair, [
    { id: 'A', top: 47, selection: 'private', text: 'draft' },
    { id: 'A', top: 242, filePath: 'C:/private', grant: 'none' },
  ]);
  assert.equal(saved.views.left.tabs[0].place.top, 47);
  assert.equal(saved.views.right.tabs[0].place.top, 242);
  assert.notEqual(saved.views.left.current, saved.views.right.current);
  const tabSession = JSON.parse(JSON.stringify(serializeTabs(saved.views)));
  assert.deepEqual(tabSession, { left: { tabs: [{ id: 'A' }], current: 0 }, right: { tabs: [{ id: 'A' }], current: 0 } });
  tabSession.left.tabs[0].zoom = 235;
  tabSession.right.tabs[0].zoom = 145;
  const { session } = recoverSession({ tabSession, comparison: pair.comparison }, originals);
  assert.equal(session.views.left.tabs[0].zoom, undefined);
  assert.equal(session.views.right.tabs[0].zoom, 145);
  assert.equal(session.comparison.focus, 'right');
  assert.equal(openPair(session, 'A', 'X', 'left', allowed), undefined);
});

test('explicitly resuming with either side retained restores membership, visit cursors and same-document identity', () => {
  for (const keep of ['left', 'right']) {
    for (const same of [false, true]) {
      let pair = openPair(emptySession, 'A', 'B', 'left', allowed);
      pair = open(open(pair, 'C', 'left'), 'D', 'right');
      if (same) pair = openInSession(pair, 'C', { side: 'right', shared: true }, allowed);
      const one = changeSession(pair, { type: 'exit', keep }, allowed);
      const resumed = openPair(one, 'C', same ? 'C' : 'D', keep, allowed);
      for (const side of ['left', 'right']) {
        assert.deepEqual(ids(resumed.views[side]), ids(pair.views[side]));
        assert.equal(resumed.views[side].current, pair.views[side].current);
        assert.deepEqual(resumed.views[side].trail, pair.views[side].trail);
      }
      assert.equal(resumed.comparison.focus, keep);
    }
  }
});

test('pruning removes references from parked groups without cloning the library or changing other visits', () => {
  const pair = open(open(openPair(emptySession, 'A', 'B', 'left', allowed), 'C', 'left'), 'D', 'right');
  const merged = changeSession(pair, { type: 'exit', keep: 'left' }, allowed);
  const alone = pruneSession(merged, new Set(['A', 'C', 'D', 'extra']), 'C');
  const next = openPair(alone, 'C', 'D', 'right', allowed);
  assert.deepEqual(ids(next.views.left), ['A', 'C']);
  assert.deepEqual(ids(next.views.right), ['D']);
  assert.deepEqual(next.views.left.trail, pair.views.left.trail);
  assert.equal(next.views.right.trail.at, 0);
  assert.equal(next.views.right.trail.visits.length, 1);
  const waiting = pruneSession(next, new Set(['A']), '');
  assert.equal(waiting.views, null);
  assert.deepEqual(ids({ tabs: waiting.waiting }), ['A']);
  assert.equal(serializeTabs(null, pruneSession(waiting, new Set(), '').waiting), null);
});
