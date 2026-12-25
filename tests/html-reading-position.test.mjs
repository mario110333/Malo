import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const urls = new Map();
function moduleUrl(name) {
  if (urls.has(name)) return urls.get(name);
  const source = readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
  const compiled = stripTypeScriptTypes(source).replace(/from '(\.\/[^']+)'/gu, (_match, dependency) => `from '${moduleUrl(dependency.slice(2))}'`);
  const url = `data:text/javascript;base64,${Buffer.from(`${compiled}\n//# sourceURL=malo-test:///${name}.mjs`).toString('base64')}`;
  urls.set(name, url); return url;
}
const { htmlReadingPosition, resolveHtmlPosition } = await import(moduleUrl('html-reader-content'));
const version = 'a'.repeat(64);
const content = text => ({ text, chapterId: 'html' });

test('stored HTML positions use UTF16 units and reject an offset inside a surrogate pair', () => {
  const value = content('A😀B');
  assert.throws(() => htmlReadingPosition(value, version, 2), /html-position-out-of-range/);
  const position = htmlReadingPosition(value, version, 3);
  assert.equal(position.quote, 'B'); assert.equal(resolveHtmlPosition(value, version, position), 3);
  assert.equal(resolveHtmlPosition(value, version, { ...position, utf16Offset: 2, quote: '\ude00B' }), null);
});

test('the stored quote cannot end with an isolated UTF16 surrogate', () => {
  const value = content('x'.repeat(63) + '😀 end');
  const position = htmlReadingPosition(value, version, 0);
  assert.equal(position.quote, 'x'.repeat(63)); assert.ok(position.quote.isWellFormed());
  assert.equal(resolveHtmlPosition(value, version, position), 0);
});

test('identical quotes keep their explicit offset and changed source, chapter or text cannot claim the old position', () => {
  const repeated = '重复 😀 é', value = content(`${repeated}\n${repeated}`);
  const position = htmlReadingPosition(value, version, repeated.length + 1);
  assert.equal(resolveHtmlPosition(value, version, position), repeated.length + 1);
  assert.equal(resolveHtmlPosition(value, 'b'.repeat(64), position), null);
  assert.equal(resolveHtmlPosition({ ...value, chapterId: 'another' }, version, position), null);
  assert.equal(resolveHtmlPosition(content('changed'), version, position), null);
});
