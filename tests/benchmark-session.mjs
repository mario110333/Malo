import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const measurements = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:5179');
  await page.locator('[data-storage-state=saved]').waitFor();
  const paragraph = 'Markdown 中文 **bold** and source editing. '.repeat(20) + '\n\n';
  const content = '# Session\n\n' + paragraph.repeat(Math.ceil(5 * 1024 * 1024 / Buffer.byteLength(paragraph)));
  await page.locator('input[type=file]').setInputFiles([
    { name: 'large.md', mimeType: 'text/markdown', buffer: Buffer.from(content) },
    { name: 'small.md', mimeType: 'text/markdown', buffer: Buffer.from('# Small\n\nA small comparison document.') },
  ]);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  for (let cycle = 0; cycle < 12; cycle++) {
    await page.locator('.doc-open[title="large.md"]').click();
    await page.getByRole('button', { name: '分栏预览', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
    await editor.press('Control+End');
    await editor.pressSequentially(`\nCycle ${cycle}.`);
    await page.locator('article.markdown-body').filter({ hasText: `Cycle ${cycle}.` }).waitFor();
    await page.locator('[data-storage-state=saved]').waitFor();
    await page.getByRole('button', { name: '双文档对照', exact: true }).click();
    await page.locator('[data-side=left] article h1').waitFor();
    await page.getByRole('button', { name: '退出对照', exact: true }).click();
    await page.locator('.doc-open[title="small.md"]').click();
    await page.locator('article h1').filter({ hasText: 'Small' }).waitFor();
    // Compare retained memory at the same small-document state, after a GC.
    // This is renderer heap only, not total process/Worker/image memory.
    await cdp.send('HeapProfiler.collectGarbage');
    const metrics = await cdp.send('Performance.getMetrics');
    measurements.push({ cycle, retainedHeapMB: metrics.metrics.find(item => item.name === 'JSHeapUsedSize').value / 1048576, domNodes: await page.locator('*').count(), workers: page.workers().length });
    console.log(JSON.stringify(measurements.at(-1)));
  }
} finally {
  await browser.close();
  writeFileSync('work/session-benchmark-batch19.json', JSON.stringify(measurements, null, 2));
}
