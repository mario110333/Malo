import {test,expect,type Page} from '@playwright/test';
import {readLibrary} from './support/storage';
const source='# Observation\n\n'+Array.from({length:32},(_,i)=>`## Section ${i}\n\nPassage ${i} ${'Calm reading with stable tools. '.repeat(6)}\n`).join('\n');
async function seed(page:Page, short=false){
 await page.addInitScript(({source,short})=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported:[{id:'a',name:'Observation.md',content:short?'# Short\n\nA quiet final sentence.':source,origin:'本地导入',addedAt:1},{id:'b',name:'Reference.md',content:source.replaceAll('Observation','Reference'),origin:'本地导入',addedAt:2}],activeId:'a',settings:{theme:'dark',width:760,fontSize:18,zoom:100},marks:[{id:'mark',documentId:'a',heading:'A retained bookmark',percent:0,scrollTop:0,note:'Existing note',createdAt:1}]})),{source,short});
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
}
async function y(page:Page, selector:string){return page.locator(selector).first().evaluate(el=>el.getBoundingClientRect().top);}
async function gap(page:Page,panel:string,anchor:string){return page.evaluate(({panel,anchor})=>{const p=document.querySelector(panel)!.getBoundingClientRect(),a=document.querySelector(anchor)!.getBoundingClientRect();return {gap:a.top-p.bottom,center:Math.abs((p.left+p.right)/2-(a.left+a.right)/2)};},{panel,anchor});}

test('single editing keeps first and middle passages at their screen position',async({page})=>{
 await seed(page);const initial=await y(page,'.document-panels article h1');
 await page.locator('.main-document-header .document-edit-action').click();await expect(page.locator('.ProseMirror')).toBeVisible();
 await expect.poll(async()=>Math.abs(await y(page,'.ProseMirror h1')-initial)).toBeLessThanOrEqual(2);
 await page.locator('.main-document-header .document-edit-action').click();await expect(page.locator('.document-panels article')).toBeVisible();
 const reader=page.locator('.document-panels .reader-scroll:visible');await reader.evaluate(el=>el.scrollTop=1600);
 const passage=await reader.locator('p').evaluateAll(elements=>{const viewport=elements[0].closest('.reader-scroll')!.getBoundingClientRect();const el=elements.find(x=>x.getBoundingClientRect().top>viewport.top+70)!;return {text:el.textContent!,top:el.getBoundingClientRect().top};});
 await page.locator('.main-document-header .document-edit-action').click();await expect(page.locator('.ProseMirror')).toBeVisible();
 await expect.poll(async()=>Math.abs(await page.locator('.ProseMirror p').filter({hasText:passage.text}).evaluate(el=>el.getBoundingClientRect().top)-passage.top)).toBeLessThanOrEqual(3);
});

test('editing either comparison side keeps both first passages fixed',async({page})=>{
 await seed(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 for(const side of ['left','right']){
 const before=await page.locator('.compare-pane').evaluateAll(panes=>panes.map(p=>p.querySelector('h1')!.getBoundingClientRect().top));
 await page.locator(`.compare-pane[data-side=${side}] .compare-edit-action`).click();await expect(page.locator('.ProseMirror')).toBeVisible();
 await expect.poll(()=>page.locator('.compare-pane').evaluateAll(panes=>panes.map(p=>p.querySelector('h1')!.getBoundingClientRect().top))).toEqual(before);
 await page.locator(`.compare-pane[data-side=${side}] .compare-edit-action`).click();await expect(page.locator('.ProseMirror')).toHaveCount(0);
 }
});

test('outline opens above its footer origin and bookmarks keep their own anchor',async({page})=>{
 await seed(page);await page.locator('#reading-progress-outline').click();await expect(page.locator('#reading-context')).toBeVisible();
 await expect.poll(async()=>{const g=await gap(page,'#reading-context','#reading-progress-outline');return g.gap;}).toBeGreaterThanOrEqual(6);
 expect((await gap(page,'#reading-context','#reading-progress-outline')).gap).toBeLessThanOrEqual(12);expect((await gap(page,'#reading-context','#reading-progress-outline')).center).toBeLessThan(2);
 await page.locator('#reading-context').getByRole('button',{name:'关闭目录',exact:true}).click();await page.locator('#document-aux-bookmarks').click();await expect(page.locator('#reading-context')).toBeVisible();
 await expect.poll(async()=>(await gap(page,'#reading-context','#document-aux-bookmarks')).gap).toBeGreaterThanOrEqual(6);
 expect((await gap(page,'#reading-context','#document-aux-bookmarks')).gap).toBeLessThanOrEqual(12);
 await page.locator('#reading-context').getByRole('button',{name:'关闭书签',exact:true}).click();await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 await page.locator('#compare-progress-outline-right').click();await expect(page.locator('#compare-floating-right')).toBeVisible();
 expect((await gap(page,'#compare-floating-right','#compare-progress-outline-right')).gap).toBeLessThanOrEqual(12);
});

test('short and long reading ends have no extra screen and share a quiet marker',async({page})=>{
 await seed(page,true);const reader=page.locator('.document-panels .reader-scroll:visible');
 expect(await reader.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1);await expect(reader.locator('.reading-end-marker')).toBeVisible();
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();const views=page.locator('.compare-scroll:visible');
 await expect(views.locator('.reading-end-marker')).toHaveCount(2);
 const right=views.nth(1);await right.evaluate(el=>el.scrollTop=el.scrollHeight);
 expect(await right.evaluate(el=>el.getBoundingClientRect().bottom-el.querySelector('article')!.getBoundingClientRect().bottom)).toBeLessThan(110);
 await expect.poll(()=>page.locator('.compare-pane[data-side=right] .reading-progress-value output').textContent()).toBe('100%');
 const fade=await page.locator('.compare-pane[data-side=right] .read-viewport').evaluate(el=>({height:parseFloat(getComputedStyle(el,'::after').height),pointer:getComputedStyle(el,'::after').pointerEvents}));expect(fade.height).toBeGreaterThan(40);expect(fade.pointer).toBe('none');
});

test('switch uses a shared thumb; redundant menus are gone and zoom is direct',async({page})=>{
 await seed(page);await expect(page.locator('.topbar').getByRole('button',{name:'编辑',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'文档操作',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'放大文档',exact:true}).click();await expect(page.locator('.reading-zoom-reset')).toHaveText('110%');
 await page.getByRole('button',{name:'重置显示大小',exact:true}).click();await expect(page.locator('.reading-zoom-reset')).toHaveText('100%');
 await page.getByRole('button',{name:'文件',exact:true}).click();const item=page.getByRole('menuitem',{name:'导出',exact:true});await item.hover();await page.waitForTimeout(460);await expect(page.locator('.operation-hint')).toHaveCount(0);await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'双文档对照',exact:true}).click();await expect(page.locator('.workspace-mode-control')).toHaveAttribute('data-mode','compare');
 expect(await page.locator('.workspace-mode-control').evaluate(el=>getComputedStyle(el,'::before').transform)).not.toBe('none');
 await page.getByRole('button',{name:'单文档视图',exact:true}).click();await expect(page.locator('.workspace-mode-control')).toHaveAttribute('data-mode','single');
 await expect.poll(async()=>(await readLibrary(page)).settings!.zoom).toBe(100);
});

test('narrow comparison headers, footer controls and outline never overlap across split limits',async({page})=>{
 await page.setViewportSize({width:900,height:600});await seed(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();
 const divider=page.getByRole('separator',{name:'调整双文档宽度',exact:true});
 for(const viewport of [{width:900,height:600},{width:480,height:360}]){
 await page.setViewportSize(viewport);
 for(const key of ['Home','ArrowLeft','Home','ArrowRight']){
 await divider.focus();await page.keyboard.press(key==='ArrowLeft'?'ArrowLeft':'Home');
 if(key==='ArrowLeft'||key==='ArrowRight')for(let i=0;i<15;i++)await page.keyboard.press(key);
 const bad=await page.locator('.compare-pane').evaluateAll(panes=>panes.flatMap(p=>{
  const box=p.getBoundingClientRect();const buttons=[...p.querySelectorAll<HTMLButtonElement>('.document-actions button,.reading-status-bar button')].filter(x=>x.getClientRects().length&&getComputedStyle(x).visibility!=='hidden');
  return buttons.flatMap((x,i)=>{const a=x.getBoundingClientRect();const errors=[];if(a.left<box.left-1||a.right>box.right+1)errors.push('out of pane');for(const z of buttons.slice(i+1)){const b=z.getBoundingClientRect();if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)errors.push('overlap');}return errors;});
 }));expect(bad).toEqual([]);
 }
 }
 await page.locator('#compare-progress-outline-right').click();await expect(page.locator('#compare-floating-right')).toBeVisible();await page.mouse.click(5,20);await expect(page.locator('#compare-floating-right')).not.toBeVisible();
});

test('comparison source footer reports actual end and active chapter without stale zero',async({page})=>{
 await seed(page);await page.getByRole('button',{name:'双文档对照',exact:true}).click();await page.locator('.compare-pane[data-side=left] .compare-edit-action').click();await expect(page.locator('.ProseMirror')).toBeVisible();
 await page.locator('.editing-view-tools .source-view-toggle').filter({visible:true}).click();await expect(page.locator('.cm-content')).toBeVisible();await page.getByRole('button',{name:'源码预览',exact:true}).click();
 await page.locator('.cm-scroller').evaluate(el=>el.scrollTop=el.scrollHeight);
 await expect.poll(()=>page.locator('.compare-pane[data-side=left] .reading-progress-value output').textContent()).toBe('100%');
 await expect.poll(()=>page.locator('#compare-progress-outline-left').textContent()).toContain('Section');
 await expect.poll(()=>page.locator('#compare-progress-outline-left').textContent()).not.toContain('Section 0');
});
