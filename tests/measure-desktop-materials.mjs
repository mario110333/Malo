// Isolated five-round effect comparison on the same production build. Run alone.
import {chromium} from '@playwright/test';
import fs from 'node:fs';
import crypto from 'node:crypto';
const url='http://127.0.0.1:5182',out='output/b4-desktop-refinement/material-performance.json';
const md='# Materials\n\n'+('## Chapter\n\n'+ '细腻、克制的阅读界面保留真实文档与滚动。'.repeat(24)+'\n\n').repeat(400);
const report={at:new Date().toISOString(),runtime:'Edge headless production; CPU/frame observations, not real WebView2 GPU or device guarantee',viewport:{width:1440,height:900},dpr:1,bytes:Buffer.byteLength(md),build:crypto.createHash('sha256').update(fs.readFileSync('desktop-dist/index.html')).digest('hex'),runs:[],errors:[]};
const browser=await chromium.launch({channel:'msedge',headless:true});report.edge=browser.version();
try {
 for(let round=1;round<=5;round++)for(const phase of ['reading','settings'])for(const effects of round%2?[false,true]:[true,false]){
  const page=await browser.newPage({viewport:report.viewport,deviceScaleFactor:1});
  page.on('pageerror',e=>report.errors.push(e.message));
  await page.addInitScript(md=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'a',name:'materials.md',content:md,origin:'本地导入',addedAt:1}],activeId:'a',settings:{fontSize:18,width:740}})),md);
  await page.goto(url);await page.locator('.document-panels article h1').waitFor();await page.evaluate(()=>document.fonts.ready);
  if(!effects)await page.addStyleTag({content:'.read-viewport::before,.read-viewport::after{display:none!important}.settings-window::backdrop{backdrop-filter:none!important}'});
  if(phase==='settings'){
   await page.getByRole('button',{name:'页航星',exact:true}).click();await page.getByRole('menuitem',{name:'阅读设置',exact:true}).click();
   await page.locator('.settings-window').waitFor();await page.evaluate(()=>Promise.all(document.querySelector('.settings-window').getAnimations({subtree:true}).map(a=>a.finished)));
  }
  const cdp=await page.context().newCDPSession(page);await cdp.send('Performance.enable');
  const before=(await cdp.send('Performance.getMetrics')).metrics;
  const timing=await page.evaluate(async phase=>{
   const el=document.querySelector(phase==='reading'?'.document-panels .reader-scroll':'.settings-page');
   const gaps=[],tasks=[];let last=0;const started=performance.now();
   const obs=new PerformanceObserver(list=>tasks.push(...list.getEntries().filter(e=>e.startTime>=started).map(e=>e.duration)));obs.observe({entryTypes:['longtask']});
   await new Promise(resolve=>{let n=0;const frame=t=>{if(last)gaps.push(t-last);last=t;el.scrollTop+=phase==='reading'?18:5;if(++n<60)requestAnimationFrame(frame);else resolve();};requestAnimationFrame(frame);});
   obs.disconnect();return {maxFrameGapMs:Math.max(...gaps),longTaskMaxMs:Math.max(0,...tasks),longTasks:tasks.length,scrollRange:el.scrollHeight-el.clientHeight};
  },phase);
  const after=(await cdp.send('Performance.getMetrics')).metrics;
  const metric=name=>1000*(after.find(m=>m.name===name).value-before.find(m=>m.name===name).value);
  report.runs.push({round,phase,effects,...timing,taskMs:metric('TaskDuration'),layoutMs:metric('LayoutDuration'),styleMs:metric('RecalcStyleDuration')});await page.close();
 }
 const median=a=>a.sort((a,b)=>a-b)[2];
 report.summary=['reading','settings'].flatMap(phase=>[false,true].map(effects=>{const runs=report.runs.filter(r=>r.phase===phase&&r.effects===effects);return {phase,effects,count:runs.length,taskMedianMs:median(runs.map(r=>r.taskMs)),layoutMedianMs:median(runs.map(r=>r.layoutMs)),maxFrameGapMs:Math.max(...runs.map(r=>r.maxFrameGapMs)),longTaskMaxMs:Math.max(...runs.map(r=>r.longTaskMaxMs))};}));
}finally{await browser.close();fs.writeFileSync(out,JSON.stringify(report,null,2));}
if(report.errors.length)throw Error(report.errors.join('; '));console.log(JSON.stringify(report.summary,null,2));
