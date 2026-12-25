import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type {} from './support/recognition-request-fields-harness';

const output = path.resolve('output/2026-11-13-recognition-lifecycle/fields');
function contrast(first: string, second: string) {
  const luminance = (color: string) => {
    const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(value => Number(value) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  };
  const one = luminance(first), two = luminance(second);
  return (Math.max(one, two) + .05) / (Math.min(one, two) + .05);
}
test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.goto('/support/recognition-request-fields.html');
  await page.waitForFunction(() => !!window.recognitionRequestFixture);
});

test('new options preserve the fixed document and hidden settings; resume and busy never change saved parameters', async ({ page }) => {
  const language = page.getByRole('combobox', { name: 'OCR语言', exact: true }), rotation = page.getByRole('combobox', { name: '识别前旋转', exact: true });
  const original = await page.evaluate(() => window.recognitionRequestFixture.read());
  await expect(language).toHaveValue('eng+chi_sim'); await expect(rotation).toHaveValue('0'); expect(original.changes).toEqual([]);
  expect(original.options.A).not.toHaveProperty('language'); expect(original.options.A).not.toHaveProperty('rotation');
  await language.selectOption('eng'); await rotation.selectOption('180');
  const changed = await page.evaluate(() => window.recognitionRequestFixture.read());
  expect(changed.options.A).toEqual({ ...original.options.A, language: 'eng', rotation: 180 }); expect(changed.options.B).toEqual(original.options.B);
  await rotation.evaluate(select => { (select as HTMLSelectElement).value = '45'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect((await page.evaluate(() => window.recognitionRequestFixture.read())).changes).toEqual(changed.changes);
  await page.evaluate(() => window.recognitionRequestFixture.setMode('resume'));
  await expect(language).toBeDisabled(); await expect(rotation).toBeDisabled();
  await expect(language).toHaveValue('eng'); await expect(rotation).toHaveValue('90');
  await language.evaluate(select => { (select as HTMLSelectElement).value = 'chi_sim'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect((await page.evaluate(() => window.recognitionRequestFixture.read())).changes).toEqual(changed.changes);
  await page.evaluate(() => { window.recognitionRequestFixture.setMode('new'); window.recognitionRequestFixture.setBusy(true); });
  await expect(language).toBeDisabled(); await expect(rotation).toBeDisabled(); await expect(rotation).toHaveValue('180');
  await page.evaluate(() => { window.recognitionRequestFixture.setBusy(false); window.recognitionRequestFixture.setDocument('B'); });
  await expect(language).toHaveValue('chi_sim'); await expect(rotation).toHaveValue('270');
  await language.selectOption('eng+chi_sim');
  const switched = await page.evaluate(() => window.recognitionRequestFixture.read());
  expect(switched.changes.at(-1)?.documentId).toBe('B'); expect(switched.options.A).toEqual(changed.options.A);
  await page.evaluate(() => window.recognitionRequestFixture.setMode('resume'));
  await expect(language).toHaveValue('eng+chi_sim'); await expect(rotation).toHaveValue('0'); await expect(language).toBeDisabled();
});

test('shared dialog fields retain keyboard focus, selected values and fixed actions in four palettes at 480x360', async ({ page }) => {
  await mkdir(output, { recursive: true }); await page.setViewportSize({ width: 480, height: 360 });
  await page.evaluate(() => window.recognitionRequestFixture.setLocale('en'));
  const language = page.getByRole('combobox', { name: 'OCR language', exact: true }), rotation = page.getByRole('combobox', { name: 'Rotate before OCR', exact: true });
  await language.selectOption('chi_sim'); await rotation.selectOption('270');
  const colors = new Set<string>();
  for (const theme of ['light', 'dark', 'paper', 'ink'] as const) {
    await page.evaluate(theme => { window.recognitionRequestFixture.setMode('new'); window.recognitionRequestFixture.setTheme(theme); }, theme);
    await expect(page.locator('html')).toHaveClass(new RegExp('theme-' + theme));
    await page.locator('#fixture-pages').focus(); await page.keyboard.press('Tab'); await expect(language).toBeFocused();
    const style = await language.evaluate(element => { const value = getComputedStyle(element); return { background: value.backgroundColor, text: value.color, outline: value.outlineStyle, width: value.outlineWidth }; });
    colors.add(style.background); expect(style.background).not.toBe('rgba(0, 0, 0, 0)'); expect(style.text).not.toBe(style.background); expect(style.outline).not.toBe('none'); expect(parseFloat(style.width)).toBeGreaterThanOrEqual(2);
    expect(contrast(style.text, style.background)).toBeGreaterThanOrEqual(4.5);
    const cancelButton = page.locator('.task-dialog-actions').getByRole('button', { name: 'Cancel', exact: true });
    const targetColor = await cancelButton.evaluate(element => {
      const dialog = element.closest('dialog')!, probe = document.createElement('span');
      probe.style.color = getComputedStyle(dialog).getPropertyValue('--foreground'); probe.style.transition = 'none';
      dialog.appendChild(probe); const color = getComputedStyle(probe).color; probe.remove(); return color;
    });
    // The shared Button intentionally transitions color. Read its stable token
    // value after a palette switch instead of treating the middle frame as final.
    await expect(cancelButton).toHaveCSS('color', targetColor);
    const cancel = await cancelButton.evaluate(element => ({ text: getComputedStyle(element).color, surface: getComputedStyle(element.closest('dialog')!).backgroundColor }));
    expect(contrast(cancel.text, cancel.surface)).toBeGreaterThanOrEqual(4.5);
    await page.keyboard.press('Tab'); await expect(rotation).toBeFocused(); await expect(rotation).toHaveValue('270');
    expect(await language.locator('option').count()).toBe(3); expect(await rotation.locator('option').count()).toBe(4);
    for (const button of await page.locator('.task-dialog-actions button').all()) { const box = await button.boundingBox(); expect(box).not.toBeNull(); expect(box!.y).toBeGreaterThanOrEqual(0); expect(box!.y + box!.height).toBeLessThanOrEqual(360); }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);
    await page.screenshot({ path: path.join(output, theme + '-new.png') });
    await page.evaluate(() => window.recognitionRequestFixture.setMode('resume'));
    await expect(language).toBeDisabled(); await expect(rotation).toBeDisabled(); await expect(rotation).toHaveValue('90');
    await page.locator('.task-dialog-body').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(page.getByText('Continue with the saved language and rotation.', { exact: false })).toBeVisible();
    await page.screenshot({ path: path.join(output, theme + '-resume.png') });
  }
  expect(colors.size).toBe(4);
  await page.evaluate(() => window.recognitionRequestFixture.setLocale('zh-TW'));
  await expect(page.getByRole('combobox', { name: 'OCR語言', exact: true })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: '識別前旋轉', exact: true })).toHaveValue('90');
});
