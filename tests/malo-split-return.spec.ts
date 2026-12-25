import { test, expect, type Locator, type Page } from '@playwright/test';
import { changeScale, documentMenu, liveTab, pane, zoomLabel } from './support/malo';
import { group, start } from './support/malo-window';
import { groupSeven } from './support/malo-samples';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

const divider = (page:Page) => page.getByRole('separator',{name:'调整双文档宽度'});
const save = (region:Locator) => region.locator('button.document-save-status');
const regular = (region:Locator) => region.locator('article:visible');
async function checkButton(button:Locator) {
  await expect(button).toBeInViewport({ratio:1});
  expect(await button.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return r.width>=28 && r.height>=28 && [2,r.width/2,r.width-2].every(x=>el.contains(document.elementFromPoint(r.x+x,r.y+r.height/2)));
  })).toBe(true);
}

test('04-09 · 分隔从 22% 缩到 20% 再等分，文字按本栏倍率显示', async ({page},info)=>{
  const city = [
    '# 城市的声音','一份散步录音，一本手绘地图，还有几段旧访谈。我们想用**三个下午**，记录城里那些熟悉又容易忽略的声音。',
    '## 从哪里出发','清晨，从[旧车站](旧车站.md)开始，到[桥下的书市](桥下的书市.md)停一会儿。午后适合去[修琴铺](修琴铺.md)。',
    '## 听谁讲述','两段口述记录分别来自[夜班司机](夜班司机.md)与[图书管理员](图书管理员.md)。他们都提到一场雨，详细经过记在[雨天手记](雨天手记.md)。',
    '## 把声音留下来','我们把[采录计划](采录计划.md)与[听音展](听音展.md)分开放，另有一份[素材清单](素材清单.md)可以直接查看。','回程前再听一次[站台广播](站台广播.md)。',
  ].join('\n\n');
  const station = ['# 旧车站','铁门外的木棉已经开了。门口的旧货摊卖磁带，也有人在这儿修收音机。','## 站台的钟',
    '清晨六点，钟声在空荡的候车室里回响。先是很轻的咔嗒，接着才是悠长的钟声。','[司机的回忆](司机的回忆.md)里还有另一个版本。',
    '## 站台广播','广播里报出的地名，至今还写在[手绘地图](手绘地图.md)的边缘。这里是[整条路线](整条路线.md)的起点。'].join('\n\n');
  const imported=['从这里开始.md','旧车站.md','清单.md','剪辑.md','司机.md'].map((name,i)=>({
    id:String(i),name,origin:'本地导入',addedAt:i+1,content:'# '+name,draft:i===0 ? city : i===1 ? station : undefined,
  }));
  await start(page,{activeId:'0', imported, settings:{fontSize:18.1,width:720,lineHeight:186},panels:{width:264,left:true},
    comparison:{left:'0',right:'1',focus:'left',ratio:22,sync:false,positions:{}},
    tabSession:{left:group('0','2','3'),right:group('1','4')}},1440,925);
  const l=pane(page,'left'), r=pane(page,'right'), bar=divider(page);
  await expect(regular(l)).toHaveCSS('font-size','18.1px');
  await expect(regular(r)).toHaveCSS('font-size','18.1px');
  await bar.press('ArrowLeft');
  await expect(bar).toHaveAttribute('aria-valuenow','20');
  await expect(liveTab(page,'left')).toContainText('从这里开始.md');
  expect((await bar.boundingBox())!.width).toBeGreaterThanOrEqual(12);
  await checkButton(save(l));
  await checkButton(save(r));
  await page.screenshot({path:info.outputPath('divide.png')});
  await changeScale(l,'放大文档');
  await expect(zoomLabel(l)).toHaveText('110%');
  await expect(regular(l)).toHaveCSS('zoom','1.1');
  await bar.press('Home');
  await expect(bar).toHaveAttribute('aria-valuenow','50');
  await expect(zoomLabel(r)).toHaveText('100%');
  await expect(zoomLabel(l)).toHaveText('110%');
  await changeScale(l,'重置显示大小');
  await expect(zoomLabel(l)).toHaveText('100%');
  await expect(regular(l)).toHaveCSS('font-size','18.1px');
});

test('23-02 · 470 整窗中保留极窄栏读点、源码返回与保存目标', async ({page},info)=>{
  const data=groupSeven('tiny','dark',20);
  const first=data.imported[0];
  first.name='采录.md';
  Object.assign(first,{filePath:'D:/样稿/采录.md',assetRoot:'D:/样稿/',fileKind:'markdown',fileVersion:'v1',encoding:'utf-8',lineEnding:'lf'});
  await start(page,data,470,554);
  const l=pane(page,'left'), r=pane(page,'right'), bar=divider(page);
  const heading = l.getByRole('heading',{name:'街区采录索引',exact:true});
  const view = l.locator('.compare-scroll');
  await expect(regular(l)).toHaveCSS('font-size','16px');
  await expect(liveTab(page,'left')).toContainText('采录');
  expect((await l.boundingBox())!.width).toBeLessThan(90);
  const innerWidth=await view.evaluate(el=>el.clientWidth);
  expect(innerWidth).toBeLessThan(80);
  expect(innerWidth).toBeGreaterThanOrEqual(40);
  await r.locator('.compare-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await expect(r.getByText('最后一段，留给远去的列车。',{exact:true})).toBeInViewport();
  await checkButton(save(l));
  await page.screenshot({path:info.outputPath('tiny.png')});
  await changeScale(l,'放大文档');
  await expect(zoomLabel(l)).toHaveText('110%');
  await expect(zoomLabel(r)).toHaveText('100%');
  await view.hover();
  await page.mouse.wheel(0,Math.round((await heading.boundingBox())!.y - (await view.boundingBox())!.y - 30));
  await expect(heading).toBeInViewport();
  const offset=async()=> (await heading.boundingBox())!.y - (await view.boundingBox())!.y;
  await expect.poll(async()=>Math.abs((await offset())-30)).toBeLessThan(5);
  const before=await offset();
  const expectSamePlace=()=>expect.poll(async()=>Math.abs((await offset())-before)).toBeLessThan(8);
  const quote=async()=>(await readLibrary(page)).comparison?.positions[first.id]?.anchor?.quote;
  await bar.press('Home');
  await expect(bar).toHaveAttribute('aria-valuenow','50');
  await expectSamePlace();
  for (let i=0;i<15;i++) await bar.press('ArrowLeft');
  await expect(bar).toHaveAttribute('aria-valuenow','20');
  await expectSamePlace();
  await expect.poll(quote).toContain('街区采录索引');
  // A queued scroll while the pane has no box must not overwrite the visible reading point.
  await l.evaluate(el=>el.style.setProperty('display','none','important'));
  await expect(view).toBeHidden();
  expect(await view.evaluate(el=>el.clientWidth)).toBe(0);
  await view.dispatchEvent('scroll');
  await l.evaluate(el=>el.style.removeProperty('display'));
  await expect(view).toBeVisible();
  await expectSamePlace();
  expect(await quote()).toContain('街区采录索引');
  await expect(zoomLabel(l)).toHaveText('110%');
  await expect(zoomLabel(r)).toHaveText('100%');
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
  await expect(l.locator('.cm-content')).toBeVisible();
  const back=page.getByRole('button',{name:'返回正文',exact:true});
  await checkButton(back);
  await back.click();
  await expect(l.locator('.ProseMirror')).toBeVisible();
  await checkButton(save(l));
  await save(l).click();
  await expect.poll(async()=> (await readLibrary(page)).imported.find(doc=>doc.id===first.id)?.content).toBe(first.draft);
  expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.requests.filter(r=>r.operation==='save').map(r=>r.path))).toEqual(['D:/样稿/采录.md']);
  await expect(liveTab(page,'right').locator('.malo-unsaved')).toBeVisible();
});
