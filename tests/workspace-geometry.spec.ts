import { expect, test, type Locator, type Page } from '@playwright/test';

async function openComparison(page: Page) {
  await page.addInitScript(() => {
    const imported = ['left', 'right'].map((id, index) => ({
      id, name: id + '.md', origin: '本地导入', addedAt: index + 1,
      content: '# ' + id + '\n\n' + 'An ordinary reading paragraph.\n\n'.repeat(60),
    }));
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'left' }));
  });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const divider = page.getByRole('separator', { name: '调整双文档宽度' });
  await expect(divider).toBeVisible();
  await expect(page.locator('.comparison-reader .compare-scroll:visible')).toHaveCount(2);
  return divider;
}

async function expectLine(divider: Locator, ratio: number) {
  await expect(divider).toHaveAttribute('aria-valuenow', String(ratio));
  const geometry = await divider.evaluate((element, percent) => {
    const parent = element.parentElement!;
    const grid = parent.getBoundingClientRect();
    const hit = element.getBoundingClientRect();
    const expected = grid.left + grid.width * percent / 100;
    const left = parent.querySelector('.compare-pane[data-side=left]')!;
    const right = parent.querySelector('.compare-pane[data-side=right]')!;
    const edges = [left.getBoundingClientRect().right, right.getBoundingClientRect().left,
      (hit.left + hit.right) / 2];
    return {
      offset: Math.max(...edges.map(edge => Math.abs(edge - expected))),
      width: hit.width,
      rule: getComputedStyle(element, '::after').width,
      leftGap: hit.left - left.querySelector('.compare-scroll')!.getBoundingClientRect().right,
      rightGap: right.querySelector('.compare-scroll')!.getBoundingClientRect().left - hit.right,
    };
  }, ratio);
  expect(geometry.offset).toBeLessThan(0.1);
  expect(geometry.rule).toBe('1px');
  expect(geometry.width).toBeGreaterThanOrEqual(12);
  expect(geometry.leftGap).toBeGreaterThanOrEqual(-0.1);
  expect(geometry.rightGap).toBeGreaterThanOrEqual(-0.1);
}

test('everyday panes and drag handle share the same line, including reverse drags and short windows', async ({ page }) => {
  const divider = await openComparison(page);
  await expectLine(divider, 50);
  await divider.focus();
  for (let index = 0; index < 4; index++) await divider.press('ArrowLeft');
  await expectLine(divider, 42);
  for (const [width, height] of [[1440, 900], [952, 592], [470, 360]]) {
    await page.setViewportSize({ width, height });
    await expectLine(divider, 42);
    for (const target of [20, 80]) {
      const box = (await divider.boundingBox())!;
      const x = box.x + box.width / 2 + (target === 20 ? 4 : -4);
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(target === 20 ? 1 : width - 1, y, { steps: 3 });
      await page.mouse.up();
      await expectLine(divider, target);
      await divider.press(target === 20 ? 'ArrowLeft' : 'ArrowRight');
      await expectLine(divider, target);
    }
    await divider.press('Home');
    await expectLine(divider, 50);
    for (let index = 0; index < 4; index++) await divider.press('ArrowLeft');
  }
  await divider.dblclick();
  await expectLine(divider, 50);
});

test('off-center grab keeps its offset and loss of capture commits the pending move just once', async ({ page }) => {
  const divider = await openComparison(page);
  const box = (await divider.boundingBox())!;
  const x = box.x + box.width / 2 + 5;
  const y = box.y + box.height / 2;
  const span = await divider.evaluate(element => element.parentElement!.getBoundingClientRect().width);
  await divider.evaluate(element => {
    element.addEventListener('pointerdown', event => {
      const { pointerId, clientX } = event as PointerEvent;
      element.addEventListener('test-capture-loss', () => {
        const emit = (name: string, delta: number, id = pointerId) =>
          element.dispatchEvent(new PointerEvent(name, { bubbles: true, pointerId: id, clientX: clientX + delta }));
        emit('pointermove', -60);
        emit('pointermove', 40);
        emit('pointermove', 120, pointerId + 1);
        emit('lostpointercapture', -clientX);
      }, { once: true });
    }, { once: true });
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(divider).toHaveAttribute('data-dragging', 'true');
  // Dispatch in one task so capture is lost before the queued frame.
  await divider.evaluate(element => element.dispatchEvent(new Event('test-capture-loss')));
  await page.mouse.move(x + 80, y);
  await page.mouse.up();
  await expect(divider).not.toHaveAttribute('data-dragging', 'true');
  await expect.poll(() => divider.evaluate(element => {
    const box = element.getBoundingClientRect();
    return box.left + box.width / 2;
  })).toBeCloseTo(box.x + box.width / 2 + 40, 0);
  await expect(divider).toHaveAttribute('aria-valuenow', String(Math.round(50 + 4000 / span)));
});
