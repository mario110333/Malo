import { expect, test, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';
import { resolve } from 'node:path';
import { compareWith, documentMenu, pane } from './support/malo';
import { group, sample, start } from './support/malo-window';

const table = [
  '| 片段 | 时长 | 采录位置 | 采录时间 | 内容摘记 | 文件名 | 采样率 | 声道 |',
  '| :--- | ---: | --- | --- | --- | --- | --- | --- |',
  '| 钟声 | 42 秒 | 候车室 | 06:00:00 | 钟摆轻响，整点报时 | bell_01.wav | 48 kHz | 立体声 |',
  '| 翻页 | 38 秒 | 售票窗 | 06:01:12 | 旧时刻表翻到末页 | page_02.wav | 48 kHz | 立体声 |',
  '| 余音 | 55 秒 | 东站台 | 06:03:20 | 回声沿雨棚渐远 | tail_03.wav | 48 kHz | 立体声 |',
].join('\n');
const article = [
  '---\n旧站口述记录　 ·　第四章　 ·　录音整理稿\n---',
  '# 站台的钟',
  '清晨六点，钟声在空荡的候车室里回响。翻开那本旧时刻表，纸页也跟着响了一声。[^1]',
  '> “从前要等最后一声钟响过去，才念下一班车的去向。”　—— 老站长口述',
  '## 素材清单',table,
  '```python\nclips = [42, 38, 55]\nduration = sum(clips)  # 135 s\n```',
  '根据[采录说明](#雨棚下的尾音)，三段录音的总时长为 $T = 42 + 38 + 55 = 135\\,\\mathrm{s}$ 。',
  '## 雨棚下的尾音','第三段录音里没有人说话。车轮声消失以后，雨棚底下还留着一层极轻的回声。',
  ...['NOTE','TIP','IMPORTANT','WARNING','CAUTION'].map(label=>'> [!'+label+']\n> 请核对采录时间。'),
  '- [x] 已核对采录时间\n- [ ] 补录广播结束后的环境声',
  '- 候车室\n  - 保留钟摆报时前轻轻的一响。',
  'https://example.invalid/'+'long'.repeat(60),
  '第 2 处提到时刻表。[^1]',
  '雨棚。\n\n'.repeat(45),
  '[^1]: 这本时刻表由老站长保管，书脊上还留着铅笔写的日期。',
].join('\n\n');

async function scene(page:Page, content:string,theme='light') {
  const base = sample();
  const names = ['旧站口述记录.md','末班司机访谈.md','车站广播摘录.md','街区采录手记.md'];
  base.imported.forEach((d,i)=>d.name=names[i]);
  base.imported[0].content=content;
  await start(page,{...base, settings:{theme, followSystemTheme:false},panels:{width:220}},1152,818);
  await expect(page.locator('article.markdown-body:visible')).toHaveCount(1);
}

async function usePageClipboard(page:Page) {
  await page.addInitScript(()=>{
    const copied:string[]=[];
    Object.defineProperty(navigator,'clipboard',{value:{
      write:async(items:ClipboardItem[])=>{for(const item of items)copied.push(await (await item.getType('text/plain')).text());},
      writeText:async(text:string)=>{copied.push(text);},readText:async()=>copied.at(-1)??'',
    }});
  });
}

for (const theme of ['light','dark']) test('09-01..04 · 复杂正文、整表、源文与公式 · '+theme, async ({page},info)=>{
  await usePageClipboard(page);
  await scene(page,article,theme);
  const root = page.locator('article.markdown-body:visible');
  const heading = root.getByRole('heading',{name:'站台的钟'});
  await expect(heading).toBeVisible();
  await expect(root.locator('.markdown-alert')).toHaveCount(5);
  const quote = root.locator('blockquote:has(cite) p');
  expect(await quote.textContent()).toBe('“从前要等最后一声钟响过去，才念下一班车的去向。”　—— 老站长口述');
  await expect(quote.locator('cite')).toHaveText('—— 老站长口述');
  await expect(root.locator('.task-checkbox:disabled')).toHaveCount(2);
  const scroll = root.locator('.malo-table-scroll');
  await expect(scroll).toBeVisible();
  await expect(root.locator('.malo-object-line [data-symbol=objectCopy]')).toHaveCount(2);
  await page.mouse.move(2,2);
  await page.evaluate(()=>document.fonts.ready);
  const hint=()=>scroll.evaluate(el=>getComputedStyle(el,'::after').backgroundImage);
  if(await page.evaluate(()=>CSS.supports('container-type:scroll-state'))){
    await expect.poll(hint).toContain('to right');
    await scroll.evaluate(el=>{el.scrollLeft=el.scrollWidth;});
    await expect.poll(hint).toContain('to left');
    await scroll.evaluate(el=>{el.scrollLeft=0;});
    await expect.poll(hint).toContain('to right');
  }
  await page.screenshot({path:info.outputPath('09-01-'+theme+'.png')});
  const infoButton=root.getByRole('button',{name:'文档信息'});
  await infoButton.click();
  await expect(root.locator('.front-matter')).toBeVisible();
  await expect(root.locator('.front-matter')).toContainText('录音整理稿');
  await infoButton.click();
  await expect(root.locator('.front-matter')).toBeHidden();
  await root.getByRole('button',{name:'复制整表'}).click();
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toContain('钟声\t42 秒');
  const copy = await page.evaluate(()=>navigator.clipboard.readText());
  expect(copy.split(/\r?\n/).slice(1).reduce((sum,row)=>sum+parseInt(row.split('\t')[1]),0)).toBe(135);
  expect(copy).not.toMatch(/复制|回到引文|展开|更多操作|已复制/);
  const more=root.getByRole('button',{name:'表格更多操作'});
  await more.press('ArrowDown');
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem',{name:'AI 解释'})).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  const view=page.getByRole('dialog',{name:'表格源码'});
  await expect(view.locator('pre')).toHaveText(table);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await scroll.evaluate(el=>{el.scrollLeft=300;});
  expect(await scroll.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  expect(await root.evaluate(el=>el.closest('.reader-scroll')!.scrollWidth-el.closest('.reader-scroll')!.clientWidth)).toBeLessThanOrEqual(1);
  const expand = root.getByRole('button',{name:'展开表格'});
  await expand.click();
  const large=page.locator('.media-viewer');
  await expect(large.getByRole('cell',{name:'55 秒'})).toBeVisible();
  await page.screenshot({path:info.outputPath('09-03-'+theme+'.png')});
  await page.keyboard.press('Escape');
  await expect(expand).toBeFocused();
  expect(await scroll.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  await root.locator('.reader-math-object').click();
  const formula=page.getByRole('dialog',{name:'公式源文'});
  await expect(formula.locator('pre')).toHaveText('T = 42 + 38 + 55 = 135\\,\\mathrm{s}');
  await formula.getByRole('button',{name:'复制公式源文'}).click();
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('T = 42 + 38 + 55 = 135\\,\\mathrm{s}');
  await page.keyboard.press('Escape');
  await expect(root.locator('pre .hljs-number').first()).toHaveText('42');
  await expect(page.locator('.ProseMirror:visible')).toHaveCount(0);
});

test('读06–08 窄右栏的宽表、代码与公式复制不串栏，流程图按需加载，缺图不挡查看和回程',async({page})=>{
  await usePageClipboard(page);
  const clipboard=()=>page.evaluate(()=>navigator.clipboard.readText());
  await page.route('**/missing-local.png',route=>route.abort());
  page.on('pageerror',error=>{throw error});
  const png=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=180;canvas.height=96;
    const ctx=canvas.getContext('2d')!;ctx.fillStyle='teal';ctx.fillRect(0,0,180,96);return canvas.toDataURL();
  });
  const code='def clips():\n\treturn 135  # '+'长行保留'.repeat(24)+'\n';
  const rightSource=['# 样稿',table,'~~~python\n'+code+'~~~','本次录音 $T=135$。',
    '以下是录音核对记录。\n\n'.repeat(35),'~~~mermaid\ngraph LR\nA-->B\n~~~',
    '![待修复](missing-local.png)','![站台标记]('+png+')','读到这里仍可继续。','后文。\n\n'.repeat(20)].join('\n\n');
  const leftSource=['# 样稿',table.replace('钟声','左栏内容'),'~~~python\nreturn 999\n~~~','另一次录音 $T=999$。'].join('\n\n');
  const imported=[leftSource,rightSource].map((content,i)=>({id:i?'b':'a',name:'样稿.md',content,origin:'本地导入',addedAt:i+1}));
  await page.setViewportSize({width:940,height:600});
  // 图表用无同源权限的沙箱 iframe，样稿只放入顶层页面。
  await page.addInitScript(state=>{
    if(window===window.top)localStorage.setItem('luna-md-reader-v1',JSON.stringify(state));
  },{activeId:'a',imported,comparison:{left:'a',right:'b',focus:'left',ratio:52,sync:false,positions:{}},
    tabSession:{left:group('a'),right:group('b')}});
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.evaluate(()=>document.fonts.ready);
  const right=pane(page,'right'),left=pane(page,'left'),root=right.locator('article.markdown-body:visible');
  const wide=root.locator('.malo-table-scroll'),diagram=root.locator('.mermaid-block');
  const checkBounds=async()=>{
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    expect(await right.locator('.reader-scroll').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    const find=right.locator('[data-find-side=right]');
    await expect(find).toBeInViewport({ratio:1});
    expect(await find.evaluate(el=>{
      const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })).toBe(true);
  };
  await expect(wide).toBeVisible();
  expect((await right.boundingBox())!.width).toBeLessThan(470);
  await wide.evaluate(el=>{el.scrollLeft=el.scrollWidth;});
  await expect.poll(()=>wide.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  expect(await left.locator('.malo-table-scroll').evaluate(el=>el.scrollLeft)).toBe(0);
  await checkBounds();
  await root.getByRole('button',{name:'复制整表'}).click();
  const cells=table.split('\n').filter((_,i)=>i!==1).map(s=>s.slice(1,-1).trim().split(' | ').join('\t'));
  await expect.poll(clipboard).toBe(cells.join('\n'));
  const expand=root.getByRole('button',{name:'展开表格'});
  await expand.click();
  await expect(page.locator('.media-viewer').getByRole('cell',{name:'钟声'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(expand).toBeFocused();
  expect(await wide.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  await root.getByRole('button',{name:'复制代码',exact:true}).first().click();
  await expect.poll(clipboard).toBe(code);
  await root.locator('.reader-math-object').click();
  await page.getByRole('button',{name:'复制公式源文'}).click();
  await expect.poll(clipboard).toBe('T=135');
  await page.keyboard.press('Escape');
  await expect(diagram).toHaveCount(1);
  const pending=await diagram.evaluate(el=>({
    distance:el.getBoundingClientRect().top-el.closest('.reader-scroll')!.getBoundingClientRect().bottom,
    state:el.getAttribute('data-diagram-state'),
  }));
  expect(pending.distance).toBeGreaterThan(400);
  expect(pending.state,'流程图在读写视口下方 '+Math.floor(pending.distance)+' px').toBeNull();
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram).toHaveAttribute('data-diagram-state','ready',{timeout:12000});
  await expect(root.locator('.image-failure-actions')).toContainText('图片未能加载');
  const image=root.locator('img[alt="站台标记"]'),scroller=right.locator('.reader-scroll');
  await image.scrollIntoViewIfNeeded();await image.focus();
  const before=await scroller.evaluate(el=>el.scrollTop);
  await image.press('Enter');
  const viewer=page.getByRole('dialog',{name:'图片查看'});
  await expect(viewer.locator('img')).toBeVisible();
  await viewer.press('Escape');
  await expect(image).toBeFocused();
  expect(await scroller.evaluate(el=>el.scrollTop)).toBeCloseTo(before,0);
  await expect(root.getByText('读到这里仍可继续。')).toBeInViewport();
  await checkBounds();
  const stored=(await readLibrary(page)).imported;
  expect(stored.map(doc=>[doc.id,doc.content,doc.draft??doc.content])).toEqual(imported.map(doc=>[doc.id,doc.content,doc.content]));
});

test('读06–08 · 组字末键不打开公式、图片、更多操作，也不改变查看器倍率',async({page})=>{
  const pixel = await page.evaluate(()=>document.createElement('canvas').toDataURL());
  await scene(page,[table,'$v=2$','![甲]('+pixel+')'].join('\n\n'));
  const root=page.locator('article.markdown-body:visible');
  const formula=root.locator('.reader-math-object'), image=root.locator('img');
  const menu=root.getByRole('button',{name:'表格更多操作'});
  await image.evaluate(img=>(img as HTMLImageElement).decode());
  for(const flags of [{isComposing:true},{keyCode:229}]){
    await formula.dispatchEvent('keydown',{key:'Enter',...flags});
    await menu.dispatchEvent('keydown',{key:'ArrowDown',...flags});
    await image.dispatchEvent('keydown',{key:' ',...flags});
    await expect(page.locator('.malo-object-source, .media-viewer, .malo-object-menu:popover-open')).toHaveCount(0);
  }
  await menu.press('ArrowDown');
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem',{name:'AI 解释'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await image.press('Enter');
  const viewer=page.getByRole('dialog',{name:'图片查看'});
  const composing={keyCode:229};
  await viewer.dispatchEvent('keydown',{key:'+',...composing});
  await expect(viewer.locator('output')).toHaveText('适应窗口');
  await viewer.press('Escape');
  await formula.press('Enter');
  await expect(page.getByRole('dialog',{name:'公式源文'}).locator('pre')).toHaveText('v=2');
});

test('读06–08 · 无剪贴板接口时保留公式和表格源码供手动复制',async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
  await scene(page,table+'\n\n$v=2$');
  const root=page.locator('article.markdown-body:visible');
  await root.locator('.reader-math-object').press('Enter');
  const formula=page.getByRole('dialog',{name:'公式源文'});
  await formula.getByRole('button',{name:'复制公式源文'}).click();
  await expect(formula).toContainText('复制失败，请手动选择文字。');
  await expect(formula.locator('pre')).toHaveText('v=2');
  await page.keyboard.press('Escape');
  await root.getByRole('button',{name:'展开表格'}).click();
  const viewer=page.getByRole('dialog',{name:'展开表格'});
  await viewer.getByRole('button',{name:'表格更多操作'}).click();
  await viewer.getByRole('menuitem',{name:'查看表格源码'}).click();
  await viewer.getByRole('button',{name:'复制表格源码'}).click();
  await expect(viewer).toContainText('复制失败，请手动选择文字。');
  await expect(viewer.locator('pre')).toHaveText(table);
});

test('53 · 同文两处脚注从第二处回第二处，左右栏各归其位',async({page})=>{
  await scene(page,article);
  await compareWith(page,'a',true);
  for (const [side,occurrence] of [['left',1],['right',0]] as const) {
    const region=pane(page,side);
    const refs=region.locator('.footnote-ref>a');
    const ref=refs.nth(occurrence);
    await ref.click();
    const ret=region.getByRole('link',{name:'回到引文'});
    await expect(ret).toHaveCount(1);
    await expect(ret).toBeInViewport();
    await expect(ret).toHaveAttribute('href','#'+await ref.getAttribute('id'));
    await expect(ret.locator('[data-symbol=backref]')).toBeVisible();
    await ret.click();
    await expect(ref).toBeInViewport();
    await expect(ref).toBeFocused();
    expect(await ret.evaluate(el=>el.parentElement?.textContent)).not.toContain('回到引文');
  }
});

test('09-04 · 图表和语法错误只影响本对象，超长代码保留原文',async({page})=>{
  const fence = 'a'.repeat(100001);
  await scene(page,['# 源文保留','$\\badmacro{7}$','```mermaid\nnot a diagram\n```',
    '```mermaid\n'+'A-->B\n'.repeat(310)+'```','仍能阅读。','```unknown\n'+fence+'\n```'].join('\n\n'));
  const body=page.locator('article.markdown-body:visible');
  await expect(body.locator('.math-error')).toHaveText('\\badmacro{7}');
  await expect(body.locator('.mermaid-block[data-diagram-state=error]')).toHaveCount(2,{timeout:18000});
  await expect(body.locator('.mermaid-source[open]')).toHaveCount(2);
  await expect(body.getByText('仍能阅读。')).toBeVisible();
  const code=body.locator('.language-unknown');
  expect(await code.textContent()).toBe(fence+'\n');
  expect(await code.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
});

test('09-06 · 外链图片在阅读、正文、源码预览与输出中都不联网',async({page})=>{
  const outside:string[]=[];
  await page.route('https://example.invalid/**',route=>{outside.push(route.request().url()); return route.abort();});
  const urls=['https://example.invalid/x','//example.invalid/y','https%3A%2F%2Fexample.invalid%2Fz'];
  const source='正文。\n\n'+urls.map((url,i)=>'![图 '+i+']('+url+')').join('\n\n');
  await scene(page,source);
  const blocked=page.locator('article:visible img[data-image-restricted]');
  await expect(blocked).toHaveCount(3);
  expect(await blocked.evaluateAll(rows=>rows.every(el=>!el.hasAttribute('src')))).toBe(true);
  const notice=page.locator('.document-resource-notice:visible');
  await expect(notice).toContainText('外链图片未读取');
  await expect(notice.getByRole('button',{name:/重试/})).toHaveCount(0);
  for (let i=0;i<3;i++) {
    await notice.getByRole('button',{name:'定位图片'}).click();
    await expect(blocked.nth(i)).toBeFocused();
  }
  await page.locator('article').getByText('正文。').click();
  await expect(page.locator('.ProseMirror img[data-image-restricted]')).toHaveCount(3);
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'Markdown 源码'}).click();
  await page.getByRole('button',{name:'源码预览',exact:true}).click();
  await expect(blocked).toHaveCount(3);
  await expect(page.getByRole('button',{name:'替换图片',exact:true})).toHaveCount(0);
  const failures=await page.evaluate(async({root,source})=>{
    const html=await import(/* @vite-ignore */ root+'/document-export.ts');
    const docx=await import(/* @vite-ignore */ root+'/document-docx.ts');
    const doc={id:'fixture',name:'test.md',content:source,addedAt:0,origin:'本地导入'};
    const options={paper:'A4',margin:20,ignoreMissing:false,fontSize:12};
    return Promise.all([html.portableHtml(doc,options,(s:string)=>s),docx.generateDocx(doc,options)].map(task=>task.then(()=>null,
      (err: {name:string; issues:{locations:{line:number}[]}[]})=>[err.name,err.issues?.map(issue=>issue.locations[0]?.line)])));
  },{root:'/@fs/'+resolve('lib').replaceAll('\\','/'),source});
  expect(failures).toEqual([['MissingExportResources',[3,5,7]],['MissingExportResources',[3,5,7]]]);
  expect(outside).toEqual([]);
});

test('09-02 · 网格与数值上限，行列和对齐只作用于光标所在表格',async({page},info)=>{
  await scene(page,'# 第一张表\n\n正文。');
  await page.locator('article').getByText('正文。').click();
  const editor=page.locator('.ProseMirror:visible');
  await editor.press('Control+End');
  await page.getByRole('button',{name:'插入',exact:true}).click();
  await page.getByRole('button',{name:'插入表格',exact:true}).click();
  const menu=page.locator('.table-picker-menu [popover]:popover-open');
  const rows=menu.getByRole('spinbutton',{name:'表格行数'}),cols=menu.getByRole('spinbutton',{name:'表格列数'});
  await rows.fill('120');
  await cols.fill('31');
  await expect(menu.getByRole('alert')).toBeVisible();
  await expect(menu.getByRole('menuitem',{name:'插入指定表格'})).toBeDisabled();
  await cols.press('Enter');
  await expect(editor.locator('table')).toHaveCount(0);
  await rows.fill('4');
  await cols.fill('3');
  await expect(menu.getByRole('alert')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('09-02.png')});
  await cols.press('Enter');
  await expect(editor.locator('table')).toHaveCount(1);
  await expect(editor.locator('tr')).toHaveCount(4);
  await expect(editor.locator('th')).toHaveCount(3);
  const actions=page.getByRole('button',{name:'表格工具'});
  for(const [name,count] of [['增加列',4],['列居中',4],['删除列',3]] as const){
    await actions.click();
    await page.getByRole('menuitem',{name,exact:true}).click();
    await expect(editor.locator('th')).toHaveCount(count);
    if(name==='列居中')expect(await editor.locator('th').evaluateAll(els=>els.map(el=>getComputedStyle(el).textAlign))).toContain('center');
  }
  await editor.getByText('正文。').click();
  await expect(actions).toHaveCount(0);
});


test('09-02 · 从阅读直接插入超出可视网格的 9 × 11 表格，撤销不留改稿',async({page})=>{
  await scene(page,'# 清单\n\n原句。');
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await page.getByRole('button',{name:'插入',exact:true}).click();
  await page.getByRole('button',{name:'插入表格',exact:true}).click();
  const menu=page.locator('.table-picker-menu [popover]:popover-open');
  await menu.getByRole('spinbutton',{name:'表格行数'}).fill('9');
  await menu.getByRole('spinbutton',{name:'表格列数'}).fill('11');
  await menu.getByRole('menuitem',{name:'插入指定表格'}).click();
  const rows=page.locator('.ProseMirror tr');
  await expect(rows).toHaveCount(9);
  await expect(rows.first().locator('td,th')).toHaveCount(11);
  await page.getByRole('button',{name:'撤销',exact:true}).click();
  await expect(rows).toHaveCount(0);
  await expect.poll(async()=>(await readLibrary(page)).imported[0].draft).toBeUndefined();
});
