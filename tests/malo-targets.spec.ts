import { test, expect, type Page } from '@playwright/test';
import { changeScale, documentMenu, liveTab, pane, zoomLabel } from './support/malo';
import { groupSeven } from './support/malo-samples';
import { group, start } from './support/malo-window';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';

function twins() {
  const rows = ['记录','展览'].map((id,index)=>({
    id, name:'README.md', origin:'本地导入', addedAt:index+1, filePath:'D:/Review/'+id+'/README.md',
    assetRoot:'D:/Review/'+id+'/',fileVersion:'v1',fileKind:'markdown',encoding:'utf-8',lineEnding:'lf',
    content:['# '+ (index ? '听音展' : '采录计划'),
      '每次先录一分钟环境声，再开始访谈。',
      '## 手绘地图','从河边到车站。','## 站台的钟',
      '清晨六点，钟声在空荡的候车室里回响。','[司机的回忆][visit]里还有另一个版本。',
      '### 站台广播','广播再次响起。','## 桥下的书市','不属于站台的钟。',
      '## 修琴铺', ...Array.from({length:50},(_,i)=>'修琴铺 '+id+' 的第 '+i+' 段。'),
      '## 留言册','雨后的水迹。','[visit]: ./old.md','[irrelevant]: ./other.md',
    ].join('\n\n'),
  }));
  return {activeId:'记录', imported:rows, settings:{fontSize:18.1,lineHeight:186},
    comparison:{left:'记录',right:'展览',focus:'left',ratio:50,sync:false,positions:{}},
    tabSession:{left:group('记录'),right:group('展览')}};
}

const writes = (page:Page)=>page.evaluate(()=>{
  const bridge = (window as unknown as SaveUiWindow).saveRecoveryNative;
  return bridge.requests.filter(r=>r.operation==='save'||r.operation==='save-as').map(r=>r.path);
});
async function enter(page:Page) {
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async(value:string)=>sessionStorage.setItem('test-copy',value),
    }});
  });
  const data = twins();
  await start(page,data);
  const left = pane(page,'left'), right=pane(page,'right');
  await expect(left.locator('article h1')).toContainText('采录计划');
  await expect(right.locator('article h1')).toContainText('听音展');
  await expect(liveTab(page,'left')).toContainText('记录');
  await expect(liveTab(page,'right')).toContainText('展览');
  return {left,right,data};
}

test('H02 · 04-03 两篇 README 左改、右滚、目录、书签、复制本章、保存左稿，再点右文',async ({page},info)=>{
  const {left,right,data}=await enter(page);
  const checkpoints:unknown[]=[];
  let originalY = 0, otherY = 0;
  async function check(phase:number) {
    const active=phase===7?'right':'left';
    const current=await page.evaluate(()=>({
      names:[...document.querySelectorAll('.malo-tab[data-current=true]')].map(el=>({
        id:el.getAttribute('data-document'),joined:el.getAttribute('data-joined')==='true',dirty:!!el.querySelector('.malo-unsaved')
      })),
      positions:[...document.querySelectorAll('.compare-pane')].map(el=>el.querySelector('.compare-scroll')!.scrollTop),
      tools:document.querySelector('.malo-document-menu>button')?.textContent,
      input:document.activeElement?.closest('.compare-pane')?.getAttribute('data-side'),
      focus:document.activeElement?.getAttribute('aria-label'),
    }));
    const saves=await writes(page);
    checkpoints.push({phase,...current,saves});
    expect(current.names.map(item=>item.id)).toEqual(['记录','展览']);
    expect(current.names.map(item=>item.joined)).toEqual([active==='left',active==='right']);
    expect(current.names.map(item=>item.dirty)).toEqual([phase<6,false]);
    expect(current.tools).toContain(active==='left'?'左栏':'右栏');
    if(phase===1) originalY=current.positions[0];
    if(phase===2) otherY=current.positions[1];
    expect(Math.abs(current.positions[0]-originalY)).toBeLessThanOrEqual(2);
    if(phase>=2) expect(Math.abs(current.positions[1]-otherY)).toBeLessThanOrEqual(2);
    expect(saves).toEqual(phase<6?[]:[data.imported[0].filePath]);
    await expect(liveTab(page,active)).toHaveAttribute('data-joined','true');
    await expect(page.getByRole('switch',{name:'双文档对照'})).toHaveAccessibleDescription(
      (active==='left'?'保留左栏并退出对照':'保留右栏并退出对照')+' · README.md',
    );
    await info.attach('04-03-'+phase,{body:await page.screenshot(),contentType:'image/png'});
  }
  await left.locator('article p').first().click();
  const editor=left.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.insertText('旧车站的钟声留 42 秒。');
  await expect(editor).toContainText('42 秒');
  await expect(liveTab(page,'left').locator('.malo-unsaved')).toBeVisible();
  await check(1);
  const view=right.locator('.compare-scroll');
  await view.hover();
  await page.mouse.wheel(0,250);
  await expect.poll(()=>view.evaluate(el=>el.scrollTop)).toBeGreaterThan(220);
  await check(2);
  const trigger=right.getByRole('button',{name:'本文目录',exact:true});
  await trigger.click();
  const outline=right.locator('dialog.malo-outline-panel[open]');
  await expect(outline.getByRole('searchbox')).toBeVisible();
  await check(3);
  await outline.getByRole('button',{name:'关闭目录'}).click();
  await right.getByRole('button',{name:'添加书签',exact:true}).click();
  await expect(right.getByRole('button',{name:'管理此处书签'})).toBeVisible();
  await expect(right.locator('.malo-mark-receipt')).toContainText('已加书签');
  await expect(left.locator('.malo-mark-receipt')).toHaveCount(0);
  await check(4);
  await trigger.click();
  const row=outline.locator('.malo-outline-row').filter({hasText:'站台的钟'}).first();
  await row.hover();
  await row.getByRole('button',{name:'本章操作 · 站台的钟'}).click();
  await page.getByRole('menuitem',{name:'复制本章',exact:true}).click();
  await expect(row.getByRole('status')).toContainText('已复制');
  const result=await page.evaluate(()=>sessionStorage.getItem('test-copy'));
  expect(result).toMatch(/^## 站台的钟/);
  expect(result).toContain('### 站台广播');
  expect(result).toContain('[visit]: ./old.md');
  expect(result).not.toMatch(/桥下的书市|irrelevant|42 秒/);
  await check(5);
  await page.keyboard.press('Control+s');
  await expect(liveTab(page,'left').locator('.malo-unsaved')).toHaveCount(0);
  await check(6);
  if(await outline.isVisible()) await outline.getByRole('button',{name:'关闭目录'}).click();
  await right.locator('article p').nth(3).click();
  await expect(right.locator('.ProseMirror')).toBeFocused();
  await check(7);
  const saved = await readLibrary(page);
  expect(saved.imported.find(doc=>doc.id==='记录')?.content).toContain('42 秒');
  expect(saved.imported.find(doc=>doc.id==='展览')?.content).toBe(data.imported[1].content);
  await info.attach('04-03-observations',{body:JSON.stringify(checkpoints,null,2),contentType:'application/json'});
});

test('读01 · 右侧筛下级、保留父章、折叠及恢复，只作用于本栏',async({page})=>{
  const {left,right}=await enter(page);
  await right.locator('.reading-chapter').click();
  const outline=right.locator('.malo-outline-panel');
  const filter=outline.getByRole('searchbox');
  await filter.fill('广播');
  await expect(outline.locator('.malo-outline-row')).toHaveCount(2);
  await expect(outline.locator('.malo-outline-row').first()).toContainText('站台的钟');
  await filter.press('Escape');
  await expect(filter).toHaveValue('');
  await expect(outline).toBeVisible();
  await outline.getByRole('button',{name:'章节操作'}).click();
  await page.getByRole('menuitem',{name:'折叠全部章节'}).click();
  await expect(right.locator('article p').first()).toBeHidden();
  await expect(left.locator('article p').first()).toBeVisible();
  await outline.getByRole('button',{name:'章节操作'}).click();
  await page.getByRole('menuitem',{name:'全部展开'}).click();
  await expect(right.locator('article p').first()).toBeVisible();
  await expect(documentMenu(page)).toHaveText('左栏文档');
});


test('07-03 · 窄窗页尾露出第二个标题和读完提示时，仍能返回前文',async({page})=>{
  await start(page,groupSeven('tiny','dark',20),470,554);
  const right=pane(page,'right');
  const first=right.getByRole('heading',{name:'旧站',exact:true});
  const second=right.getByRole('heading',{name:'车站录音索引',exact:true});
  const track=right.getByRole('slider',{name:'阅读进度'});
  await expect(first).toBeInViewport();
  await track.press('End');
  await expect(track).toHaveValue('100');
  await expect(right.locator('.reading-end-marker')).toBeInViewport();
  await expect(second).toBeInViewport();
  await expect(first).not.toBeInViewport();
  await track.press('Home');
  await expect(first).toBeInViewport();
  await expect(track).toHaveValue('0');
});

test('07-01／03 · 长章中段跳到另一章，折叠后调本栏倍率，再回原句',async({page})=>{
  const {left,right}=await enter(page);
  const sentence=left.getByText('修琴铺 记录 的第 24 段。',{exact:true});
  await sentence.evaluate(el=>el.scrollIntoView({block:'start'}));
  const offset=()=>sentence.evaluate(el=>el.getBoundingClientRect().top-el.closest('.reader-scroll')!.getBoundingClientRect().top);
  await expect(sentence).toBeInViewport({ratio:.95});
  const before=await offset();
  const rail=left.locator('.chapter-rail');
  const position=await rail.evaluate(el=>{
    const pane=el.closest('.compare-pane')!.querySelector('.reader-scroll')!.getBoundingClientRect();
    const strip=el.getBoundingClientRect();
    return {left:strip.left-pane.left,center:(strip.top+strip.bottom-pane.top-pane.bottom)/2};
  });
  expect(position.left).toBeLessThan(35);
  expect(Math.abs(position.center)).toBeLessThan(10);
  await left.locator('.reading-chapter').click();
  const outline=left.locator('.malo-outline-panel');
  await outline.locator('button[title="站台广播"]').click();
  await expect(left.getByRole('heading',{name:'站台广播'})).toBeInViewport();
  if(!await outline.isVisible())await left.locator('.reading-chapter').click();
  const entry=outline.locator('.malo-outline-row').filter({hasText:'站台的钟'}).first();
  await entry.hover();
  await entry.getByRole('button',{name:'本章操作 · 站台的钟'}).click();
  await page.getByRole('menuitem',{name:'收起或展开本章'}).click();
  await expect(left.getByRole('heading',{name:'站台广播'})).toBeHidden();
  if(await outline.isVisible())await outline.getByRole('button',{name:'关闭目录'}).click();
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('malo.chapter-folds.v1'))).toBeTruthy();
  const folds=await page.evaluate(()=>localStorage.getItem('malo.chapter-folds.v1'));
  await changeScale(left,'放大文档');
  await expect(zoomLabel(left)).toHaveText('110%');
  await expect(zoomLabel(right)).toHaveText('100%');
  await page.getByRole('button',{name:'返回跳转前阅读处',exact:true}).click();
  await expect.poll(async()=>Math.abs(await offset()-before)).toBeLessThan(8);
  await expect(left.getByRole('heading',{name:'站台广播'})).toBeHidden();
  expect(await page.evaluate(()=>localStorage.getItem('malo.chapter-folds.v1'))).toBe(folds);
  const track=left.getByRole('slider',{name:'阅读进度'});
  await track.press('End');
  await expect(track).toHaveValue('100');
  await expect(left.locator('.reading-end-marker')).toBeInViewport();
  expect(await writes(page)).toEqual([]);
});

test('07-03 · 只有末尾留白超出一屏时省略进度，多出一段的另一栏仍可到达文末',async({page},info)=>{
  const data=twins();
  const story=['# 采录计划','真机校对每次先录一分钟环境声，再做访谈。所有录音都在素材清单登记。',
    '## 采录路线','清晨，从旧车站开始，到桥下的书市停一会儿。午后适合去修琴铺。',
    '## 现场访谈','两段口述记录分别来自夜班司机与图书管理员。他们都提到一场雨，详细经过记在雨天手记。',
    '## 剪辑笔记','保留钟声前的咔嗒和弦音后的停顿。现场录音按照展览动线排列。'].join('\n\n');
  data.imported[0].content=story;
  data.imported[1].content=story+'\n\n最后一段只在右稿。';
  await start(page,{...data,settings:{theme:'dark',fontSize:18,lineHeight:195}},1440,812);
  const left=pane(page,'left'), right=pane(page,'right');
  const marker=left.locator('.reading-end-marker');
  await expect(marker).toHaveText('本篇已读完');
  const position=()=>marker.evaluate(el=>{
    const root=el.closest<HTMLElement>('.reader-scroll')!;
    return {padding:parseFloat(getComputedStyle(root).paddingBottom),extra:root.scrollHeight-root.clientHeight,
      gap:root.getBoundingClientRect().bottom-el.getBoundingClientRect().bottom-root.scrollTop,top:root.scrollTop};
  });
  const initial=await position();
  const height=Math.round(812+2-initial.gap);
  await page.setViewportSize({width:1440,height});
  await expect.poll(async()=>Math.abs((await position()).gap-2)).toBeLessThanOrEqual(1);
  expect((await position()).top).toBe(0);
  await page.screenshot({path:info.outputPath('end-visible.png'),animations:'disabled'});
  console.log({initial,height,adjusted:await position()});
  await expect(left.locator('.reading-progress-track,.reading-progress-value')).toHaveCount(0);
  const track=right.getByRole('slider',{name:'阅读进度'});
  await expect(track).toBeVisible();
  await expect(right.locator('.reading-end-marker')).not.toBeInViewport();
  await track.press('End');
  await expect(track).toHaveValue('100');
  await expect(right.locator('.reading-end-marker')).toBeInViewport({ratio:.99});
  await track.press('Home');
  await expect(track).toHaveValue('0');
  const last=left.locator('article p').last();
  const before=await marker.boundingBox();
  await last.click({position:{x:12,y:12}});
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await expect(left.locator('.reading-progress-track,.reading-progress-value')).toHaveCount(0);
  expect(Math.abs((await marker.boundingBox())!.y-before!.y)).toBeLessThanOrEqual(2);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('再多一行。');
  await expect(left.getByRole('slider',{name:'阅读进度'})).toBeVisible();
  await expect(track).toHaveValue('0');
});

for(const kind of ['末段','单屏'] as const) test('07-03 · '+kind+'点入正文保留末句位置和随文提示',async({page})=>{
  const data=twins();
  const split=kind==='末段';
  const paragraphs=Array.from({length:split?48:1},(_,i)=>'第 '+i+' 段，广播再次响起。');
  const target=data.imported[split?1:0];
  target.content=['# 雨后的旧站',...paragraphs,'雨后的水迹。'].join('\n\n');
  await start(page,split?data:{...data,comparison:undefined,tabSession:{left:data.tabSession.left}});
  const surface=split?pane(page,'right'):page.locator('.reading-stage');
  const scroller=surface.locator('.reader-scroll:visible');
  const last=scroller.locator('p').filter({hasText:'雨后的水迹。'}).first();
  const measure=()=>last.evaluate(p=>{
    const el=p.closest('.reader-scroll')!;
    const end=el.querySelector('.reading-end-marker');
    return {y:p.getBoundingClientRect().top, end:end?.getBoundingClientRect().top,
      remaining:el.scrollHeight-el.scrollTop-el.clientHeight, scroll:el.scrollTop};
  });
  await expect(last).toBeVisible();
  await scroller.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await expect.poll(async()=>(await measure()).remaining).toBeLessThan(1);
  const before=await measure();
  expect(before.end).toBeDefined();
  if(split) expect(before.scroll).toBeGreaterThan(800);
  await last.click({position:{x:21,y:14}});
  await expect(scroller.locator('.ProseMirror')).toBeFocused();
  const after=await measure();
  expect(Math.abs(after.y-before.y)).toBeLessThanOrEqual(2);
  expect(after.end).toBeDefined();
  expect(Math.abs(after.end!-before.end!)).toBeLessThanOrEqual(2);
  expect(after.remaining).toBeLessThanOrEqual(2);
  await page.keyboard.type('X');
  await expect(scroller.locator('.ProseMirror')).toContainText('X');
  await expect(scroller.locator('.reading-end-marker')).toHaveCount(1);
  await expect(scroller.locator('.ProseMirror')).not.toContainText('本篇已读完');
});
