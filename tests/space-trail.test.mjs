import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spaceModule } from './space-index.modules.mjs';

const { advance, paneDestination, trailFor } = await import(
  spaceModule('reading-trail')
);
const { createSpaceIndex } = await import(spaceModule('space-index'));

test('navigation preserves each A in A → B → A and only branches after opening a new destination', () => {
  const a = { id: 'A', top: 52 },
    b = { id: 'B', top: 26 },
    a2 = { id: 'A', top: 99 };
  const atB = advance(undefined, a, b);
  const loop = advance(atB, b, a2);
  assert.deepEqual(atB.visits, [a, b]);
  const back = advance(loop, a2, 1);
  assert.deepEqual(back.visits[back.at], b);
  assert.deepEqual(advance(back, b, 2), loop);
  assert.deepEqual(advance(back, b, { id: 'C' }).visits, [a, b, { id: 'C' }]);
  assert.deepEqual(advance(loop, a2, 0).visits[0], a);
  assert.equal(trailFor(back, 'outside').visits.length, 1);
});
test('history of a cross-pane chapter jump keeps the old position in that pane', () => {
  const start = { id: 'b', top: 14 },
    end = { id: 'b', top: 1064 };
  const chain = advance(undefined, start, { id: 'b' });
  assert.deepEqual(advance(chain, end, 0), { visits: [start, end], at: 0 });
  assert.deepEqual(advance(chain, end, -1), chain);
});
test('100 visits bound without mutating saved navigation', () => {
  let t;
  for (let i = 0; i < 300; i++)
    t = advance(t, { id: String(i) }, { id: String(i + 1) });
  assert.equal(t.at, 99);
  assert.equal(t.visits[0].id, '201');
  assert.equal(t.visits.length, 100);
});
test('a deliberate side choice uses the original panes and never duplicates the same editor', () => {
  const set = (original, side, id) => paneDestination(original, { side, id });
  assert.deepEqual(set(['a', 'b'], 'right', 'd'), ['a', 'd']);
  assert.deepEqual(set(['a', 'b'], 'left', 'd'), ['d', 'b']);
  assert.deepEqual(set(['a', 'b'], 'right', 'a'), ['a', 'b']);
  assert.deepEqual(set(['a', 'a'], 'right', 'a'), ['a', 'a']);
  assert.deepEqual(set(['a'], 'left', 'd'), ['d', 'a']);
  assert.deepEqual(set(['a'], 'right', 'd'), ['a', 'd']);
  assert.deepEqual(set(['a'], 'right', 'a'), ['a']);
});
test('explicit refresh checks a clean entrance on disk and prefers an unsaved entrance', async () => {
  const entryPath = 'D:\\source\\root.md';
  const handlers = new Set();
  let reads = 0;
  const bridge = {
    addEventListener: (_, fn) => handlers.add(fn),
    removeEventListener: (_, fn) => handlers.delete(fn),
    postMessage(msg) {
      const { operation, requestId } = JSON.parse(msg.slice(5));
      assert.equal(operation, 'space-read');
      reads++;
      const result = {
        files: [
          {
            path: entryPath,
            content: '# changed',
            version: 'a'.repeat(64),
            fragment: '',
          },
        ],
      };
      for (const fn of handlers)
        fn({ data: { type: 'file-result', requestId, ok: true, result } });
    },
  };
  const options = { entryPath, bridge, source: '# old', refreshEntry: true };
  const index = createSpaceIndex(options);
  assert.equal((await index.read(entryPath, entryPath)).source, '# changed');
  index.dispose();
  const draft = createSpaceIndex({
    ...options,
    source: '# draft',
    documents: [
      {
        filePath: entryPath,
        draft: '# draft',
        id: 'abc',
        name: 'root.md',
        content: '# old',
      },
    ],
  });
  assert.equal((await draft.read(entryPath, entryPath)).source, '# draft');
  draft.dispose();
  assert.equal(reads, 1);
  assert.equal(handlers.size, 0);
});
