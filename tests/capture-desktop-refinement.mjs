import { chromium } from '@playwright/test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const out='output/b4-desktop-refinement';fs.mkdirSync(`${out}/screenshots`,{recursive:true});
const browser=await chromium.launch({channel:'msedge',headless:true});
const result={at:new Date().toISOString(),runtime:browser.version(),screens:[],checks:[],errors:[]};
const md='# 月面观测札记\n\n关于观察、记录，以及重新发现。\n\n## 光与影之间\n\n把视线停留在明暗交界处，熟悉的月面便有了新的层次。轮廓、纹理与投影，共同构成了观察的起点。\n\n观察不是一次看清全部，而是逐渐建立自己的线索。把注意力交给眼前的细节，也为未理解的部分保留一点空间。\n\n> 在尺度与细节之间，找到自己的阅读节奏。\n\n## 沿着线索继续\n\n先记下看到的，再回到文字里，让经验与问题慢慢连接起来。\n\n'+Array.from({length:8},(_,i)=>`## 观察记录 ${i+1}\n\n${'阅读与编辑共用同一份内容。'.repeat(6)}\n\n`).join('');
try{for(const theme of ['light','dark']){
 const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(12000);page.on('pageerror',e=>result.errors.push(e.message));
 await page.addInitScript(({theme,md})=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'a',name:'月面观测札记.md',content:md,origin:'本地导入',addedAt:1},{id:'b',name:'探索的尺度.md',content:md.replace('月面观测札记','探索的尺度'),origin:'本地导入',addedAt:2}],activeId:'a',settings:{theme,width:760,fontSize:18,lineHeight:195}})),{theme,md});
 const snap=async name=>{await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:`${out}/screenshots/${name}-${theme}.png`,animations:'disabled'});result.screens.push({name,theme});};
 await page.goto('http://127.0.0.1:5179');await page.locator('.main-document-header').waitFor();
 await snap('reading');const mode=await page.locator('.workspace-mode-control').boundingBox();
 await page.getByRole('button',{name:'文件',exact:true}).click();await page.locator('.action-menu-popup:popover-open').waitFor();await snap('file-menu');
 await page.keyboard.press('Escape');await page.locator('.main-document-header .document-edit-action').click();await page.locator('.ProseMirror').waitFor();
 await snap('single-edit');assert.equal(await page.locator('.editor-command-row:visible').count(),1);
 await page.getByRole('button',{name:'插入',exact:true}).click();await page.getByRole('menuitem',{name:'插入链接',exact:true}).click();await page.locator('.editor-insert-dialog').waitFor();await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'源码视图',exact:true}).click();await page.locator('.cm-content').waitFor();await page.getByRole('button',{name:'源码预览',exact:true}).click();await snap('source-preview');
 await page.locator('.main-document-header .document-edit-action').click();await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.comparison-reader').waitFor();
 const compareMode=await page.locator('.workspace-mode-control').boundingBox();assert(Math.abs(mode.x-compareMode.x)<1);result.checks.push({theme,modePositionStable:true});await snap('comparison');
 await page.getByRole('button',{name:'编辑左侧文档',exact:true}).click();await page.locator('.compare-pane[data-side=left] .ProseMirror').waitFor();await snap('comparison-edit');
 assert.equal(await page.locator('.workspace-editor-slot .editor-command-row:visible').count(),1);assert.equal(await page.locator('.compare-pane .editor-command-row').count(),0);
 await page.locator('.compare-pane[data-side=right] article p').first().click();assert.match(await page.locator('.editor-target-label:visible').innerText(),/月面观测札记.md.*左侧/);
 await page.getByRole('button',{name:'源码视图',exact:true}).click();await page.locator('.cm-content').waitFor();await page.getByRole('button',{name:'源码预览',exact:true}).click();await snap('comparison-source');
 await page.getByRole('separator',{name:'调整双文档宽度'}).focus();for(let i=0;i<15;i++)await page.keyboard.press('ArrowLeft');await snap('comparison-20pct');
 await page.setViewportSize({width:480,height:360});await snap('compact-comparison-source');
 result.checks.push({theme,sharedRow:true,editorTargetPreserved:true});await page.close();
}}finally{await browser.close();fs.writeFileSync(`${out}/first-slice.json`,JSON.stringify(result,null,2));}
assert.equal(result.errors.length,0);console.log(JSON.stringify(result,null,2));
