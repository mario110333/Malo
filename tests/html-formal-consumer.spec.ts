import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readLibrary } from './support/storage';

test.use({ actionTimeout: 5000 });
const output = resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-11-13-format-intake/html-formal-consumer');
const html = '<!doctype html><meta charset="utf-8"><title>Formal HTML</title><h1 id="top">Formal HTML</h1><p>前文😀 重复原句 <b>跨节点片段</b> 收尾。</p><p>第二段😀 重复原句 <b>跨节点片段</b> 收尾。</p><img src="images/plot.png" alt="owned image"><p><a href="#note">Footnote</a></p><aside id="note" role="doc-footnote">Local footnote.</aside>' + '<p>Reading position sentinel.</p>'.repeat(30);

test('18-02 HTML 重句跨节点查找保留原件，暗色命中清晰且不加载外部内容', async ({page}) => {
  const external: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['127.0.0.1','localhost'].includes(url.hostname)) return route.continue();
    external.push(url.href);
    return route.abort();
  });
  await page.addInitScript(() => {
    if (!localStorage.getItem('seeded')) {
      localStorage.setItem('seeded','1');
      localStorage.setItem('luna-md-reader-v1', JSON.stringify({
        imported:[], settings:{theme:'dark',followSystemTheme:false},
      }));
    }
  });
  const source=Buffer.from(html.replace('images/plot.png','https://outside.invalid/pixel.png')
    + '<script>sessionStorage.setItem("html-activity","ran")</script><iframe src="https://outside.invalid/frame"></iframe>');
  await page.goto('/');
  await expect(page.locator('main.reader-shell')).toHaveClass(/theme-dark/);
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await page.locator('[data-open-files]').setInputFiles({name:'笔记.html',mimeType:'text/html',buffer:source});
  const body=page.locator('.html-reader-body');
  await expect(body.locator('p').nth(1)).toContainText('第二段');
  const record=async()=> (await readLibrary(page)).imported.find(doc=>doc.formatSource?.kind==='html')!;
  const doc=await record();
  expect(doc.formatSource!.source.byteVersion).toBe(createHash('sha256').update(source).digest('hex'));
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox',{name:'搜索本文内容'}).fill('重复原句 跨节点片段');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/2');
  await page.keyboard.press('Enter');
  await expect(page.locator('#workspace-find-count')).toHaveText('2/2');
  await expect.poll(()=>body.locator('p').nth(1).evaluate((second,id)=>{
    const key='workspace-find-'+id+'-current';
    const hit=[...CSS.highlights.get(key)??[]][0];
    if (!(hit instanceof Range) || !second.contains(hit.startContainer) || !second.contains(hit.endContainer)) return;
    const style=getComputedStyle(second.querySelector('b')!,'::highlight('+CSS.escape(key)+')');
    return [hit.toString(),style.color,style.backgroundColor];
  },doc.id)).toEqual(['重复原句 跨节点片段','rgb(242, 240, 235)','rgb(137, 99, 54)']);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(body.locator('p').nth(1)).toContainText('第二段');
  await expect(body.locator('iframe, script')).toHaveCount(0);
  expect((await record()).formatSource!.source).toEqual(doc.formatSource!.source);
  expect(await page.evaluate(()=>sessionStorage.getItem('html-activity'))).toBeNull();
  expect(external).toEqual([]);
});

test('formal HTML routes versioned annotations and atomic resource retry through the real library and existing HTML output dialog', async ({ page, context }) => {
  const errors: string[] = [], downloads: string[] = [];
  page.on('pageerror', error => errors.push(error.message)); page.on('download', download => downloads.push(download.suggestedFilename()));
  await page.addInitScript(() => {
    if (!localStorage.getItem('luna-md-reader-v1')) localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [{ id: 'keep', name: 'keep.md', content: '# Existing', draft: 'Keep unrelated human draft', origin: '本地导入', addedAt: 1 }], activeId: 'keep' }));
    const fixture = { failResource: false }; Object.assign(window, { htmlFormal: fixture });
    const put = Reflect.get(IDBObjectStore.prototype, 'put') as IDBObjectStore['put'];
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      const request = Reflect.apply(put, this, args) as IDBRequest<IDBValidKey>;
      if (fixture.failResource && this.name === 'resources' && args[0]?.role === 'owned') { fixture.failResource = false; this.transaction.abort(); }
      return request;
    };
  });
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('[data-open-files]').setInputFiles({ name: 'formal.html', mimeType: 'text/html', buffer: Buffer.from(html) });
  await expect(page.locator('.html-reader-body h1')).toHaveText('Formal HTML');
  const doc = (await readLibrary(page)).imported.find(doc => doc.formatSource)!;
  await page.locator('.html-reader-body p').nth(1).evaluate(element => {
    const range = document.createRange(), start = element.firstChild!, end = element.querySelector('b')!.firstChild!;
    range.setStart(start, start.textContent!.indexOf('重复原句')); range.setEnd(end, end.textContent!.length);
    const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('.selection-bubble').getByRole('button', { name: '批注', exact: true }).click();
  await page.getByRole('textbox', { name: '批注内容', exact: true }).fill('Formal second quote note');
  await page.getByRole('button', { name: '提交批注', exact: true }).click();
  await expect.poll(async () => (await readLibrary(page)).annotations?.length).toBe(1);
  await page.locator('.special-footer').getByRole('button',{name:'批注'}).click();
  const quote = page.locator('.annotation-quote'); await expect(quote).toBeEnabled(); await quote.click();
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe('重复原句 跨节点片段');
  await page.reload(); await expect(page.locator('.html-reader-body h1')).toHaveText('Formal HTML');
  if (!await quote.isVisible()) await page.locator('.special-footer').getByRole('button',{name:'批注'}).click();
  await expect(quote).toBeEnabled(); await quote.click();
  expect((await readLibrary(page)).annotations![0].anchor.fingerprint).toContain(`html-v1:${doc.formatSource!.source.byteVersion}:`);
  await page.locator('.malo-document-menu>button').click(); await page.getByRole('menuitem', { name: /^导出/ }).click();
  const exportDialog = page.locator('.export-dialog'); await exportDialog.getByRole('combobox', { name: '导出格式', exact: true }).selectOption('html');
  await exportDialog.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await expect(exportDialog.locator('.missing-resources')).toContainText('images/plot.png'); expect(downloads).toEqual([]);
  await exportDialog.getByRole('button', { name: '取消', exact: true }).click();
  const png = Buffer.from(await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 12; canvas.height = 10; return canvas.toDataURL('image/png').split(',')[1]; }), 'base64');
  await page.getByRole('button', { name: '补选HTML图片', exact: true }).click();
  const resources = page.getByRole('dialog', { name: '补选HTML图片', exact: true });
  await resources.getByLabel('选择图片 images/plot.png', { exact: true }).setInputFiles({ name: 'plot.png', mimeType: 'image/png', buffer: png });
  const positionBefore = (await readLibrary(page)).imported.find(item => item.id === doc.id)!.formatSource!.position;
  await page.evaluate(() => { (window as unknown as { htmlFormal: { failResource: boolean } }).htmlFormal.failResource = true; });
  await resources.getByRole('button', { name: '保存图片', exact: true }).click();
  await expect(resources.getByRole('alert')).toContainText('图片未更新');
  expect((await readLibrary(page)).imported.find(item => item.id === doc.id)!.formatSource!.resources).toHaveLength(0);
  expect(await resources.getByLabel('选择图片 images/plot.png', { exact: true }).evaluate((element: HTMLInputElement) => element.files?.length)).toBe(1);
  await resources.getByRole('button', { name: '保存图片', exact: true }).click();
  await expect(resources).toHaveCount(0); await expect(page.locator('.html-reader-body img[src]')).toBeVisible();
  const updated = (await readLibrary(page)).imported.find(item => item.id === doc.id)!;
  expect(updated.formatSource!.source).toEqual(doc.formatSource!.source); expect(updated.formatSource!.resources).toHaveLength(1);
  expect(updated.formatSource!.position).toEqual(positionBefore);
  expect((await readLibrary(page)).imported.find(item => item.id === 'keep')!.draft).toBe('Keep unrelated human draft');
  await page.locator('.malo-document-menu>button').click(); await page.getByRole('menuitem', { name: /^导出/ }).click();
  await exportDialog.getByRole('combobox', { name: '导出格式', exact: true }).selectOption('html');
  const download = page.waitForEvent('download'); await exportDialog.getByRole('button', { name: '导出 HTML', exact: true }).click();
  await mkdir(output, { recursive: true }); const artifact = resolve(output, 'formal.html'); await (await download).saveAs(artifact);
  const content = await readFile(artifact, 'utf8'); expect(content).toContain('data:image/png;base64,'); expect(content).not.toContain('html-library-actions');
  const offline = await context.newPage(); await offline.goto(pathToFileURL(artifact).href);
  await expect(offline.locator('h1')).toHaveText('Formal HTML'); expect(await offline.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(12); await offline.close();
  await page.keyboard.press('Escape'); await expect(exportDialog).toHaveCount(0);
  await page.setViewportSize({ width: 480, height: 700 });
  await page.reload(); await expect(page.locator('.html-reader-body img[src]')).toBeVisible();
  await expect(page.locator('.html-reader-body h1')).toHaveText('Formal HTML');
  await expect(page.locator('.special-footer').getByRole('button',{name:'批注'})).toBeVisible();
  await page.screenshot({ path: resolve(output, 'html-formal-480.png') });
  expect((await readLibrary(page)).imported.find(item => item.id === doc.id)!.formatSource!.source).toEqual(doc.formatSource!.source);
  expect((await readLibrary(page)).annotations![0].note).toBe('Formal second quote note'); expect(errors).toEqual([]);
});
