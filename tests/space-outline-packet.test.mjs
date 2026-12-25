import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spaceModule } from './space-index.modules.mjs';
const { parseOutline } = await import(spaceModule('space-outline'));
const { packOutlines, unpackOutlines } = await import(
  spaceModule('space-outline-packet')
);
const read = (source, path = 'D:\\笔记 1\\分馆\\00003\\README.md') => ({
  outline: parseOutline({ path, source, links: true }),
});
const batch = () => [
  read('# 无出链'),
  { error: 'parse' },
  read(
    '# 原句\r\n' +
      Array.from(
        { length: 29 },
        (_, i) =>
          '前文' +
          i +
          ' [**门**](../00029/README.md#字) 与 [门](../00029/README.md#字) 再见 [a\\]b](<../分 馆/README.md>)',
      ).join('\r\n\r\n'),
  ),
  read('[字](a.md)'),
  { error: 'too-large' },
];

test('a transferred outline batch preserves reference identity and all optional fields', () => {
  const rows = batch();
  const links = rows[2].outline.links;
  assert.ok(links.length >= 58);
  assert.equal(links[0].ref.occurrence, 0);
  assert.equal(links[1].ref.occurrence, 1);
  assert.equal(links[0].ref.label, '门');
  assert.notEqual(links[0].ref.column, links[1].ref.column);
  Object.assign(links.at(-1).ref, {
    column: undefined,
    context: undefined,
    contextOffset: undefined,
    occurrence: undefined,
    total: undefined,
  });
  const packed = packOutlines(rows);
  assert.ok(packed.slots instanceof Uint32Array);
  assert.equal(packed.rows[2].outline.links.length, 0);
  const clone = structuredClone(packed, { transfer: [packed.slots.buffer] });
  assert.equal(packed.slots.buffer.byteLength, 0);
  const decoded = unpackOutlines(clone, rows.length);
  assert.deepEqual(decoded, rows);
  // Entry choice changes the batch boundary. Keep the byte sequence of a
  // citation identical whether it arrives alone or in a packed response.
  for (const [i, row] of rows.entries()) {
    for (const [n, link] of (row.outline?.links ?? []).entries())
      assert.equal(
        JSON.stringify(decoded[i].outline.links[n]),
        JSON.stringify(link),
      );
  }
});
test('small batches and later previews use the existing message shape', () => {
  const tiny = [read('[a](a.md)'), { error: 'parse' }];
  assert.equal(packOutlines(tiny), tiny);
  assert.equal(unpackOutlines(tiny, 2), tiny);
  assert.throws(() => unpackOutlines(tiny, 3));
  const rows = batch();
  rows[2].outline.links[10].ref.anchorLine = 3;
  assert.equal(packOutlines(rows), rows);
});
test('reject a malformed batch instead of shifting references onto the next source', () => {
  const invalid = (change) => {
    const rows = batch();
    const packet = packOutlines(rows);
    change(packet);
    assert.throws(
      () => unpackOutlines(packet, rows.length),
      /Invalid space outline batch/,
    );
  };
  invalid((p) => p.rows.pop());
  invalid((p) => (p.slots = p.slots.slice(0, -1)));
  invalid((p) => (p.slots = Uint32Array.from([...p.slots, 0])));
  invalid((p) => (p.slots[3] = p.words.length));
  invalid((p) => (p.slots[1] = 1));
  invalid((p) => (p.slots[2] = 0xffffffff));
  invalid((p) => (p.slots[7] = p.words.length));
});
