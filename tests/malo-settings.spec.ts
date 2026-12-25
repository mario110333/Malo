import { expect, test, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';
import { changeScale, compareWith, documentMenu, pane, zoomLabel } from './support/malo';
import { start, sample } from './support/malo-window';

const dialog = (page:Page) => page.locator('.settings-window[open]');
const category = (page:Page, name:string) => dialog(page).locator('.settings-nav').getByRole('button',{name,exact:true});
const open = async(page: Page) => {
  await clickAction(page,'阅读设置');
  await expect(dialog(page)).toBeVisible();
  await page.evaluate(()=>document.fonts.ready);
  await dialog(page).evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
};
const close = (page: Page) => dialog(page).getByRole('button',{name:'关闭设置'}).click();

for(const theme of ['light','dark']) test('15-01 六类设置的实样、字号范围和还原 · '+theme,async ({page},info)=>{
  await start(page,{...sample(),settings:{theme}},1152,818);
  await open(page);
  const root=dialog(page);
  await expect(root.locator('.settings-nav button')).toHaveText(['排版','外观','通用','AI 服务','文档增强','关于']);
  await expect(root.locator('.font-preview')).toContainText('站台的钟');
  expect(await root.boundingBox()).toMatchObject({x:190,y:132,width:772,height:554});
  expect(await root.locator('.font-preview').boundingBox()).toMatchObject({x:406,y:206,width:524,height:137});
  await expect(root.locator('.restore-layout')).toBeDisabled();
  await page.screenshot({path:info.outputPath('15-01-'+theme+'.png')});
  const font = root.getByRole('combobox',{name:'正文字体'});
  const weight = root.getByRole('combobox',{name:'字重'});
  for (const item of ['kai','fangsong','smiley','serif','sans']) {
    await font.selectOption(item);
    const variable = item==='serif'||item==='sans';
    await expect(weight.locator('option')).toHaveCount(variable?15:1);
    if(variable) {
      await weight.selectOption('550');
      await expect(root.locator('.font-preview-scroll')).toHaveCSS('font-weight','550');
    } else {
      await expect(weight).toBeDisabled();
      await expect(root.locator('.reading-font-hint')).toContainText(/原生字重|备用字体/);
    }
  }
  for(const [key,input,actual] of [['fontSize','25','24'],['lineHeight','1.79','1.80'],['width','850','860']]){
    const entry=root.locator('#layout-value-'+key);
    await entry.fill(input);
    await entry.press('Enter');
    await expect(root).not.toHaveClass(/is-peeking/);
    await expect(entry).toHaveValue(actual);
  }
  await category(page,'外观').click();
  await expect(root.locator('.theme-sample')).toHaveCount(2);
  await expect(root.locator('.theme-sample[aria-pressed=true]')).toHaveClass(new RegExp('sample-'+theme));
  await root.getByRole('switch',{name:'跟随系统'}).click();
  await page.emulateMedia({colorScheme:'dark'});
  await expect(root.locator('.sample-dark')).toHaveAttribute('aria-pressed','true');
  await root.locator('.sample-light').click();
  await expect(root.getByRole('switch',{name:'跟随系统'})).not.toBeChecked();
  await expect(page.locator('main')).toHaveClass(/theme-light/);
  await category(page,'排版').click();
  await root.locator('.restore-layout').click();
  await expect(weight).toHaveValue('400');
  await expect(root.locator('#layout-value-width')).toHaveValue('740');
  await expect(root.locator('#layout-value-fontSize')).toHaveValue('18');
  await expect(root.locator('#layout-value-lineHeight')).toHaveValue('1.95');
  await font.selectOption('serif');
  await close(page);
  await open(page);
  await expect(root.locator('.restore-layout')).toBeDisabled();
  await root.locator('.reset-layout').click();
  await expect(font).toHaveValue('sans');
  await root.locator('.restore-layout').click();
  await expect(font).toHaveValue('serif');
  await close(page);
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  expect((await readLibrary(page)).settings).toMatchObject({font:'serif',theme:'light',followSystemTheme:false});
});

test('15-02 同时调整两份的版心不移动当前原句，不改右栏的临时倍率',async({page})=>{
  await start(page,sample());
  await compareWith(page,'b');
  await pane(page,'right').hover();
  await page.keyboard.down('Control');await page.mouse.wheel(0,-65);await page.keyboard.up('Control');
  await expect(pane(page,'right').locator('.malo-zoom-menu>button')).toHaveText('110%');
  const sides=['left','right'] as const;
  const line=(side:typeof sides[number])=>pane(page,side).locator('article p').nth(side==='left'?22:32);
  for (const side of sides) await line(side).evaluate(el=>el.scrollIntoView({block:'start'}));
  await page.waitForTimeout(260);
  const positions=()=>Promise.all(sides.map(side=>line(side).evaluate(el=>{
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().top - el.closest('.compare-scroll')!.getBoundingClientRect().top;
  })));
  const before=await positions();
  await open(page);
  await dialog(page).locator('#layout-value-fontSize').fill('23');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).not.toHaveClass(/is-peeking/);
  await dialog(page).locator('#layout-value-width').fill('980');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).not.toHaveClass(/is-peeking/);
  await close(page);
  await expect.poll(async()=>Math.max(...(await positions()).map((y,index)=>Math.abs(y-before[index])))).toBeLessThanOrEqual(2);
  await expect(pane(page,'right').locator('.malo-zoom-menu>button')).toHaveText('110%');
  await expect(pane(page,'left').locator('.malo-zoom-menu>button')).toHaveText('100%');
});

async function checkFollowSwitch(page:Page,checked:boolean){
  const control=dialog(page).getByRole('switch',{name:'跟随系统'});
  await expect(control).toBeChecked({checked});
  const {track,knob,edgeGap,verticalGap}=await control.evaluate(async el=>{
    await Promise.allSettled(el.getAnimations({subtree:true}).map(a=>a.finished));
    const style=getComputedStyle(el), thumb=getComputedStyle(el,'::after');
    const offset=thumb.transform==='none'?0:new DOMMatrix(thumb.transform).m41;
    const left=parseFloat(thumb.left)+offset;
    return {
      track:style.backgroundColor,knob:thumb.backgroundColor,
      edgeGap:el.matches(':checked')?el.clientWidth-parseFloat(thumb.width)-left:left,
      verticalGap:(el.clientHeight-parseFloat(thumb.height))/2,
    };
  });
  const luminance=(rgb:string)=>{
    const [r,g,b]=rgb.match(/\d+/g)!.map(channel=>{
      const v=Number(channel)/255;
      return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
    });
    return .2126*r+.7152*g+.0722*b;
  };
  const a=luminance(track),b=luminance(knob);
  expect((Math.max(a,b)+.05)/(Math.min(a,b)+.05),knob+' on '+track).toBeGreaterThanOrEqual(3);
  expect(edgeGap).toEqual(verticalGap);
}

test('15-02 旧墨青在调整排版与批注色后仍可回读，明确换色才覆盖，双栏保留原段及倍率',async({page},info)=>{
  const data=sample();
  await start(page,{...data,settings:{theme:'ink',sourceZoom:100}},1152,818);
  const main=page.locator('main.reader-shell');
  await expect(main).toHaveAttribute('data-theme','dark');
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
  await expect(page.locator('.cm-content')).toBeFocused();
  for (let i=0;i<3;i++) await page.keyboard.press('Control+=');
  await expect.poll(async()=>(await readLibrary(page)).settings?.sourceZoom).toBe(130);
  await page.getByRole('button',{name:'返回正文',exact:true}).click();
  await compareWith(page,'b');
  const left=pane(page,'left'), right=pane(page,'right');
  for (let i=0;i<2;i++) await changeScale(right,'放大文档');
  const lines=[left.locator('article p').nth(22),right.locator('article p').nth(32)];
  for (const line of lines) await line.evaluate(el=>el.scrollIntoView({block:'start'}));
  const checkReading=async()=>{
    await expect(left).toHaveAttribute('data-link-document','a');
    await expect(right).toHaveAttribute('data-link-document','b');
    await expect(zoomLabel(left)).toHaveText('100%');
    await expect(zoomLabel(right)).toHaveText('120%');
    for (const line of lines) await expect(line).toBeInViewport({ratio:.5});
  };
  await checkReading();
  await open(page);
  const root=dialog(page);
  await category(page,'排版').click();
  await root.getByRole('combobox',{name:'正文字体'}).selectOption('serif');
  const spacing=root.locator('#layout-value-lineHeight');
  await spacing.fill('1.80');
  await spacing.press('Enter');
  await category(page,'外观').click();
  await root.locator('.base-color-list').getByRole('button',{name:'蓝色'}).click();
  await close(page);
  const expected={font:'serif',lineHeight:180,highlightColor:'blue',sourceZoom:130,followSystemTheme:false};
  await expect.poll(async()=> (await readLibrary(page)).settings).toMatchObject({...expected,theme:'ink'});
  await checkReading();
  await page.reload();
  await expect(main).toHaveAttribute('data-storage-state','saved');
  await expect(main).toHaveAttribute('data-theme','dark');
  await checkReading();
  await open(page);
  await category(page,'外观').click();
  await expect(root.locator('.base-color-list [aria-pressed=true]')).toContainText('蓝色');
  await expect(root.locator('.theme-sample')).toHaveCount(2);
  await expect(category(page,'外观')).toHaveAttribute('aria-current','page');
  expect((await readLibrary(page)).settings).toMatchObject({...expected,theme:'ink'});
  await checkFollowSwitch(page,false);
  await page.screenshot({path:info.outputPath('appearance-dark.png'),animations:'disabled'});
  await page.emulateMedia({colorScheme:'dark'});
  await root.getByRole('switch',{name:'跟随系统'}).click();
  await checkFollowSwitch(page,true);
  await page.emulateMedia({colorScheme:'light'});
  await expect(main).toHaveAttribute('data-theme','light');
  await checkFollowSwitch(page,true);
  await root.locator('.sample-light').click();
  await expect(main).toHaveAttribute('data-theme','light');
  await checkFollowSwitch(page,false);
  await page.screenshot({path:info.outputPath('appearance-light.png'),animations:'disabled'});
  await close(page);
  await checkReading();
  await expect.poll(async()=> (await readLibrary(page)).settings).toMatchObject({...expected,theme:'light'});
  expect((await readLibrary(page)).imported.map(doc=>doc.content)).toEqual(data.imported.map(doc=>doc.content));
});

test('15-04 自定义色上限、修改、删除与当前色联动，窄窗分类可以逐项到达',async({page},info)=>{
  const colors = Array.from({length:23},(_,id)=>({name:'批注'+id,value:'#00cb'+id.toString(16).padStart(2,'0')}));
  await start(page,{...sample(),settings:{theme:'dark',annotationColors:colors}},480,360);
  await open(page);
  for (const tab of await dialog(page).locator('.settings-nav button').all()){
    await tab.click();
    await expect(tab).toHaveAttribute('aria-current','page');
    const content = dialog(page).locator('.settings-page');
    expect(await content.evaluate(el=>el.scrollWidth-el.clientWidth),await tab.textContent()??'').toBeLessThanOrEqual(1);
  }
  await category(page,'外观').click();
  const panel = dialog(page).locator('.custom-annotation-colors');
  const entry = panel.getByRole('textbox',{name:'颜色名称'});
  await entry.fill('橙黄');
  await panel.getByRole('textbox',{name:'颜色值'}).fill('#F8aa00');
  await panel.getByRole('button',{name:'添加颜色'}).click();
  await expect(panel.locator('.custom-color-row')).toHaveCount(24);
  await expect(panel.getByRole('button',{name:'添加颜色'})).toBeDisabled();
  await expect(panel).toContainText('已达到 24 种颜色上限');
  const chosen=panel.locator('.custom-color-row').last();
  await chosen.locator('.custom-pick').click();
  await expect(chosen.locator('.custom-pick')).toHaveAttribute('aria-pressed','true');
  await chosen.getByRole('button',{name:'修改'}).click();
  await entry.fill('秋色');
  await panel.getByRole('textbox',{name:'颜色值'}).fill('#e8ab10');
  await panel.getByRole('button',{name:'保存修改'}).click();
  await expect(chosen).toContainText('秋色');
  await expect(chosen.locator('.custom-pick')).toHaveAttribute('aria-pressed','true');
  await page.screenshot({path:info.outputPath('15-04-480-dark.png')});
  await chosen.getByRole('button',{name:'删除颜色 秋色'}).click();
  await expect(panel.locator('.custom-color-row')).toHaveCount(23);
  await expect(panel.locator('.base-color-list button[aria-pressed=true]')).toHaveCount(1);
});

test('15-01 切换明暗及反向时，纸面、文字、真实浮层和控件同帧换色',async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await start(page,{...sample(),settings:{theme:'light',followSystemTheme:false}});
  await open(page);
  await category(page,'外观').click();
  const switchPair=()=>dialog(page).evaluate(async el=>{
    const shell=el.closest('main')!;
    const paper=shell.querySelector('.malo-paper')!;
    const read=()=>[paper,el,shell.querySelector('.malo-tools button')!,el.querySelector('.settings-nav button')!]
      .map(node=>[getComputedStyle(node).color,getComputedStyle(node).backgroundColor]);
    const frame=()=>new Promise<void>(done=>requestAnimationFrame(()=>done()));
    // Category selection has its own hover transition. Read the settled light palette.
    await Promise.allSettled(el.getAnimations({subtree:true}).map(animation=>animation.finished));
    const original=read();
    const paints=[];
    for(const theme of ['dark','light']){
      el.querySelector<HTMLButtonElement>('.sample-'+theme)!.click();
      await frame();
      const palette=read();
      const active=shell.getAnimations({subtree:true}).filter((a):a is CSSTransition=>a instanceof CSSTransition);
      paints.push({palette,theme:shell.dataset.theme,
        colors:[...new Set(active.map(a=>a.transitionProperty).filter(p=>p.endsWith('color')))],
        edge:active.find(a=>(a.effect as KeyframeEffect)?.target===paper && a.transitionProperty==='box-shadow')?.effect?.getTiming().duration});
    }
    return {original,paints};
  });
  const {original,paints}=await switchPair();
  expect(paints[0]).toMatchObject({theme:'dark',colors:[],edge:180});
  expect(paints[0].palette.every((pair,index)=>pair[0]!==original[index][0])).toBe(true);
  expect(paints[1]).toMatchObject({theme:'light',colors:[],palette:original});
  await page.emulateMedia({reducedMotion:'reduce'});
  for (const paint of (await switchPair()).paints) {
    expect(paint.colors).toEqual([]);
    expect(paint.edge).toBeUndefined();
  }
});
