import { expect, test, type Locator, type Page } from '@playwright/test';
import { compareSwitch, compareWith, documentMenu, focusPane, liveTab, pane, tabGroup } from './support/malo';
import { groupSeven } from './support/malo-samples';
import { readLibrary } from './support/storage';
import type { SaveUiWindow } from './support/save-recovery-native';
import { group, sample, start } from './support/malo-window';

const label = (page:Page, name:string) => page.getByRole('button',{name, exact:true});
const inTab = (scope:Locator, id:string) => scope.locator('.malo-tab[data-document="'+id+'"]');
const selectTab = (scope:Locator, id:string) => inTab(scope,id).getByRole('tab').click();
const close = async (tab:Locator) => { await tab.hover(); await tab.locator('.malo-tab-close').click(); };

test('栏04–05 取消、明确恢复和对照退出保住后台页与整组顺序，恢复时只引用原稿', async ({page})=>{
  await start(page,sample());
  await selectTab(tabGroup(page),'c');
  await compareSwitch(page).click();
  await expect(page.locator('.malo-picker-source')).toContainText('c.md');
  await page.keyboard.press('Escape');
  await expect(liveTab(page)).toHaveAttribute('data-document','c');
  await expect(pane(page,'right')).toHaveCount(0);
  await compareWith(page,'b');
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','c');
  await expect(liveTab(page,'left')).toHaveAttribute('data-joined','true');
  await expect(liveTab(page,'right')).toHaveAttribute('data-joined','false');
  await expect(inTab(tabGroup(page,'left'),'b')).toHaveCount(0);
  await focusPane(page,'right');
  await label(page,'交换文档').click();
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','b');
  await expect(liveTab(page,'left')).toHaveAttribute('data-joined','true');
  await compareSwitch(page).click();
  await expect(liveTab(page)).toHaveAttribute('data-document','b');
  await expect(tabGroup(page).getByRole('tab')).toHaveCount(3);
  await selectTab(tabGroup(page),'a');
  await compareSwitch(page).click();
  await page.getByRole('button',{name:/恢复上次对照/}).click();
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','b');
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','c');
  await expect.poll(async ()=>(await readLibrary(page)).tabSession).toEqual({left:group('b'),right:{...group('a','c'),current:1}});
  expect(JSON.stringify((await readLibrary(page)).tabSession)).not.toContain('原句');
  await page.reload();
  await expect(liveTab(page,'left')).toHaveAttribute('data-joined','true');
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','c');
  await expect(tabGroup(page,'right').getByRole('tab')).toHaveCount(2);
});

for (const format of ['HTML','DOCX','EPUB','混合'] as const) {
  test('栏04 从磁盘打开对照拒绝 '+format+'，取消后可重选文本且不丢当前稿',async({page})=>{
    const data=sample();
    Object.assign(data.imported[0],{draft:'保留未写回的 A'});
    await page.addInitScript(state=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(state)),data);
    await page.goto('/');
    await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
    const replacing=format==='混合';
    if(replacing) await compareWith(page,'b');
    const chooseFile=async()=>{
      if(replacing) {
        await page.locator('.malo-link-mode .action-menu > button').click();
        await page.getByRole('menuitem',{name:'换入文档'}).click();
        await page.getByRole('menuitem',{name:/^换入右栏/}).click();
      } else await compareSwitch(page).click();
      const chooser=page.waitForEvent('filechooser');
      await label(page,'从磁盘打开').click();
      return chooser;
    };
    const valid={name:replacing?'新稿.MD':'新稿.txt',mimeType:'text/plain',buffer:Buffer.from('正确的第二稿')};
    const unsupported={name:'整篇.'+(replacing?'html':format.toLowerCase()),mimeType:'application/octet-stream',
      buffer:Buffer.from('<!doctype html><title>整篇</title><p>不应导入</p>')};
    // The chooser's accept filter is advisory. Validate the whole selection before importing.
    await (await chooseFile()).setFiles(replacing?[valid,unsupported]:unsupported);
    await expect(page.getByText(/双篇对照当前支持 Markdown 和 TXT/).first()).toBeVisible();
    await expect(liveTab(page,replacing?'left':'single')).toHaveAttribute('data-document','a');
    if(replacing) await expect(liveTab(page,'right')).toHaveAttribute('data-document','b');
    expect((await readLibrary(page)).imported.map(doc=>doc.id)).toEqual(['a','b','c','d']);
    await (await chooseFile()).element().dispatchEvent('cancel');
    await (await chooseFile()).setFiles(valid);
    await expect(liveTab(page,'left')).toHaveAttribute('data-document','a');
    await expect(pane(page,'right').locator('article')).toContainText('正确的第二稿');
    const stored=await readLibrary(page);
    expect(stored.imported).toHaveLength(5);
    expect(stored.imported.find(doc=>doc.id==='a')?.draft).toBe('保留未写回的 A');
  });
}

test('栏01 访问回到 A 两处不同原句，后退后另开只裁本栏前进段', async ({page})=>{
  await start(page,sample());
  const reader = page.locator('.reader-scroll:visible').first();
  await expect(reader.locator('article h1')).toBeVisible();
  const move = (n:number)=>reader.evaluate((el,n)=>{el.scrollTop=n;},n);
  const position = ()=>reader.evaluate(el=>el.scrollTop);
  const go = async (id:string)=>{
    await selectTab(tabGroup(page),id);
    await expect(reader.locator('article h1')).toContainText('文稿 '+id);
  };
  await move(470);
  await go('b');
  await move(855);
  await go('a');
  await move(1580);
  await go('c');
  for (const [id,top] of [['a',1580],['b',855],['a',470]] as const) {
    await label(page,'后退').click();
    await expect(liveTab(page)).toHaveAttribute('data-document',id);
    await expect.poll(async()=>Math.abs(await position()-top)).toBeLessThanOrEqual(2);
  }
  await page.keyboard.press('Alt+ArrowRight');
  await expect(liveTab(page)).toHaveAttribute('data-document','b');
  await go('c');
  await expect(label(page,'前进')).toBeDisabled();
  await label(page,'后退').click({button:'right'});
  await expect(page.locator('.access-log [role=menuitemcheckbox]')).toHaveCount(3);
  await expect(page.locator('.access-log [aria-current=location]')).toContainText('c.md');
  await page.keyboard.press('Escape');
  await expect(tabGroup(page).getByRole('tab')).toHaveCount(3);
});

test('栏01 组字中和末次 229 按键不触发 Alt 前后导航，结束后仍可逐次返回', async ({page})=>{
  await start(page,sample());
  await selectTab(tabGroup(page),'b');
  await expect(liveTab(page)).toHaveAttribute('data-document','b');
  for(const [key,from,to] of [['ArrowLeft','b','a'],['ArrowRight','a','b']] as const) {
    for(const composition of [{isComposing:true},{isComposing:false,keyCode:229}]) {
      const handled=await liveTab(page).getByRole('tab').evaluate((tab,init)=>
        !tab.dispatchEvent(new KeyboardEvent('keydown',{...init,altKey:true,bubbles:true,cancelable:true})),
        {key,...composition});
      expect(handled).toBe(false);
      await expect(liveTab(page)).toHaveAttribute('data-document',from);
    }
    await page.keyboard.press('Alt+'+key);
    await expect(liveTab(page)).toHaveAttribute('data-document',to);
  }
});

test('页签关闭不激活后台稿，最后一份的保留、放弃与退出重开可区分',async ({page})=>{
  const snapshot = sample();
  Object.assign(snapshot.imported[1],{draft:'保留这句'});
  Object.assign(snapshot.imported[2],{draft:'撤回这句'});
  await start(page,snapshot);
  const dialog = page.locator('.malo-close-tab');
  await close(inTab(tabGroup(page),'b'));
  await expect(dialog).toContainText('b.md');
  await expect(liveTab(page)).toHaveAttribute('data-document','a');
  await expect(dialog.locator('[data-return]')).toBeFocused();
  await page.mouse.click(12,300);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await close(inTab(tabGroup(page),'b'));
  await label(page,'保留本机稿并关闭').click();
  await expect(inTab(tabGroup(page),'b')).toHaveCount(0);
  await expect(liveTab(page)).toHaveAttribute('data-document','a');
  await close(inTab(tabGroup(page),'c'));
  await label(page,'放弃修改').click();
  await expect(inTab(tabGroup(page),'c')).toHaveCount(0);
  await close(liveTab(page));
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect.poll(async ()=>(await readLibrary(page)).tabSession).toBeNull();
  await page.reload();
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  const stored=await readLibrary(page);
  expect(stored.imported.find(d=>d.id==='b')?.draft).toEqual('保留这句');
  expect(stored.imported.find(d=>d.id==='c')?.draft).toBeUndefined();
  expect(stored.activeId).toBe('');
  await expect(page.locator('.malo-tab')).toHaveCount(0);
});

test('栏01–03 同稿双视图各记章节原句，切换唯一一组箭头不借走另一栏历史',async({page})=>{
  const data=sample();
  const chapters=Array.from({length:5},(_,i)=>[
    '## 第'+(i+1)+'章',...Array.from({length:22},(_,j)=>'这是第'+(i+1)+'章的第'+(j+1)+'段。'),
  ].join('\n\n'));
  data.imported[0].content=['# 同稿',...chapters].join('\n\n');
  await start(page,{...data,comparison:{left:'a',right:'a',focus:'left',ratio:50,sync:false,positions:{}},
    tabSession:{left:group('a','b'),right:group('a','c')}});
  const back=label(page,'后退'),forward=label(page,'前进');
  await expect(back).toHaveCount(1);await expect(forward).toHaveCount(1);
  await expect(page.locator('.malo-shared')).toHaveText('同稿');
  const place=(side:'left'|'right')=>pane(page,side).getByText('这是第'+(side==='left'?2:4)+'章的第5段。',{exact:true});
  async function position(side:'left'|'right'){
    const sentence=place(side);
    await sentence.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await expect(sentence).toBeInViewport();
    return (await sentence.boundingBox())!.y;
  }
  async function returned(side:'left'|'right',y:number){
    await expect(liveTab(page,side)).toHaveAttribute('data-document','a');
    await expect.poll(async()=>Math.abs(((await place(side).boundingBox())?.y??-1000)-y)).toBeLessThanOrEqual(2);
  }
  const left=await position('left'),right=await position('right');
  await selectTab(tabGroup(page,'left'),'b');
  await expect(back).toBeEnabled();
  await focusPane(page,'right');
  await expect(back).toBeDisabled();await expect(forward).toBeDisabled();
  await returned('right',right);
  await selectTab(tabGroup(page,'right'),'c');
  await focusPane(page,'left');
  await back.click();await returned('left',left);
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','c');
  await expect(forward).toBeEnabled();
  await focusPane(page,'right');
  await expect(forward).toBeDisabled();
  await page.keyboard.press('Alt+ArrowLeft');
  await returned('right',right);await returned('left',left);
  await forward.click();
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','c');
  await returned('left',left);
  await focusPane(page,'left');await forward.click();
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','b');
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','c');
  // 第二次以相反顺序后退，经过前进重写的位置也要保留两份视图身份。
  await focusPane(page,'right');await back.click();await returned('right',right);
  await focusPane(page,'left');await back.click();await returned('left',left);
  await returned('right',right);
});

for (const before of ['未对照','退出对照','正在对照','移除无关稿'] as const) {
  test('栏04 移除后只提供真实且完整的上次对照 · '+before,async({page})=>{
    const data=sample();
    data.imported[1].name=data.imported[3].name='同名记录.md';
    await start(page,data);
    if(before!=='未对照'){
      await compareWith(page,'b');
      await focusPane(page,'left');
      if(before!=='正在对照') await compareSwitch(page).click();
    }
    const removed=before==='移除无关稿'?'c':'b';
    await page.locator('[data-row-key="d:'+removed+'"]').click({button:'right'});
    await page.getByRole('menuitem',{name:'从资料库移除',exact:true}).click();
    await page.getByRole('dialog',{name:'确认移除'}).getByRole('button',{name:'确认移除',exact:true}).click();
    await expect(page.locator('[data-row-key="d:'+removed+'"]')).toHaveCount(0);
    for(const reload of [false,true]){
      if(reload) await page.reload();
      await expect(liveTab(page)).toHaveAttribute('data-document','a');
      await compareSwitch(page).click();
      const picker=page.locator('.malo-compare-picker');
      await expect(picker.locator('[data-document=d]')).toBeVisible();
      await expect(picker.getByRole('button',{name:/恢复上次对照/})).toHaveCount(removed==='c'?1:0);
      await page.keyboard.press('Escape');
    }
  });
}

test('栏01 移除历史中的原稿后，同名另一稿不能替代它',async({page})=>{
  const data=sample();
  data.imported[1].name=data.imported[3].name='同名记录.md';
  await start(page,data);
  await selectTab(tabGroup(page),'b');
  await selectTab(tabGroup(page),'c');
  const back=label(page,'后退');
  await back.press('ArrowDown');
  await expect(page.locator('.access-log [role=menuitemcheckbox]')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await page.locator('[data-row-key="d:b"]').click({button:'right'});
  await page.getByRole('menuitem',{name:'从资料库移除',exact:true}).click();
  await page.getByRole('dialog',{name:'确认移除',exact:true}).getByRole('button',{name:'确认移除',exact:true}).click();
  await expect(page.locator('[data-row-key="d:b"]')).toHaveCount(0);
  await expect(page.locator('[data-row-key="d:d"]')).toBeVisible();
  await back.press('ArrowDown');
  await expect(page.locator('.access-log [role=menuitemcheckbox]')).toHaveCount(2);
  await expect(page.locator('.access-log [role=menu]')).not.toContainText('同名记录');
  await page.keyboard.press('Escape');
  await back.click();
  await expect(liveTab(page)).toHaveAttribute('data-document','a');
  await expect(back).toBeDisabled();
  await label(page,'前进').click();
  await expect(liveTab(page)).toHaveAttribute('data-document','c');
  const {imported}=await readLibrary(page);
  expect(imported.filter(doc=>doc.name==='同名记录.md').map(doc=>[doc.id,doc.content])).toEqual([['d',data.imported[3].content]]);
});

test('同稿只关一个视图后仍可显式恢复，保留唯一写入目标与两边的各自倍率',async ({page})=>{
  const snapshot = sample();
  Object.assign(snapshot.imported[0],{draft:'同一份初稿'});
  await start(page,snapshot);
  await compareWith(page,'a',true);
  await pane(page,'right').hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0,-120);
  await page.keyboard.up('Control');
  await expect(pane(page,'right').locator('.malo-zoom-menu>button')).toHaveText('110%');
  await compareSwitch(page).click();
  await selectTab(tabGroup(page),'c');
  await compareSwitch(page).click();
  await page.getByRole('button',{name:/恢复上次对照/}).click();
  await expect(pane(page,'left').locator('article')).toContainText('同一份初稿');
  await expect(pane(page,'right').locator('article')).toContainText('同一份初稿');
  await expect(pane(page,'right').locator('.malo-zoom-menu>button')).toHaveText('110%');
  await expect(pane(page,'left').locator('.malo-zoom-menu>button')).toHaveText('100%');
  await close(liveTab(page,'right'));
  await expect(page.locator('.malo-close-tab')).toHaveCount(0);
  await expect(liveTab(page)).toHaveAttribute('data-document','a');
  await expect(liveTab(page).locator('.malo-unsaved')).toBeVisible();
  await close(liveTab(page));
  await expect(page.locator('.malo-close-tab')).toContainText('a.md');
  expect(await page.evaluate(()=>(window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});

for(const [width,layout,count] of [[1440,'single',6],[1440,'full',4],[952,'medium',3]] as const){
  test('Q02 '+layout+' 六字标签完整可读，关闭键与正文分隔各自有净空', async({page})=>{
    await start(page,groupSeven(layout),width,width===952?745:925);
    await expect(page.locator('article h1').first()).toBeVisible();
    for(const side of layout==='single'?['single' as const]:['left','right'] as const) {
      const tabs = tabGroup(page,side).locator('.malo-tab');
      await expect.poll(()=>tabs.count()).toBeGreaterThanOrEqual(count);
      for(const tab of await tabs.all()) {
        await tab.hover();
        const sizes = await tab.evaluate(el=>{
          const name=el.querySelector<HTMLElement>('.malo-tab-switch > span')!;
          const button = el.querySelector<HTMLElement>('.malo-tab-close')!;
          const area = button.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(name);
          const box = text.getBoundingClientRect();
          return {cut:name.scrollWidth > name.clientWidth + 1, width:area.width, height:area.height,
            cover:Math.max(0,Math.min(area.right,box.right)-Math.max(area.left,box.left))*Math.max(0,Math.min(area.bottom,box.bottom)-Math.max(area.top,box.top)),
            hit:document.elementFromPoint(area.x+area.width/2,area.y+area.height/2)?.closest('button')===button};
        });
        expect(sizes.cut).toBe(false);
        expect(sizes.cover).toBe(0);
        expect(sizes.width).toBeGreaterThanOrEqual(28);
        expect(sizes.height).toBeGreaterThanOrEqual(28);
        expect(sizes.hit).toBe(true);
      }
    }
    if(layout!=='single') {
      const divider=page.locator('.comparison-columns > [role=separator]');
      expect((await divider.boundingBox())?.width).toBe(13);
      await divider.press('ArrowLeft');
      await expect(divider).toHaveAttribute('aria-valuenow','48');
      await divider.press('Home');
      await expect(divider).toHaveAttribute('aria-valuenow','50');
      const x=(await tabGroup(page,'right').boundingBox())!.x;
      expect(Math.abs(x-(await pane(page,'right').boundingBox())!.x)).toBeLessThanOrEqual(.5);
    }
  });
}

test('10-05 关预览时改排列不打开预览，首选项之间互不代办，隐藏格式后直接回正文',async({page})=>{
  await start(page,sample());
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码'}).click();
  const source=page.locator('.cm-content');
  await expect(source).toBeVisible();
  await label(page,'源码视图选项').click();
  await page.getByRole('combobox',{name:'对照排列'}).selectOption('rows');
  await page.keyboard.press('Escape');
  await expect(page.locator('.preview-object-head')).toHaveCount(0);
  await label(page,'源码预览').click();
  await expect(page.locator('.document-panels')).toHaveClass(/source-stacked/);
  await expect(label(page,'源码预览')).toHaveAttribute('aria-pressed','true');
  await label(page,'同步滚动').click();
  await expect(label(page,'同步滚动')).toHaveAttribute('aria-pressed','false');
  await label(page,'关闭预览').click();
  await expect(page.locator('.preview-object-head')).toHaveCount(0);
  await documentMenu(page).click();
  const toggleFormat=page.getByRole('menuitemcheckbox',{name:'显示格式工具'});
  await expect(toggleFormat.locator('svg[data-symbol]')).toHaveCount(1);
  await expect(toggleFormat.locator('svg[data-symbol]')).toHaveAttribute('data-symbol','formatMark');
  await toggleFormat.click();
  await expect(label(page,'格式')).toBeHidden();
  await label(page,'返回正文').click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  await expect.poll(async()=>(await readLibrary(page)).settings?.sourceLayout).toBe('rows');
  const {settings,imported}=await readLibrary(page);
  expect(settings?.sourceSync).toBe(false);
  expect(imported[0].draft).toBeUndefined();
});


test('23-02 · 470 宽的右栏倍率紧邻保存，回执不挪动按键和进度轨', async ({page})=>{
  await start(page,groupSeven('tiny','light',20),470,554);
  const footer=pane(page,'right').locator('.malo-edges');
  const joined=page.locator('.malo-tab[data-joined=true]');
  await expect.poll(()=>joined.evaluate(el=>parseFloat(getComputedStyle(el,'::after').right))).toBeLessThan(0);
  await expect(footer.locator('[data-plain-save]')).toBeVisible();
  const measure=()=>footer.evaluate(el=>{
    const save=el.querySelector<HTMLElement>('.save-control')!;
    const receipt=save.querySelector<HTMLElement>('.receipt-change > span')!;
    const zoom=el.querySelector('.malo-zoom-menu > button')!.getBoundingClientRect();
    const button=save.querySelector('.document-save-status')!.getBoundingClientRect();
    const track=el.querySelector('.reading-progress-track')!.getBoundingClientRect();
    return {gap:button.left-zoom.right,zoom:zoom.x,track:track.right,
      fits:receipt.scrollWidth<=receipt.clientWidth+1 && button.height<=el.clientHeight};
  });
  const before=await measure();
  expect(before.gap).toBeGreaterThanOrEqual(0);
  expect(before.gap).toBeLessThanOrEqual(4);
  expect(before.fits).toBe(true);
  await footer.locator('button.document-save-status').click();
  await expect(footer.locator('[data-status=saved]')).toBeVisible();
  expect(await measure()).toEqual(before);
});

test('23-02 极窄双栏英文字标与联动暂停共存，格式、插入、源码预览不被对照开关盖住', async ({page})=>{
  const fixture=groupSeven('tiny','dark',20);
  await start(page,{...fixture,settings:{...fixture.settings,locale:'en',fontSize:24},
    comparison:{...fixture.comparison,sync:true}},470,554);
  const bar=page.locator('.malo-tools');
  const reachable=async (commands:string[])=>{
    await expect(bar.locator('.malo-relation')).toHaveAttribute('data-paused','true');
    await expect(bar.locator('.malo-link-mode button').first()).toContainText('Paused');
    const buttons=await bar.locator('button:visible').evaluateAll(nodes=>nodes.map(button=>{
      const {x,y,width,height}=button.getBoundingClientRect();
      return {label:button.getAttribute('aria-label'),ok:width>=28 && height>=28 &&
        [1,width/2,width-1].every(dx=>button.contains(document.elementFromPoint(x+dx,y+height/2)))};
    }));
    for (const name of commands) expect(buttons,name).toContainEqual({label:name,ok:true});
    expect(await bar.locator('.workspace-editor-slot').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  };
  await pane(page,'left').locator('article p').first().click();
  await expect(pane(page,'left').locator('.ProseMirror')).toBeFocused();
  await page.keyboard.type('A');
  await reachable(['Undo','Redo','Paragraph style','Bold','Italic','Character format','Insert']);
  const tray=pane(page,'left').locator('.malo-edges');
  await expect(tray.locator('[data-plain-save] button')).toBeVisible();
  expect(await tray.evaluate(el=>{
    const track=el.querySelector('input.reading-progress-track')!.getBoundingClientRect();
    const scale=el.querySelector('.malo-zoom-menu button')!.getBoundingClientRect();
    const save=el.querySelector('button.document-save-status')!;
    const box=save.getBoundingClientRect();
    return track.bottom<=scale.top && scale.right<=box.left && box.width>=36 && box.height>=28 &&
      save.scrollWidth<=save.clientWidth+1 && save.scrollHeight<=save.clientHeight+1 &&
      [1,box.width-1].every(dx=>save.contains(document.elementFromPoint(box.x+dx,box.y+box.height/2)));
  })).toBe(true);
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:/Markdown source/}).click();
  await expect(pane(page,'left').locator('.cm-content')).toBeVisible();
  await reachable(['Undo','Redo','Format','Insert','Source preview','Return to document']);
  await bar.locator('.source-preview-toggle').click();
  await expect(bar.locator('.source-preview-toggle')).toHaveAttribute('aria-pressed','true');
  await label(page,'Return to document').click();
  await pane(page,'right').locator('article p').first().click();
  await expect(pane(page,'right').locator('.ProseMirror')).toBeFocused();
  await page.keyboard.type('B');
  await reachable(['Right document','Undo','Redo','Paragraph style','Character format','Insert']);
});


test('02-04 至 02-06 只列本组标签，区分同名长名和隐藏未存，100 次访问回到第 98 条',async({page},info)=>{
  const names=['记录','展览','校对'];
  const long='关于旧车站站台广播和沿河街区清晨声音的现场采录工作记录以及口述访谈整理过程中需要再次核对的时间地点与原始素材清单的修订稿';
  const scene=groupSeven('medium');
  const extra=names.map((folder,i)=>{
    const id='more-'+i, name=(i===2?long:'现场采录清单')+'.md';
    return {id,name,filePath:'C:\\资料\\'+folder+'\\'+name,addedAt:80+i,origin:'本地导入',content:'# '+name,draft:i===1?'增补内容':undefined};
  });
  await page.emulateMedia({reducedMotion:'reduce'});
  await start(page,{...scene,imported:[...scene.imported,...extra],tabSession:{...scene.tabSession,
    left:group('0-0','0-1','0-2',...extra.map(item=>item.id))}},952,592);
  const left=tabGroup(page,'left'), tabs=left.locator('.malo-all-tabs');
  const show=tabs.locator(':scope > button'), list=tabs.getByRole('menu');
  await expect(show).toHaveAccessibleName('左栏全部标签 · 隐藏标签有未保存修改');
  await show.press('ArrowDown');
  await expect(list.locator('[aria-current=location]')).toBeFocused();
  await expect(list.locator('.tab-list-item')).toHaveCount(6);
  await expect(list).not.toContainText('旧站口述记录');
  for(const folder of names.slice(0,2))await expect(list.getByRole('menuitemcheckbox',{name:new RegExp('现场采录清单.md · '+folder)})).toHaveCount(1);
  await page.keyboard.press('End');
  const last=list.locator('.caption-choice-name').last();
  await expect(last).toContainText(long);
  expect(await last.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(list.locator('[role=menuitemcheckbox]').last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(show).toBeFocused();
  // Drive real tab activations frame by frame, without disabling the visit cap or seeding its private state.
  await left.evaluate(async group=>{
    for(let i=0;i<101;i++){
      const slot=i%2?'0-0':'0-1';
      const button=group.querySelector<HTMLButtonElement>('[data-document="'+slot+'"] [role=tab]')!;
      button.click();
      const until=performance.now()+1000;
      do {
        await new Promise(requestAnimationFrame);
        if(performance.now()>until)throw new Error('Tab did not activate at '+i);
      } while(!group.querySelector('[data-document="'+slot+'"] [aria-selected=true]'));
    }
  });
  const back=label(page,'后退');
  await back.click();
  await back.click();
  await back.press('ArrowDown');
  const history=page.locator('.access-log').getByRole('menu');
  const visits=history.locator('[role=menuitemcheckbox]');
  await expect(visits).toHaveCount(100);
  await expect(visits.nth(97)).toBeFocused();
  await expect(visits.nth(97)).toBeInViewport();
  await expect(visits.nth(98)).toContainText('前进');
  await expect(visits.nth(99)).toContainText('前进');
  await expect(visits.nth(99)).toBeInViewport();
  expect((await history.boundingBox())!.y).toBeGreaterThanOrEqual((await page.locator('.malo-titlebar').boundingBox())!.height);
  await page.screenshot({path:info.outputPath('02-06-98.png')});
  await page.keyboard.press('Escape');
  await expect(back).toBeFocused();
  await expect(visits).toHaveCount(0);
  await back.press('Alt+ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(label(page,'前进')).toBeDisabled();
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','1-0');
});


test('10-04 · 先反选第二句再开本栏预览，范围只落第二处，收起与换侧清除映射',async({page})=>{
  const content=['# 旧站','','旧钟挂在**检票口上方**。','','旧钟挂在**检票口上方**。'].join('\n');
  const ids=['a','b'];
  await start(page,{activeId:'a',tabSession:{left:group('a'),right:group('b')},panels:{left:false},
    comparison:{left:'a',right:'b',ratio:50,focus:'left',sync:true,positions:{}},
    imported:ids.map((id,i)=>({id,name:id+'.md',content,origin:'本地导入',addedAt:i+1}))},1260,824);
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码'}).click();
  const input=page.locator('.cm-content');
  await expect(input).toBeFocused();
  await page.keyboard.press('Control+End');
  for(let i=0;i<3;i++) await page.keyboard.press('ArrowLeft');
  for(let i=0;i<5;i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(()=>input.evaluate(()=>getSelection()?.toString())).toBe('检票口上方');
  await expect(pane(page,'left').locator('.cm-selectionBackground').first()).toBeVisible();
  await expect(pane(page,'left').locator('.cm-activeLine')).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await label(page,'源码预览').click();
  const preview=pane(page,'left').getByRole('textbox',{name:'只读预览'});
  await expect(preview).toHaveAttribute('aria-readonly','true');
  const marks=()=>page.evaluate(()=>[...CSS.highlights.get('source-selection')??[]].filter(range=>range instanceof Range).map(range=>({
    selected:range.toString(),side:range.startContainer.parentElement?.closest<HTMLElement>('.compare-pane')?.dataset.side,
    second:range.startContainer.parentElement?.closest('p')?.previousElementSibling?.tagName==='P',
  })));
  await expect.poll(marks).toEqual([{selected:'检票口上方',side:'left',second:true}]);
  await expect(preview.locator('.source-range-line')).toHaveCount(1);
  await expect(preview.locator('p').nth(1)).toHaveClass(/source-range-line/);
  await expect(pane(page,'right').locator('[data-source-from]')).toHaveCount(0);
  await expect(page.locator('.malo-relation')).toHaveAttribute('data-paused','true');
  await label(page,'关闭预览').click();
  await expect.poll(marks).toEqual([]);
  await expect(page.locator('.source-range-line')).toHaveCount(0);
  await label(page,'源码预览').click();
  await expect.poll(marks).toHaveLength(1);
  await label(page,'返回正文').click();
  await pane(page,'right').locator('article p').first().click();
  await expect.poll(marks).toEqual([]);
  expect((await readLibrary(page)).imported.map(doc=>doc.draft)).toEqual([undefined,undefined]);
});


test('04-09 · 20% 侧保留当前文件、查找与保存，224 像素边界来回收放',async({page})=>{
  const state = sample();
  const [a,b,c,d] = state.imported;
  a.name='从这里开始.md';
  b.name='清单.md';
  c.name='剪辑.md';
  await start(page,{
    ...state,panels:{width:264,left:true},
    imported:[{...a,draft:a.content+'\n\n左稿未存',filePath:'D:/文稿/左.md'},b,c,{...d,draft:d.content+'\n\n右稿未存',filePath:'D:/文稿/右.md'}],
    tabSession:{left:group('a','b','c'),right:group('d')},
    comparison:{left:'a',right:'d',focus:'left',sync:false,ratio:20,positions:{}},
  });
  const left=pane(page,'left');
  const footer=left.locator('.malo-edges');
  await expect(footer.locator('.save-control')).toHaveAttribute('data-document','a');
  const current=liveTab(page,'left');
  await expect(current.locator('.malo-tab-switch')).toContainText('从这里开始.md');
  for(const width of [1440,1425,1434]){
    await page.setViewportSize({width,height:925});
    if(width===1440){
      await expect(current.locator('.malo-tab-close')).toBeVisible();
      await expect.poll(()=>current.evaluate(el=>{
        const name=el.querySelector<HTMLElement>('.malo-tab-switch > span')!;
        const dot=el.querySelector('.malo-unsaved')!.getBoundingClientRect();
        const close=el.querySelector('.malo-tab-close')!;
        const box=close.getBoundingClientRect();
        return {
          full:name.scrollWidth<=name.clientWidth && name.getBoundingClientRect().right<=dot.left && dot.width>0,
          inline:dot.right<=box.left && Math.abs(dot.top+dot.height/2-box.top-box.height/2)<1,
          hit:box.width>=28 && box.height>=28 && close.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)),
        };
      })).toEqual({full:true,inline:true,hit:true});
    }
    await expect.poll(()=>footer.evaluate(el=>{
      const track=el.querySelector('.reading-progress-track')!;
      const save=el.querySelector('.document-save-status')!;
      const a=track.getBoundingClientRect(), b=save.getBoundingClientRect();
      const controls=[...el.querySelectorAll('button,.reading-progress-track')].filter(node=>
        node.getClientRects().length && !node.closest('[popover]'));
      return {
        oneRow:Math.abs(a.y+a.height/2-b.y-b.height/2)<3,
        reachable:controls.every(node=>{
          const r=node.getBoundingClientRect();
          return r.width>=(node===track?24:28)&&r.height>=28&&node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        })
      };
    })).toEqual({oneRow:width!==1425,reachable:true});
  }
  await expect(pane(page,'right').locator('.save-control')).toHaveAttribute('data-document','d');
});

