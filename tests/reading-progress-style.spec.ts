import { expect, test, type Page } from '@playwright/test';

async function seed(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({
        imported: ['left', 'right'].map((id, index) => ({
          id,
          name: `${id}.md`,
          origin: '本地导入',
          addedAt: index + 1,
          content:
            `# ${id}\n\n## 观察与记录\n\n` +
            `${id} 阅读段落，用于检查跳转与进度。\n\n`.repeat(140),
        })),
        activeId: 'left',
        settings: {
          theme: 'dark',
          followSystemTheme: false,
          fontSize: 18,
          width: 760,
        },
      }),
    ),
  );
  await page.goto('/');
  await expect(page.locator('.reader-scroll article h1')).toHaveAttribute('aria-label','left');
}

test('progress track supports pointer seeking and keyboard endpoints with stable surrounding controls', async ({
  page,
}) => {
  await seed(page);
  const progress = page.locator('.reading-status-bar .reading-progress-track');
  const controls = page.locator(
    '.reading-status-bar .reading-progress-control',
  );
  const geometry = await controls.boundingBox();
  const track = (await progress.boundingBox())!;
  await page.mouse.click(track.x + track.width / 2, track.y + track.height / 2);
  await expect
    .poll(async () => Number(await progress.inputValue()))
    .toBeGreaterThanOrEqual(49);
  await expect
    .poll(async () => Number(await progress.inputValue()))
    .toBeLessThanOrEqual(51);
  await page.mouse.move(0, 0);
  await controls.screenshot({
    path: 'output/2026-10-06-ui-polish/progress-idle.png',
  });
  await progress.hover();
  await controls.screenshot({
    path: 'output/2026-10-06-ui-polish/progress-hover.png',
  });
  await expect(controls).toHaveCSS('width', '520px');
  expect(await controls.boundingBox()).toEqual(geometry);
  await controls.getByRole('button', { name: '本文目录', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(progress).toBeFocused();
  await progress.press('End');
  await expect.poll(() => progress.inputValue()).toBe('100');
  await expect
    .poll(() =>
      progress.evaluate((el) =>
        el.style.getPropertyValue('--reading-progress'),
      ),
    )
    .toBe('100%');
  await controls.screenshot({
    path: 'output/2026-10-06-ui-polish/progress-keyboard.png',
  });
  await progress.press('Home');
  await expect.poll(() => progress.inputValue()).toBe('0');
  await expect
    .poll(() =>
      progress.evaluate((el) =>
        el.style.getPropertyValue('--reading-progress'),
      ),
    )
    .toBe('0%');
  await page.setViewportSize({ width: 480, height: 640 });
  await progress.press('End');
  await expect.poll(() => progress.inputValue()).toBe('100');
  const bounds = (await controls.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(480);
});

test('comparison progress colors follow their own document and remain reachable in a narrow pane', async ({
  page,
}) => {
  await seed(page);
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  const sync = page.getByRole('button', { name: '按进度联动', exact: true });
  if ((await sync.getAttribute('aria-pressed')) === 'true') await sync.click();
  const progress = left.locator('.reading-progress-track');
  await progress.fill('65');
  await expect
    .poll(async () => Number(await progress.inputValue()))
    .toBeGreaterThanOrEqual(64);
  await expect
    .poll(async () => Number(await progress.inputValue()))
    .toBeLessThanOrEqual(66);
  await expect
    .poll(() =>
      progress.evaluate((el) =>
        el.style.getPropertyValue('--reading-progress'),
      ),
    )
    .toBe(`${await progress.inputValue()}%`);
  await expect(right.locator('.reading-progress-track')).toHaveValue('0');
  await expect
    .poll(() =>
      right
        .locator('.reading-progress-track')
        .evaluate((el) => el.style.getPropertyValue('--reading-progress')),
    )
    .toBe('0%');
  await page.setViewportSize({ width: 480, height: 640 });
  await progress.focus();
  await progress.press('End');
  await expect.poll(() => progress.inputValue()).toBe('100');
  const paneBounds = (await left.boundingBox())!;
  const trackBounds = (await progress.boundingBox())!;
  expect(trackBounds.width).toBeGreaterThan(16);
  expect(trackBounds.x + trackBounds.width).toBeLessThanOrEqual(
    paneBounds.x + paneBounds.width,
  );
  await expect(right.locator('.reading-progress-track')).toHaveValue('0');
});
