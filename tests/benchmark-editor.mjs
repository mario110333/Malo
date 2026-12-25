import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const results = [];
try {
  for (const bytes of [100 * 1024, 1024 * 1024, 5 * 1024 * 1024]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.addInitScript(() => {
      const listeners = new Set();
      window.__emit = data => listeners.forEach(fn => fn({ data }));
      window.chrome = { webview: { postMessage() {}, addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) } };
    });
    await page.goto('http://127.0.0.1:5179');
    await page.locator('[data-storage-state=saved]').waitFor();
    const paragraph = 'Markdown 中文 **bold** and source editing. '.repeat(20) + '\n\n';
    const content = '# Benchmark\n\n' + paragraph.repeat(Math.ceil(bytes / Buffer.byteLength(paragraph)));
    let start = performance.now();
    await page.evaluate(content => window.__emit({ type: 'open-document', name: 'benchmark.md', content, filePath: 'D:\\benchmark.md', encoding: 'utf-8', fileVersion: 'baseline' }), content);
    await page.locator('.markdown-body h1').waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const openMs = performance.now() - start;
    start = performance.now();
    await page.getByRole('button', { name: '全文编辑', exact: true }).click();
    await page.getByRole('button', { name: '编辑工具', exact: true }).click();
    await page.getByRole('button', { name: '源码视图', exact: true }).click();
    await page.getByRole('button', { name: '源码预览', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
    await editor.waitFor();
    const editorMs = performance.now() - start;
    await editor.click(); await editor.press('Control+Home');
    start = performance.now();
    await page.keyboard.type('X');
    const inputAcknowledgedMs = performance.now() - start;
    await page.locator('.markdown-body').filter({ hasText: 'X# Benchmark' }).waitFor();
    await page.locator('[data-storage-state=saved]').waitFor();
    const inputPreviewAndStorageMs = performance.now() - start;
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = await cdp.send('Performance.getMetrics');
    results.push({ bytes: Buffer.byteLength(content), openMs, editorMs, inputAcknowledgedMs, inputPreviewAndStorageMs,
      domNodes: await page.locator('*').count(), jsHeapMB: metrics.metrics.find(x => x.name === 'JSHeapUsedSize').value / 1048576 });
    if (process.argv.includes('--complete')) {
      await page.keyboard.press('Control+f');
      start = performance.now();
      await page.getByRole('textbox', { name: '搜索本文内容', exact: true }).fill('source editing');
      await page.waitForFunction(() => /^1\/[1-9]\d*$/.test(document.querySelector('#workspace-find-count')?.textContent ?? ''));
      results.at(-1).searchMs = performance.now() - start;
      await page.evaluate(() => window.__emit({ type: 'open-document', name: 'other.md', content: '# Other', filePath: 'D:\\other.md', encoding: 'utf-8', fileVersion: 'other' }));
      await page.locator('article h1').filter({ hasText: 'Other' }).waitFor();
      start = performance.now();
      await page.locator('.doc-open[title="benchmark.md"]').click();
      await page.locator('article.markdown-body').filter({ hasText: 'X# Benchmark' }).waitFor();
      results.at(-1).switchBackMs = performance.now() - start;
    }
    console.log(JSON.stringify(results.at(-1)));
    await context.close();
  }
} finally { await browser.close(); writeFileSync(process.argv[2] ?? 'work/editor-benchmark.json', JSON.stringify(results, null, 2)); }
