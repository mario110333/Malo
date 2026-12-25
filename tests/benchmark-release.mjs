import {chromium} from '@playwright/test';
import {writeFileSync} from 'node:fs';
import os from 'node:os';
const browser=await chromium.launch({channel:'msedge',headless:true});
const report={machine:os.cpus()[0].model,browser:browser.version(),samples:[],memory:[]};
const action=async(page,name)=>{const b=page.getByRole('button',{name,exact:true}).filter({visible:true}).first();if(!await b.isVisible()){await page.getByRole('button',{name:'编辑',exact:true}).first().click();}await b.click();};
try{
 for(const bytes of [40*1024,300*1024,2*1024*1024]){
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.__long=[];new PerformanceObserver(list=>{window.__long.push(...list.getEntries().map(e=>e.duration));}).observe({type:'longtask',buffered:true});});
  let start=performance.now();await page.goto(process.env.BENCHMARK_URL??'http://127.0.0.1:5179');await page.locator('[data-storage-state=saved]').waitFor();const startup=performance.now()-start;
  const paragraph='Markdown 中文 **bold** and source editing. '.repeat(12)+'\n\n';const content='# Benchmark\n\n'+paragraph.repeat(Math.ceil(bytes/Buffer.byteLength(paragraph)));
  start=performance.now();await page.locator('input[type=file]').setInputFiles([{name:'benchmark.md',mimeType:'text/plain',buffer:Buffer.from(content)},{name:'other.md',mimeType:'text/plain',buffer:Buffer.from('# Other\n\nComparison text.')}]);await page.locator('article:visible h1').filter({hasText:'Benchmark'}).waitFor();const open=performance.now()-start;
  start=performance.now();await action(page,'源码编辑');const editor=page.getByRole('textbox',{name:'Markdown 源码'});await editor.waitFor();const edit=performance.now()-start;
  await editor.press('Control+End');start=performance.now();await editor.press('Enter');await editor.pressSequentially('Audit input');const input=performance.now()-start;
  start=performance.now();await action(page,'源码预览');await page.locator('article:visible').filter({hasText:'Audit input'}).waitFor();const preview=performance.now()-start;
  await action(page,'返回阅读');start=performance.now();await action(page,'双文档对照');await page.locator('[data-side=left] article h1').waitFor();const comparison=performance.now()-start;
  const view=page.locator('[data-side=left] .compare-scroll');const scroll=await view.evaluate(async el=>{const results=[];for(let i=0;i<30;i++){const t=performance.now();el.scrollTop=(el.scrollHeight-el.clientHeight)*i/30;await new Promise(requestAnimationFrame);results.push(performance.now()-t);}return results.sort((a,b)=>a-b)[28];});
  report.samples.push({bytes:Buffer.byteLength(content),startup,open,edit,input,preview,comparison,scrollFrameP95:scroll,maxLongTask:await page.evaluate(()=>Math.max(0,...window.__long)),errors});console.log(JSON.stringify(report.samples.at(-1)));
  if(bytes===300*1024){const cdp=await context.newCDPSession(page);await cdp.send('Performance.enable');for(let cycle=0;cycle<4;cycle++){await action(page,'双文档对照');await action(page,'源码编辑');await action(page,'返回阅读');await action(page,'双文档对照');await page.locator('[data-side=left] article h1').waitFor();await cdp.send('HeapProfiler.collectGarbage');const m=await cdp.send('Performance.getMetrics');report.memory.push({cycle,heapMB:m.metrics.find(v=>v.name==='JSHeapUsedSize').value/1048576,workers:page.workers().length,editors:await page.locator('.ProseMirror,.cm-editor').count()});}}
  await context.close();
 }
}finally{await browser.close();writeFileSync('work/release-audit/performance.json',JSON.stringify(report,null,2));}
