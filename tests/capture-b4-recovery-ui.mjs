import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
const out='output/b4-recovery/screenshots';await mkdir(out,{recursive:true});
const groups=process.argv.slice(2);
const manifest=`output/b4-recovery/visual-capture${groups.length?'-'+groups.join('-'):''}.json`;
const browser=await chromium.launch({channel:'msedge',headless:true});
const result={at:new Date().toISOString(),runtime:browser.version(),viewport:{width:1536,height:866},screenshots:[],steps:[],errors:[]};
const md='# 月面观测札记\n\n关于观察、记录，以及重新发现。\n\n## 光与影之间\n\n把视线停留在明暗交界处，熟悉的月面便有了新的层次。轮廓、纹理与投影，共同构成了观察的起点。\n\n观察不是一次看清全部，而是逐渐建立自己的线索。把注意力交给眼前的细节，也为未理解的部分保留一点空间。\n\n> 在尺度与细节之间，找到自己的阅读节奏。\n\n## 沿着线索继续\n\n不急着给每一道轮廓命名。先记下看到的，再回到文字里，让经验与问题慢慢连接起来。\n\n'+Array.from({length:15},(_,i)=>`## 观察记录 ${i+1}\n\n${'阅读与编辑共用同一份内容。'.repeat(8)}\n\n`).join('');
async function group(theme,name,fn){
 if(groups.length&&!groups.includes(name))return;
 const context=await browser.newContext({viewport:result.viewport});const page=await context.newPage();page.setDefaultTimeout(10000);
 page.on('pageerror',error=>result.errors.push({theme,group:name,error:error.message}));
 if(name!=='recovery')await page.addInitScript(({theme,md})=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'a',name:'月面观测札记.md',content:md,origin:'本地导入',addedAt:1},{id:'b',name:'探索的尺度.md',content:md.replace('月面观测札记','探索的尺度'),origin:'本地导入',addedAt:2}],activeId:'a',settings:{theme,width:740,fontSize:18,lineHeight:195},workspace:{folders:[{id:'folder',name:'观测与记录',parent:''}],roots:[],expanded:['library','local'],sort:'import',excludedPaths:[]}})),{theme,md});
 const snap=async(id)=>{await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:`${out}/${id}-${theme}.png`,animations:'disabled'});result.screenshots.push({id,theme,path:`${out}/${id}-${theme}.png`,...await page.evaluate(()=>({viewport:{width:innerWidth,height:innerHeight},dialogs:[...document.querySelectorAll('dialog[open]')].map(el=>({name:el.getAttribute('aria-label')||el.querySelector('h2,h3')?.textContent,modal:el.matches(':modal')}))}))});};
 try{if(name!=='recovery'){await page.goto('http://127.0.0.1:5179');await page.locator('[data-storage-state=saved]').waitFor();}await fn(page,snap);result.steps.push({theme,name,status:'executed'});}catch(error){result.steps.push({theme,name,status:'failed',error:error.message});await page.screenshot({path:`${out}/failure-${name}-${theme}.png`}).catch(()=>{});}
 finally{await context.close();await writeFile(manifest,JSON.stringify(result,null,2));}
 console.log(`B4 visual ${theme} ${name}: ${result.steps.at(-1).status}`);
}
try{for(const theme of ['light','dark']){
 await group(theme,'reading',async(page,snap)=>{
  await snap('01-reading');await page.locator('#library-trigger').click();await page.locator('#document-panel-trigger').click();await snap('02-floating-panels');
  for(const tab of ['批注','书签','排版']){await page.getByRole('tab',{name:tab,exact:true}).click();await snap(`15-panel-${tab}`);}
  await page.locator('#library-trigger').click();await page.locator('#document-panel-trigger').click();
  await page.locator('#document-search-trigger').click();await page.getByRole('textbox',{name:'搜索本文内容',exact:true}).fill('观察');await snap('16-search');await page.locator('#document-search-trigger').click();
  await page.getByRole('button',{name:'文件',exact:true}).click();await snap('13-app-menus');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'文档操作',exact:true}).click();await snap('14-document-menus');await page.keyboard.press('Escape');
  await page.setViewportSize({width:480,height:360});await snap('10-compact');
 });
 await group(theme,'settings',async(page,snap)=>{
  await page.getByRole('button',{name:'页航星',exact:true}).click();await page.getByRole('button',{name:'阅读设置',exact:true}).click();const d=page.locator('.settings-window');
  for(const [id,category] of [['23-settings-type','排版'],['24-settings-appearance','外观'],['25-settings-general','通用'],['26-settings-about','关于月读']]){await d.getByRole('button',{name:category,exact:true}).click();await snap(id);}
  await d.getByRole('button',{name:'外观',exact:true}).click();await d.getByRole('button',{name:'批注配色'}).click();await snap('27-settings-colors');
  await d.getByRole('button',{name:'排版',exact:true}).click();await page.setViewportSize({width:480,height:360});await snap('43-compact-settings');
 });
 await group(theme,'editing',async(page,snap)=>{
  await page.locator('.main-document-header .document-edit-action').click();await page.locator('.ProseMirror').waitFor();await snap('03-edit');
  await page.getByRole('button',{name:'段落样式',exact:true}).click();await snap('28-editor-menus');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'插入表格',exact:true}).click();await snap('29-editor-insert');await page.keyboard.press('Escape');
  await page.locator('.editing-view-tools .source-view-toggle').click();await page.locator('.cm-content').waitFor();await snap('05-source-only');
  await page.getByRole('button',{name:'源码预览',exact:true}).click();await snap('04-source');
  await page.getByRole('button',{name:'源码视图选项',exact:true}).click();await snap('30-source-options');await page.keyboard.press('Escape');
  await page.setViewportSize({width:480,height:360});await snap('43-compact-source');
 });
 await group(theme,'comparison',async(page,snap)=>{
  await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.compare-pane[data-side=left] article h1').waitFor();await snap('07-dual');
  const left=page.locator('.compare-pane[data-side=left]');await left.getByRole('button',{name:'编辑左侧文档',exact:true}).click();await left.locator('.ProseMirror').waitFor();await snap('08-dual-edit');
  await left.locator('.editing-view-tools .source-view-toggle').click();await left.locator('.cm-content').waitFor();await snap('09-dual-source');
  await left.getByRole('button',{name:'文档面板',exact:true}).click();await snap('42-dual-panel');await page.keyboard.press('Escape');
  await page.setViewportSize({width:480,height:360});await snap('44-dual-compact');
 });
 await group(theme,'library',async(page,snap)=>{
  await page.locator('#library-trigger').click();await snap('18-library');const row=page.locator('[data-row-key="d:b"]');
  await row.click({button:'right'});await snap('19-library-menus');await page.getByRole('menuitem',{name:'从资料库移除',exact:true}).click();await snap('33-remove-protection');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'更多资料库操作',exact:true}).click();await page.getByRole('menuitem',{name:'备份与恢复…',exact:true}).click();await snap('22-library-maintenance');
 });
 await group(theme,'export',async(page,snap)=>{await page.getByRole('button',{name:'文件',exact:true}).click();await page.getByRole('button',{name:'导出',exact:true}).click();await page.locator('.export-dialog').waitFor();await snap('34-export');await page.setViewportSize({width:480,height:360});await snap('43-compact-task');});
 await group(theme,'additional',async(page,snap)=>{
  await page.getByRole('button',{name:'切换文档',exact:true}).click();await snap('12-file-picker');await page.keyboard.press('Escape');
  await page.locator('article p').first().evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const s=getSelection();s.removeAllRanges();s.addRange(r);});
  await page.getByRole('toolbar',{name:'添加高亮'}).waitFor();await snap('17-selection');
  await page.getByRole('toolbar',{name:'添加高亮'}).getByRole('button',{name:'批注',exact:true}).click();await page.getByLabel('批注内容',{exact:true}).fill('这里值得继续观察。');await snap('17-annotation');await page.keyboard.press('Escape');
  await page.locator('#library-trigger').click();await page.getByRole('button',{name:'新建或添加',exact:true}).click();await page.getByRole('menuitem',{name:'新建库内文件夹',exact:true}).click();await snap('21-library-folder');await page.keyboard.press('Escape');
  await page.locator('[data-row-key="d:b"]').click({button:'right'});await page.getByRole('menuitem',{name:'属性',exact:true}).click();await snap('21-library-properties');await page.keyboard.press('Escape');
  await page.locator('[data-row-key="d:b"]').click({button:'right'});await page.getByRole('menuitem',{name:'移动到…',exact:true}).click();await snap('21-library-move');await page.keyboard.press('Escape');await page.locator('#library-trigger').click();
  await page.locator('.main-document-header .document-edit-action').click();await page.locator('.ProseMirror').waitFor();await page.locator('.editing-view-tools .source-view-toggle').click();await page.locator('.cm-content').waitFor();await page.getByRole('button',{name:'源码预览',exact:true}).click();await page.getByRole('button',{name:'源码视图选项',exact:true}).click();await page.getByRole('combobox',{name:'对照排列',exact:true}).selectOption('rows');await page.keyboard.press('Escape');await snap('06-source-stacked');
  await page.getByRole('button',{name:'文件',exact:true}).click();await page.getByRole('button',{name:'导出',exact:true}).click();await page.locator('.export-dialog').getByRole('button',{name:'HTML',exact:true}).click();await snap('35-export-html');
 });
 await group(theme,'insert',async(page,snap)=>{
  await page.locator('.main-document-header .document-edit-action').click();await page.locator('.ProseMirror').waitFor();
  for(const [id,label] of [['29-insert-link','插入链接'],['45-insert-image','插入图片'],['45-insert-code','插入代码块']]){
   await page.getByRole('button',{name:'格式与插入',exact:true}).click();await page.getByRole('button',{name:label,exact:true}).click();await page.locator('.editor-insert-dialog').waitFor();await snap(id);await page.keyboard.press('Escape');
  }
 });
 await group(theme,'recovery',async(page,snap)=>{
  // Native bridge substitute: screenshots establish application styling only, not Windows IO.
  await page.addInitScript(({theme,md})=>{
   const file={name:'月面观测札记.md',content:md,filePath:'D:\\B4-visual-fixture.md',fileVersion:'v1',encoding:'utf-8'};
   localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{...file,id:'a',sourceKind:'local',origin:'本地导入',addedAt:1,draft:md+'\n尚未保存的观察。'}],activeId:'a',settings:{theme,width:740,fontSize:18,lineHeight:195}}));
   const listeners=new Set();window.__captureFileState='missing';
   Object.defineProperty(window,'chrome',{configurable:true,value:{webview:{addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),postMessage:message=>{
    if(!message.startsWith('file:'))return;const r=JSON.parse(message.slice(5));if(r.operation==='cancel-request')return;
    const result=r.operation==='stat'?{exists:window.__captureFileState!=='missing',fileVersion:'v2'}:{...file,content:'# 月面观测札记\n\n磁盘中的观察记录已由其他程序更新。',fileVersion:'v2'};
    queueMicrotask(()=>listeners.forEach(fn=>fn({data:{type:'file-result',requestId:r.requestId,ok:true,result}})));
   }}}});
  },{theme,md});await page.goto('http://127.0.0.1:5179');await page.locator('.external-file-notice').waitFor();await snap('32-file-missing');
  await page.evaluate(()=>{window.__captureFileState='changed';window.dispatchEvent(new Event('focus'));});await page.getByRole('button',{name:'比较内容',exact:true}).waitFor();await snap('31-draft-external-change');
  await page.getByRole('button',{name:'比较内容',exact:true}).click();await page.locator('.file-comparison').waitFor();await snap('38-content-diff');
  await page.locator('.file-comparison').getByRole('button',{name:'重新加载磁盘文件',exact:true}).click();await page.getByRole('dialog',{name:'重新加载',exact:true}).waitFor();await snap('33-reload-protection');
  await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'文件',exact:true}).click();await page.getByRole('button',{name:'导出',exact:true}).click();await page.locator('.export-dialog').getByRole('button',{name:'PDF',exact:true}).click();await snap('34-export-pdf-settings');
 });
}}finally{await writeFile(manifest,JSON.stringify(result,null,2));await browser.close();}
console.log(JSON.stringify({screenshots:result.screenshots.length,steps:result.steps,errors:result.errors}));
if(result.steps.some(s=>s.status==='failed')||result.errors.length)process.exitCode=1;

