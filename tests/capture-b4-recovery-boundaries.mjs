import { chromium } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

// Read-only UI evidence from isolated synthetic libraries; never opens a user's profile.
const browser=await chromium.launch({channel:'msedge',headless:true});
const report={at:new Date().toISOString(),runtime:browser.version(),screenshots:[],errors:[]};
try { for(const theme of ['light','dark']) {
 const context=await browser.newContext({viewport:{width:1536,height:866}}),page=await context.newPage();
 page.setDefaultTimeout(10000);page.on('pageerror',e=>report.errors.push(e.message));
 await page.addInitScript(theme=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[],settings:{theme,width:740,fontSize:18}})),theme);
 await page.goto('http://127.0.0.1:5179');await page.locator('[data-storage-state=saved]').waitFor();
 const snap=async id=>{await page.evaluate(()=>document.fonts.ready);const path=`output/b4-recovery/screenshots/${id}-${theme}.png`;await page.screenshot({path,animations:'disabled'});report.screenshots.push({id,theme,path});};
 await page.locator('.empty-reader').waitFor();await snap('11-empty');
 await page.route('**/b4-fixture.svg',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="700"><rect width="1200" height="700" fill="#202226"/><circle cx="600" cy="350" r="220" fill="#a8b0bd"/><text x="600" y="620" text-anchor="middle" fill="white" font-size="22">Image viewer test fixture</text></svg>'}));
 await page.locator('input[type=file]').setInputFiles({name:'媒体与观察.md',mimeType:'text/markdown',buffer:Buffer.from('# 媒体与观察\n\n| 观察日期 | 月相 | 记录 |\n|---|---|---|\n| 九月二十九日 | 亏凸月 | 明暗交界处的细节 |\n| 九月三十日 | 下弦前 | 继续记录 |\n\n![查看示例](http://127.0.0.1:5179/b4-fixture.svg)\n\n```text\n记录与思考\n```')});
 await page.getByRole('button',{name:'展开表格',exact:true}).click();await page.getByRole('dialog',{name:'展开表格',exact:true}).waitFor();await snap('37-table-viewer');await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'查看图片 查看示例',exact:true}).click();await page.getByRole('dialog',{name:'图片查看',exact:true}).waitFor();await snap('37-image-viewer');await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'复制代码',exact:true}).click();await page.getByRole('button',{name:'已复制',exact:true}).waitFor();await snap('39-copy-feedback');
 await page.emulateMedia({reducedMotion:'reduce',forcedColors:'active'});await page.locator('#library-trigger').focus();await page.keyboard.press('Enter');await page.locator('#document-library').waitFor();await snap('40-contrast-focus');
 await context.close();console.log(`B4 boundaries ${theme} complete`);
}} finally {await writeFile('output/b4-recovery/boundaries-capture.json',JSON.stringify(report,null,2));await browser.close();}
if(report.errors.length)throw Error(JSON.stringify(report.errors));
