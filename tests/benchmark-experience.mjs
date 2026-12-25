import { chromium } from '@playwright/test';
import { writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import os from 'node:os';
const label = process.argv[2] ?? 'baseline';
const baseURL = process.env.BENCHMARK_URL ?? 'http://127.0.0.1:5179';
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const report = { label, machine: os.cpus()[0].model, browser: browser.version(), measurements: [], memory: [], assets: [] };
const action = async (page, name) => {
  if (name === '源码编辑') {
    await page.locator('css:light=.topbar').getByRole('button', {name:'编辑',exact:true}).click();
    await page.locator('css:light=.action-menu-popup').getByRole('button', {name,exact:true}).click();
  } else await page.locator('css:light=.topbar,.reading-view-toolbar').getByRole('button', {name,exact:true}).click();
};
try {
  for (const size of [40*1024,300*1024,2*1024*1024]) {
    const paragraph = 'Repeated 中文 😀 **strong text** and [visible link](https://example.com).\n\n';
    const mixed = '## Heading\n\n> Quoted words\n\n| A | B |\n|---|---|\n| cell | value |\n\n```js\nconst value = 42;\n```\n\n$E=mc^2$\n\n';
    const content = '# Benchmark\n\n'+(paragraph.repeat(20)+mixed).repeat(Math.ceil(size/Buffer.byteLength(paragraph.repeat(20)+mixed)));
    for(let run=0;run<5;run++) {
      const context=await browser.newContext({viewport:{width:1440,height:1000}});
      await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
      const page=await context.newPage();
      let start=performance.now(); await page.goto(baseURL);
      await page.locator('[data-storage-state=saved]').waitFor(); const startup=performance.now()-start;
      start=performance.now();
      await page.locator('input[type=file]').setInputFiles([{name:'benchmark.md',mimeType:'text/plain',buffer:Buffer.from(content)},{name:'other.md',mimeType:'text/plain',buffer:Buffer.from('# Other\n\nOther text.')}]);
      await page.locator('article:visible h1').filter({hasText:'Benchmark'}).waitFor(); const open=performance.now()-start;
      start=performance.now();await action(page,'源码编辑');await page.locator('css:light=.cm-content:visible').waitFor();const firstEdit=performance.now()-start;
      start=performance.now();await page.locator('css:light=.cm-content').press('Control+Home');await page.keyboard.type('X'); const input=performance.now()-start;
      const readName=label==='baseline'?'阅读':'返回阅读';
      await action(page,readName);start=performance.now();await action(page,'源码编辑');await page.locator('css:light=.cm-content:visible').waitFor();const repeatEdit=performance.now()-start;
      await action(page,readName);start=performance.now();await action(page,'双文档对照');await page.locator('css:light=[data-side=left] article').waitFor();const compare=performance.now()-start;
      report.measurements.push({bytes:Buffer.byteLength(content),run,startup,open,firstEdit,input,repeatEdit,compare});
      console.log(JSON.stringify(report.measurements.at(-1)));
      await context.close();
    }
  }
  const context=await browser.newContext();const page=await context.newPage();await page.goto(baseURL);await page.locator('[data-storage-state=saved]').waitFor();
  await page.locator('input[type=file]').setInputFiles([{name:'a.md',mimeType:'text/plain',buffer:Buffer.from('# A\n\n'+ 'Text **words**.\n\n'.repeat(2400))},{name:'b.md',mimeType:'text/plain',buffer:Buffer.from('# B\n\nOther')}]);
  const cdp=await context.newCDPSession(page);await cdp.send('Performance.enable');
  for(let cycle=0;cycle<30;cycle++) {
    await action(page,'源码编辑');await action(page,label==='baseline'?'阅读':'返回阅读');await action(page,'双文档对照');await action(page,'双文档对照');
    if([0,9,19,29].includes(cycle)) {await cdp.send('HeapProfiler.collectGarbage');const counters=await cdp.send('Memory.getDOMCounters');const metrics=await cdp.send('Performance.getMetrics');report.memory.push({cycle,...counters,heap:metrics.metrics.find(x=>x.name==='JSHeapUsedSize').value});}
  }
  await context.close();
  const assetsRoot=process.env.BENCHMARK_ASSETS??'desktop-dist/assets';
  for(const name of readdirSync(assetsRoot).filter(x=>x.endsWith('.js'))) {const bytes=readFileSync(assetsRoot+'/'+name);report.assets.push({name,bytes:bytes.length,gzip:gzipSync(bytes).length});}
} finally {writeFileSync(`work/experience-${label}.json`,JSON.stringify(report,null,2));await browser.close();}
