import {test,expect,type Browser,type Page,type TestInfo} from '@playwright/test';
import {createHash} from 'node:crypto';
import {readLibrary} from './support/storage';
import {documentMenu} from './support/malo';
import {group} from './support/malo-window';
import {installNativeSourceMock,type NativeSourceMock} from './support/native-source-mock';

const list=`# 素材清单

城市采录计划　 /　声音档案

| 编号 | 地点 | 片段 | 时长 |
| --- | --- | --- | ---: |
| 01 | 旧车站 | 钟声 | 42 秒 |
| 02 | 旧书市 | 翻页 | 38 秒 |
| 03 | 修琴铺 | 余音 | 55 秒 |
| 04 | 市电车 | 报站 | 28 秒 |
| 05 | 旧渡口 | 解缆 | 39 秒 |
| 06 | 城南巷 | 早餐摊开火 | 23 秒 |
| 07 | 桥下书摊 | 雨声 | 47 秒 |
| 08 | 沿河路 | 自行车铃 | 15 秒 |
| 09 | 路口 | 早班车 | 26 秒 |
| 10 | 河桥 | 列车过桥 | 36 秒 |
| 11 | 车站广场 | 鸽群起飞 | 19 秒 |
| 12 | 候车室 | 检票 | 31 秒 |
| 13 | 站台 | 末班车进站 | 58 秒 |
| 14 | 东站台 | 站台广播 | 33 秒 |
| 15 | 街角面包房 | 卷帘门 | 21 秒 |
| 16 | 旧货摊 | 收音机试音 | 48 秒 |
| 17 | 修表店 | 挂钟报时 | 16 秒 |
| 18 | 东街 | 收摊 | 25 秒 |
| 19 | 钟楼 | 午钟 | 44 秒 |
| 20 | 小剧场 | 开场铃 | 28 秒 |
| 21 | 码头 | 汽笛 | 39 秒 |
| 22 | 东堤 | 风吹芦苇 | 35 秒 |
| 23 | 老桥 | 桥洞回声 | 24 秒 |
| 24 | 河埠头 | 木桨入水 | 32 秒 |
| 25 | 船坞 | 修船 | 40 秒 |
| 26 | 旧渡口 | 靠岸 | 29 秒 |
| 27 | 公园 | 晨练 | 22 秒 |
| 28 | 南市口 | 叫卖声 | 34 秒 |
| 29 | 茶馆 | 打水 | 20 秒 |
| 30 | 戏院 | 开嗓 | 32 秒 |
| 31 | 修琴铺 | 调音 | 43 秒 |
| 32 | 乐器厂 | 木工房 | 31 秒 |
| 33 | 旧书市 | 装订 | 46 秒 |
| 34 | 市图书馆 | 还书 | 19 秒 |
| 35 | 旧车站 | 末班广播 | 52 秒 |
| 36 | 西街 | 风铃 | 18 秒 |
| 37 | 河堤 | 夜雨 | 53 秒 |
| 38 | 东站台 | 告别 | 28 秒 |
| 39 | 林荫道 | 落叶 | 39 秒 |
| 40 | 巷尾 | 小提琴 | 36 秒 |`;

type Request={operation:string;requestId:string;paper:'A4'|'A5'|'Letter';margin:number;landscape:boolean;name:string;content:string};
type Reply={chunks:string[];previewBytes:number};
type Desk = Window & { makePdf:(msg:Request)=>Promise<Reply>;dropChunk?:boolean;outcome?:string };
const task=(page:Page)=>page.getByRole('dialog',{name:'导出文档'});
const action=(page:Page,name:string)=>task(page).getByRole('button',{name,exact:true});
const open=async(page:Page)=>{
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'导出',exact:true}).click();
  await expect(task(page)).toBeVisible();
};
const turn=async(page:Page)=>page.evaluate(()=>new Promise<void>(resolve=>
  requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
async function setup(page:Page,writer:(input:Request)=>Promise<Reply>,source=list){
  await page.setViewportSize({width:1280,height:830});
  await installNativeSourceMock(page);
  await page.exposeFunction('makePdf',writer);
  await page.addInitScript(state=>{
    const listeners=new Set<(event:MessageEvent)=>void>();
    const emit=(data:unknown)=>listeners.forEach(fn=>fn({data} as MessageEvent));
    let sources:NativeSourceMock|undefined;
    const local=window as unknown as Desk;
    Object.assign(window,{chrome:{webview:{
      addEventListener:(_:string,fn:(event:MessageEvent)=>void)=>listeners.add(fn),
      removeEventListener:(_:string,fn:(event:MessageEvent)=>void)=>listeners.delete(fn),
      postMessage:(message:string)=>{
        sources??=window.createNativeSourceMock({emit,resolveDocument:()=>null});window.__nativeSourceMock=sources;
        if(sources.handle(message)||!message.startsWith('file:'))return;
        const request=JSON.parse(message.slice(5)) as Request;
        if(!['preview-pdf','export-pdf'].includes(request.operation))return;
        const preview=request.operation==='preview-pdf',id=request.requestId;
        void local.makePdf(request).then(({chunks,previewBytes})=>{
          let offset=0;
          for(const base64 of chunks){
            if(!local.dropChunk || offset)emit({type:'pdf-preview-chunk',requestId:id,base64,offset});
            offset+=atob(base64).length;
          }
          emit(local.outcome? {type:'file-result',requestId:id,ok:false,error:{
            code:'export-commit-unknown',outputOutcome:local.outcome,outputPath:'D:/output.pdf',recoveryPath:'D:/output-copy.pdf',
          }} : {type:'file-result',requestId:id,ok:true,result:{filePath:preview?'':'D:/output.pdf',content:'',previewBytes}});
        });
      },
    }}});
    localStorage.setItem('luna-md-reader-v1',JSON.stringify(state));
  },{activeId:'a',settings:{theme:'dark',followSystemTheme:false},tabSession:{left:group('a','b','c','d')},imported:['清单.md','剪辑.md','旧车站.md','书市.md'].map((name,i)=>({
    id:'abcd'[i],name,origin:'本地导入',group:'记录',addedAt:i+1,content:i?'# 剪辑':'# 保存的原稿',...(i?{}:{draft:source}),
  }))});
  page.on('pageerror',err=>{throw err;});
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await open(page);
}

async function setupPdf(page:Page,browser:Browser,info:TestInfo,draft=list){
  const generated:{operation:string;name:string;source:string;pages:string[]}[]=[];
  const render=await browser.newPage({javaScriptEnabled:false});
  await render.route('**/*',route=>route.abort());
  const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
  await setup(page,async request=>{
    const {operation,name,content,margin,paper,landscape}=request;
    await render.setContent(content);
    await render.evaluate(()=>document.fonts.ready);
    const mm=margin+'mm';
    const ordinal=generated.filter(result=>result.operation===operation).length+1;
    const bytes=await render.pdf({path:info.outputPath(operation+(ordinal>1?'-'+ordinal:'')+'.pdf'),format:paper,landscape,printBackground:true,
      margin:{left:mm,right:mm,top:mm,bottom:mm},preferCSSPageSize:true});
    const job=pdf.getDocument({data:new Uint8Array(bytes),useSystemFonts:false});
    const doc=await job.promise,pages:string[]=[];
    for(let i=1;i<=doc.numPages;i++){
      const sheet=await doc.getPage(i);
      const content=await sheet.getTextContent();
      pages.push(content.items.map(item=>'str' in item?item.str:'').join('').replace(/\s+/g,''));
    }
    await job.destroy();
    generated.push({operation,name,source:createHash('sha256').update(content).digest('hex'),pages});
    const chunks:string[]=[];
    if(operation==='preview-pdf')for(let i=0;i<bytes.length;i+=16384)chunks.push(bytes.subarray(i,i+16384).toString('base64'));
    return {chunks,previewBytes:bytes.length};
  },draft);
  return {render,generated};
}

test('21-03／04 · 直出和分页预览基于同一份排版，真 PDF 翻页、断行、缩放、关闭和窄窗',async({page,browser},info)=>{
  const {render,generated}=await setupPdf(page,browser,info);
  const dialog=task(page);
  await expect(dialog.locator('.export-document')).toContainText('含未保存修改');
  await expect(dialog.locator('.output-range-summary')).toContainText('40 条');
  await expect(dialog.getByLabel('纸张示意，非实际分页')).toBeVisible();
  await action(page,'更多设置').click();
  await dialog.getByLabel('文件名',{exact:true}).fill('素材清单');
  await dialog.getByLabel('页脚',{exact:true}).fill('城市采录计划');
  await action(page,'更多设置').click();
  await page.screenshot({path:info.outputPath('21-03.png')});
  await action(page,'分页预览').click();
  const preview=dialog.locator('.output-pages');
  await expect(preview.locator('img').first()).toBeVisible({timeout:12000});
  expect(generated[0].pages).toHaveLength(2);
  const sheets=preview.locator('[data-sheet]');
  await expect(sheets).toHaveCount(2);
  const viewport=preview.locator('.output-page-scroll');
  await expect.poll(()=>viewport.evaluate(el=>{
    const page=el.querySelector('[data-sheet]')!.getBoundingClientRect();
    const frame=el.getBoundingClientRect();
    return Math.abs((page.left+page.right-frame.left-frame.right)/2);
  })).toBeLessThan(1);
  const key=()=>dialog.locator('.export-document').getAttribute('data-export-snapshot');
  const before=await key();
  await expect(action(page,'上一页')).toBeDisabled();
  await action(page,'下一页').click();
  await expect(action(page,'下一页')).toBeDisabled();
  await action(page,'缩小预览').click();
  await expect(dialog.getByLabel('预览缩放')).toHaveValue('100');
  await action(page,'放大预览').click();
  await action(page,'上一页').click();
  await expect(action(page,'上一页')).toBeDisabled();
  await preview.locator('.output-page-scroll').evaluate(el=>{el.scrollTop=el.querySelector('section')!.offsetHeight+22-el.clientHeight*.5;});
  await turn(page);
  await page.screenshot({path:info.outputPath('21-01.png')});
  expect(await key()).toBe(before);
  await page.setViewportSize({width:480,height:360});
  await expect(action(page,'导出 PDF')).toBeInViewport();
  await expect(action(page,'关闭预览')).toBeInViewport();
  await expect(preview).toBeVisible();
  await page.screenshot({path:info.outputPath('21-04.png')});
  await action(page,'关闭预览').click();
  await expect(preview).toHaveCount(0);
  await action(page,'导出 PDF').click();
  await expect(dialog.locator('.export-result')).toContainText('导出完成');
  expect(generated.map(output=>output.operation)).toEqual(['preview-pdf','export-pdf']);
  expect(generated[1].name).toBe('素材清单.pdf');
  expect(generated[1].source).toBe(generated[0].source);
  expect(generated[1].pages).toEqual(generated[0].pages);
  expect((await readLibrary(page)).imported[0].draft).toBe(list);
  const [first,second]=generated[0].pages;
  for(const body of [first,second]) {
    expect(body).toContain('编号地点片段时长');
    expect(body).toContain('城市采录计划');
  }
  expect(first).toContain('22东堤风吹芦苇35秒');
  expect(first).not.toContain('23老桥桥洞回声');
  expect(first).not.toContain('续表');
  expect(second).toContain('素材清单·续表');
  expect(second).toContain('23老桥桥洞回声24秒');
  await render.close();
});

test('21-01／04 · 本章长表和下级长段逐页一致，改参数或改选章节不残留旧预览',async({page,browser},info)=>{
  const marks=Array.from({length:116},(_,i)=>'S'+String(i+1).padStart(3,'0'));
  const paragraph=marks.map(mark=>mark+'傍晚沿河录音，远处传来北岸的最后一班渡船声。').join('');
  const draft=['# 城市档案','未选前言','#'+list,'### 录音手记',paragraph,'## 素材清单','次日采访及后记'].join('\n\n');
  const {render,generated}=await setupPdf(page,browser,info,draft);
  try {
    const dialog=task(page), scope=dialog.getByLabel('导出范围',{exact:true});
    const chapter=dialog.getByLabel('选择章节'), card=dialog.locator('.export-document');
    await scope.selectOption('chapter');
    await chapter.selectOption('1');
    await expect(card).toContainText('素材清单');
    await expect(card).toContainText('含未保存修改');
    await action(page,'分页预览').click();
    await expect(dialog.locator('.output-pages img').first()).toBeVisible({timeout:12000});
    await expect(card).toHaveAttribute('data-export-state','prepared');
    await action(page,'导出 PDF').click();
    await expect(dialog.locator('.export-result')).toContainText('导出完成');
    expect(generated.map(result=>result.operation)).toEqual(['preview-pdf','export-pdf']);
    const [preview,output]=generated;
    expect(output.source).toEqual(preview.source);
    expect(output.pages).toEqual(preview.pages);
    const text=output.pages.join('');
    expect(text).not.toMatch(/未选前言|未选后记|次日采访|保存的原稿|剪辑/);
    expect(text).toContain('录音手记');
    expect(text.match(/S\d{3}/g)).toEqual(marks);
    expect(output.pages.filter(sheet=>/S\d{3}/.test(sheet)).length).toBeGreaterThan(1);
    const tablePages=output.pages.filter(sheet=>sheet.includes('编号地点片段时长'));
    expect(tablePages.length).toBeGreaterThan(1);
    for (const row of list.split('\n').filter(line=>/^\| \d/.test(line))){
      expect(tablePages.join('')).toContain(row.replace(/[|\s]/g,''));
    }
    await dialog.getByLabel('纸张',{exact:true}).selectOption('A5');
    await expect(card).toHaveAttribute('data-export-state','new');
    await expect(dialog.locator('.output-pages')).toHaveCount(0);
    await expect(chapter).toHaveValue('1');
    const firstTask=await card.getAttribute('data-export-task');
    await chapter.selectOption('3');
    await expect(chapter).toHaveValue('3');
    await expect(card).not.toHaveAttribute('data-export-task',firstTask!);
    await expect(card).toHaveAttribute('data-export-state','new');
    await expect(dialog.getByLabel('纸张',{exact:true})).toHaveValue('A5');
    await page.screenshot({path:info.outputPath('second-chapter.png'),animations:'disabled'});
    expect(generated).toHaveLength(2);
    await action(page,'导出 PDF').click();
    await expect(dialog.locator('.export-result')).toContainText('导出完成');
    expect(generated).toHaveLength(3);
    const second=generated[2].pages.join('');
    expect(second).toContain('次日采访及后记');
    expect(second).not.toMatch(/未选前言|录音手记|S\d{3}|风吹芦苇|桥洞回声/);
    expect((await readLibrary(page)).imported[0].draft).toBe(draft);
  } finally { await render.close(); }
});

test('21-08／09 · 缺块不显示预览，写出不明前不重发，改参数后废弃上次准备',async({page})=>{
  const received:Request[]=[];
  await setup(page,async input=>{
    received.push(input);
    return {chunks:['JVBERi0=','MQ=='],previewBytes:6};
  },'# 独立文稿\n\n只写入工作中的内容。');
  await page.evaluate(()=>{(window as unknown as Desk).dropChunk=true;});
  await action(page,'分页预览').click();
  await expect(task(page).locator('.export-result')).toContainText('分页预览无法完整载入');
  await expect(task(page).locator('.output-pages')).toHaveCount(0);
  await action(page,'横向').click();
  await task(page).getByLabel('纸张',{exact:true}).selectOption('A5');
  await expect(task(page).locator('.export-document')).toHaveAttribute('data-export-state','new');
  await page.evaluate(()=>{(window as unknown as Desk).outcome='unknown';});
  await action(page,'导出 PDF').click();
  await expect(action(page,'导出 PDF')).toBeDisabled();
  await expect(task(page).locator('.export-result')).toContainText('无法确认导出是否已写入');
  await expect(task(page).locator('.export-destination')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(task(page)).toBeVisible();
  await action(page,'已核对目标与副本，允许再次导出').click();
  await expect(action(page,'导出 PDF')).toBeEnabled();
  expect(received.map(msg=>msg.operation)).toEqual(['preview-pdf','export-pdf']);
  expect(received[1].content).toContain('@page{size:A5 landscape');
});


test('21-01 · 改为本章时只送本章和下级，换到批注时不继承正文授权',async({page})=>{
  const sent:Request[]=[];
  const source=['# 总题','未选的前言','## 站台的钟','雨后','### 候车室','末班车','## 下一节','不应送出'].join('\n\n');
  await setup(page,async input=>{sent.push(input);return {chunks:[],previewBytes:0};},source);
  const dialog=task(page);
  const scope=dialog.getByLabel('导出范围',{exact:true});
  await scope.selectOption('chapter');
  await expect(action(page,'导出 PDF')).toBeDisabled();
  await dialog.getByLabel('选择章节').selectOption('1');
  await expect(dialog.locator('.export-document')).toContainText('站台的钟');
  await expect(dialog.locator('.export-document')).toContainText('含未保存修改');
  await action(page,'导出 PDF').click();
  await expect(dialog.locator('.export-result')).toContainText('导出完成');
  expect(sent).toHaveLength(1);
  expect(sent[0].content).toContain('末班车');
  expect(sent[0].content).not.toMatch(/未选的前言|下一节|不应送出/);
  const format=dialog.getByLabel('导出格式',{exact:true});
  await format.selectOption('markdown');
  await scope.selectOption('annotations');
  await expect(format).toHaveValue('excerpts');
  await expect(dialog.locator('.export-format-note').first()).toContainText('没有可导出');
  await scope.selectOption('document');
  await expect(format).toHaveValue('markdown');
  expect((await readLibrary(page)).imported[0].draft).toBe(source);
});

