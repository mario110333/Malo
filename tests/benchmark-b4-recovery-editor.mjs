// Five alternating rounds against two immutable production builds. Run alone.
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const variants = [
  { name: 'baseline', url: process.env.B4_EDITOR_BASELINE_URL ?? 'http://127.0.0.1:5180', root: process.env.B4_EDITOR_BASELINE_ROOT ?? 'work/b4-recovery/editor-baseline-dist' },
  { name: 'candidate', url: process.env.B4_EDITOR_CANDIDATE_URL ?? 'http://127.0.0.1:5182', root: process.env.B4_EDITOR_CANDIDATE_ROOT ?? 'work/b4-recovery/editor-candidate-tables-dist' },
];
const out = path.resolve('work/b4-recovery/editor-five-rounds.json');
const digest = value => createHash('sha256').update(value).digest('hex');
const round = value => Math.round(value * 10) / 10;
const now = () => Number(process.hrtime.bigint()) / 1e6;
const twoFrames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const quantile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
function documentSample() {
  const chunks = ['# B4 性能样本\n\n'];
  const block = '## 分段标题\n\n一段中文阅读内容，带有 **强调** 与 [链接](https://example.com)。' +
    ' 保持真实换行、标记与段落。'.repeat(12) + '\n\n| 项目 | 说明 |\n| --- | --- |\n| 一 | 表格内容 |\n\n```text\n保留源码结构\n```\n\n';
  let bytes = Buffer.byteLength(chunks[0]);
  while (bytes < 1024 * 1024) { chunks.push(block); bytes += Buffer.byteLength(block); }
  return chunks.join('');
}
async function metrics(cdp) { return (await cdp.send('Performance.getMetrics')).metrics.find(item => item.name === 'TaskDuration')?.value; }
async function measure(page, cdp, action) {
  await page.evaluate(() => {
    const frames = [], tasks = [], started = performance.now();
    let active = true;
    const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().filter(entry => entry.startTime >= started).map(entry => entry.duration)));
    observer.observe({ entryTypes: ['longtask'] });
    const frame = time => { if (active) { frames.push(time); requestAnimationFrame(frame); } };
    requestAnimationFrame(frame);
    window.__b4RecoveryTiming = { stop() {
      active = false; observer.disconnect();
      const gaps = frames.slice(1).map((time, index) => time - frames[index]);
      return { maxFrameGapMs: gaps.length ? Math.max(...gaps) : null, longTaskCount: tasks.length, longTaskMaxMs: tasks.length ? Math.max(...tasks) : 0, longTaskTotalMs: tasks.reduce((sum, value) => sum + value, 0) };
    } };
  });
  await twoFrames(page);
  const before = await metrics(cdp), started = now();
  await action(); await twoFrames(page);
  const wallMs = round(now() - started), after = await metrics(cdp);
  const observed = await page.evaluate(() => window.__b4RecoveryTiming.stop());
  return { wallMs, rendererTaskMs: before === undefined || after === undefined ? null : round((after - before) * 1000), ...Object.fromEntries(Object.entries(observed).map(([key, value]) => [key, value === null ? null : round(value)])) };
}
const content = documentSample();
const report = { startedAt: new Date().toISOString(), runtime: 'Edge headless production; not native WebView2', os: `${os.platform()} ${os.release()}`, cpu: os.cpus()[0]?.model, bytes: Buffer.byteLength(content), sampleSha256: digest(content), viewport: { width: 1440, height: 900 }, dpr: 1, variants, runs: [], errors: [] };
let browser;
try {
  for (const variant of variants) {
    variant.indexSha256 = digest(await readFile(path.resolve(variant.root, 'index.html')));
    if (digest(Buffer.from(await (await fetch(variant.url)).arrayBuffer())) !== variant.indexSha256) throw new Error(`${variant.name} 服务不匹配生产目录`);
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true }); report.edge = browser.version();
  for (let run = 1; run <= 5; run++) for (const variant of run % 2 ? variants : [...variants].reverse()) {
    const context = await browser.newContext({ viewport: report.viewport, deviceScaleFactor: 1 });
    const result = { run, variant: variant.name, steps: {}, errors: [] };
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === new URL(variant.url).origin ? route.continue() : route.abort());
      const page = await context.newPage(); page.on('pageerror', error => result.errors.push(error.message));
      const cdp = await context.newCDPSession(page); await cdp.send('Performance.enable');
      await page.goto(variant.url); await page.locator('[data-storage-state=saved]').waitFor();
      await page.locator('input[type=file]').setInputFiles({ name: 'b4-editor-benchmark.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
      await page.locator('.document-panels .reader-scroll article h1').filter({ hasText: 'B4 性能样本' }).waitFor();
      const header = page.locator('.main-document-header');
      const source = page.locator('.editing-view-tools').getByRole('button', { name: '源码视图', exact: true });
      result.steps.visualOpen = await measure(page, cdp, async () => { await header.getByRole('button', { name: '全文编辑', exact: true }).click(); await page.locator('.ProseMirror').waitFor(); });
      if (await page.locator('.ProseMirror,.cm-editor').count() !== 1) throw new Error('进入正文出现多个编辑View');
      await source.click(); await page.locator('.cm-editor').waitFor(); await page.locator('.ProseMirror').waitFor({ state: 'detached' });
      await page.locator('.cm-content').click(); await page.locator('.cm-content').press('Control+Home'); await page.locator('.cm-content').press('End');
      await page.keyboard.insertText(' Q'); await page.locator('.cm-line').filter({ hasText: 'B4 性能样本 Q' }).waitFor();
      result.steps.visualReturn = await measure(page, cdp, async () => { await source.click(); await page.locator('.ProseMirror').waitFor(); await page.locator('.cm-editor').waitFor({ state: 'detached' }); });
      result.resources = await page.locator('.ProseMirror').evaluate(element => ({ views: document.querySelectorAll('.ProseMirror,.cm-editor').length, topLevelBlocks: element.childElementCount, domNodes: element.querySelectorAll('*').length, font: getComputedStyle(element).fontFamily }));
      if (result.resources.views !== 1) throw new Error('返回正文出现多个编辑View');
      await header.getByRole('button', { name: '返回阅读', exact: true }).click(); await page.locator('.ProseMirror,.cm-editor').waitFor({ state: 'detached' });
      if (result.errors.length) throw new Error(result.errors.join('; '));
    } catch (error) { result.errors.push(error.stack ?? String(error)); throw error; }
    finally { report.runs.push(result); await context.close(); }
    console.log(JSON.stringify({ run, variant: variant.name, steps: result.steps }));
  }
  report.summary = variants.flatMap(variant => ['visualOpen', 'visualReturn'].map(step => {
    const rows = report.runs.filter(run => run.variant === variant.name).map(run => run.steps[step]);
    return { variant: variant.name, step, count: rows.length, wallMedianMs: quantile(rows.map(row => row.wallMs), 0.5), wallP95Ms: quantile(rows.map(row => row.wallMs), 0.95), rendererTaskMedianMs: quantile(rows.map(row => row.rendererTaskMs), 0.5), maxFrameGapMs: Math.max(...rows.map(row => row.maxFrameGapMs ?? 0)), longTaskMaxMs: Math.max(...rows.map(row => row.longTaskMaxMs)) };
  }));
} catch (error) { report.errors.push(error.stack ?? String(error)); process.exitCode = 1; }
finally {
  if (browser) await browser.close();
  report.finishedAt = new Date().toISOString(); await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ summary: report.summary, errors: report.errors, out }, null, 2));
}
