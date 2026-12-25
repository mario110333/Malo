import { expect, type Page } from '@playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Exercise production controls against an HTTP peer whose headers and reply are released separately. */
export async function verifyBackgroundReading(page: Page, screenshot?: string) {
  let pending: ServerResponse | undefined;
  let requests = 0;
  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    req.resume();
    requests++;
    pending = res;
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1/chat/completions';
    if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
    await page.getByRole('button', { name: '全文 AI', exact: true }).click();
    const workspace = page.locator('.ai-workspace-panel[open]');
    await workspace.getByRole('button', { name: '配置 AI 服务' }).click();
    const settings = page.getByRole('dialog', { name: 'AI 服务', exact: true });
    await settings.getByRole('button', { name: /^服务提供方/ }).click();
    await settings.getByRole('button', { name: '自定义兼容服务', exact: true }).click();
    await settings.getByLabel('AI 服务地址').fill(endpoint);
    await settings.getByLabel('AI 模型', { exact: true }).fill('test-reading-model');
    await settings.getByLabel('AI API 凭据').fill('local-fixture-value');
    await settings.getByRole('button', { name: '保存并返回' }).click();
    await workspace.getByRole('button', {name:'概括全文', exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    await expect(workspace.getByText('等待服务回复', { exact: true })).toBeVisible();
    await expect(workspace.getByRole('timer')).not.toHaveText('0:00');
    const elapsed = await workspace.locator('time').getAttribute('datetime');
    const seconds = (value: string | null) => Number(value?.match(/^PT(\d+)S$/)?.[1]);
    if (screenshot) await workspace.screenshot({ path: screenshot });
    await workspace.getByRole('button', { name: '继续阅读' }).click();
    await expect(workspace).toHaveCount(0);
    await page.getByRole('button', { name: '查看 AI 进度' }).click();
    await expect(workspace.getByText('等待服务回复', { exact: true })).toBeVisible();
    expect(seconds(await workspace.locator('time').getAttribute('datetime'))).toBeGreaterThanOrEqual(seconds(elapsed));
    pending!.writeHead(200, { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' });
    pending!.flushHeaders();
    // WebView2's native HTTP client exposes headers immediately. Edge may buffer an incomplete JSON reply.
    pending!.write(' '.repeat(4096) + '{"choices":[');
    const native = await page.evaluate(() => !!(window as Window & {chrome?:{webview?:unknown}}).chrome?.webview);
    if (native) await expect(workspace.getByText('正在接收回复', {exact:true})).toBeVisible();
    else await expect(workspace.locator('.ai-request-description strong')).toHaveText(/^(等待服务回复|正在接收回复)$/);
    await expect(workspace.getByRole('button', { name: '复制结果' })).toHaveCount(0);
    await workspace.getByRole('button', { name: '继续阅读' }).click();
    pending!.end('{"message":{"role":"assistant","content":"这是本次概括。"},"finish_reason":"stop"}]}');
    const result = page.getByRole('button', { name: '查看 AI 结果' });
    await expect(result).toBeVisible();
    await expect(workspace).toHaveCount(0);
    await result.click();
    await expect(workspace.locator('.ai-result')).toHaveText('这是本次概括。');
    expect(requests).toBe(1);
  } finally {
    pending?.destroy();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
