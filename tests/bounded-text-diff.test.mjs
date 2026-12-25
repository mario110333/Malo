import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundedTextDifferences } from '../lib/bounded-text-diff.ts';

function verify(before, after) {
  const result = boundedTextDifferences(before, after);
  let cursor = 0, rebuilt = '';
  for (const change of result.changes) {
    assert.ok(change.beforeStart >= cursor);
    for (const [text, start, end] of [[before, change.beforeStart, change.beforeEnd], [after, change.afterStart, change.afterEnd]]) {
      assert.ok(start <= end && end <= text.length);
      assert.ok(!/[\uDC00-\uDFFF]/.test(text[start] ?? ''));
      assert.ok(!/[\uDC00-\uDFFF]/.test(text[end] ?? ''));
    }
    rebuilt += before.slice(cursor, change.beforeStart) + after.slice(change.afterStart, change.afterEnd);
    cursor = change.beforeEnd;
  }
  assert.equal(rebuilt + before.slice(cursor), after);
  return result;
}
test('separates dispersed replacements and insertions, preserving CRLF and emoji', () => {
  const result = verify('first old\r\nstable😀\r\nlast remove\n', 'first new\r\nstable😀\r\nlast add\nextra\n');
  assert.equal(result.limited, false);
  assert.ok(result.changes.length >= 3);
  verify('a😀same😁z', 'a😁same😀z');
  verify('a\r\nb\r\nc', 'a\nb\rc\n');
  assert.deepEqual(verify('same', 'same').changes, []);
  verify('', '😀\nadded');
  verify('removed😀', '');
});
test('long text and quadratic workloads return an explicit complete coarse range', () => {
  assert.equal(verify('a'.repeat(200001), 'b'.repeat(200001)).limited, true);
  assert.equal(verify(Array.from({length: 5000}, (_, i) => 'old ' + i).join('\n'), 'new').limited, true);
  assert.equal(verify('a'.repeat(1500), 'b'.repeat(1500)).limited, true);
});
test('all returned ranges reconstruct the new text across repeat and boundary cases', () => {
  const values = ['', 'a', 'b', '😀', '\n', '\r\n', 'same'];
  for (let seed = 0; seed < 150; seed++) {
    let state = seed + 1;
    const pick = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return values[state % values.length]; };
    const before = Array.from({length: 12}, pick).join(''), after = Array.from({length: 14}, pick).join('');
    verify(before, after);
  }
});
