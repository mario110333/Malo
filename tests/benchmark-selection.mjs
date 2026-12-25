import {chromium} from '@playwright/test';
import {writeFileSync} from 'node:fs';
const browser=await chromium.launch({channel:'msedge',headless:true});const report={browser:browser.version(),samples:[],memory:[]};
try{
 for(const bytes of [40*1024,300*1024,2*1024*1024]){
  const context=await browser.newContext({viewport:{width:1440,height:900}});const page=await context.newPage();await page.goto('http://127.0.0.1:5179');await page.locator('[data-storage-state=saved]').waitFor();
  const para='Repeated **visible words** &amp; 中文 😀.\n\n';const text='# Select\n\n'+para.repeat(Math.ceil(bytes/Buffer.byteLength(para)));
  await page.locator('input[type=file]').setInputFiles({name:'selection.md',mimeType:'text/plain',buffer:Buffer.from(text)});
  await page.getByRole('button',{name:'编辑',exact:true}).click();await page.getByRole('button',{name:'源码编辑',exact:true}).click();await page.getByRole('button',{name:'源码预览',exact:true}).click();await page.locator('article h1').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.preview-status'));
  const input=await page.locator('css:light=.cm-content').elementHandle();const times=[];const longTasks=[];
  for(let run=0;run<5;run++){
   await input.press('Control+Home');await input.press('ArrowDown');await input.press('ArrowDown');await input.press('Home');
   await page.evaluate(()=>{window.__started=performance.now();window.__long=[];window.__observer?.disconnect();window.__observer=new PerformanceObserver(list=>window.__long.push(...list.getEntries().map(e=>e.duration)));window.__observer.observe({type:'longtask'});});
   await input.press('Control+Shift+ArrowRight');
   await page.waitForFunction(()=>!!CSS.highlights.get('source-selection')?.size||!!document.querySelector('.source-block-selection'));
   const elapsed=await page.evaluate(()=>performance.now()-window.__started);times.push(elapsed);
   longTasks.push(...await page.evaluate(()=>window.__long));
   await page.keyboard.press('ArrowRight');
  }
  report.samples.push({bytes:Buffer.byteLength(text),times,longTasks});
  if(bytes===2*1024*1024){
   await page.locator('.format-toolbar').getByRole('button',{name:'源码预览',exact:true}).click();
   const control=[];
   for(let run=0;run<5;run++){
    await input.press('Control+Home');await input.press('ArrowDown');await input.press('ArrowDown');
    await page.evaluate(()=>{window.__long=[];window.__started=performance.now();});
    await input.press('Control+Shift+ArrowRight');
    control.push(await page.evaluate(()=>({elapsed:performance.now()-window.__started,longTasks:window.__long})));
   }
   report.sourceOnlyControl=control;
  }
  if(bytes===40*1024){
   const cdp=await context.newCDPSession(page);await cdp.send('Performance.enable');
   for(let cycle=0;cycle<30;cycle++){
    await page.getByRole('button',{name:'源码预览',exact:true}).click();await page.getByRole('button',{name:'源码预览',exact:true}).click();await page.locator('[data-source-from]').first().waitFor();
    if([0,9,19,29].includes(cycle)){await cdp.send('HeapProfiler.collectGarbage');const counters=await cdp.send('Memory.getDOMCounters');const metrics=await cdp.send('Performance.getMetrics');report.memory.push({cycle,...counters,heap:metrics.metrics.find(x=>x.name==='JSHeapUsedSize').value});}
   }
   await page.getByRole('button',{name:'返回阅读',exact:true}).click();await cdp.send('HeapProfiler.collectGarbage');
   const chunks=[];cdp.on('HeapProfiler.addHeapSnapshotChunk',({chunk})=>chunks.push(chunk));await cdp.send('HeapProfiler.takeHeapSnapshot');
   const snapshot=JSON.parse(chunks.join(''));const fields=snapshot.snapshot.meta.node_fields;const typeIndex=fields.indexOf('type'),nameIndex=fields.indexOf('name');const types=snapshot.snapshot.meta.node_types[typeIndex];const counts={};
   for(let i=0;i<snapshot.nodes.length;i+=fields.length){const type=types[snapshot.nodes[i+typeIndex]],name=snapshot.strings[snapshot.nodes[i+nameIndex]];if(type==='object' && /^(EditorView|Highlight|Range)$/.test(name))counts[name]=(counts[name]??0)+1;}
   const edgeFields=snapshot.snapshot.meta.edge_fields,edgeTypes=snapshot.snapshot.meta.edge_types[0];let edge=0,mappingEntryObjects=0;
   for(let i=0;i<snapshot.nodes.length;i+=fields.length){const properties=[];let liveElement=false;const edgeCount=snapshot.nodes[i+fields.indexOf('edge_count')];for(let j=0;j<edgeCount;j++,edge+=edgeFields.length)if(edgeTypes[snapshot.edges[edge]]==='property'){const key=snapshot.strings[snapshot.edges[edge+1]];properties.push(key);if(key==='element')liveElement=snapshot.strings[snapshot.nodes[snapshot.edges[edge+2]+nameIndex]]!=='system / Hole';}if(liveElement&&['element','from','to','offsets'].every(key=>properties.includes(key)))mappingEntryObjects++;}
   report.retainedAfterClosingPreview={counts,mappingEntryObjects,editorDOM:await page.locator('.cm-editor').count(),markers:await page.locator('[data-source-from],.source-block-selection,.cm-preview-selection').count(),highlights:await page.evaluate(()=>[...CSS.highlights.keys()].filter(key=>key==='source-selection'))};
   writeFileSync('work/experience-selection.heapsnapshot',JSON.stringify(snapshot));
  }
  await context.close();
 }
}finally{writeFileSync('work/experience-selection.json',JSON.stringify(report,null,2));await browser.close();}
