import { chooseTheme } from './support/actions';
import {test,expect,type Page} from '@playwright/test';
import {createTextAnchor} from '../lib/annotations';
const quote='A sufficiently long passage for a retained annotation reply.';
const source='# Observation\n\n'+quote+'\n\n'+Array.from({length:14},(_,i)=>`## Section ${i}\n\nPassage ${i} ${'Reading and writing without abrupt changes. '.repeat(8)}\n`).join('\n');
async function seed(page:Page){const anchor=createTextAnchor(source,source.indexOf(quote),source.indexOf(quote)+quote.length);await page.addInitScript(({source,anchor})=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'a',name:'A.md',content:source,origin:'本地导入',addedAt:1},{id:'b',name:'B.md',content:source,origin:'本地导入',addedAt:2}],activeId:'a',settings:{theme:'dark'},annotations:[{id:'n',documentId:'a',kind:'comment',anchor,color:'yellow',note:'Original note',createdAt:1}],marks:[{id:'m',documentId:'a',heading:'Saved place',percent:30,scrollTop:500,note:'Retained bookmark',createdAt:1}]})),{source,anchor});await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');}
async function settled(page:Page,id:string){await expect.poll(()=>page.locator(id).evaluate(el=>el.getAnimations().filter(a=>a.playState==='running').length)).toBe(0);}
test('the footer is the single outline origin in reading, source and either comparison side',async({page})=>{
 await seed(page);const panel=page.locator('#reading-context');
 await expect(page.getByRole('button',{name:'本文目录',exact:true})).toHaveCount(1);
 const outline=page.locator('#reading-progress-outline');
 await outline.focus();await page.keyboard.press('Enter');await expect(panel).toBeVisible();
 await expect(outline).toHaveAttribute('aria-expanded','true');
 await page.keyboard.press('Escape');await expect(panel).not.toBeVisible();
 await expect(outline).toHaveAttribute('aria-expanded','false');await expect(outline).toBeFocused();
 const bookmark=page.locator('#document-aux-bookmarks');
 await bookmark.focus();await page.keyboard.press('t');await expect(panel).toBeVisible();
 await page.keyboard.press('Escape');await expect(panel).not.toBeVisible();await expect(bookmark).toBeFocused();
 await page.getByRole('button',{name:'视图',exact:true}).click();
 await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
 await page.getByRole('button',{name:'源码预览',exact:true}).click();
 await outline.click();await expect(panel).toBeVisible();await settled(page,'#reading-context');
 await outline.click();await expect(panel).not.toBeVisible();
 await page.getByRole('button',{name:'返回正文',exact:true}).click();
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();for(const side of ['left','right']){const trigger=page.locator(`#compare-progress-outline-${side}`);await trigger.click();await expect(page.locator(`#compare-floating-${side}`)).toBeVisible();await settled(page,`#compare-floating-${side}`);await trigger.click();await expect(page.locator(`#compare-floating-${side}`)).not.toBeVisible();}
 await page.setViewportSize({width:480,height:360});
 const split=page.getByRole('separator',{name:'调整双文档宽度'});
 await split.focus();for(let i=0;i<15;i++)await page.keyboard.press('ArrowLeft');
 await expect(split).toHaveAttribute('aria-valuenow','20');
 const leftOutline=page.locator('#compare-progress-outline-left');
 const leftPanel=page.locator('#compare-floating-left');
 await leftOutline.focus();await page.keyboard.press('Enter');
 await expect(leftPanel).toHaveAttribute('data-modal','true');
 await expect(leftPanel).toBeVisible();
 await page.keyboard.press('Escape');await expect(leftPanel).not.toBeVisible();await expect(leftOutline).toBeFocused();
});
async function framesOnClose(page:Page,panelId:string,triggerId:string){
 await settled(page,panelId);return page.evaluate(({panelId,triggerId})=>new Promise<{opacity:number;height:number;direction:string;title:string;text:string;inert:boolean;pointer:string}[]>(resolve=>{const panel=document.querySelector<HTMLDialogElement>(panelId)!;const frames:Parameters<typeof resolve>[0]=[];let n=0;const sample=()=>{const style=getComputedStyle(panel);frames.push({opacity:Number(style.opacity),height:panel.offsetHeight,direction:style.flexDirection,title:panel.querySelector('h2')!.textContent!,text:panel.textContent!,inert:panel.inert,pointer:style.pointerEvents});if(++n===16)resolve(frames);else requestAnimationFrame(sample);};document.querySelector<HTMLButtonElement>(triggerId)!.click();requestAnimationFrame(sample);}),{panelId,triggerId});
}
test('closing utilities retains the visible content and column geometry through the last painted frame',async({page},info)=>{
 await seed(page);const results=[];
 for(const comparison of [false,true]){
 if(comparison)await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 const prefix=comparison?'#compare-aux-left':'#document-aux',panelId=comparison?'#compare-floating-left':'#reading-context';
 for(const kind of ['annotations','bookmarks']){
 const triggerId=`${prefix}-${kind}`;await page.locator(triggerId).click();await settled(page,panelId);const before=await page.locator(panelId).evaluate(el=>({height:(el as HTMLElement).offsetHeight,title:el.querySelector('h2')!.textContent!,text:el.textContent!}));
 const frames=await framesOnClose(page,panelId,triggerId);const painted=frames.filter(f=>f.opacity>.05&&f.height>0);expect(painted.length).toBeGreaterThan(0);for(const f of painted){expect(f.direction).toBe('column');expect(f.title).toBe(before.title);expect(f.text).toBe(before.text);expect(f.height).toBe(before.height);expect(f.inert).toBe(true);expect(f.pointer).toBe('none');}await expect(page.locator(panelId)).not.toBeVisible();results.push({comparison,kind,before,frames});
 }
 // A rapidly reversed exit must not run obsolete cleanup against the reopened content.
 const triggerId=`${prefix}-bookmarks`;await page.locator(triggerId).click();await settled(page,panelId);await page.evaluate(({triggerId})=>{const button=document.querySelector<HTMLButtonElement>(triggerId)!;button.click();requestAnimationFrame(()=>button.click());},{triggerId});await expect(page.locator(panelId)).toBeVisible();await settled(page,panelId);await expect(page.locator(panelId)).toContainText('添加书签');await page.locator(triggerId).click();await expect(page.locator(panelId)).not.toBeVisible();
 }
 await info.attach('exit-frames',{body:JSON.stringify(results),contentType:'application/json'});
});
test('editing keeps day and moon edge fades, a visible caret and actual undo in both layouts',async({page},info)=>{
 await seed(page);const observations=[];
 for(const comparison of [false,true]){
 if(comparison)await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 await page.locator(comparison?'.compare-pane[data-side=left] .compare-edit-action':'.main-document-header .document-edit-action').click();const editor=page.locator('.ProseMirror:visible');await expect(editor).toBeVisible();
 for(const dark of [true,false]){
 const shell=page.locator('.reader-shell');if(await shell.evaluate(el=>el.classList.contains('theme-dark'))!==dark){await chooseTheme(page,dark?'曜黑':'素白');}
 const fade=await editor.evaluate(el=>{const parent=el.closest('.read-viewport')!;return {top:getComputedStyle(parent,'::before').height,bottom:getComputedStyle(parent,'::after').height,pointer:getComputedStyle(parent,'::after').pointerEvents};});expect(parseFloat(fade.top)).toBeGreaterThan(40);expect(parseFloat(fade.bottom)).toBeGreaterThan(40);expect(fade.pointer).toBe('none');
 await editor.focus();await editor.press('Control+End');await page.keyboard.insertText(' Tail input');
 const caret=await editor.evaluate(el=>{const selection=window.getSelection()!;const range=document.createRange();range.setStart(selection.focusNode!,Math.max(0,selection.focusOffset-1));range.setEnd(selection.focusNode!,selection.focusOffset);const rect=range.getBoundingClientRect(),view=el.closest('.reader-scroll')!.getBoundingClientRect();return {bottomGap:view.bottom-rect.bottom,topGap:rect.top-view.top};});expect(caret.bottomGap).toBeGreaterThan(64);expect(caret.topGap).toBeGreaterThan(0);await editor.press('Control+z');await expect(editor).not.toContainText('Tail input');observations.push({comparison,dark,fade,caret});
 }
 await page.locator(comparison?'.compare-pane[data-side=left] .compare-edit-action':'.main-document-header .document-edit-action').click();
 }
 await info.attach('editing-fades',{body:JSON.stringify(observations),contentType:'application/json'});
});
test('short editing viewport keeps final-line typing outside the fade after resizing in either layout',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await seed(page);
 for(const comparison of [false,true]){
 if(comparison)await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 await page.locator(comparison?'.compare-pane[data-side=left] .compare-edit-action':'.main-document-header .document-edit-action').click();
 for(const size of [{width:480,height:360},{width:900,height:600}]){
 await page.setViewportSize(size);const editor=page.locator('.ProseMirror:visible');await editor.focus();await editor.press('Control+End');await page.keyboard.insertText(' Narrow input');
 const gaps=await editor.evaluate(el=>{const sel=window.getSelection()!,range=document.createRange();range.setStart(sel.focusNode!,Math.max(0,sel.focusOffset-1));range.setEnd(sel.focusNode!,sel.focusOffset);const rect=range.getBoundingClientRect(),view=el.closest('.reader-scroll')!.getBoundingClientRect();return {top:rect.top-view.top,bottom:view.bottom-rect.bottom,fade:parseFloat(getComputedStyle(el.closest('.read-viewport')!,'::after').height)};});
 expect(gaps.top).toBeGreaterThanOrEqual(0);expect(gaps.bottom).toBeGreaterThan(gaps.fade);await editor.press('Control+z');await expect(editor).not.toContainText('Narrow input');
 }
 await page.locator(comparison?'.compare-pane[data-side=left] .compare-edit-action':'.main-document-header .document-edit-action').click();
 }
 expect(errors).toEqual([]);
});

test('reduced motion closes immediately and narrow anchored utilities return focus',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await seed(page);await page.locator('#document-aux-bookmarks').click();await page.locator('#document-aux-bookmarks').click();await expect(page.locator('#reading-context')).not.toBeVisible();expect(await page.locator('#reading-context').evaluate(el=>el.getAnimations().length)).toBe(0);
 await page.setViewportSize({width:480,height:360});await page.locator('#document-aux-bookmarks').click();await expect(page.locator('#reading-context')).toHaveAttribute('data-modal','false');await page.locator('#reading-context').getByRole('button',{name:'关闭书签',exact:true}).click();await expect(page.locator('dialog:modal')).toHaveCount(0);await expect(page.locator('#document-aux-bookmarks')).toBeFocused();
});
