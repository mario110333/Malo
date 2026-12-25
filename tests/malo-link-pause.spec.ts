import { expect, test, type Locator, type Page } from '@playwright/test';
import { changeScale, pane, relationMenu, replacePane, zoomLabel } from './support/malo';
import { group, start } from './support/malo-window';

type Side='left'|'right';
const scroll=(region:Locator)=>region.locator('.compare-scroll');
const top=(view:Locator)=>view.evaluate(v=>v.scrollTop);
const percent=(view:Locator)=>view.evaluate(v=>100*v.scrollTop/(v.scrollHeight-v.clientHeight));
const original=['槐树下','桥下书市','月台广播','车厢里'];
const alternate=['槐树下','修琴铺','月台广播','车厢里'];
async function open(page:Page, unequal=false) {
  const imported=[original,alternate,alternate].map((titles,i)=>({
    id:String(i),name:['早班.md','夜班.md','末班.md'][i],origin:'本地导入',addedAt:i+1,
    content:titles.flatMap(title=>['## '+title,
      ...Array.from({length:20*(i && unequal?5:1)},(_,n)=>title+' 的第 '+n+' 句。')]).join('\n\n'),
  }));
  await start(page,{imported,activeId:'0',tabSession:{left:group('0'),right:group('1')},
    comparison:{left:'0',right:'1',ratio:50,focus:'left',sync:false,positions:{}}},1440,820);
  const left=pane(page,'left'), right=pane(page,'right'), menu=relationMenu(page);
  await expect(menu.locator('[data-symbol=unlinked]')).toBeVisible();
  await expect(menu).toHaveAccessibleName(/独立/);
  const mode=async(name:'独立滚动'|'按进度联动'|'按章节联动')=>{
    await menu.click();
    await page.getByRole('menuitemradio',{name,exact:true}).click();
  };
  return {left,right,l:scroll(left),r:scroll(right),menu,mode};
}

async function wheel(page:Page,view:Locator,target:number) {
  await view.hover();
  const delta=await view.evaluate((v,p)=>Math.round((v.scrollHeight-v.clientHeight)*p/100-v.scrollTop),target);
  await page.mouse.wheel(0,delta);
  await expect.poll(async()=>Math.abs(await percent(view)-target)).toBeLessThan(1);
}

async function steady(page:Page) {
  const moved=await page.evaluate(async()=>{
    const views=Array.from(document.querySelectorAll('.compare-scroll'));
    const offsets=views.map(view=>view.scrollTop);
    for(let i=0;i<6;i++){
      await new Promise(requestAnimationFrame);
      if(views.some((view,i)=>Math.abs(view.scrollTop-offsets[i])>1))return true;
    }
    return false;
  });
  expect(moved).toBe(false);
}

test('H04 · 五倍正文双向驱动、编辑暂停与手动改选，左稿输入不交给右侧',async({page})=>{
  const {left,right,l,r,menu,mode}=await open(page,true);
  await changeScale(right,'放大文档');
  await mode('按进度联动');
  await expect(menu.locator('[data-symbol=linked]')).toBeVisible();
  for(const target of [10,50,90]) {
    const driver=target===50?r:l,peer=target===50?l:r;
    await wheel(page,driver,target);
    await expect.poll(async()=>Math.abs(await percent(peer)-await percent(driver))).toBeLessThanOrEqual(1);
    await steady(page);
    console.log('progress',target,await percent(l),await percent(r));
  }
  await wheel(page,l,0);
  await expect.poll(()=>top(r)).toBe(0);
  await left.locator('article p').first().click();
  const editor=left.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('左栏输入中');
  await expect(menu).toHaveAccessibleName(/已暂停.*按进度/);
  await expect(menu).toContainText('暂停');
  await expect(menu.locator('[data-symbol=paused]')).toBeVisible();
  await menu.hover();
  await expect(page.getByRole('tooltip')).toContainText('编辑期间暂停联动 · 按进度');
  const locked=await top(l);
  await wheel(page,r,50);
  await steady(page);
  expect(await top(l)).toBe(locked);
  await expect(menu).toHaveAccessibleName(/已暂停.*按进度/);
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('继续左稿');
  await expect(editor).toContainText('左栏输入中继续左稿');
  await expect(right).not.toContainText('继续左稿');
  await expect(zoomLabel(right)).toHaveText('110%');
  await expect(zoomLabel(left)).toHaveText('100%');
  await right.locator('.reading-chapter').click();
  await right.locator('.malo-outline-panel button[title="车厢里"]').click();
  await expect(right.getByRole('heading',{name:'车厢里'})).toBeInViewport();
  await expect(menu).toHaveAccessibleName(/已暂停.*按进度/);
  expect(await top(l)).toBe(locked);
  const outline=right.locator('.malo-outline-panel');
  if(await outline.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(outline).not.toBeVisible();
  }
  await wheel(page,l,25);
  await expect(menu.locator('[data-symbol=linked]')).toBeVisible();
  await expect.poll(async()=>Math.abs(await percent(r)-25)).toBeLessThan(1);
  await editor.click({position:{x:44,y:30}});
  await expect(menu.locator('[data-symbol=paused]')).toBeVisible();
  await mode('独立滚动');
  await expect(menu.locator('[data-symbol=unlinked]')).toBeVisible();
  const independent=await top(l);
  await wheel(page,r,10);
  await steady(page);
  expect(await top(l)).toBe(independent);
});

async function visit(page:Page,view:Locator,title:string) {
  const heading=view.getByRole('heading',{name:title,exact:true});
  await view.hover();
  const delta=await heading.evaluate(el=>Math.round(el.getBoundingClientRect().top-el.closest('.compare-scroll')!.getBoundingClientRect().top-25));
  await page.mouse.wheel(0,delta);
  await expectChapter(view,title);
}

async function expectChapter(view:Locator,title:string) {
  const heading=view.getByRole('heading',{name:title,exact:true});
  await expect.poll(()=>heading.evaluate(el=>Math.abs(el.getBoundingClientRect().top-el.closest('.compare-scroll')!.getBoundingClientRect().top-25))).toBeLessThan(6);
}

test('H05 · 缺章停住、手配、交换后反向联动，换稿不沿用旧配对',async({page})=>{
  const {l,r,menu,mode}=await open(page);
  const dialog=page.getByRole('dialog',{name:'章节配对'});
  const row=(side:Side)=>dialog.locator('.chapter-list[data-side='+side+'] [data-index="1"]');
  async function board(){
    await menu.click();
    await page.getByRole('menuitem',{name:/章节配对/}).click();
    await expect(dialog).toBeVisible();
  }
  await mode('按章节联动');
  await visit(page,l,'月台广播');
  await expectChapter(r,'月台广播');
  const previous=await top(r);
  await visit(page,l,'桥下书市');
  await expect(menu).toHaveAccessibleName(/按章节.*未配对/);
  await steady(page);
  expect(await top(r)).toBe(previous);
  await board();
  await expect(row('left')).toContainText('桥下书市');
  await expect(row('right')).toContainText('修琴铺');
  await row('left').click();
  await row('right').click();
  await dialog.getByRole('button',{name:/^应用/}).click();
  await expectChapter(r,'修琴铺');
  await page.getByRole('button',{name:'交换文档',exact:true}).click();
  await visit(page,l,'月台广播');
  await expectChapter(r,'月台广播');
  await l.getByText('月台广播 的第 1 句。',{exact:true}).click();
  await expect(l.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.insertText('新记录');
  await expect(menu).toHaveAccessibleName(/已暂停.*按章节/);
  const held=await top(l);
  await visit(page,r,'槐树下');
  await steady(page);
  expect(await top(l)).toBe(held);
  await visit(page,l,'修琴铺');
  await expect(menu.locator('[data-symbol=linked]')).toBeVisible();
  await expectChapter(r,'桥下书市');
  await replacePane(page,'left','2');
  await board();
  await expect(row('left')).toContainText('未配对');
  await expect(row('right')).toContainText('未配对');
  await page.keyboard.press('Escape');
  await replacePane(page,'left','0');
  await expect(page.locator('.malo-shared')).toHaveText('同稿');
  await mode('按进度联动');
  await wheel(page,r,50);
  await expect.poll(async()=>Math.abs(await percent(l)-50)).toBeLessThan(1);
  await steady(page);
});
