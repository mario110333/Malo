import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../windows/StartupRaster.js', import.meta.url), 'utf8');
const reader = 'https://moonreader.local/index.html';

// Model the disposable initial document. The actual GPU path needs WebView2.
function prepare({ href = 'about:blank', hidden = false, reduced = false } = {}) {
  const timers = new Map(), frames = [], tiles = new Set();
  const location = { href };
  const bar = { style: {}, addEventListener(name, fn) { this[name] = fn; } };
  const document = {
    hidden,
    body: { append: tile => tiles.add(tile) },
    createElement(tag) {
      assert.equal(tag, 'div');
      return {
        style: {}, append() {}, setAttribute(name, value) { this[name] = value; },
        querySelector(selector) { assert.equal(selector, 'span'); return bar; },
        remove() { tiles.delete(this); },
      };
    },
  };
  runInNewContext('(' + source + ')(812)', {
    location, document, matchMedia: () => ({ matches: reduced }),
    getComputedStyle: el => el.style,
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; },
    clearTimeout: ms => timers.delete(ms),
    requestAnimationFrame: fn => frames.push(fn),
  });
  return { document, location, bar, tiles, timers, frames, tick(ms) {
    const fn = timers.get(ms);
    timers.delete(ms);
    fn();
  } };
}

test('raster preparation belongs only to a visible initial blank page', () => {
  assert.equal(prepare({ href: reader }).timers.size, 0);
  assert.equal(prepare({ hidden: true }).timers.size, 0);
  for (const reason of ['navigation', 'hidden', 'detached']) {
    const p = prepare();
    if (reason === 'navigation') p.location.href = reader;
    if (reason === 'hidden') p.document.hidden = true;
    if (reason === 'detached') p.document.body = null;
    p.tick(812);
    assert.equal(p.tiles.size, 0);
    assert.equal(p.timers.size, 0);
  }
});

test('one inert tile is released on completion, reduced motion or timeout', () => {
  for (const reason of ['transition', 'reduced', 'timeout']) {
    const p = prepare({ reduced: reason === 'reduced' });
    assert.equal(p.tiles.size, 0);
    p.tick(812);
    assert.equal(p.tiles.size, 1);
    const [tile] = p.tiles;
    assert.equal(tile.inert, true);
    assert.equal(tile['aria-hidden'], 'true');
    assert.match(tile.style.cssText, /pointer-events:none/);
    assert.doesNotMatch(tile.innerHTML, /https?:|<button|<a |<script|onload|onclick/i);
    if (reason === 'transition') p.bar.transitionend();
    if (reason === 'timeout') p.tick([...p.timers.keys()][0]);
    if (reason === 'reduced') {
      assert.equal(p.bar.style.transform, undefined);
      p.frames.shift()();
      p.frames.shift()();
    }
    assert.equal(p.tiles.size, 0);
    assert.equal(p.timers.size, 0);
  }
});
