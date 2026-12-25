import {test,expect,type Locator} from '@playwright/test';
import {group, start} from './support/malo-window';
import {compareWith,documentMenu,pane,zoomLabel,liveTab} from './support/malo';
import {readLibrary} from './support/storage';
import path from 'node:path';
const moduleUrl='/@fs/'+path.resolve('lib/reader-storage.ts').replace(/\\/g,'/');
const longText = '# A\n\n'+Array.from({length:100},(_,i)=>'## Section '+i+'\n\nActual passage '+i+'.\n\n').join('');
const library = {
  activeId:'a', tabSession:{left:group('a','b')},
  imported:['a','b'].map((id,i)=>({id,name:id+'.md',addedAt:i+1,origin:'本地导入',
    content:i?'# B\n\nOther document.':longText})),
};

async function trackGeometry(footer:Locator) {
  return footer.evaluate(element=>{
    const tick=element.querySelector('.malo-mark-ticks button')!;
    const slider=element.querySelector('.reading-progress-track')!;
    const a=tick.getBoundingClientRect(), b=slider.getBoundingClientRect();
    const x=a.left+a.width/2;
    return { separated:a.bottom<=b.top+.01, within:a.left>=b.left-.01&&a.right<=b.right+.01,
      upper:document.elementFromPoint(x,a.top+a.height/2)?.closest('button')===tick,
      lower:document.elementFromPoint(x,b.top+b.height/2)===slider };
  });
}
const cleanGeometry = {separated:true,within:true,upper:true,lower:true};

for(const engine of ['visual','source'] as const)test(engine+' bookmarks use the visible editor in single and comparison views and restore without contaminating the other pane',async({page})=>{
  await start(page,library);
  const edit = async (region:Locator) => {
    if(engine==='source' && !await region.locator('.cm-content').isVisible()){
      await documentMenu(page).click();
      await page.getByRole('menuitem',{name:'Markdown 源码'}).click();
    } else if (engine==='visual' && !await region.locator('.ProseMirror').isVisible()){
      await region.locator('article:visible p').first().click();
    }
    const input=region.locator(engine==='source'?'.cm-content':'.ProseMirror');
    await input.press('Control+End');
    const scroll=region.locator(engine==='source'?'.cm-scroller:visible':'.reader-scroll:visible').first();
    await expect.poll(()=>scroll.evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
    return scroll;
  };
  const stage=page.locator('.reading-stage');
  const single=await edit(stage);
  await stage.locator('.malo-here button').click();
  await expect.poll(async()=>(await readLibrary(page)).marks?.length).toBe(1);
  const first=(await readLibrary(page)).marks![0];
  expect(first.scrollTop).toBeGreaterThan(1000);
  if(engine==='source')expect(first.sourceLine).toBeGreaterThan(100);
  await single.evaluate(el=>el.scrollTo(0,0));
  await expect.poll(()=>single.evaluate(el=>el.scrollTop)).toBe(0);
  await stage.locator('.malo-mark-ticks button').click();
  await expect.poll(()=>single.evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
  if(engine==='source')await page.getByRole('button',{name:'返回正文',exact:true}).click();
  await compareWith(page,'b');
  const left=pane(page,'left'),right=pane(page,'right');
  const reading=await edit(left);
  const progress=left.getByRole('slider',{name:'阅读进度'});
  await progress.focus();
  await progress.press('Home');
  await expect.poll(()=>reading.evaluate(el=>el.scrollTop)).toBe(0);
  await left.locator('.malo-here button').click();
  await expect(left.locator('.malo-mark-ticks button')).toHaveCount(2);
  await expect.poll(()=>trackGeometry(left)).toEqual(cleanGeometry);
  await left.locator('.malo-mark-ticks button').last().click();
  await expect.poll(()=>reading.evaluate(el=>el.scrollTop)).toBeGreaterThan(1000);
  await expect(right.locator('.malo-mark-ticks button')).toHaveCount(0);
  await expect(right.getByRole('slider',{name:'阅读进度'})).toHaveCount(0);
  await expect(right.locator('.reading-end-marker')).toContainText('本篇已读完');
  await expect.poll(async()=>(await readLibrary(page)).marks?.length).toBe(2);
  const marks=(await readLibrary(page)).marks!;
  expect(marks.every(m=>m.documentId==='a')).toBe(true);
  if(engine==='source')await page.getByRole('button',{name:'返回正文',exact:true}).click();
  await expect(left.locator('.markdown-body:visible').first()).toContainText('Actual passage 99');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  await page.reload();
  await expect(left.locator('.malo-mark-ticks button')).toHaveCount(2);
  expect((await readLibrary(page)).marks).toEqual(marks);
});

test('R01 · B、T 仅在阅读时使用，分组刻度可回读，组字不触发，正文可直接复位倍率',async({page},info)=>{
  await start(page,library,952,548);
  const tab=liveTab(page).getByRole('tab');
  const here=page.locator('.malo-here');
  const body=page.locator('.reading-stage');
  const track=body.getByRole('slider',{name:'阅读进度'});
  await expect(track).toBeVisible();
  await tab.focus();
  for (const key of ['b','t']) {
    for (const flags of [{isComposing:true},{keyCode:229}]){
      expect(await tab.evaluate((button,args)=>button.dispatchEvent(new KeyboardEvent('keydown',
        {key:args.key,...args.flags,bubbles:true,cancelable:true})),{key,flags})).toBe(true);
    }
  }
  await expect(body.locator('.malo-mark-ticks button')).toHaveCount(0);
  await expect(page.locator('#reading-progress-outline')).toHaveAttribute('aria-expanded','false');
  await tab.press('t');
  await expect(page.locator('#reading-progress-outline')).toHaveAttribute('aria-expanded','true');
  await page.keyboard.press('Escape');
  await expect(page.locator('#reading-progress-outline')).toHaveAttribute('aria-expanded','false');
  await tab.press('b');
  await expect(body.locator('.malo-mark-ticks button')).toHaveCount(1);
  await tab.press('b');
  const note=here.getByRole('textbox',{name:'书签备注'});
  await note.fill('第一条');
  await note.press('End');
  await page.keyboard.type('bt');
  await expect(note).toHaveValue('第一条bt');
  await here.getByText('完成',{exact:true}).click();
  await track.press('ArrowRight');
  await expect(here.getByRole('button',{name:'添加书签',exact:true})).toBeVisible();
  await tab.press('b');
  const cluster=body.locator('.malo-mark-ticks .action-menu>button');
  await expect(cluster).toHaveText('2');
  expect(await trackGeometry(body)).toEqual(cleanGeometry);
  await cluster.click();
  const entries=body.locator('.malo-mark-ticks [role=menuitem]');
  await expect(entries).toHaveCount(2);
  await expect(entries.last()).toContainText('第一条bt');
  await entries.last().click();
  await expect.poll(()=>body.locator('.reader-scroll:visible').evaluate(el=>el.scrollTop)).toBe(0);
  await track.press('End');
  await expect.poll(()=>track.inputValue()).toBe('100');
  await page.screenshot({path:info.outputPath('07-03-end.png')});
  await track.press('Home');
  await expect.poll(()=>track.inputValue()).toBe('0');
  await body.locator('article p').first().click();
  const editor=body.locator('.ProseMirror');
  await editor.press('Control+End');
  await page.keyboard.type('bt');
  await expect(editor).toContainText('bt');
  await editor.press('Control+=');
  await expect(zoomLabel(body)).toHaveText('110%');
  await editor.press('Control+0');
  await expect(zoomLabel(body)).toHaveText('100%');
  await tab.focus();
  await tab.press('b');
  await tab.press('t');
  await expect(page.locator('#reading-progress-outline')).toHaveAttribute('aria-expanded','false');
  await expect.poll(async()=>(await readLibrary(page)).marks?.length).toBe(2);
});

test('invalid source bookmark metadata cannot replace a valid stored document and bookmark',async({page})=>{
 await page.goto('/');await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
 const result=await page.evaluate(async(url)=>{
  const {ReaderStorage}=await import(/* @vite-ignore */ url);
  const storage=new ReaderStorage();const base=await storage.load();
  const good={...base,imported:[{id:'protected',name:'protected.md',content:'# Original\r\n',origin:'本地导入',addedAt:1}],marks:[{id:'m',documentId:'protected',heading:'Original',note:'Keep',scrollTop:200,percent:20,sourceLine:7,createdAt:1}]};
  await storage.save(good);let rejected=false;
  try{await storage.save({...good,imported:[],marks:[{...good.marks[0],sourceLine:0}]});}catch{rejected=true;}
  const restored=await new ReaderStorage().load();return{rejected,imported:restored.imported,marks:restored.marks};
 },moduleUrl);
 expect(result.rejected).toBe(true);expect(result.imported).toEqual([{id:'protected',name:'protected.md',content:'# Original\r\n',origin:'本地导入',addedAt:1}]);expect(result.marks).toEqual([{id:'m',documentId:'protected',heading:'Original',note:'Keep',scrollTop:200,percent:20,sourceLine:7,createdAt:1}]);
});
