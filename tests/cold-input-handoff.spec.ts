import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import type { ColdHandoffFixture } from './support/cold-input-handoff';
type FixtureWindow = Window & { coldHandoff: ColdHandoffFixture };
test.afterEach(async ({ page }, info) => {
  await info.attach('handoff-state', { contentType: 'application/json', body: JSON.stringify(await page.evaluate(() => (window as FixtureWindow).coldHandoff?.read())) });
});

test.beforeEach(async ({ page }) => {
  // The fixture replaces the application entry point, including its startup handoff.
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: 'window.__maloStartup?.complete();' }));
  await page.goto('/');
  await page.evaluate(async moduleUrl => { await import(/* @vite-ignore */ moduleUrl); }, '/@fs/' + resolve('tests/support/cold-input-handoff.tsx').replace(/\\/g, '/'));
});

for (const outcome of ['confirm', 'cancel'] as const) test(`a composition starting during editor acquisition keeps ownership through ${outcome}`, async ({ page }) => {
  const original = (await page.evaluate(() => (window as FixtureWindow).coldHandoff.read())).value;
  await page.locator('article td').first().click();
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).coldHandoff.read().acquiring)).toBe(true);
  const buffer = page.locator('.body-input-buffer');
  await expect(buffer).toBeFocused();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await expect(buffer).toHaveValue('zhong');
  await page.evaluate(() => (window as FixtureWindow).coldHandoff.release());
  await expect(buffer).toBeFocused({ timeout: 1500 });
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  expect((await page.evaluate(() => (window as FixtureWindow).coldHandoff.read())).value).not.toContain('zhong');
  if (outcome === 'confirm') await cdp.send('Input.insertText', { text: '中文' });
  else { await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 }); await page.keyboard.press('Escape'); }
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  expect(await page.evaluate(() => (window as FixtureWindow).coldHandoff.settle())).toEqual(outcome === 'confirm' ? expect.stringContaining('中文') : original);
  expect((await page.evaluate(() => (window as FixtureWindow).coldHandoff.read())).value).not.toContain('zhong');
  if (outcome === 'cancel') { await editor.locator('td').first().click(); await page.keyboard.press('End'); await page.keyboard.type('!'); }
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).coldHandoff.read().value)).toBe(original);
  expect((await page.evaluate(() => (window as FixtureWindow).coldHandoff.read())).pending).toBe(false);
});

test('a failed acquisition retains the buffer and its next composition through explicit retry', async ({ page }) => {
  const original = (await page.evaluate(() => (window as FixtureWindow).coldHandoff.read())).value;
  await page.locator('article td').first().click();
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).coldHandoff.read().acquiring)).toBe(true);
  const cdp = await page.context().newCDPSession(page), buffer = page.locator('.body-input-buffer');
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await cdp.send('Input.insertText', { text: '中文' });
  await page.evaluate(() => (window as FixtureWindow).coldHandoff.release(false));
  await expect(buffer).toHaveClass(/is-recovery/, { timeout: 4000 });
  await expect(buffer).toHaveValue('中文');
  await page.locator('article h1').click();
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).coldHandoff.read().acquiring)).toBe(true);
  await buffer.focus();
  await cdp.send('Input.imeSetComposition', { text: 'xin', selectionStart: 3, selectionEnd: 3 });
  await page.evaluate(() => (window as FixtureWindow).coldHandoff.release());
  await expect(buffer).toBeFocused();
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await cdp.send('Input.insertText', { text: '新' });
  expect(await page.evaluate(() => (window as FixtureWindow).coldHandoff.settle())).toContain('中文新');
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => (window as FixtureWindow).coldHandoff.read().value)).toBe(original);
});
