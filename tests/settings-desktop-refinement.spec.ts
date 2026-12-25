import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { readLibrary } from './support/storage';

const evidence = fileURLToPath(
  new URL('../output/b4-desktop-refinement/settings', import.meta.url),
);
async function showSettings(page: Page) {
  await page.getByRole('button', { name: 'Malo', exact: true }).click();
  await page.getByRole('menuitem', { name: '阅读设置', exact: true }).click();
}
async function openSettings(page: Page) {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({
    name: '设置透出.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# 月面观测札记\n\n关于观察、记录，以及重新发现。\n\n## 光与影之间\n\n' +
        '把视线停留在明暗交界处，熟悉的月面便有了新的层次。\n\n'.repeat(30),
    ),
  });
  await showSettings(page);
  await expect(page.locator('.settings-window')).toBeVisible();
  await expect(page.locator('.settings-window')).toHaveCSS('opacity', '1');
}
async function hold(page: Page, key: string) {
  const thumb = page.locator(`[data-layout=${key}] [data-slot=slider-thumb]`);
  await thumb.scrollIntoViewIfNeeded();
  const box = (await thumb.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

test('automatic settings peek keeps the complete parameter in place and restores after cancellation', async ({
  page,
}) => {
  await openSettings(page);
  const dialog = page.locator('.settings-window');
  await expect
    .poll(() =>
      dialog.evaluate(
        (el) => getComputedStyle(el, '::backdrop').backdropFilter,
      ),
    )
    .toBe('blur(7px)');
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/normal-light.png`,
  });
  const group = dialog.locator('[data-layout=fontSize]');
  await group.scrollIntoViewIfNeeded();
  const before = (await group.boundingBox())!;
  await hold(page, 'fontSize');
  await expect(dialog).toHaveClass(/is-peeking/);
  await expect(dialog.locator('.settings-nav')).toHaveCSS('opacity', '0');
  const after = (await group.boundingBox())!;
  expect(after).toEqual(before);
  await expect(group.getByRole('spinbutton')).toBeVisible();
  await expect(group.getByRole('button', { name: '增大字号' })).toBeVisible();
  expect(
    await dialog.evaluate(
      (el) => getComputedStyle(el, '::backdrop').backdropFilter,
    ),
  ).toBe('none');
  expect(
    await group.evaluate(
      (el) => getComputedStyle(el, '::before').backgroundColor,
    ),
  ).toBe('rgb(251, 252, 254)');
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/peek-light.png`,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent('pointercancel')),
  );
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await page.mouse.up();
  await expect(dialog.locator('.settings-nav')).toHaveCSS('opacity', '1');
  // An interruption is accepted immediately and does not wait for the old fade.
  await hold(page, 'lineHeight');
  await expect(dialog.locator('[data-layout=lineHeight]')).toHaveClass(
    /is-active/,
  );
  await page.mouse.up();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await hold(page, 'width');
  await expect(dialog.locator('[data-layout=width]')).toHaveClass(/is-active/);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await page.mouse.up();
  await dialog.press('Escape');
  await expect(dialog).not.toBeVisible();
  expect(
    await dialog.evaluate(
      (el) => getComputedStyle(el, '::backdrop').backdropFilter,
    ),
  ).toBe('none');
});

test('keyboard micro adjustments and numeric inputs preserve preferences without animated focus peeks', async ({
  page,
}) => {
  await openSettings(page);
  const dialog = page.locator('.settings-window');
  const slider = dialog.getByRole('slider', { name: '字号', exact: true });
  await slider.focus();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await slider.press('ArrowRight');
  await expect(
    dialog.getByRole('spinbutton', { name: '字号数值' }),
  ).toHaveValue('19');
  await expect(dialog).not.toHaveClass(/is-peeking/);
  expect(
    await dialog
      .locator('.settings-nav')
      .evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe('0s');
  const number = dialog.getByRole('spinbutton', { name: '字号数值' });
  await number.focus();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await number.fill('21');
  await expect(dialog).toHaveClass(/is-peeking/);
  await number.press('Enter');
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await expect
    .poll(async () => (await readLibrary(page)).settings?.fontSize)
    .toBe(21);
  await dialog.press('Escape');
  await page.reload();
  await showSettings(page);
  await expect(
    dialog.getByRole('spinbutton', { name: '字号数值' }),
  ).toHaveValue('21');
});

test('light and dark settings keep whole rows usable at 480 by 360', async ({
  page,
}) => {
  await openSettings(page);
  const dialog = page.locator('.settings-window');
  await dialog.getByRole('button', { name: '外观', exact: true }).click();
  await dialog.getByRole('button', { name: '月', exact: true }).click();
  await dialog.getByRole('button', { name: '排版', exact: true }).click();
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/normal-dark.png`,
  });
  await hold(page, 'fontSize');
  await expect(dialog.locator('.settings-nav')).toHaveCSS('opacity', '0');
  expect(
    await dialog
      .locator('[data-layout=fontSize]')
      .evaluate((el) => getComputedStyle(el, '::before').backgroundColor),
  ).toBe('rgb(41, 44, 49)');
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/peek-dark.png`,
  });
  await page.mouse.up();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await page.setViewportSize({ width: 480, height: 360 });
  for (const [key, label] of [
    ['fontSize', '字号'],
    ['lineHeight', '行距'],
    ['width', '版心'],
  ] as const) {
    const group = dialog.locator(`[data-layout=${key}]`);
    await group.scrollIntoViewIfNeeded();
    const bounds = await group.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const header = el
        .querySelector('.layout-control-head')!
        .getBoundingClientRect();
      const row = el
        .querySelector('.layout-slider-row')!
        .getBoundingClientRect();
      return {
        fits: el.scrollWidth <= el.clientWidth,
        x: box.x,
        right: box.right,
        ordered: row.top >= header.bottom,
      };
    });
    expect(bounds.fits).toBe(true);
    expect(bounds.ordered).toBe(true);
    expect(bounds.x).toBeGreaterThan(0);
    expect(bounds.right).toBeLessThan(480);
    const number = group.getByRole('spinbutton');
    const oldValue = Number(await number.inputValue());
    await group.getByRole('button', { name: `增大${label}` }).click();
    await expect(number).not.toHaveValue(String(oldValue));
    await expect(dialog).not.toHaveClass(/is-peeking/);
  }
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/compact-dark.png`,
  });
  await dialog.getByRole('button', { name: '外观', exact: true }).click();
  await dialog.getByRole('button', { name: '日', exact: true }).click();
  await dialog.getByRole('button', { name: '排版', exact: true }).click();
  await dialog.locator('[data-layout=fontSize]').scrollIntoViewIfNeeded();
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/compact-light.png`,
  });
  await hold(page, 'fontSize');
  await expect(dialog.locator('.settings-nav')).toHaveCSS('opacity', '0');
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/compact-peek-light.png`,
  });
  await page.mouse.up();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await dialog.getByRole('button', { name: '通用', exact: true }).click();
  await expect(dialog.getByLabel('界面语言', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '关于Malo', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: '检查更新', exact: true }),
  ).toBeVisible();
});

test('reduced motion, reduced transparency and high contrast preserve automatic peek controls', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openSettings(page);
  const dialog = page.locator('.settings-window');
  expect(
    await dialog
      .locator('.settings-nav')
      .evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe('0s');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
  });
  expect(
    await page.evaluate(
      () => matchMedia('(prefers-reduced-transparency: reduce)').matches,
    ),
  ).toBe(true);
  expect(
    await dialog.evaluate(
      (el) => getComputedStyle(el, '::backdrop').backdropFilter,
    ),
  ).toBe('none');
  await hold(page, 'width');
  await expect(dialog).toHaveClass(/is-peeking/);
  await page.mouse.up();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await cdp.detach();
  await page.emulateMedia({ forcedColors: 'active' });
  expect(
    await dialog.evaluate(
      (el) => getComputedStyle(el, '::backdrop').backdropFilter,
    ),
  ).toBe('none');
  await hold(page, 'width');
  await expect(dialog.locator('[data-layout=width]')).toHaveCSS('opacity', '1');
  await expect(dialog.locator('.settings-nav')).toHaveCSS('opacity', '0');
  await page.screenshot({
    animations: 'disabled',
    path: `${evidence}/high-contrast-peek.png`,
  });
  await page.mouse.up();
  await expect(dialog).not.toHaveClass(/is-peeking/);
});
