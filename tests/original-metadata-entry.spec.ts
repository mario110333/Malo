import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { seedOriginalReading } from './support/original-reading-fixture';
import { readLibrary } from './support/storage';
const endpoint = 'https://original-metadata.invalid/v1/chat/completions';
const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const data = (page: Page) => page.locator('.selection-ai-data-panel:visible');
const card = (page: Page, name: string) => data(page).locator('.ai-data-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
test('an original PDF selection keeps its quote, source version and metadata request across cancelled first-time AI setup',async({page})=>{
  const original=await seedOriginalReading(page);
  const run=page.locator('.original-pdf-text-layer [data-original-text-run]').first();
  await expect(run).toBeVisible();
  const quote=await run.evaluate(element=>{
    const range=document.createRange();range.selectNodeContents(element);
    const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);return selection.toString();
  });
  const completions:string[]=[];
  await page.route('**/chat/completions',route=>{completions.push(route.request().url());return route.abort();});
  await page.getByRole('button',{name:'选区 AI',exact:true}).click();
  await page.locator('.selection-ai-panel:visible').getByRole('button',{name:'按所选原文问答',exact:true}).click();
  const qa=page.locator('.selection-ai-question-panel:visible');
  await expect(qa.getByText('配置后即可使用，当前内容尚未发送。',{exact:true})).toBeVisible();
  await qa.getByRole('button',{name:'整理资料信息',exact:true}).click();
  const request=data(page).getByLabel('元数据建议要求',{exact:true});
  await request.fill('请建议原件标题');
  const scope=data(page).locator('.ai-evidence-scope');await scope.locator('summary').first().click();
  await expect(scope.locator('blockquote')).toHaveText(quote);
  await scope.locator('summary').filter({hasText:'来源详情'}).click();
  await expect(scope.getByText(new RegExp(original.recognition!.spec.source.byteVersion))).toBeVisible();
  await data(page).getByRole('button',{name:'配置 AI 服务',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await expect(settings).toBeVisible();await settings.getByRole('button',{name:'关闭设置',exact:true}).click();
  await expect(request).toHaveValue('请建议原件标题');
  await expect(scope.locator('blockquote')).toHaveText(quote);await expect(data(page).getByRole('button',{name:'配置 AI 服务',exact:true})).toBeVisible();
  expect(completions).toEqual([]);
  expect((await readLibrary(page)).imported.find(doc=>doc.id===original.id)!.structured).toEqual(original.structured);
});
async function prepare(page: Page) {
  page.on('pageerror', error => { throw error; });
  const original = await seedOriginalReading(page), requests: unknown[] = [];
  await page.evaluate(async ({ url, endpoint }) => {
    const { configureAiService } = await import(/* @vite-ignore */ url) as typeof import('../lib/ai-service');
    await configureAiService({ endpoint, model: 'synthetic-model' }, 'synthetic-credential');
  }, { url: url('lib/ai-service.ts'), endpoint });
  const run = page.locator('.original-pdf-text-layer [data-original-text-run]').first();
  await expect(run).toBeVisible();
  const quote = await run.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range); return selection.toString();
  });
  await page.route(endpoint, async route => {
    const body = route.request().postDataJSON(), input = JSON.parse(body.messages[1].content); requests.push(input);
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ proposals: [
      { id: 'title', field: 'displayName', value: quote.trim(), citations: [{ fragmentId: 'e1', quote }] },
      { id: 'tags', field: 'tags', value: [quote.trim()], citations: [{ fragmentId: 'e1', quote }] },
      { id: 'date', field: 'date', value: null, citations: [] },
    ] }) } }] } });
  });
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await page.locator('.selection-ai-panel').getByRole('button', { name: '按所选原文问答', exact: true }).click();
  const metadata = page.locator('.selection-ai-question-panel').getByRole('button', { name: '整理资料信息', exact: true });
  await expect(metadata).toBeVisible(); await metadata.click();
  await data(page).getByRole('button', { name: '获取元数据建议', exact: true }).click();
  await expect(card(page, '资料显示名')).toContainText(quote.trim());
  return { original, quote, requests };
}
async function reopen(page: Page) {
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '返回资料问答', exact: true }).click();
  await expect(data(page)).toBeVisible();
}

test('original metadata suggestions stay inert when rejected and apply only the selected title after durable failure recovery and reopen', async ({ page }) => {
  const { original, quote, requests } = await prepare(page);
  await expect(data(page).getByRole('button', { name: '采纳所选库字段', exact: true })).toBeDisabled();
  await expect(card(page, '日期建议').getByRole('checkbox')).toHaveCount(0);
  await data(page).getByRole('button', { name: '关闭 AI 结果', exact: true }).click();
  let stored = await readLibrary(page), doc = stored.imported.find(doc => doc.id === original.id)!;
  expect(doc.displayName).toBe(original.displayName); expect(doc.tags).toEqual(original.tags); expect(doc.structured).toEqual(original.structured);
  await reopen(page); expect(requests).toHaveLength(1);
  await card(page, '资料显示名').getByRole('checkbox').check();
  await page.setViewportSize({ width: 480, height: 360 });
  await page.evaluate(({ id, title }) => {
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is retained with apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'documents' && args[0]?.id === id && args[0]?.displayName === title) { IDBObjectStore.prototype.put = put; this.transaction.abort(); }
      return request;
    };
  }, { id: original.id, title: quote.trim() });
  await data(page).getByRole('button', { name: '采纳所选库字段', exact: true }).click();
  await expect(data(page)).toContainText('采纳未完成，原值与建议仍保留');
  await expect(data(page).locator('output').filter({ hasText: '采纳未完成，原值与建议仍保留' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: resolve('output/2026-11-13-selection-ai-evidence/original-metadata-480.png') });
  await expect(card(page, '资料显示名').getByRole('checkbox')).toBeChecked();
  expect((await readLibrary(page)).imported.find(doc => doc.id === original.id)!.displayName).toBe(original.displayName);
  await data(page).getByRole('button', { name: '采纳所选库字段', exact: true }).click();
  await expect(data(page)).toContainText('已采纳所选库字段');
  await page.reload(); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  stored = await readLibrary(page); doc = stored.imported.find(doc => doc.id === original.id)!;
  expect(stored.imported).toHaveLength(1); expect(doc.displayName).toBe(quote.trim()); expect(doc.tags).toEqual(original.tags);
  expect(doc.name).toBe(original.name); expect(doc.structured).toEqual(original.structured); expect(doc.recognition).toEqual(original.recognition);
});

test('original metadata approval rejects active composition and a lock arriving inside the real transaction before an explicit unlocked retry', async ({ page }) => {
  const { original, quote } = await prepare(page);
  await card(page, '标签').getByRole('checkbox').check();
  await page.locator('.ProseMirror').evaluate(element => element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await expect.poll(() => page.evaluate(async moduleUrl => {
    const { structuredLibrarySessionBusy } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/structured-library-session'); return structuredLibrarySessionBusy();
  }, url('lib/structured-library-session.ts'))).toBe(true);
  await data(page).getByRole('button', { name: '采纳所选库字段', exact: true }).evaluate((button: HTMLButtonElement) => button.click());
  await expect(data(page)).toContainText('采纳未完成，原值与建议仍保留');
  expect((await readLibrary(page)).imported.find(doc => doc.id === original.id)!.tags).toEqual(original.tags);
  await page.locator('.ProseMirror').evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await expect.poll(() => page.evaluate(async moduleUrl => {
    const { structuredLibrarySessionBusy } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/structured-library-session'); return structuredLibrarySessionBusy();
  }, url('lib/structured-library-session.ts'))).toBe(false);
  await page.evaluate(id => {
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is retained with apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'documents' && args[0]?.id === id && args[0]?.tags?.length) {
        IDBObjectStore.prototype.put = put;
        const button = document.querySelector<HTMLButtonElement>('button[aria-label="锁定文档"]');
        if (!button) throw new Error('missing-real-lock-action'); button.click();
      }
      return request;
    };
  }, original.id);
  await data(page).getByRole('button', { name: '采纳所选库字段', exact: true }).click();
  await expect(data(page)).toContainText('采纳未完成，原值与建议仍保留');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc => doc.id === original.id)!.locked).toBe(true);
  expect((await readLibrary(page)).imported.find(doc => doc.id === original.id)!.tags).toEqual(original.tags);
  await expect(data(page).getByRole('button', { name: '采纳所选库字段', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '解锁文档', exact: true }).click();
  await data(page).getByRole('button', { name: '采纳所选库字段', exact: true }).click();
  await expect(data(page)).toContainText('已采纳所选库字段');
  await page.reload(); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const doc = (await readLibrary(page)).imported.find(doc => doc.id === original.id)!;
  expect(doc.tags).toEqual([quote.trim()]); expect(doc.displayName).toBe(original.displayName); expect(doc.name).toBe(original.name);
  expect(doc.structured).toEqual(original.structured); expect(doc.recognition).toEqual(original.recognition); expect(doc.locked).toBe(false);
});
