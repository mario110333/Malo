// One diagnostic pass, never a formal five-round performance comparison.
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const baseURL = process.env.B4_EDITOR_URL ?? 'http://127.0.0.1:5178';
const productionRoot = process.env.B4_EDITOR_PRODUCTION_ROOT;
const label = process.env.B4_EDITOR_LABEL ?? 'baseline';
if (!/^[a-z0-9-]+$/i.test(label)) throw new Error('诊断标签只能包含字母、数字和连字符');
const out = path.resolve('work/b4-recovery', `editor-${label}`);
const hash = value => createHash('sha256').update(value).digest('hex');
const round = value => Math.round(value * 10) / 10;
const now = () => Number(process.hrtime.bigint()) / 1e6;
const twoFrames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

function makeDocument() {
  const chunks = ['# B4 性能样本\n\n'];
  const block = '## 分段标题\n\n一段中文阅读内容，带有 **强调** 与 [链接](https://example.com)。' +
    ' 保持真实换行、标记与段落。'.repeat(12) + '\n\n| 项目 | 说明 |\n| --- | --- |\n| 一 | 表格内容 |\n\n```text\n保留源码结构\n```\n\n';
  let bytes = Buffer.byteLength(chunks[0]);
  while (bytes < 1024 * 1024) { chunks.push(block); bytes += Buffer.byteLength(block); }
  return chunks.join('');
}

function summarize(profile) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parents = new Map();
  for (const node of nodes.values()) for (const id of node.children ?? []) parents.set(id, node.id);
  const self = new Map();
  for (let index = 0; index < (profile.samples?.length ?? 0); index++) {
    const id = profile.samples[index];
    self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas?.[index] ?? 0) / 1000);
  }
  return [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([id, ms]) => {
    const stack = [];
    while (id !== undefined) {
      const frame = nodes.get(id).callFrame;
      stack.push(`${frame.functionName || '(anonymous)'} @ ${path.basename(frame.url)}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`);
      id = parents.get(id);
    }
    return { selfMs: round(ms), stack };
  });
}

async function step(page, cdp, name, button) {
  await page.evaluate(() => {
    const started = performance.now(), frames = [], tasks = [], events = [];
    let active = true, readyAt = null;
    const click = event => { const target = event.target.closest('button'); if (target) events.push({ at: performance.now() - started, label: target.getAttribute('aria-label') ?? target.textContent?.trim() }); };
    const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().map(entry => ({ start: entry.startTime, duration: entry.duration }))));
    observer.observe({ entryTypes: ['longtask'] });
    document.addEventListener('click', click, true);
    const frame = time => {
      if (!active) return;
      frames.push(time - started);
      if (readyAt === null && document.querySelector('.ProseMirror')) readyAt = performance.now() - started;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    window.__b4EditorDiagnostic = { stop() {
      active = false; observer.disconnect(); document.removeEventListener('click', click, true);
      const gaps = frames.slice(1).map((time, index) => time - frames[index]);
      return { events, readyAt, frames, maxFrameGapMs: gaps.length ? Math.max(...gaps) : null, tasks: tasks.filter(task => task.start >= started) };
    } };
  });
  await twoFrames(page);
  await cdp.send('Profiler.start');
  const started = now();
  await button.click();
  await page.locator('.ProseMirror').waitFor();
  await page.locator('.cm-editor').waitFor({ state: 'detached' });
  await twoFrames(page);
  const wallMs = round(now() - started);
  const timeline = await page.evaluate(() => window.__b4EditorDiagnostic.stop());
  const { profile } = await cdp.send('Profiler.stop');
  await writeFile(path.join(out, `${name}.cpuprofile`), JSON.stringify(profile));
  const shape = await page.locator('.ProseMirror').evaluate(element => {
    const paragraph = element.querySelector('p'), style = paragraph && getComputedStyle(paragraph);
    return { topLevelBlocks: element.childElementCount, domNodes: element.querySelectorAll('*').length, contentVisibility: style?.contentVisibility, intrinsicSize: style?.containIntrinsicSize, editorViews: document.querySelectorAll('.ProseMirror,.cm-editor').length };
  });
  return { name, wallMs, eventReadyMs: timeline.readyAt == null || !timeline.events.length ? null : round(timeline.readyAt - timeline.events[0].at), timeline, shape, topSelf: summarize(profile) };
}

await mkdir(out, { recursive: true });
const content = makeDocument();
const report = { startedAt: new Date().toISOString(), runtime: productionRoot ? 'Edge headless production' : 'Edge headless Vite development', baseURL, label, bytes: Buffer.byteLength(content), sampleSha256: hash(content), viewport: { width: 1440, height: 900 }, dpr: 1, steps: [], errors: [] };
let browser;
try {
  if (productionRoot) {
    report.indexSha256 = hash(await readFile(path.resolve(productionRoot, 'index.html')));
    if (hash(Buffer.from(await (await fetch(baseURL)).arrayBuffer())) !== report.indexSha256) throw new Error('服务内容与指定生产目录不一致');
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  report.edge = browser.version();
  const context = await browser.newContext({ viewport: report.viewport, deviceScaleFactor: 1 });
  await context.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
  await page.goto(baseURL);
  await page.locator('[data-storage-state=saved]').waitFor();
  await page.locator('input[type=file]').setInputFiles({ name: 'b4-editor-diagnostic.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
  await page.locator('.document-panels > .reader-scroll article h1').filter({ hasText: 'B4 性能样本' }).waitFor();
  const header = page.locator('.main-document-header');
  const sourceToggle = page.locator('.editing-view-tools').getByRole('button', { name: '源码视图', exact: true });
  report.steps.push(await step(page, cdp, 'visualOpen', header.getByRole('button', { name: '全文编辑', exact: true })));
  await sourceToggle.click();
  await page.locator('.cm-editor').waitFor();
  const source = page.locator('.cm-content');
  await source.click(); await source.press('Control+Home'); await source.press('End');
  await page.keyboard.insertText(' Q');
  await page.locator('.cm-line').filter({ hasText: 'B4 性能样本 Q' }).waitFor();
  report.steps.push(await step(page, cdp, 'visualReturn', sourceToggle));
  await header.getByRole('button', { name: '返回阅读', exact: true }).click();
  await page.locator('.ProseMirror,.cm-editor').waitFor({ state: 'detached' });
  report.finalEditorViews = await page.locator('.ProseMirror,.cm-editor').count();
  await context.close();
} catch (error) {
  report.errors.push(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ runtime: report.runtime, indexSha256: report.indexSha256, bytes: report.bytes, steps: report.steps.map(item => ({ name: item.name, wallMs: item.wallMs, eventReadyMs: item.eventReadyMs, maxFrameGapMs: round(item.timeline.maxFrameGapMs ?? 0), shape: item.shape, topSelf: item.topSelf.slice(0, 4) })), errors: report.errors, out }, null, 2));
}
