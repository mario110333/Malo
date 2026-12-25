import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
type Harness = typeof import('./support/repeat-output-harness');
const moduleUrl = '/@fs/' + path.resolve('tests/support/repeat-output-harness.tsx').replaceAll('\\', '/');
async function start(page: Page, native = true) {
  await page.route('**/__repeat_output_fixture__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type; window.__vite_plugin_react_preamble_installed__=true; window.__repeatReady=true;</script>' }));
  await page.goto('/__repeat_output_fixture__');
  await page.waitForFunction(() => (window as Window & { __repeatReady?: boolean }).__repeatReady === true);
  await page.evaluate(async ({ url, native }) => { const harness = await import(/* @vite-ignore */ url) as Harness; harness.mount({ native }); await harness.open(); }, { url: moduleUrl, native });
  await expect(page.locator('.export-dialog')).toBeVisible();
}
const inspect = (page: Page) => page.evaluate(async url => (await import(/* @vite-ignore */ url) as Harness).inspect(), moduleUrl);

test('only successful native output becomes the next default; fresh tasks reject stale success and retain failure protection', async ({ page }) => {
  await start(page);
  await page.getByLabel('纸张', { exact: true }).selectOption('Letter');
  await page.getByLabel('页边距', { exact: true }).selectOption('custom');
  await page.getByLabel('页边距（毫米）', { exact: true }).fill('23');
  await page.getByLabel('页边距（毫米）', { exact: true }).press('Tab');
  await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  const first = (await inspect(page)).taskId!;
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click(); await expect(page.locator('.export-result')).toContainText('导出完成');
  const success = await inspect(page); expect(success.recorded).toHaveLength(1); expect(success.profile).toMatchObject({ kind: 'markdown', paper: 'Letter', margin: 23 });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(async url => (await import(/* @vite-ignore */ url) as Harness).open('two'), moduleUrl);
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('markdown'); const second = await inspect(page); expect(second.taskId).not.toBe(first);
  await page.evaluate(async ({ url, first }) => { const harness = await import(/* @vite-ignore */ url) as Harness; await harness.lateSuccess(first, { kind: 'html', paper: 'A4', margin: 5, landscape: false, pageNumbers: true, headerFooter: false }); harness.setOutcome('cancelled'); }, { url: moduleUrl, first });
  expect((await inspect(page)).recorded).toHaveLength(1); await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('markdown');
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click(); await expect(page.locator('.export-result')).toContainText('已取消');
  expect((await inspect(page)).recorded).toHaveLength(1);
  await page.evaluate(async url => (await import(/* @vite-ignore */ url) as Harness).setOutcome('unknown'), moduleUrl);
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click(); await expect(page.locator('.export-result')).toContainText('无法确认'); expect((await inspect(page)).recorded).toHaveLength(1);
  const calls = (await inspect(page)).calls; expect(calls.slice(1).every(call => call.content === '# FRESH_two')).toBe(true);
});

test('browser download does not record a system save success', async ({ page }) => {
  await start(page, false); await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  const downloading = page.waitForEvent('download'); await page.getByRole('button', { name: '导出 Markdown', exact: true }).click(); await downloading;
  expect((await inspect(page)).recorded).toHaveLength(0); expect((await inspect(page)).profile).toBeUndefined();
});

test('an asynchronous preference write failure keeps confirmed export success visible and does not retain the failed default', async ({ page }) => {
  await start(page); await page.getByLabel('导出格式', { exact: true }).selectOption('markdown');
  await page.evaluate(async url => (await import(/* @vite-ignore */ url) as Harness).setPreferenceFailure(true), moduleUrl);
  await page.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  await expect(page.locator('.export-result')).toHaveText('导出完成，但输出参数未能写入资料库。');
  const result = await inspect(page); expect(result.calls).toHaveLength(1); expect(result.calls[0].content).toBe('# FRESH_one');
  expect(result.recorded).toHaveLength(0); expect(result.profile).toBeUndefined();
  await expect(page.getByRole('button', { name: '已核对目标与副本，允许再次导出', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(async url => (await import(/* @vite-ignore */ url) as Harness).open('two'), moduleUrl);
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('pdf');
});

test('a structured selected-note task displays its actual format and exports only the selected committed notes', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.evaluate(async url => { const harness = await import(/* @vite-ignore */ url) as Harness; harness.mount({ structured: true }); await harness.openSelected(); }, moduleUrl);
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('excerpts');
  await expect(page.getByLabel('导出格式', { exact: true }).locator('option:checked')).toHaveText('批注摘录');
  await page.getByRole('button', { name: '导出摘录', exact: true }).click(); await expect(page.locator('.export-result')).toContainText('导出完成');
  const result = await inspect(page); expect(result.calls).toHaveLength(1); expect(result.calls[0].operation).toBe('export-excerpts');
  expect(result.calls[0].content).toContain('SELECTED_NOTE'); expect(result.calls[0].content).toContain('SELECTED_QUOTE'); expect(result.calls[0].content).not.toContain('FRESH_one');
  expect(result.recorded).toHaveLength(0);
});
