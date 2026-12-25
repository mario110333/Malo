import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { seedOriginalReading } from './support/original-reading-fixture';
import { readLibrary } from './support/storage';
const endpoint = 'https://original-evidence.invalid/v1/chat/completions';
const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
const ai = (page: Page) => page.locator('.selection-ai-panel');
const question = (page: Page) => page.locator('.selection-ai-question-panel');
async function openSelection(page: Page) {
  page.on('pageerror', error => { throw error; });
  const original = await seedOriginalReading(page);
  await page.evaluate(async ({ url, endpoint }) => {
    const { configureAiService } = await import(/* @vite-ignore */ url) as typeof import('../lib/ai-service');
    await configureAiService({ endpoint, model: 'synthetic-model' }, 'synthetic-credential');
  }, { url: url('lib/ai-service.ts'), endpoint });
  const text = page.locator('.original-pdf-text-layer [data-original-text-run]').first();
  await expect(text).toBeVisible();
  const quote = await text.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    return selection.toString();
  });
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await ai(page).locator('.ai-input-preview summary').click();
  await expect(ai(page).locator('.ai-input-preview .ai-markdown')).toHaveText(quote);
  return { original, quote };
}
async function abortNextNote(page: Page, name: string) {
  await page.evaluate(name => {
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is preserved with apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'documents' && args[0]?.name === name) { IDBObjectStore.prototype.put = put; this.transaction.abort(); }
      return request;
    };
  }, name);
}

test('actual original-page reading assistance saves a cited durable note after write failure while preserving the source and human manuscript', async ({ page }) => {
  const { original, quote } = await openSelection(page), requests: unknown[] = [];
  await page.route(endpoint, async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: '所选文字的辅助解释，仍需核对。' } }] } });
  });
  await ai(page).getByRole('button',{name:'解释',exact:true}).click();
  await ai(page).getByRole('button', { name: '发送选区 · 解释', exact: true }).click();
  await expect(ai(page).getByLabel('AI 阅读结果')).toContainText('所选文字的辅助解释');
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(ai(page).getByRole('button', { name: '保存带出处笔记', exact: true })).toBeVisible();
  await expect(ai(page).getByRole('button', { name: '保存带出处笔记', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(ai(page)).toContainText('页 1');
  await expect(ai(page).getByRole('button', { name: '审批并替换原选区', exact: true })).toHaveCount(0);
  await abortNextNote(page, '原件AI辅助待核笔记.md');
  await ai(page).getByRole('button', { name: '保存带出处笔记', exact: true }).click();
  await expect(ai(page)).toContainText('保存未完成，原件、稿件与结果仍保留');
  await expect(ai(page).locator('.ai-status').filter({ hasText: '保存未完成，原件、稿件与结果仍保留' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: resolve('output/2026-11-13-selection-ai-evidence/original-evidence-480.png') });
  expect((await readLibrary(page)).imported).toHaveLength(1);
  await ai(page).getByRole('button', { name: '保存带出处笔记', exact: true }).click();
  await expect(ai(page)).toContainText('已保存带出处笔记'); expect(requests).toHaveLength(1);
  const stored = await readLibrary(page), note = stored.imported.find(doc => doc.name === '原件AI辅助待核笔记.md')!;
  expect(note.content).toContain(quote); expect(note.content).toContain(original.name);
  expect(note.content).toContain(original.recognition!.spec.source.byteVersion); expect(note.content).toContain('第 1 页');
  expect(note.content).toContain('AI辅助（待核）'); expect(note.content).toContain('仅使用当前页选中文字');
  expect(stored.imported.find(doc => doc.id === original.id)!.structured).toEqual(original.structured);
  await page.reload(); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.id === note.id)!.content).toBe(note.content);
  await page.locator('#library-trigger').click(); await page.locator('.doc-open').filter({ hasText: '原件AI辅助待核笔记.md' }).click();
  await expect(page.locator('.markdown-body:visible')).toContainText('所选文字的辅助解释');
});

test('fixed original-page question cancels without adopting late output, explicitly retries its selection, returns to the exact page and reopens a cited note', async ({ page }) => {
  const { original, quote } = await openSelection(page), requests: { evidence: { materials: { representation: string; source: { byteVersion: string }; coverage: { totalUnits: number; examinedUnitIds: string[] } }[]; fragments: { quote: string }[] } }[] = [];
  let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    const body = route.request().postDataJSON(), input = JSON.parse(body.messages[1].content);
    requests.push(input);
    const cancelled = requests.length === 1;
    if (cancelled) await gate;
    try { await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ statements: [{ text: cancelled ? '取消后迟到的结果' : '所选原件片段的答复，待核。', kind: 'evidence', citations: [{ fragmentId: 'e1', quote }] }], gaps: ['其余页面未覆盖。'], conflicts: [] }) } }] } }); }
    catch (error) { if (!cancelled) throw error; }
  });
  await ai(page).getByRole('button', { name: '按所选原文问答', exact: true }).click();
  await question(page).getByLabel('问题', { exact: true }).fill('解释所选原页文字');
  await question(page).getByRole('button', { name: '发送所示片段与问题', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  await question(page).getByRole('button', { name: '取消请求', exact: true }).click(); release();
  await expect(question(page)).not.toContainText('取消后迟到的结果');
  await question(page).getByRole('button', { name: '确认重新发送原问题与片段', exact: true }).click();
  await expect(question(page).getByLabel('资料问答结果')).toContainText('所选原件片段的答复');
  expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
  expect(requests[0].evidence.fragments).toHaveLength(1); expect(requests[0].evidence.fragments[0].quote).toBe(quote);
  expect(requests[0].evidence.materials[0].representation).toBe('original-text');
  expect(requests[0].evidence.materials[0].source.byteVersion).toBe(original.recognition!.spec.source.byteVersion);
  expect(requests[0].evidence.materials[0].coverage).toMatchObject({ totalUnits: 2, examinedUnitIds: ['page-0'] });
  await question(page).getByRole('button', { name: '关闭 AI 结果', exact: true }).click();
  await page.getByRole('spinbutton', { name: '原件页码', exact: true }).fill('2');
  await page.getByRole('spinbutton', { name: '原件页码', exact: true }).press('Enter');
  await expect(page.locator('.original-pdf-text-layer [data-original-text-run]').first()).toHaveText('Second rotated page');
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '返回资料问答', exact: true }).click();
  await question(page).getByRole('button', { name: /^回到引用位置 · /u }).click();
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('1');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(quote);
  await question(page).getByRole('button', { name: '保存为待核笔记', exact: true }).click();
  await expect(question(page)).toContainText('已保存为待核笔记');
  const stored = await readLibrary(page), note = stored.imported.find(doc => doc.name === '资料问答待核笔记.md')!;
  expect(note.content).toContain(quote); expect(note.content).toContain('第 1 页');
  expect(note.content).toContain(original.recognition!.spec.source.byteVersion);
  expect(stored.imported.find(doc => doc.id === original.id)!.structured).toEqual(original.structured);
  await question(page).getByRole('button', { name: '关闭 AI 结果', exact: true }).click();
  await page.locator('#library-trigger').click();
  await page.locator('.doc-open').filter({ hasText: '资料问答待核笔记.md' }).click();
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  await expect(page.locator('.markdown-body:visible')).toContainText('所选原件片段的答复');
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '返回资料问答', exact: true }).click();
  await question(page).getByRole('button', { name: /^回到引用位置 · /u }).click();
  await expect(page.getByRole('spinbutton', { name: '原件页码', exact: true })).toHaveValue('1');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(quote);
  await page.reload(); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  expect((await readLibrary(page)).imported.find(doc => doc.id === note.id)!.content).toBe(note.content);
});

test('removing the source material retains the fixed original result while disabling new requests, navigation and cited-note saving', async ({ page }) => {
  await openSelection(page); let requests = 0;
  await page.route(endpoint, async route => {
    requests++;
    await route.fulfill({ json: { choices: [{ finish_reason: 'stop', message: { content: '来源移除后仍保留的原件解释。' } }] } });
  });
  await ai(page).getByRole('button',{name:'解释',exact:true}).click();
  await ai(page).getByRole('button', { name: '发送选区 · 解释', exact: true }).click();
  await expect(ai(page).getByLabel('AI 阅读结果')).toContainText('来源移除后仍保留的原件解释');
  await ai(page).getByRole('button', { name: '关闭 AI 结果', exact: true }).click();
  await page.locator('#library-trigger').click();
  await page.locator('[data-row-key="d:material-1"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '从资料库移除', exact: true }).click();
  await page.getByRole('dialog', { name: '确认移除', exact: true }).getByRole('button', { name: '放弃草稿并移除', exact: true }).click();
  await expect(page.locator('[data-row-key="d:material-1"]')).toHaveCount(0);
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  await expect(page.getByRole('button', { name: '视图', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '返回 AI 结果', exact: true }).click();
  await expect(ai(page).getByLabel('AI 阅读结果')).toContainText('来源移除后仍保留的原件解释');
  await expect(ai(page)).toContainText('原件来源版本已过期或缺失');
  for (const name of ['保存带出处笔记', '回到所选原页', '按所选原文问答', '解释']) await expect(ai(page).getByRole('button', { name, exact: true })).toBeDisabled();
  expect(requests).toBe(1); expect((await readLibrary(page)).imported).toHaveLength(0);
});
