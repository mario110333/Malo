import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const roots = process.argv.slice(2).map((entry, index) => ({ name: index ? 'candidate' : 'baseline', root: path.resolve(entry) }));
if (!roots.length) throw new Error('Provide baseline web directory and optional candidate web directory.');
const rounds = Number(process.env.BENCHMARK_ROUNDS || 5);
const output = path.resolve(process.env.BENCHMARK_OUTPUT || 'output/startup-feedback/browser-performance.json');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const servers = [];
for (const variant of roots) {
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const target = path.resolve(variant.root, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!target.startsWith(variant.root + path.sep)) { response.writeHead(403); response.end(); return; }
      await stat(target);
      response.writeHead(200, { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      response.end(await readFile(target));
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  variant.url = `http://127.0.0.1:${server.address().port}`;
  servers.push(server);
}
const paragraph = '安静阅读与记录想法。 **Important thought** and a useful [reference](#first-document). Each paragraph has a stable place.\n\n';
const fixture = (bytes, title) => `# ${title}\n\n` + paragraph.repeat(Math.ceil(bytes / Buffer.byteLength(paragraph)));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const report = { date: new Date().toISOString(), machine: os.cpus()[0].model, browser: browser.version(), rounds, runtime: 'Headless Edge, production assets, isolated browser profile, programmatic button activation; not native/OS cold-cache timing.', samples: [] };
async function settle(page, dual) {
  await page.waitForFunction(dual => {
    const shell = document.querySelector('.reader-shell');
    if (shell?.dataset.view !== (dual ? 'compare' : 'single')) return false;
    const scopes = dual ? ['[data-side="left"]', '[data-side="right"]'] : ['.document-panels'];
    return scopes.every(scope => {
      const container = document.querySelector(scope);
      const heading = container?.querySelector('article h1');
      const text = heading?.textContent;
      return heading?.getClientRects().length && (text === 'First document' || text === 'Second document') && ![...container.querySelectorAll('output')].some(el => el.getClientRects().length && el.textContent.includes('正在更新长文'));
    }) && !document.querySelector('#startup-shell:not([hidden]), #malo-startup:not([hidden])');
  }, dual);
  await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
}
async function mark(page) { await page.evaluate(() => { window.__loadingProbe.start = performance.now(); }); }
async function metrics(page) {
  return page.evaluate(() => {
    const probe = window.__loadingProbe, end = performance.now();
    const tasks = probe.long.filter(entry => entry.startTime >= probe.start && entry.startTime < end);
    const frames = probe.frames.filter(entry => entry.time >= probe.start && entry.time < end);
    return { elapsedMs: +(end - probe.start).toFixed(1), maxLongTaskMs: +Math.max(0, ...tasks.map(entry => entry.duration)).toFixed(1), maxFrameGapMs: +Math.max(0, ...frames.map(entry => entry.gap)).toFixed(1) };
  });
}
async function switchMode(page, dual) {
  const button = page.getByRole('button', { name: dual ? '双文档对照' : '单文档视图', exact: true });
  await button.evaluate(element => { window.__loadingProbe.start = performance.now(); element.click(); });
  await settle(page, dual);
  return metrics(page);
}
try {
  for (let round = 0; round < rounds; round++) {
    for (const variant of round % 2 ? [...roots].reverse() : roots) {
      for (const bytes of [48 * 1024, 1200 * 1024]) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const left = fixture(bytes, 'First document'), right = fixture(Math.round(bytes * .55), 'Second document');
        await page.addInitScript(({ left, right }) => {
          localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [
            { id: 'bench-left', name: 'first.md', content: left, origin: '本地导入', addedAt: 1, locked: true },
            { id: 'bench-right', name: 'second.md', content: right, origin: '本地导入', addedAt: 2, locked: true },
          ], activeId: 'bench-left', settings: { theme: 'light', followSystemTheme: false }, comparison: {left:'bench-left',right:'bench-right',focus:'left',ratio:50,sync:false,positions:{}} }));
          const probe = window.__loadingProbe = { start: 0, long: [], frames: [] };
          new PerformanceObserver(list => probe.long.push(...list.getEntries().map(entry => ({ startTime: entry.startTime, duration: entry.duration })))).observe({ type: 'longtask', buffered: true });
          let last = performance.now();
          const frame = time => { probe.frames.push({ time, gap: time - last }); last = time; requestAnimationFrame(frame); };
          requestAnimationFrame(frame);
        }, { left, right });
        await page.goto(variant.url, {waitUntil:'domcontentloaded'});
        await settle(page, false);
        const startup = await metrics(page);
        const enterFirst = await switchMode(page, true);
        const returnFirst = await switchMode(page, false);
        const profiler = process.env.BENCHMARK_PROFILE ? await context.newCDPSession(page) : null;
        if (profiler) { await profiler.send('Profiler.enable'); await profiler.send('Profiler.start'); }
        const enterRepeat = await switchMode(page, true);
        if (profiler) {
          const profile = await profiler.send('Profiler.stop');
          await mkdir(path.dirname(output), {recursive:true});
          await writeFile(output.replace(/\.json$/, `-${bytes}-cpu.json`), JSON.stringify(profile));
          await profiler.detach();
        }
        const returnRepeat = await switchMode(page, false);
        // All variants end in the same visible state. This is a bounded resource
        // check, not a long-running leak or total-process-memory assertion.
        const cdp = await context.newCDPSession(page);
        await cdp.send('Performance.enable');
        await cdp.send('HeapProfiler.collectGarbage');
        const performance = await cdp.send('Performance.getMetrics');
        const heapMiB = performance.metrics.find(metric => metric.name === 'JSHeapUsedSize').value / 1048576;
        await mark(page); // isolate reload from the switch timing above
        await page.reload({waitUntil:'domcontentloaded'});
        await settle(page, false);
        const reopen = await metrics(page);
        const sample = { variant: variant.name, round: round + 1, leftBytes: Buffer.byteLength(left), rightBytes: Buffer.byteLength(right), sourceCharacters: left.length, startup, enterFirst, returnFirst, enterRepeat, returnRepeat, reopen, retainedHeapMiB: +heapMiB.toFixed(2), errors };
        report.samples.push(sample);
        console.log(JSON.stringify(sample));
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await mkdir(path.dirname(output), {recursive:true});
  await writeFile(output, JSON.stringify(report, null, 2));
}
