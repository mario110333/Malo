import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spaceModule } from './space-index.modules.mjs';
const session = await import(spaceModule('editor-session'));

test('a ten-document detour keeps both starting panes without enlarging the eight-document cache', () => {
  const { pruneEditorSessions, saveEditorState, getEditorState } = session;
  const ids = ['W', 'A', ...Array.from({ length: 10 }, (_, i) => 'B' + i)];
  pruneEditorSessions(ids);
  const save = (i) =>
    saveEditorState('visual', ids[i], ids[i], { undo: i + 1 });
  const get = (i) => getEditorState('visual', ids[i])?.state?.undo;
  save(0);
  save(1);
  saveEditorState('source', 'A', 'A', { head: 23 });
  const release = session.retainEditorStates(ids.slice(0, 2));
  try {
    for (let i = 2; i < ids.length; i++) save(i);
    assert.equal(get(0), 1);
    assert.equal(get(1), 2);
    assert.equal(getEditorState('source', 'A').state.head, 23);
    assert.equal(ids.filter((_, i) => get(i)).length, 8);
    assert.equal(get(ids.length - 1), 12);
    pruneEditorSessions(ids.slice(1));
    assert.equal(get(0), undefined);
  } finally {
    release();
  }
  for (let i = 2; i < ids.length; i++) save(i);
  assert.equal(get(1), undefined);
  pruneEditorSessions([]);
});
