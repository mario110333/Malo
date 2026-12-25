import { test, expect, type Page, type Route } from '@playwright/test';
import { documentMenu, liveTab, maloMenu, pane } from './support/malo';
import { group, start, sample } from './support/malo-window';
import { readLibrary } from './support/storage';

const shelf = (page:Page) => page.locator('.malo-tasks');
const caption = (page:Page) => page.locator('.malo-tab-strip').evaluateAll(strips =>
  strips.map(strip=>[...strip.querySelectorAll('.malo-tab')].map(tab=>{
    const rect=tab.getBoundingClientRect();
    return [rect.x,rect.y,rect.width,rect.height];
  })));
const output = (page:Page)=>page.getByRole('dialog',{name:'导出文档'});
const stage = (page:Page)=>page.locator('.malo-paper');
async function holdExport(page:Page,format:string) {
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'导出',exact:true}).click();
  const task=output(page);
  await task.getByLabel('导出格式').selectOption(format);
  const id=await task.locator('[data-export-task]').getAttribute('data-export-task');
  await task.getByRole('button',{name:'收起导出'}).click();
  await expect(task).toHaveCount(0);
  return id;
}
test('窗06 单项直接返回，多项不改标签占宽，键盘只恢复选定的输出参数和对象', async({page},info)=>{
  await start(page,sample());
  await expect(shelf(page)).toHaveCount(0);
  const initial = await caption(page);
  await holdExport(page,'epub');
  await expect(shelf(page).getByRole('button',{name:/返回导出.*a.md/})).toBeVisible();
  expect(await caption(page)).toEqual(initial);
  await page.getByRole('tab',{name:/b\.md/}).click();
  await holdExport(page,'html');
  const menu=shelf(page).getByRole('button',{name:/可继续的任务.*2/});
  await menu.press('ArrowDown');
  const first=page.getByRole('menuitem',{name:/返回导出.*a.md/});
  await expect(first).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem',{name:/返回导出.*b.md/})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await menu.press('ArrowDown');
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await page.screenshot({path:info.outputPath('23-05-list.png')});
  await page.keyboard.press('Enter');
  await expect(output(page).getByLabel('导出格式')).toHaveValue('epub');
  await expect(output(page)).toContainText('a.md');
  await page.keyboard.press('Escape');
  await expect(liveTab(page)).toHaveAttribute('data-document','b');
  await shelf(page).getByRole('button',{name:/返回导出.*b.md/}).click();
  await expect(output(page).getByLabel('导出格式')).toHaveValue('html');
  await page.keyboard.press('Escape');
  await expect(shelf(page)).toHaveCount(0);
});

test('窗06 在窄窗退回入口，收窄与重新展开均不移动标签或遮住系统按键',async({page})=>{
  const state=sample();
  await start(page,{...state,tabSession:{left:group('a','b'),right:group('c','d')},
    comparison:{left:'a',right:'c',focus:'left',ratio:50,sync:false,positions:{}}},952,745);
  const before=await caption(page);
  await holdExport(page,'pdf');
  await expect(shelf(page)).toHaveAttribute('data-place',/count|local/);
  expect(await caption(page)).toEqual(before);
  for (const width of [470,640,790,952,1380,1810,470]) {
    await page.setViewportSize({width,height:650});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const overlap=await page.evaluate(()=>{
      const task=document.querySelector<HTMLElement>('.malo-tasks')!;
      if(task.dataset.place==='local') return 0;
      const rect=task.getBoundingClientRect();
      return Math.max(...[...document.querySelectorAll('.malo-tab,.malo-all-tabs,.window-controls,.malo-access,.malo-brand')].map(el=>{
        const box=el.getBoundingClientRect();
        return Math.min(box.bottom,rect.bottom)<=Math.max(box.top,rect.top)?0:
          Math.min(rect.right,box.right)-Math.max(rect.left,box.left);
      }));
    });
    expect(overlap,'width '+width).toBeLessThanOrEqual(0);
  }
  if (await shelf(page).getAttribute('data-place')==='local') {
    await maloMenu(page).click();
    await page.getByRole('menuitem',{name:/返回导出/}).click();
  } else await shelf(page).getByRole('button',{name:/返回导出/}).click();
  await expect(output(page).getByLabel('导出格式')).toHaveValue('pdf');
});

test('23-05 · 窄窗收纳任务时交还键盘焦点，标签持有焦点时不打扰',async({page})=>{
  const state=sample();
  state.imported[2].name='站台的钟和夜间采录清单甲乙丙丁.md';
  await start(page,{...state,tabSession:{left:group('a','b'),right:group('c','d')},
    comparison:{left:'a',right:'c',focus:'left',ratio:50,sync:false,positions:{}}},1550,650);
  await holdExport(page,'pdf');
  const button=shelf(page).getByRole('button',{name:/返回导出/});
  await button.focus();
  await expect(button).toBeFocused();
  await page.setViewportSize({width:680,height:650});
  await expect(shelf(page)).toHaveAttribute('data-place','local');
  await expect(maloMenu(page)).toBeFocused();
  await page.setViewportSize({width:1550,height:650});
  await expect(button).toBeVisible();
  const current=liveTab(page,'left').getByRole('tab');
  await current.focus();
  await page.setViewportSize({width:680,height:650});
  await expect(shelf(page)).toHaveAttribute('data-place','local');
  await expect(current).toBeFocused();
});

async function holdFailedImport(page:Page) {
  await page.evaluate(()=>{
    const state=Object.assign(window,{lateImportReads:0});
    // oxlint-disable-next-line typescript/unbound-method -- Apply with the original File receiver.
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=async function(){
      if(this.name!=='late.md'||++state.lateImportReads>1) return read.call(this);
      await new Promise<void>(release=>Object.assign(window,{failLateImport:release}));
      throw new Error('fixture read failure');
    };
  });
  await page.locator('input[data-open-files]').setInputFiles({
    name:'late.md',mimeType:'text/markdown',buffer:Buffer.from('# late'),
  });
  await page.waitForFunction(()=>'failLateImport' in window);
  return ()=>page.evaluate(()=>(window as unknown as {failLateImport:()=>void}).failLateImport());
}

test('窗06 · 迟到的失败导入使单项变列表，键盘仍能只返回原稿导出',async({page})=>{
  await start(page,sample());
  const id=await holdExport(page,'epub');
  const fail=await holdFailedImport(page);
  const single=shelf(page).getByRole('button',{name:/返回导出.*a\.md/});
  await single.focus();
  await expect(single).toBeFocused();
  await fail();
  const menu=shelf(page).getByRole('button',{name:/可继续的任务.*2/});
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded','false');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem',{name:/返回导入结果.*late\.md.*失败/})).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem',{name:/返回导出.*a\.md/})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(output(page).getByLabel('导出格式')).toHaveValue('epub');
  expect(id).toBeTruthy();
  expect(await output(page).locator('[data-export-task]').getAttribute('data-export-task')).toBe(id);
  await expect(output(page)).toContainText('a.md');
  await expect(output(page).locator('[data-output-back]')).toBeFocused();
  await page.keyboard.press('Escape');
  const remaining=shelf(page).getByRole('button',{name:/返回导入结果.*late\.md/});
  await expect(remaining).toBeVisible();
  await expect(remaining).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog',{name:'导入结果'})).toContainText('late.md');
});

for (const delayed of [false,true]) test('窗06 · 迟到的失败导入不抢已转回正文的焦点和反选'+(delayed?' · 首次选区事件延后':''),async({page})=>{
  await start(page,sample());
  await holdExport(page,'epub');
  const fail=await holdFailedImport(page);
  const single=shelf(page).getByRole('button',{name:/返回导出.*a\.md/});
  await single.focus();
  await expect(single).toBeFocused();
  const probe=delayed?await page.evaluateHandle(()=>{
    // Reproduce a native selection notification queued behind focus work.
    // Keep real keyboard input and let the editor perform its own correction.
    const queue:(()=>void)[]=[];
    const original=window.setTimeout;
    const state={ran:0};
    let focusing=false;
    document.addEventListener('focus',event=>{
      focusing=event.target instanceof Element && event.target.matches('.ProseMirror');
    },true);
    document.addEventListener('focusin',()=>{focusing=false;},true);
    window.setTimeout=new Proxy(original,{
      apply(target,receiver,args){
        const [callback,,...rest]=args;
        if (focusing && typeof callback==='function') {
          queue.push(()=>callback(...rest));
          return 0;
        }
        return Reflect.apply(target,receiver,args);
      },
    });
    const defer=(event:Event)=>event.stopImmediatePropagation();
    window.addEventListener('keydown',event=>{
      if(event.shiftKey && event.key==='Home')document.addEventListener('selectionchange',defer,true);
    },true);
    window.addEventListener('keyup',event=>{
      if(event.key!=='Home')return;
      window.setTimeout=original;
      document.removeEventListener('selectionchange',defer,true);
      state.ran=queue.length;
      queue.splice(0).forEach(run=>run());
    });
    return state;
  }):null;
  await page.locator('.reader-scroll:visible article p').first().click();
  const editor=page.locator('.ProseMirror:visible');
  await expect(editor).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  if(probe){
    expect(await probe.evaluate(state=>state.ran)).toBeGreaterThan(0);
    await probe.dispose();
  }
  const selection=()=>editor.evaluate(el=>{
    const s=getSelection()!;
    return {text:s.toString(),anchor:s.anchorOffset,focus:s.focusOffset,
      inside:el.contains(s.anchorNode)&&el.contains(s.focusNode)};
  });
  const before=await selection();
  expect(before.text).toContain('来自 a 的原句');
  expect(before.inside).toBe(true);
  expect(before.anchor).toBeGreaterThan(before.focus);
  await fail();
  await expect(shelf(page).getByRole('button',{name:/可继续的任务.*2/})).toBeVisible();
  await expect(editor).toBeFocused();
  await expect(liveTab(page)).toHaveAttribute('data-document','a');
  expect(await selection()).toEqual(before);
});

test('23-04/05 · 窄窗选区菜单反向打开，迟到的失败不抢焦点，收起后可单次重试',async({page},info)=>{
  await start(page,{...sample(),settings:{selectionToolbar:true}},480,554);
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  const fail=await holdFailedImport(page);
  const reads=()=>page.evaluate(()=>(window as Window & {lateImportReads?:number}).lateImportReads);
  const reader=page.locator('.reader-scroll:visible');
  await reader.locator('article p').first().evaluate(p=>{
    const node=p.firstChild!;
    getSelection()!.setBaseAndExtent(node,0,node,node.textContent!.length);
  });
  const selection=()=>page.evaluate(()=>getSelection()?.toString());
  const original=await selection();
  expect(original).toContain('来自 a 的原句');
  const tools=page.locator('.selection-bubble:popover-open');
  const more=tools.getByRole('button',{name:'更多选区命令',exact:true});
  const format=tools.getByRole('button',{name:'字符格式',exact:true});
  const menus=tools.locator('.action-menu-popup:popover-open');
  await more.click();
  await format.press('ArrowDown');
  await expect(menus).toHaveCount(2);
  const bold=tools.locator('[aria-label="加粗"]');
  await expect(bold).toBeFocused();
  await fail();
  const notice=page.locator('output.notice');
  await expect(notice).toContainText('失败 1');
  await expect(notice).toBeInViewport({ratio:1});
  await expect(bold).toBeFocused();
  await expect(menus).toHaveCount(2);
  // The late result moves the sentence. The bar and both open menus must follow it.
  await expect.poll(()=>tools.evaluate(bar=>{
    const lines=[...getSelection()!.getRangeAt(0).getClientRects()];
    return [bar,...bar.querySelectorAll('.action-menu-popup:popover-open')].map(layer=>{
      const box=layer.getBoundingClientRect();
      return lines.some(line=>line.left<box.right && box.left<line.right &&
        line.top<box.bottom && box.top<line.bottom);
    });
  })).toEqual([false,false,false]);
  await page.screenshot({path:info.outputPath('failure-menu.png')});
  // A non-interactive notice can have a visible box behind a top-layer menu.
  // Probe the text line at both ends and the centre without clicking through it.
  expect.soft(await notice.evaluate(el=>{
    const box=el.getBoundingClientRect(),previous=el.style.pointerEvents;
    el.style.pointerEvents='auto';
    try {
      return [.2,.5,.8].map(fraction=>{
        const hit=document.elementFromPoint(box.x+box.width*fraction,box.y+box.height/2);
        return hit===el?'notice':hit?.closest('[role=menu],dialog')?.getAttribute('aria-label')??hit?.className;
      });
    } finally { el.style.pointerEvents=previous; }
  })).toEqual(['notice','notice','notice']);
  await expect(notice).toHaveCSS('pointer-events','none');
  await page.keyboard.press('Escape');
  await expect(format).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(bold).toBeFocused();
  await expect(menus).toHaveCount(2);
  await bold.click({trial:true,timeout:1800});
  await page.keyboard.press('Escape');
  await expect(menus).toHaveCount(1);
  await expect(format).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menus).toHaveCount(0);
  await expect(more).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tools).toHaveCount(0);
  await expect(reader).toBeFocused();
  expect(await selection()).toBe(original);
  await expect(notice).toHaveCount(0);
  expect(await reads()).toBe(1);
  if(await shelf(page).getAttribute('data-place')==='local'){
    await maloMenu(page).click();
    await page.getByRole('menuitem',{name:/返回导入结果/}).click();
  }else await shelf(page).getByRole('button',{name:/返回导入结果.*late\.md/}).click();
  const dialog=page.getByRole('dialog',{name:'导入结果'});
  await expect(dialog).toContainText('late.md');
  await expect(dialog).toContainText('失败 1');
  expect(await reads()).toBe(1);
  await dialog.getByRole('button',{name:'仅重试失败项'}).click();
  await expect(dialog).toBeHidden();
  await expect(notice).toContainText('独立副本');
  await expect(notice).not.toContainText(/失败|新增/);
  await expect.poll(async()=>(await readLibrary(page)).imported.filter(doc=>doc.name==='late.md').map(doc=>doc.content)).toEqual(['# late']);
  await expect(shelf(page)).toHaveCount(0);
  expect(await reads()).toBe(2);
});

test('A03 失败项单独重试，查看结果不重读，不再导入同批已成功或略过的文件',async({page})=>{
  await page.addInitScript(()=>{
    const attempts:string[]=[];
    Object.assign(window,{attempts});
    // oxlint-disable-next-line typescript/unbound-method -- Apply with the original File receiver.
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=async function(){
      attempts.push(this.name);
      if (this.name==='retry.md'&&attempts.filter(name=>name===this.name).length===1) throw new Error('fixture');
      return read.call(this);
    };
  });
  await start(page,sample());
  await page.locator('input[data-open-files]').setInputFiles(['good.md','retry.md','skip.pptx'].map(name=>({
    name,mimeType:'text/plain',buffer:Buffer.from('## '+name),
  })));
  const attempts=()=>page.evaluate(()=>(window as Window & {attempts?:string[]}).attempts);
  const back=shelf(page).getByRole('button',{name:/返回导入结果/});
  await back.click();
  const dialog=page.getByRole('dialog',{name:'导入结果'});
  await expect(dialog).toContainText('失败 1');
  const baseline=await attempts();
  await dialog.getByRole('button',{name:'收起',exact:true}).click();
  await back.click();
  expect(await attempts()).toEqual(baseline);
  await dialog.getByRole('button',{name:'仅重试失败项'}).click();
  await expect.poll(attempts).toEqual([...baseline!,'retry.md']);
  await expect.poll(async()=> (await readLibrary(page)).imported.map(doc=>doc.name).slice(4)).toEqual(['good.md','retry.md']);
  await expect(back).toHaveCount(0);
});

test('I03 右栏提问后转到左边，迟到结果只回原回答且不覆盖导出任务',async({page},info)=>{
  const held:Route[]=[];
  await page.route('https://api.deepseek.com/chat/completions',route=>{held.push(route);});
  const state=sample();
  await page.addInitScript(snapshot=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(snapshot)),{
    ...state,tabSession:{left:group('a'),right:group('b')},comparison:{left:'a',right:'b',focus:'left',ratio:50,sync:false,positions:{}},
  });
  await page.setViewportSize({width:1440,height:925});
  await page.goto('/');
  const trigger=pane(page,'right').locator('.ai-document-trigger');
  await trigger.click();
  const panel=page.locator('.ai-document-sidebar[open]');
  await panel.getByRole('button',{name:'配置 AI 服务'}).click();
  const settings=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await settings.getByLabel('AI API 凭据').fill('isolated-placeholder');
  await settings.getByRole('button',{name:'保存并返回'}).click();
  await panel.getByRole('button',{name:'解释全文',exact:true}).click();
  await expect.poll(()=>held.length).toBe(1);
  const content=held[0].request().postDataJSON().messages.at(-1).content;
  expect(content).toContain('来自 b 的原句');
  expect(content).not.toContain('来自 a 的原句');
  await trigger.click();
  await expect(panel).toHaveCount(0);
  await liveTab(page,'left').getByRole('tab').click();
  await holdExport(page,'html');
  await held[0].fulfill({json:{choices:[{message:{role:'assistant',content:'乙稿的第二句。'},finish_reason:'stop'}]}});
  await expect(panel).toHaveCount(0);
  await expect(liveTab(page,'left')).toHaveAttribute('data-joined','true');
  await expect(stage(page)).not.toContainText('乙稿的第二句。');
  await shelf(page).getByRole('button',{name:/可继续的任务.*2/}).click();
  const answer=page.getByRole('menuitem',{name:/返回回答.*右栏.*b.md.*新回答/});
  await expect(answer).toBeVisible();
  await page.screenshot({path:info.outputPath('23-05-answer-output.png')});
  await answer.click();
  await expect(panel.locator('.ai-result')).toContainText('乙稿的第二句。');
  await expect(panel).toContainText('b.md');
  await expect(shelf(page).getByRole('button',{name:/返回导出.*a.md/})).toBeVisible();
  expect(held).toHaveLength(1);
});
