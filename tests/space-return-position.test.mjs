import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spaceModule } from './space-index.modules.mjs';
const trail = await import(spaceModule('reading-trail'));

const places = ['一', '二', '三', '四', '五', '六', '七'];
const resolve = (items, index = 3, prior = places) => {
  const saved = trail.rememberParagraph(index, prior.length, (k) => prior[k]);
  return trail.locateParagraph(saved, items.length, (k) => items[k]);
};
test('resume the same paragraph after insertion rather than keeping its former index', () => {
  assert.equal(resolve(places), 3);
  assert.equal(resolve([...Array(20).fill('前插'), ...places]), 23);
  assert.equal(resolve(places.slice(2)), 1);
  assert.equal(resolve(['四', '五', '六'], 0, ['四', '五']), 0);
});
test('equal text elsewhere must not substitute for an unverified former paragraph', () => {
  assert.equal(resolve(['别稿', '四', '无关']), undefined);
  assert.equal(resolve([...places, ...places]), undefined);
  assert.equal(resolve(['甲', '乙', '丙']), undefined);
  assert.equal(resolve(['三', '四', '五', '其他', '四', '结尾']), 1);
});
test('unchanged place is checked locally and no surrounding document is copied', () => {
  let calls = 0;
  const read = (i) => {
    calls++;
    return String(i);
  };
  const saved = trail.rememberParagraph(1000, 100000, read);
  assert.equal(trail.locateParagraph(saved, 100000, read), 1000);
  assert.ok(calls <= 6);
});
