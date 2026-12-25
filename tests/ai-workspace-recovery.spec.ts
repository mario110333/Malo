import { expect, test, type Page } from '@playwright/test';

const endpoint = 'https://api.deepseek.com/chat/completions';
const completion = (content: string) => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });

async function openSettingsFromDocument(page: Page, source: string) {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: '巡查.md', mimeType: 'text/markdown', buffer: Buffer.from(source),
  });
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '全文 AI', exact: true }).click();
  const panel = page.locator('.ai-document-sidebar[open]');
  await panel.getByRole('button', { name: '配置 AI 服务' }).click();
  return { panel, settings: page.getByRole('dialog', { name: 'AI 服务', exact: true }) };
}

async function start(page: Page, source: string) {
  const { panel, settings } = await openSettingsFromDocument(page, source);
  await settings.getByLabel('AI API 凭据').fill('synthetic-deepseek');
  await settings.getByRole('button', { name: '保存并返回' }).click();
  return panel;
}

for (const selected of ['DeepSeek', 'OpenAI']) {
  test('saving background profiles retains the task service ' + selected, async ({ page }) => {
    const destinations: string[][] = [];
    await page.route(/^https:\/\//, async route => {
      const request = route.request();
      if (request.method() === 'POST') destinations.push([new URL(request.url()).hostname, request.headers().authorization]);
      await route.fulfill({ status: 401, json: { error: { message: 'fixture' } } });
    });
    const { settings, panel } = await openSettingsFromDocument(page, '核对巡查记录。');
    for (const provider of [selected === 'DeepSeek' ? 'OpenAI' : 'DeepSeek', selected]) {
      await settings.getByRole('button', { name: /^服务提供方 ·/ }).click();
      await page.getByRole('button', { name: provider, exact: true }).click();
      await settings.getByLabel('AI API 凭据').fill('synthetic-' + provider);
    }
    await settings.getByRole('button', { name: '保存并返回' }).click();
    await page.getByRole('dialog', { name: '保存 AI 设置？' }).getByRole('button', { name: '保存并关闭' }).click();
    const model = panel.getByRole('button', { name: /^选择模型/ });
    await expect(model).toHaveAttribute('title', new RegExp(selected, 'i'));
    await panel.getByRole('button', { name: '解释全文' }).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    expect(destinations).toEqual([[selected === 'DeepSeek' ? 'api.deepseek.com' : 'api.openai.com', 'Bearer synthetic-' + selected]]);
  });
}

test('measurement scales and literal HTML image tags survive whole-document polishing', async ({ page }) => {
  const source = '# 预算\n\n保留标签 <img src="local/chart.png">。\n\n| 项目 | 经费 |\n| --- | --- |\n| 站点 | 预计 5 万 |';
  let reply = source.replace(/<img[^>]+>/, '⟦malo-ref-1⟧').replace('5 万','5 亿');
  await page.route(endpoint, route => route.fulfill({ json: completion(reply) }));
  const panel = await start(page, source);
  await panel.getByRole('button', { name: '润色全文' }).click();
  const retry = panel.getByRole('button', { name: '确认重新发送全文' });
  await expect(retry).toBeVisible();
  await expect(panel.getByRole('button', { name: '对照修改' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '保存为独立副本' })).toHaveCount(0);
  reply = source.replace(/<img[^>]+>/, '').replace('5 万','50,000');
  await retry.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByRole('button', { name: '保存为独立副本' })).toHaveCount(0);
  reply = source.replace(/<img[^>]+>/, '⟦malo-ref-1⟧').replace('5 万','50,000');
  await retry.click();
  await expect(panel.getByRole('button', { name: '保存为独立副本' })).toBeEnabled();
});

test('exclude an unreadable image and retry the same document', async ({ page }) => {
  let count = 0;
  await page.route(endpoint, route => { count++; return route.fulfill({ json: completion('仅依据正文。') }); });
  const panel = await start(page, '# 上午巡查\n\n如图所示。\n\n![趋势曲线](data:image/png;base64,QUJD)');
  const scope = panel.locator('.document-image-scope');
  await scope.locator(':scope > summary').click();
  const row = scope.locator('li').first();
  await row.locator('summary').click();
  await row.getByRole('combobox').selectOption('image');
  await panel.getByRole('button', { name: '概括全文' }).click();
  await expect(panel.getByRole('alert')).toContainText('请排除此图或重试');
  expect(count).toBe(0);
  await row.locator('summary').click();
  await row.getByRole('combobox').selectOption('omit');
  await panel.getByRole('button', { name: '确认重新发送全文' }).click();
  await expect(panel.locator('.ai-result')).toContainText('仅依据正文。');
  expect(count).toBe(1);
});

for (const cancelled of [false, true]) {
  test('last successful revision survives a new task ' + (cancelled ? 'cancellation' : 'failure'), async ({ page }) => {
    let count = 0, release: (() => void) | undefined;
    await page.route(endpoint, async route => {
      if (++count === 1) return route.fulfill({ json: completion('# 交接\n\n请保留巡查记录。') });
      if (cancelled) await new Promise<void>(resolve => { release = resolve; });
      await route.fulfill({ status: 401, json: { error: { message: 'fixture' } } }).catch(() => {});
    });
    try {
      const panel = await start(page, '# 交接\n\n请把记录留下来。');
      await panel.getByRole('button', { name: '润色全文' }).click();
      await expect(panel.getByRole('button', { name: '对照修改' })).toBeEnabled();
      await panel.getByRole('button', { name: '重写全文' }).click();
      await expect.poll(() => count).toBe(2);
      if (cancelled) await panel.getByRole('button', { name: '取消请求' }).click();
      await panel.getByRole('button', { name: '返回上次结果' }).click();
      await expect(panel.locator('.ai-result')).toContainText('请保留巡查记录。');
      await expect(panel.getByRole('button', { name: '对照修改' })).toBeEnabled();
      expect(count).toBe(2);
    } finally { release?.(); }
  });
}
