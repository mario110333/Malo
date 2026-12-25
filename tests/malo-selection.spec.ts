import {readFile} from 'node:fs/promises';
import {test,expect,type Page, type Locator} from '@playwright/test';
import {start,group} from './support/malo-window';
import {pane} from './support/malo';
import {createTextAnchor} from '../lib/annotations';
import {readLibrary} from './support/storage';

const text='最后一班车';
const content='# 站台的钟\n\n清晨六点，钟声在空荡的候车室里回响。\n\n老站长说，以前总要等钟声落下。\n\n## 站台广播\n\n列车驶过河桥，广播停了。\n\n他说，天一黑，站台上的人都在默默等着最后一班车。\n\n**第一句**和第二句\n\n- 前一班车\n- 这趟列车';
const scene=(page:Page,dual=false,enabled=true)=>start(page,{
  imported:['a','b'].map((id,i)=>({id,name:i?'末班司机访谈.md':'旧站口述记录.md',origin:'本地导入',addedAt:i+1,content})),
  activeId:'a',settings:{selectionToolbar:enabled},panels:{left:true,width:220},
  comparison:dual?{left:'a',right:'b',focus:'left',ratio:50,sync:false,positions:{}}:undefined,
  tabSession:{left:group('a'),right:dual?group('b'):undefined},
},dual?1140:1060,632);
const bubble=(page:Page)=>page.locator('.selection-bubble:popover-open');
const press=(root:Locator,name:string)=>root.getByRole('button',{name,exact:true}).click();
async function select(root:Locator, phrase=text, reverse=false) {
  const block=root.locator('p,li').filter({hasText:phrase}).last();
  await block.scrollIntoViewIfNeeded();
  return block.evaluate((el,{phrase,reverse})=>{
    const node=[...el.childNodes].find(node=>node.textContent?.includes(phrase))!;
    const i=node.textContent!.indexOf(phrase),j=i+phrase.length;
    getSelection()!.setBaseAndExtent(node,reverse?j:i,node,reverse?i:j);
    const rect=getSelection()!.getRangeAt(0).getClientRects()[0];
    return {x:rect.x+4,y:rect.y+6,top:rect.top,bottom:rect.bottom};
  },{phrase,reverse});
}

test('J03 · 跨代码反选说明无法批注，复制与取消保留右栏选区，再选正文只批注右稿',async({page},info)=>{
  const body='起点\n\n~~~js\nlet x = 1\n~~~\n\n终点';
  await start(page,{
    imported:['a','b'].map(id=>({id,name:id+'.md',origin:'本地导入',addedAt:1,content:body})),
    activeId:'a',comparison:{left:'a',right:'b',focus:'left',ratio:70,sync:false,positions:{}},
    tabSession:{left:group('a'),right:group('b')},
  },960,640);
  const left=pane(page,'left'),right=pane(page,'right'),tools=right.locator('.selection-bubble:popover-open');
  await left.locator('article p').first().click();
  const editor=left.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('左侧独立草稿');
  await expect(editor).toContainText('左侧独立草稿');
  const draft=await editor.innerText();
  const original=await right.locator('article.markdown-body').evaluate(el=>{
    let clip='';
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async(value:string)=>{clip=value;},readText:async()=>clip,
    }});
    const [first,last]=el.querySelectorAll('p');
    const selection=getSelection()!;
    selection.setBaseAndExtent(last.firstChild!,2,first.firstChild!,0);
    return selection.toString();
  });
  await expect(tools.getByRole('button',{name:'复制',exact:true})).toBeVisible();
  await expect(tools.getByRole('button',{name:'批注',exact:true})).toHaveCount(0);
  const message=tools.getByRole('status');
  await expect(message).toHaveText('无法准确定位批注，请重选正文',{useInnerText:true});
  await page.screenshot({path:info.outputPath('cross-code.png'),animations:'disabled'});
  await message.click();
  await press(tools,'复制');
  const copied=await page.evaluate(()=>navigator.clipboard.readText());
  expect(copied).toBe(original);
  expect(copied.replace(/\s+/g,'')).toBe('起点letx=1终点');
  await page.keyboard.press('Shift+F10');
  await expect(tools.getByRole('button',{name:'复制',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tools).toHaveCount(0);
  await expect(right.locator('article.markdown-body')).toBeFocused();
  expect(await page.evaluate(()=>[getSelection()?.toString(),getSelection()?.direction])).toEqual([original,'backward']);
  await expect(left).toHaveAttribute('data-active','true');
  expect(await editor.innerText()).toBe(draft);
  expect((await readLibrary(page)).annotations?.length??0).toBe(0);
  await select(right,'终点');
  await expect(message).toHaveCount(0);
  await press(tools,'批注');
  await page.getByRole('textbox',{name:'批注内容'}).fill('只批注这一句');
  await page.getByRole('button',{name:'提交批注'}).click();
  await expect.poll(async()=>(await readLibrary(page)).annotations?.map(a=>[a.documentId,a.anchor.quote])).toEqual([['b','终点']]);
  expect(await editor.innerText()).toBe(draft);
});

for(const [locale,reason,copy] of [
  ['en','Selection too long. Select less text to comment.','Copy'],
  ['zh-TW','選取範圍過長，請分段批註','複製'],
] as const)test('J03 · 窄窗超长选区说明及缩短后恢复 · '+locale,async({page},info)=>{
  const phrase='🐱'+'甲'.repeat(4999);
  await start(page,{activeId:'a',imported:[{id:'a',name:'a.md',origin:'本地导入',addedAt:1,content:phrase}],
    settings:{locale},tabSession:{left:group('a')}},480,360);
  const root=page.locator('article.markdown-body:visible'),tools=bubble(page);
  await select(root,phrase,true);
  const message=tools.getByRole('status');
  await expect(message).toHaveText(reason,{useInnerText:true});
  await expect(tools.getByRole('button',{name:copy,exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('long-selection-'+locale+'.png'),animations:'disabled'});
  expect(await tools.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return rect.left>=0&&rect.top>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight&&el.scrollWidth<=el.clientWidth+1;
  })).toBe(true);
  await select(root,phrase.slice(0,-1));
  await expect(message).toHaveCount(0);
  await expect(tools.getByRole('button',{name:locale==='en'?'Annotations':'批註',exact:true})).toBeVisible();
  expect((await readLibrary(page)).annotations?.length??0).toBe(0);
});

test('J03 · 470 窗口的 20% 右栏仍能从键盘查看原因和复制，浮条避开代码',async({page})=>{
  await start(page,{
    imported:['a','b'].map(id=>({id,name:id+'.md',origin:'本地导入',addedAt:1,content:'开头\n\n`code`\n\n结尾'})),
    activeId:'a',settings:{locale:'en',selectionToolbar:false},
    comparison:{left:'a',right:'b',focus:'left',ratio:80,sync:false,positions:{}},
    tabSession:{left:group('a'),right:group('b')},
  },470,360);
  const right=pane(page,'right'),tools=right.locator('.selection-bubble');
  await right.locator('article code').evaluate(code=>getSelection()!.selectAllChildren(code));
  await expect(tools).toHaveCount(1);
  await expect(tools).toBeHidden();
  await page.keyboard.press('Shift+F10');
  await expect(tools.getByRole('status')).toHaveText('Can’t place a comment',{useInnerText:true});
  await expect(tools.getByRole('button',{name:'Copy',exact:true})).toBeFocused();
  expect(await tools.evaluate(el=>{
    const pane=el.closest('.compare-pane')!.getBoundingClientRect(),bar=el.getBoundingClientRect();
    const selection=getSelection()!.getRangeAt(0).getBoundingClientRect();
    return bar.left>=pane.left&&bar.right<=pane.right&&bar.top>=0&&bar.bottom<=innerHeight&&
      (bar.bottom<=selection.top||bar.top>=selection.bottom);
  })).toBe(true);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('code');
});

for (const mode of ['denied','missing','late'] as const) test('R129 · 选区复制异常保留原句，换稿后不误报 · '+mode, async ({page})=>{
  await page.addInitScript(mode=>{
    Object.defineProperty(navigator, 'clipboard', { configurable:true, value: mode==='missing' ? undefined : {
      writeText: () => new Promise<void>((_resolve,reject)=>{
        const refuse = () => reject(new DOMException('拒绝复制','NotAllowedError'));
        if (mode==='late') Object.assign(window,{refuseCopy:refuse});
        else refuse();
      }),
    }});
  }, mode);
  await start(page,{
    imported:['a','b'].map((id,i)=>({id,name:id+'.md',origin:'本地导入',addedAt:i+1,content})),
    activeId:'a',tabSession:{left:group('a','b')},
  });
  await select(page.locator('article.markdown-body:visible'));
  const error=page.getByText('复制失败，请检查剪贴板权限。',{exact:true});
  await press(bubble(page),'复制');
  if (mode==='late') {
    await page.locator('.malo-tab[data-document=b]').getByRole('tab').click();
    await expect(page.locator('.malo-tab[data-document=b]').getByRole('tab')).toHaveAttribute('aria-selected','true');
    await page.evaluate(async()=>{
      (window as unknown as Window & {refuseCopy:()=>void}).refuseCopy();
      await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    });
    await expect(error).toHaveCount(0);
  } else {
    await expect(error).toBeVisible();
    expect(await page.evaluate(()=>getSelection()?.toString())).toBe(text);
  }
  expect((await readLibrary(page)).imported.every(doc=>doc.draft===undefined && doc.content===content)).toBe(true);
});

const markText = '# 开头\n\n'+Array.from({length:100},(_,i)=>'第 '+i+' 段。').join('\n\n');
const markDoc = (id: string) => ({id,name:id+'.md',addedAt:1,origin:'本地导入',content:markText});
const historical = {id:'legacy',documentId:'a',heading:'旧章',scrollTop:480,percent:15,createdAt:1730000000000,note:'历史备注'};
for (const compare of [false,true]) test('J01 · 旧书签缺少精确位置时提示附近，不改备注与时间 · '+(compare?'双栏':'单栏'),async({page})=>{
  await start(page,{activeId:'a',imported:[markDoc('a'),markDoc('b')],marks:[historical],
    comparison:compare?{left:'a',right:'b',focus:'left',ratio:50,sync:false,positions:{}}:undefined,
    tabSession:{left:group('a'),right:compare?group('b'):undefined}});
  const root=compare?pane(page,'left'):page;
  const tick=root.locator('.malo-mark-ticks button').first();
  await expect(tick).toHaveAccessibleName(/历史备注/);
  await tick.click();
  await expect(page.getByText('书签缺少精确位置，已定位到附近。',{exact:true})).toBeVisible();
  await expect.poll(()=>root.locator('.reader-scroll:visible').first().evaluate(el=>el.scrollTop)).toBe(480);
  expect((await readLibrary(page)).marks).toMatchObject([historical]);
});

test('J01 · 旧面板连点不重复创建，滚动仍能添加，旧同位置书签全部保留',async({page})=>{
  const old = [historical,{...historical,id:'other',note:'另一份备注',createdAt:historical.createdAt+1}];
  await start(page,{activeId:'a',imported:[markDoc('a')],marks:old,panels:{right:true,context:'bookmarks'}});
  const panel=page.locator('#reading-context');
  const add=panel.getByRole('button',{name:'添加书签',exact:true});
  const entries=panel.locator('.bookmark-card textarea');
  await expect(entries.first()).toHaveValue('另一份备注');
  await add.evaluate((el:HTMLButtonElement)=>{el.click();el.click();});
  await expect(entries).toHaveCount(3);
  await add.click();
  await expect(page.getByText('此处已有书签。',{exact:true})).toBeVisible();
  await page.locator('.reader-scroll:visible').first().evaluate(el=>{el.scrollTop=850;});
  await add.click();
  await expect(entries).toHaveCount(4);
  const read = async () => (await readLibrary(page)).marks ?? [];
  await expect.poll(async()=>(await read()).map(mark=>mark.scrollTop).sort((a,b)=>a-b)).toEqual([0,480,480,850]);
  expect(await read()).toEqual(expect.arrayContaining(old.map(mark=>expect.objectContaining(mark))));
});

test('R129 · 阅读态行内代码只改第二处原词，焦点回正文即可直接撤销',async({page})=>{
  const original='甲 原词 丙\n\n乙 原词 丁';
  await start(page,{activeId:'a',imported:['a','b'].map(id=>({id,name:id+'.md',addedAt:1,origin:'本地导入',content:original})),tabSession:{left:group('a','b')}});
  await select(page.locator('article.markdown-body:visible'),'原词',true);
  await press(bubble(page),'更多选区命令');
  await press(bubble(page),'字符格式');
  await bubble(page).getByRole('menuitemcheckbox',{name:'行内代码',exact:true}).click();
  const drafts=async()=>(await readLibrary(page)).imported.map(doc=>doc.draft??doc.content);
  await expect(page.locator('.ProseMirror')).toBeFocused();
  await expect.poll(drafts).toEqual([original.replace('乙 原词','乙 `原词`'),original]);
  await page.keyboard.press('Control+z');
  await expect.poll(drafts).toEqual([original,original]);
});

const repeated = '旧车站的钟已经停了很久，但列车每次经过河桥，站台广播还是准时响起，提醒旅客带好随身行李。';

async function narrowPair(page: Page) {
  const imported = ['记录', '展览'].map((id, index) => ({
    id, name: 'README.md', origin: '本地导入', addedAt: index + 1,
    filePath: 'D:/Review/' + id + '/README.md', fileVersion: 'v1', fileKind: 'markdown',
    content: ['# ' + id, ...Array.from({length: 50}, (_, n) =>
      n === 5 || n === 26 ? repeated : id + '的第 ' + n + ' 段。')].join('\n\n'),
  }));
  await start(page, { imported, activeId: '记录', panels: {left:true,width:230},
    comparison: {left:'记录',right:'展览',focus:'left',ratio:65,sync:false,positions:{}},
    tabSession: {left:group('记录'),right:group('展览')} }, 1140, 680);
  const left = pane(page, 'left'), right = pane(page, 'right');
  await left.locator('article p').first().click();
  const editor = left.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('仅左稿未存');
  await expect(editor).toContainText('仅左稿未存');
  const draft = await editor.innerText();
  const matches = right.locator('article p').filter({hasText:repeated});
  await expect(matches).toHaveCount(2);
  return { left, right, editor, draft, matches };
}

test('12-03 · 左写右读，窄右栏反向拖选多行时浮条不盖选文，Esc 回原选区', async ({page}, info) => {
  const { left, right, editor, draft, matches } = await narrowPair(page);
  const ends = await matches.last().evaluate(el => {
    el.scrollIntoView({block:'center'});
    const range = document.createRange();
    range.selectNodeContents(el.firstChild!);
    const lines = [...range.getClientRects()];
    const a = lines[0], b = lines.at(-1)!;
    return { from: {x:b.right-1,y:b.top+b.height/2}, to: {x:a.left+1,y:a.top+a.height/2} };
  });
  await page.mouse.move(ends.from.x, ends.from.y);
  await page.mouse.down();
  await page.mouse.move(ends.to.x, ends.to.y, {steps:9});
  await page.mouse.up();
  const tools = right.locator('.selection-bubble:popover-open');
  await expect(tools).toBeVisible();
  const geometry = await tools.evaluate(el => {
    const sel = getSelection()!, bar = el.getBoundingClientRect();
    const lines = [...sel.getRangeAt(0).getClientRects()].filter(rect=>rect.width && rect.height);
    const covered = lines.filter(rect => rect.left < bar.right && bar.left < rect.right &&
      rect.top < bar.bottom && bar.top < rect.bottom);
    return { quote:sel.toString(), direction:sel.direction, lines:lines.length, covered:covered.length };
  });
  await page.screenshot({path:info.outputPath('selection.png')});
  expect(geometry).toMatchObject({quote:repeated,direction:'backward'});
  expect(geometry.lines).toBeGreaterThan(1);
  expect(geometry.covered).toBe(0);
  await expect(left).toHaveAttribute('data-active','true');
  await page.keyboard.press('Shift+F10');
  await expect(tools.getByRole('button',{name:'复制',exact:true})).toBeFocused();
  await expect(left).toHaveAttribute('data-active','true');
  await page.keyboard.press('Escape');
  await expect(tools).toHaveCount(0);
  await expect(right.locator('article.markdown-body')).toBeFocused();
  expect(await page.evaluate(() => [getSelection()?.toString(),getSelection()?.direction])).toEqual([repeated,'backward']);
  await expect(left).toHaveAttribute('data-active','true');
  await expect(left).toHaveAttribute('data-editing','true');
  expect(await editor.innerText()).toBe(draft);
});

test('12-01 · 右栏键盘加书签后就地管理，侧栏明确回右栏的第二处原句', async ({page}, info) => {
  const {left, right, editor, draft, matches} = await narrowPair(page);
  await matches.last().evaluate(el=>el.scrollIntoView({block:'start'}));
  const view = right.locator('.compare-scroll');
  const origin = await view.evaluate(el=>el.scrollTop);
  const add = right.getByRole('button',{name:'添加书签',exact:true});
  const manage = right.getByRole('button',{name:'管理此处书签',exact:true});
  await add.press('Enter');
  await expect(manage).toBeFocused();
  await page.keyboard.press('Enter');
  const note = right.getByRole('textbox',{name:'书签备注'});
  await note.fill('第二处广播');
  await note.press('Escape');
  await expect(manage).toBeFocused();
  await expect.poll(async()=>(await readLibrary(page)).marks).toMatchObject([{
    documentId:'展览',note:'第二处广播',sourceLine:55,anchor:{block:27,quote:repeated.slice(0,32)},
  }]);
  await right.locator('article h1').evaluate(el=>el.scrollIntoView({block:'start'}));
  await expect(matches.last()).not.toBeInViewport();
  await page.getByRole('button',{name:'书签与批注',exact:true}).click();
  const notes = page.locator('.malo-notes');
  await press(notes,'书签');
  await notes.getByRole('combobox',{name:'文档范围'}).selectOption('all');
  await expect(notes.locator('.note-row')).toContainText('第二处广播');
  await press(notes,'在右栏定位');
  await expect(matches.last()).toBeInViewport();
  await expect(matches.first()).not.toBeInViewport();
  await expect(right).toHaveAttribute('data-view-id','right');
  await expect(right).toHaveAttribute('data-find-document','展览');
  await expect.poll(()=>view.evaluate((el,y)=>Math.abs(el.scrollTop-y),origin)).toBeLessThan(2);
  await page.screenshot({path:info.outputPath('bookmark.png')});
  await press(notes,'返回资料库');
  await expect(notes).toBeHidden();
  // Adding with a pointer in the reading pane must leave the writer typing.
  await editor.focus();
  await right.locator('article h1').evaluate(el=>el.scrollIntoView({block:'start'}));
  await add.click();
  await expect(manage).toBeVisible();
  await expect(editor).toBeFocused();
  await expect(left).toHaveAttribute('data-active','true');
  await expect(left).toHaveAttribute('data-editing','true');
  expect(await editor.innerText()).toBe(draft);
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='展览')?.draft).toBeUndefined();
});

test('23-04 · 右下选字、更多、格式、逐层返回，B1 反选混合态',async({page},info)=>{
  await scene(page);
  const root=page.locator('article.markdown-body:visible'),tools=bubble(page);
  const r=await select(root,text,true);
  await expect(tools).toBeVisible();
  const box=(await tools.boundingBox())!;
  expect(box.y+box.height).toBeLessThanOrEqual(r.top);
  await page.screenshot({path:info.outputPath('23-04.png')});
  await press(tools,'更多选区命令');
  // The approved character-format drawing already includes its chevron.
  const menu=tools.locator('button[aria-label="字符格式"]');
  await expect(menu.locator('svg')).toHaveCount(2);
  await expect(menu.locator('svg[data-symbol="format"]')).toHaveCount(2);
  await press(tools,'字符格式');
  await expect(tools.locator('.action-menu-popup:popover-open')).toHaveCount(2);
  await expect(tools.locator('[aria-label="行内代码"] svg')).toHaveCount(1);
  for(const count of [1,0]){
    await page.keyboard.press('Escape');
    await expect(tools.locator('.action-menu-popup:popover-open')).toHaveCount(count);
    expect(await page.evaluate(()=>getSelection()?.toString())).toBe(text);
  }
  await page.keyboard.press('Escape');
  await expect(tools).toHaveCount(0);
  expect(await page.evaluate(()=>getSelection()?.direction)).toBe('backward');
  await root.locator('p').filter({hasText:'第一句'}).evaluate(p=>{
    getSelection()!.setBaseAndExtent(p.lastChild!,4,p.querySelector('strong')!.firstChild!,0);
  });
  await expect(page.locator('.visual-format-toolbar [aria-label="加粗"]')).toHaveAttribute('aria-pressed','mixed');
  await press(tools,'更多选区命令');await press(tools,'字符格式');
  await expect(tools.locator('[aria-label="加粗"]')).toHaveAttribute('aria-pressed','mixed');
  await expect(tools.locator('[aria-label="斜体"]')).toHaveAttribute('aria-pressed','false');
});

test('12-03 · 停用浮条，右键与键盘仍可访问右栏选区、查找不换稿',async({page})=>{
  await scene(page,true,false);
  const root=pane(page,'right'),tools=bubble(page);
  const pos=await select(root);
  await expect(tools).toHaveCount(0);
  await page.mouse.click(pos.x,pos.y,{button:'right'});
  await expect(tools).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tools).toHaveCount(0);
  await page.keyboard.press('Shift+F10');
  await expect(tools.getByRole('button',{name:'复制',exact:true})).toBeFocused();
  await press(tools,'更多选区命令');
  await tools.getByRole('menuitem',{name:'查找选中内容'}).click();
  await expect(page.getByRole('textbox',{name:'搜索本文内容'})).toHaveValue(text);
  await expect(page.getByRole('button',{name:'搜索范围'})).toContainText('右栏');
  await expect(pane(page,'left').locator('.compact-find')).toHaveCount(0);
});

test('12-04 · 当前色同色设色不清除，主键与撤销一一对应，设置回到原选区',async({page})=>{
  await scene(page);
  const root=page.locator('article.markdown-body:visible'),tools=bubble(page);
  await select(root,text,true);
  const picker=()=>press(tools,'选择高亮颜色');
  await picker();
  await tools.getByRole('menuitem',{name:'管理批注颜色'}).click();
  await expect(page.locator('.custom-annotation-colors')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tools).toBeVisible();
  expect(await page.evaluate(()=>getSelection()?.direction)).toBe('backward');
  const first=await tools.boundingBox();
  await press(tools,'高亮选中文字');
  await expect(tools.getByRole('button',{name:'取消高亮'})).toBeVisible();
  expect((await tools.boundingBox())!.width).toBe(first!.width);
  await picker();await tools.getByRole('menuitemradio',{name:'黄色'}).click();
  await expect.poll(async()=> (await readLibrary(page)).annotations?.length).toBe(1);
  await press(tools,'取消高亮');
  await expect.poll(async()=> (await readLibrary(page)).annotations?.length).toBe(0);
  await picker();await tools.getByRole('menuitem',{name:'恢复高亮'}).click();
  await expect.poll(async()=> (await readLibrary(page)).annotations?.[0]?.anchor.quote).toBe(text);
});

test('12-05 · 右栏批注、外点保护、暂离、回到未发稿并提交',async({page},info)=>{
  await scene(page,true);
  await select(pane(page,'right'));
  await press(bubble(page),'批注');
  const field=page.getByRole('textbox',{name:'批注内容'});
  const submit=page.getByRole('button',{name:'提交批注'});
  await expect(page.locator('.comment-composer blockquote')).toHaveText(text);
  await expect(submit).toBeDisabled();
  await field.fill('只留下两秒');
  await page.mouse.click(18,42);
  await expect(page.getByRole('button',{name:'继续编辑'})).toBeFocused();
  await page.screenshot({path:info.outputPath('23-04i.png')});
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('只留下两秒');
  await page.getByRole('button',{name:'暂离'}).click();
  expect((await readLibrary(page)).annotations?.length??0).toBe(0);
  await page.getByRole('button',{name:'书签与批注'}).click();
  await page.locator('.notes-list').getByRole('button',{name:'继续编辑'}).click();
  await expect(field).toHaveValue('只留下两秒');
  await submit.click();
  await expect.poll(async()=> (await readLibrary(page)).annotations?.map(item=>[item.documentId,item.note])).toEqual([['b','只留下两秒']]);
  expect((await readLibrary(page)).imported.some(doc=>doc.draft!==undefined)).toBe(false);
  await expect(page.locator('.notes-list')).not.toContainText('未提交');
});
test('12-06 · 点高亮开会话，未发回复暂离，检索已提交回复并确认删除',async({page})=>{
  await scene(page);
  const root=page.locator('article.markdown-body:visible');
  const pos=await select(root);
  await press(bubble(page),'批注');
  await page.getByRole('textbox',{name:'批注内容'}).fill('旧站台');
  await page.getByRole('button',{name:'提交批注'}).click();
  await expect(page.locator('.malo-annotation-pin')).toBeVisible();
  await page.mouse.click(pos.x,pos.y);
  const panel=page.locator('.annotation-panel:visible');
  await expect(panel).toContainText('旧站台');
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  const reply=panel.getByRole('textbox',{name:'回复批注'});
  await reply.fill('再听两秒');
  await page.keyboard.press('Escape');
  const pin=page.locator('.malo-annotation-pin');
  await pin.click();
  await expect(reply).toHaveValue('再听两秒');
  await press(panel,'提交回复');
  await page.getByRole('button',{name:'书签与批注',exact:true}).click();
  await page.getByRole('textbox',{name:'搜索书签与批注'}).fill('两秒');
  await expect(page.locator('.notes-list')).toContainText('再听两秒');
  await press(page.locator('.notes-list'),'查看批注');
  await press(panel,'解决批注');
  await expect(panel).toContainText('已解决');
  await press(panel,'重新打开批注');
  await press(panel,'批注操作');
  await press(panel,'删除批注');
  await expect(page.locator('.delete-annotation .keep-comment')).toBeFocused();
  await expect(page.locator('.delete-annotation')).toContainText('原文会保留');
  await page.keyboard.press('Escape');
  await expect(panel).toContainText('再听两秒');
  await press(panel,'删除批注');
  await page.getByRole('button',{name:'确认删除批注'}).click();
  await expect.poll(async()=>(await readLibrary(page)).annotations?.length).toBe(0);
  await expect(pin).toHaveCount(0);
});

test('R146 · 解决后离开筛选的批注不再进入摘录，重新选择只导出可见勾选项',async({page})=>{
  const content='甲文\n\n乙文\n\n丙文';
  const annotations=['甲','乙','丙'].map((id,index)=>({
    id,documentId:'a',note:id+'批注',kind:'comment',color:'yellow',createdAt:index+1,
    anchor:createTextAnchor(content,index*4,index*4+2),
  }));
  await page.addInitScript(seed=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed)),{
    activeId:'a',tabSession:{left:group('a')},panels:{right:true,context:'annotations'},annotations,
    imported:[{id:'a',name:'记录.md',content,addedAt:1,origin:'本地导入'}],
  });
  await page.goto('/');
  const panel=page.locator('.annotation-panel:visible');
  const card=(id:string)=>panel.locator('[data-annotation-id="'+id+'"]');
  await press(panel,'筛选批注');
  await panel.getByLabel('批注状态').selectOption('open');
  await press(panel,'选择摘录');
  await panel.getByLabel('选择当前结果').check();
  await press(card('甲'),'解决批注');
  await expect(card('甲')).toHaveCount(0);
  await expect(panel.getByRole('button',{name:'导出所选 (2)'})).toBeEnabled();
  await card('丙').getByRole('checkbox').uncheck();
  await press(panel,'导出所选 (1)');
  const pending=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出摘录',exact:true}).click();
  const excerpt=await readFile(await (await pending).path(),'utf8');
  expect(excerpt).toContain('乙批注');
  expect(excerpt).not.toMatch(/甲批注|丙批注/);
  await page.keyboard.press('Escape');
  await panel.getByLabel('批注状态').selectOption('resolved');
  await expect(panel.getByRole('button',{name:'导出所选 (0)'})).toBeDisabled();
  await card('甲').getByRole('checkbox').check();
  await expect(panel.getByRole('button',{name:'导出所选 (1)'})).toBeEnabled();
});

test('R147 · 翻组后清空及复制按钮各自可点，键盘不误触复制',async({page})=>{
  const sentence='正文';
  const annotations=Array.from({length:21},(_,i)=>({
    id:'note'+i,documentId:'a',note:'说明'+i,kind:'comment',color:'yellow',
    anchor:createTextAnchor(sentence,0,sentence.length),createdAt:i+1,
  }));
  await start(page,{activeId:'a',tabSession:{left:group('a')},panels:{right:true,context:'annotations'},annotations,
    imported:[{id:'a',name:'记录.md',content:sentence,addedAt:1,origin:'本地导入'}]},1060,652);
  await page.getByRole('button',{name:'整理已提交批注'}).click();
  const collection=page.locator('.annotation-collection');
  await press(collection,'查找已提交批注');
  await press(collection,'选择当前结果');
  await press(collection,'下一组');
  await press(collection,'上一组');
  await press(collection,'清空选择');
  await expect(collection.getByRole('checkbox',{checked:true})).toHaveCount(0);
  await press(collection,'选择当前结果');
  await page.keyboard.press('Tab');
  await expect(collection.getByRole('button',{name:'清空选择'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(collection.getByRole('button',{name:'复制所选整理 MD (0)'})).toBeDisabled();
});

test('12-07 · 失锚保留原摘，候选不自动提交，可确认第二处并撤销关联',async({page})=>{
  const before='已删去的首段。'+text+'。改稿前的记述。';
  const anchor=createTextAnchor(before,before.indexOf(text),before.indexOf(text)+text.length);
  await start(page,{activeId:'a',imported:[{id:'a',name:'广播.md',origin:'本地导入',addedAt:1,
    content:'# 站台\n\n第一处'+text+'。\n\n第二处'+text+'。'}],tabSession:{left:group('a')},
    annotations:[{documentId:'a',kind:'comment',color:'yellow',anchor,id:'quote',createdAt:1,note:'保留录音'}],
    panels:{right:true,context:'annotations'}});
  const panel=page.locator('.annotation-card:visible');
  await press(panel,'查看候选');
  const options=panel.locator('.annotation-candidate');
  await expect(options).toHaveCount(2);
  await options.last().click();
  expect((await readLibrary(page)).annotations?.[0].anchor).toEqual(anchor);
  await page.getByRole('button',{name:'确认关联'}).click();
  await expect.poll(async()=>(await readLibrary(page)).annotations?.[0].anchor.prefix).toContain('第二处');
  await press(panel,'撤销关联');
  await expect.poll(async()=>(await readLibrary(page)).annotations?.[0].anchor).toEqual(anchor);
  await expect(panel).toContainText('保留录音');
});
test('12-08 · 跨篇摘录只写两条所选已提交记录与出处，排除未发回复和书签',async({page})=>{
  const docs=['a','b','c'].map((id,i)=>({id,name:id+'.md',origin:'本地导入',addedAt:i+1,content:'第'+id+'篇的广播'}));
  const notes=docs.map(({id,content},index)=>({
    documentId:id,id:'note'+index,kind:'comment',color:'yellow',anchor:createTextAnchor(content,0,content.length),
    note:'录音'+id,createdAt:index+1,noteOrigin:index?'ai':'human',
  }));
  await page.addInitScript(seed=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed)),{
    imported:docs,activeId:'a',tabSession:{left:group('a')},annotations:notes,
    marks:[{id:'mark',documentId:'a',heading:'书签标题',note:'不收书签',scrollTop:0,percent:1,createdAt:1}],
    unsubmittedAnnotations:[{documentId:'a',annotationId:'note0',reply:'未发回复',edit:null}],
    panels:{right:true,context:'annotations'},
  });
  await page.goto('/');
  await page.getByRole('button',{name:'整理已提交批注'}).click();
  const box=page.locator('.annotation-collection');
  await box.getByLabel('批注整理查询范围').selectOption('library');
  await press(box,'查找已提交批注');
  await press(box,'选择当前结果');
  await expect(box.locator('input:checked')).toHaveCount(3);
  await press(box,'清空选择');
  await expect(box.locator('input:checked')).toHaveCount(0);
  for(const index of [0,1])await box.getByLabel(new RegExp('note'+index+'$')).check();
  await press(box,'导出所选摘录');
  await expect(page.locator('.export-document')).toContainText('批注摘录 · 2');
  const file=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出 Markdown',exact:true}).click();
  const result=await readFile(await (await file).path(),'utf8');
  for(const expected of ['录音a','录音b','AI 解释（待核）','人工整理','出处'])expect(result).toContain(expected);
  expect(result).not.toMatch(/不收书签|书签标题|未发回复|录音c/);
  expect((await readLibrary(page)).imported).toHaveLength(3);
});

test('17-01 从所选批注加入原句，不发送笔记、回复、书签或第三篇',async({page})=>{
  const docs=['a','b','c'].map((id,i)=>({id,name:id+'.md',origin:'本地导入',addedAt:i+1,content:'第'+id+'篇的广播'}));
  const notes=docs.map(({id,content},index)=>({
    documentId:id,id:'note'+index,kind:'comment',color:'yellow',anchor:createTextAnchor(content,0,content.length),
    note:'录音'+id,createdAt:index+1,noteOrigin:index?'ai':'human',
  }));
  await page.addInitScript(seed=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed)),{
    imported:docs,activeId:'a',tabSession:{left:group('a')},annotations:notes,
    marks:[{id:'mark',documentId:'a',heading:'书签标题',note:'不收书签',scrollTop:0,percent:1,createdAt:1}],
    unsubmittedAnnotations:[{documentId:'a',annotationId:'note0',reply:'未发回复',edit:null}],
    panels:{right:true,context:'annotations'},
  });
  await page.goto('/');
  await page.getByRole('button',{name:'整理已提交批注'}).click();
  const box=page.locator('.annotation-collection');
  await box.getByLabel('批注整理查询范围').selectOption('library');
  await press(box,'查找已提交批注');

  for(const index of [0,1])await box.getByLabel(new RegExp('note'+index+'$')).check();
  await press(box,'问所选原句');
  const material=page.locator('.malo-question .ai-evidence-scope');
  await expect(material.locator('blockquote')).toHaveText(['第a篇的广播','第b篇的广播']);
  await expect(material).not.toContainText(/录音|未发回复|不收书签|第c篇/);
});
