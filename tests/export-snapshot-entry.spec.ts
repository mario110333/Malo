import { installExportFiles, type FixtureWindow } from './support/export-files';
import { test, expect, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';
import path from 'node:path';

const original = '# Original\n\nKEEP ORIGINAL\n\n![Figure](assets/figure.svg)';
async function setup(page: Page) {
  await installExportFiles(page,original);
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await clickAction(page, '导出');
}
const key = (page: Page) => page.locator('.export-document').getAttribute('data-export-snapshot');
const outputs = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).snapshotFixture.calls.filter(call => call.operation.startsWith('export-') || call.operation === 'preview-pdf').length);

test('source protection preflight explains new filename and folder restrictions without inventing recovery or blocking an explicit retry', async ({ page }) => {
  await setup(page); await page.setViewportSize({width:480,height:360});
  const before=(await readLibrary(page)).imported;
  await page.evaluate(()=>{(window as unknown as FixtureWindow).snapshotFixture.failure='export-new-name';});
  await page.getByRole('button',{name:'导出 PDF',exact:true}).click();
  await expect(page.locator('.export-dialog output')).toContainText('请换一个新文件名');
  await expect(page.locator('.export-dialog output')).not.toContainText('已生成的导出文件已保留');
  await expect(page.getByRole('button',{name:'已核对目标与副本，允许再次导出',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'导出 PDF',exact:true})).toBeEnabled();
  const fixed=await key(page);
  await page.evaluate(()=>{(window as unknown as FixtureWindow).snapshotFixture.failure='export-location-unsupported';});
  await page.getByRole('button',{name:'导出 PDF',exact:true}).click();
  await expect(page.locator('.export-dialog output')).toContainText('请选择普通本机文件夹');
  await expect(page.locator('.export-dialog output')).toBeInViewport();
  await expect(page.getByRole('button',{name:'导出 PDF',exact:true})).toBeEnabled();
  await page.screenshot({path:(process.env.MALO_TEST_EVIDENCE ? process.env.MALO_TEST_EVIDENCE + '/narrow-preflight.png' : "output/2026-10-16-output-source-fallback/narrow-preflight.png")});
  await page.evaluate(()=>{delete (window as unknown as FixtureWindow).snapshotFixture.failure;});
  await page.getByRole('button',{name:'导出 PDF',exact:true}).click();
  await expect(page.locator('.export-dialog output')).toContainText('导出完成');
  expect(await key(page)).toBe(fixed);expect((await readLibrary(page)).imported).toEqual(before);
});
async function changeSource(page: Page) {
  await page.evaluate(() => { const state = (window as unknown as FixtureWindow).snapshotFixture; state.version = 'version-two';
    state.emit(window.__nativeSourceMock!.openDocument({ name: 'human.md', filePath: 'D:/human.md', assetRoot: 'D:/', fileVersion: state.version, content: '# Revised\n\nFRESH SOURCE\n\n![Figure](assets/figure.svg)', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' }));
  });
}

test('21-08 · unchanged resources reuse prepared output; changed bytes require review before writing', async ({ page }) => {
  await setup(page); const saved = (await readLibrary(page)).imported;
  await page.getByRole('button', { name: '分页预览', exact: true }).click();
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state', 'prepared');
  const firstKey = await key(page); expect(firstKey).toMatch(/^[a-f0-9]{64}$/);
  await page.getByRole('button', { name: '导出 PDF', exact: true }).click(); await expect.poll(() => outputs(page)).toBe(2);
  expect(await key(page)).toBe(firstKey);
  expect(await page.evaluate(() => { const calls = (window as unknown as FixtureWindow).snapshotFixture.calls;
    const out = calls.filter(call => call.operation.startsWith('export-') || call.operation === 'preview-pdf');
    return { sameContent: out[0].content === out[1].content, reads: calls.filter(call => call.operation === 'read-image').length };
  })).toEqual({ sameContent: true, reads: 2 });
  await page.evaluate(() => { (window as unknown as FixtureWindow).snapshotFixture.image = 'second'; });
  await page.getByRole('button', { name: '导出 PDF', exact: true }).click();
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state','stale');
  await expect(page.locator('.export-dialog')).toContainText('图片已变化');
  expect(await outputs(page)).toBe(2);
  await expect(page.getByRole('button', { name: '导出 PDF', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '重新准备当前稿与资源', exact: true }).click();
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state', 'new');
  await page.getByRole('button', { name: '导出 PDF', exact: true }).click(); await expect.poll(() => outputs(page)).toBe(3);
  expect(await key(page)).not.toBe(firstKey); const refreshedKey = await key(page);
  await page.getByLabel('页边距', { exact: true }).selectOption('25');
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state', 'new');
  await page.getByRole('button', { name: '导出 PDF', exact: true }).click(); await expect.poll(() => outputs(page)).toBe(4);
  expect(await key(page)).not.toBe(refreshedKey);
  expect((await readLibrary(page)).imported).toEqual(saved);
});

test('source update during preparation prevents a late export and narrow explicit refresh uses the revised source', async ({ page }) => {
  await setup(page); await page.evaluate(() => { (window as unknown as FixtureWindow).snapshotFixture.hold = true; });
  await page.getByRole('button', { name: '分页预览', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as FixtureWindow).snapshotFixture.pending)).toBe(true);
  await changeSource(page);
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state', 'stale');
  await page.evaluate(() => { const state = (window as unknown as FixtureWindow).snapshotFixture; state.hold = false; state.image = 'revised'; state.release(); });
  await expect(page.getByRole('button', { name: '导出 PDF', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '重新准备当前稿与资源', exact: true })).toBeEnabled();
  expect(await outputs(page)).toBe(0);
  await page.setViewportSize({ width: 480, height: 360 });
  const refresh = page.getByRole('button', { name: '重新准备当前稿与资源', exact: true }); await refresh.scrollIntoViewIfNeeded(); await expect(refresh).toBeInViewport();
  await page.screenshot({ path: (process.env.MALO_TEST_EVIDENCE ? process.env.MALO_TEST_EVIDENCE + '/stale-narrow.png' : "output/2026-10-16-export-snapshot/stale-narrow.png") });
  await refresh.click(); await page.getByRole('button', { name: '导出 PDF', exact: true }).click(); await expect.poll(() => outputs(page)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as FixtureWindow).snapshotFixture.calls.find(call => call.operation === 'export-pdf')!.content)).toContain('FRESH SOURCE');
  expect((await readLibrary(page)).imported.find(doc => doc.id === 'human')!.content).toContain('FRESH SOURCE');
});

test('cancelled preparation and a late image reply cannot write after the dialog closes', async ({ page }) => {
  await setup(page); await page.evaluate(() => { (window as unknown as FixtureWindow).snapshotFixture.hold = true; });
  await page.getByRole('button', { name: '导出 PDF', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as FixtureWindow).snapshotFixture.pending)).toBe(true);
  await page.getByRole('button', { name: '取消准备', exact: true }).click();
  await expect(page.locator('.export-dialog output')).toContainText('已取消');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as unknown as FixtureWindow).snapshotFixture.release());
  await expect(page.locator('.export-dialog')).toHaveCount(0); expect(await outputs(page)).toBe(0);
  expect((await readLibrary(page)).imported[0].content).toBe(original);
});

test('portable preparation records empty-image placeholders and never swallows snapshot integrity failures', async ({ page }) => {
  await page.goto('/');
  const actual = await page.evaluate(async modulePath => {
    const { portableHtml } = await import(modulePath) as typeof import('../lib/document-export');
    const fixtureDocument = { id: 'empty', name: 'empty.md', content: '# Empty\n\n![Figure]()', origin: '本地导入' as const, addedAt: 1 };
    const options = { paper: 'A4' as const, margin: 18, ignoreMissing: true };
    const missing: string[] = [];
    const html = await portableHtml(fixtureDocument, options, text => text, undefined, { onMissingResource: (_kind, source) => { missing.push(source); } });
    const canvas = document.createElement('canvas'); canvas.width = 4; canvas.height = 4;
    canvas.getContext('2d')!.fillRect(0, 0, 4, 4); const image = canvas.toDataURL('image/png');
    let failure = '';
    try { await portableHtml({ ...fixtureDocument, content: '# Valid\n\n![Figure](' + image + ')' }, options, text => text, undefined, { onResource: async kind => { if (kind === 'image') throw new Error('fixture-integrity'); } }); }
    catch (error) { failure = error instanceof Error ? error.message : ''; }
    return { placeholder: html.includes('图片加载失败'), missing, failure };
  }, '/@fs/' + path.resolve('lib/document-export.ts').replaceAll('\\', '/'));
  expect(actual).toEqual({ placeholder: true, missing: ['malo-image:0'], failure: 'fixture-integrity' });
});
