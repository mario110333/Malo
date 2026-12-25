import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spaceModule } from './space-index.modules.mjs';

const {
  splitColumns, dragRatio, keyboardRatio, workspaceSize, tabRowBudget, tabTargetAt,
  sameTabTarget, footerBudget, progressBudget, READING_DIVIDER_HIT_WIDTH,
} = await import(spaceModule('workspace-geometry'));

// Figure measurements and font estimates are fixtures, not product breakpoints.
const metrics = {
  rail: 64, minimumReadingWidth: 700, rightInset: 13, occupiedTaskWidth: 0,
  header: 80, tools: 44, footer: 106, bottomInset: 8,
};
const desktop = { width: 1440, height: 900 };
const expanded = { width: 264, collapsed: false };

test('one split line consumes no extra width and survives a non-central grab and reverse drag', () => {
  assert.ok(READING_DIVIDER_HIT_WIDTH >= 12);
  for (const width of [410, 886, 1163, 1363, 885.625]) {
    for (const ratio of [20, 42, 50, 80]) {
      const { left, right } = splitColumns(width, ratio);
      assert.equal(left, width * ratio / 100);
      assert.equal(left + right, width);
      for (const grab of [-5, 0, 5]) {
        const down = left + grab;
        assert.equal(dragRatio(ratio, 0, width), ratio);
        for (const target of [80, 42, 20]) {
          const moved = width * target / 100 + grab;
          assert.ok(Math.abs(dragRatio(ratio, moved - down, width) - target) < 1e-10);
        }
      }
    }
  }
  assert.deepEqual(splitColumns(410, 0), { left: 82, right: 328 });
  assert.deepEqual(splitColumns(410, 100), { left: 328, right: 82 });
  assert.equal(dragRatio(50, -900, 410), 20);
  assert.equal(dragRatio(50, 900, 410), 80);
  assert.equal(dragRatio(0, 420, 1000), 42); // task/source absolute offset
});

test('separator keyboard steps respect orientation, endpoints and Home', () => {
  assert.equal(keyboardRatio(42, 'ArrowLeft', false), 40);
  assert.equal(keyboardRatio(42, 'ArrowRight', false), 44);
  assert.equal(keyboardRatio(21, 'ArrowLeft', false), 20);
  assert.equal(keyboardRatio(79, 'ArrowRight', false), 80);
  assert.equal(keyboardRatio(80, 'Home', false), 50);
  assert.equal(keyboardRatio(42, 'ArrowDown', false), null);
  assert.equal(keyboardRatio(42, 'ArrowLeft', true), null);
  assert.equal(keyboardRatio(42, 'ArrowUp', true), 40);
  assert.equal(keyboardRatio(42, 'ArrowDown', true), 44);
});

test('manual width survives a temporary rail, overlay and cancellation, manual folding survives widening', () => {
  const resized = Object.freeze({ width: 344, collapsed: false });
  const narrow = { width: 952, height: 592 };
  const rail = { ...metrics, rail: 56, rightInset: 10 };
  assert.equal(workspaceSize(desktop, expanded, metrics).width, 1163);
  assert.equal(workspaceSize(desktop, resized, metrics).sidebar, 344);
  const folded = workspaceSize(narrow, resized, rail);
  assert.equal(folded.sidebar, 56);
  assert.equal(folded.width, 886);
  assert.deepEqual(splitColumns(folded.width, 50), { left: 443, right: 443 });
  assert.deepEqual(workspaceSize(narrow, resized, rail, 304), { ...folded, overlay: 304 });
  assert.deepEqual(workspaceSize(narrow, resized, rail), folded);
  assert.equal(workspaceSize(desktop, resized, metrics).sidebar, 344);
  assert.equal(workspaceSize(desktop, { ...resized, collapsed: true }, metrics).width, 1363);
  const edge = resized.width + rail.minimumReadingWidth + rail.rightInset;
  for (const width of [edge + 1, edge, edge - 1, edge]) {
    const size = workspaceSize({ width, height: 592 }, resized, rail);
    assert.equal(size.sidebar, width < edge ? 56 : 344);
  }
  const task = workspaceSize(desktop, expanded, { ...metrics, occupiedTaskWidth: 280 });
  assert.equal(task.width, 1163 - 280);
});

test('available reading height is independent of which pane is narrow', () => {
  for (const [height, remaining] of [[554, 316], [360, 122], [100, 0]]) {
    const size = workspaceSize({ width: 470, height }, expanded, { ...metrics, rail: 52, rightInset: 8 });
    assert.equal(size.width, 410);
    assert.equal(size.height, remaining);
    assert.equal(splitColumns(size.width, 20).left, splitColumns(size.width, 80).right);
  }
});

test('tab budget flags incompatible targets instead of covering text, dirty dot or window controls', () => {
  const tabs = (count, content, tail = 0) => Array.from({ length: count }, () => ({ content, tail }));
  // Six labels including suffix, then four compact labels on each side.
  assert.ok(tabRowBudget(1163, 200, tabs(6, 112, 10), 28).permanent <= 963);
  assert.ok(tabRowBudget(581.5, 100, tabs(4, 88, 10), 28).fits);
  const narrow = tabRowBudget(443, 5 + 28 + 86, tabs(3, 88), 28);
  assert.deepEqual(narrow, { available: 324, permanent: 348, compact: 348, fits: false });
  assert.equal(tabRowBudget(82, 28, tabs(1, 30 + 6), 28).fits, false);
  // If a different measured label fits with a free tail, reuse that tail once.
  const fit = tabRowBudget(443, 119, tabs(3, 80, 12), 28);
  assert.equal(fit.compact, 324);
  assert.equal(fit.fits, true);
  assert.ok(fit.permanent > fit.available);
  assert.equal(tabRowBudget(442, 119, tabs(3, 80, 12), 28).fits, false);
});

test('switch and close are disjoint and require the same action and identity on release', () => {
  const target = (x, visible = true, id = 'a') => tabTargetAt(id, x, 116, visible ? 28 : 0);
  assert.equal(target(87.99).action, 'switch');
  assert.equal(target(88).action, 'close');
  assert.equal(target(116), null);
  assert.equal(target(-1), null);
  assert.equal(sameTabTarget(target(100, false), target(100)), false);
  assert.equal(sameTabTarget(target(90), target(90, true, 'b')), false);
  assert.equal(sameTabTarget(target(90), target(116)), false);
  assert.equal(sameTabTarget(target(90), target(111)), true);
  assert.equal(sameTabTarget(target(1), target(87)), true);
});

test('footer keeps its progress slot through save states and protects the adjacent bookmark', () => {
  const measurements = {
    padding: 22, gaps: 12, leading: 107, trailing: 101, zoom: 44, actionGap: 3,
    saveWidths: [0, 53, 40, 29, 53, 50], progressTrack: 140, minimumHit: 28,
  };
  const budget = footerBudget(443, measurements);
  assert.deepEqual(budget, { center: 201, trailing: 101, progressHit: 140, fits: true });
  for (const slot of measurements.saveWidths) {
    assert.ok(measurements.zoom + measurements.actionGap + slot <= budget.trailing);
  }
  const longer = footerBudget(443, { ...measurements, saveWidths: [0, 72] });
  assert.equal(longer.trailing, 119);
  assert.equal(longer.center, 183);
  const free = 82 - 14 - 37;
  assert.deepEqual(progressBudget(free, 22, 28), { progressHit: 28, fits: true });
  assert.equal(progressBudget(27, 22, 28).fits, false);
});
