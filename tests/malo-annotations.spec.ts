import {test,expect,type Locator,type Page} from '@playwright/test';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createTextAnchor} from '../lib/annotations';
import {annotationSource,checkedAnnotationRevision,describeAnnotation} from '../lib/annotation-source';
import type {ReaderDocument} from '../lib/documents';
import {readLibrary} from './support/storage';
import {group} from './support/malo-window';
import {focusPane,pane} from './support/malo';
import {clickAction} from './support/actions';

const sentence='末班车于十点进站。';
const other='没有选取的录音。';
const audit='请人工复核到站广播。';
const docs=['东站','西站','访谈'].map((station,index)=>{
  const id=['a','b','c'][index],name=index===2?'校订.md':'记录.md';
  return {id,name,filePath:'D:/Quality/'+station+'/'+name,fileVersion:'v'+id,origin:'本地导入' as const,addedAt:index+1,
    content:index===2?audit:['# '+station,other,...Array.from({length:30},(_,i)=>station+'的第 '+i+' 条转写。'),sentence].join('\n\n')};
});
const press=(root:Page|Locator,name:string)=>root.getByRole('button',{name,exact:true}).click();
const submitted=(page:Page)=>readLibrary(page).then(snapshot=>snapshot.annotations??[]);
const noteFor=async(page:Page,id:string)=>(await submitted(page)).find(note=>note.documentId===id&&note.kind==='comment');

async function add(page:Page,documentId:string,note:string,occurrence?:number) {
  const matches=page.locator('article.markdown-body:visible p').filter({hasText:sentence});
  const p=occurrence===undefined?matches:matches.nth(occurrence);
  await p.scrollIntoViewIfNeeded();
  await p.evaluate(el=>getSelection()!.setBaseAndExtent(el.firstChild!,0,el.firstChild!,el.textContent!.length));
  await press(page.locator('.selection-bubble:popover-open'),'批注');
  await expect(page.locator('.comment-composer blockquote')).toHaveText(sentence);
  await page.getByRole('textbox',{name:'批注内容'}).fill(note);
  await press(page,'提交批注');
  await expect.poll(()=>noteFor(page,documentId)).toMatchObject({note,anchor:{quote:sentence},color:'yellow'});
  return (await noteFor(page,documentId))!;
}

test('R148 · 未加载、版本未知、撤销与 HTML 原件解析变更均不借用同句', () => {
  const text=[sentence,other,sentence].join('\n');
  const doc:ReaderDocument={id:'a',name:'原稿.md',content:text,origin:'本地导入',addedAt:1};
  const raw=createTextAnchor(text,text.lastIndexOf(sentence),text.length);
  const note={id:'item',documentId:'a',kind:'highlight',note:'',createdAt:1,color:'yellow',anchor:annotationSource('a',text)(raw)} as const;
  expect(describeAnnotation(note,doc).availability).toBe('current');
  expect(describeAnnotation(note,{...doc,unloaded:true}).availability).toBe('unknown');
  expect(describeAnnotation(note,{...doc,missing:true}).availability).toBe('missing');
  expect(describeAnnotation({...note,anchor:{...raw,source:'malformed'}},doc).availability).toBe('unknown');
  const changed={...doc,draft:text.replace(other,'仍然保留两次重复句')};
  expect(checkedAnnotationRevision(changed)).toBeNull();
  expect(describeAnnotation(note,changed).availability).toBe('stale');
  expect(describeAnnotation(note,{...changed,draft:text}).availability).toBe('current');
  const source={sourceId:'src',byteVersion:'0'.repeat(64),byteLength:42,resourceId:'resource'};
  const formatSource={schema:1,kind:'html',source,parserVersion:'v1',resources:[]} as const;
  const html:ReaderDocument={...doc,formatSource:{...formatSource,resources:[]}};
  const original={...note,anchor:{...raw,fingerprint:'html-v1:'+source.byteVersion+':v1:'+raw.fingerprint}};
  expect(describeAnnotation(original,html).availability).toBe('current');
  expect(describeAnnotation({...original,anchor:{...original.anchor,start:0}},html).availability).toBe('stale');
  expect(describeAnnotation(original,{...html,formatSource:{...formatSource,resources:[],parserVersion:'v2'}}).availability).toBe('stale');
});

test('R142 R148 · 选区和候选重新关联均保留核实来源，撤销恢复原锚点', async ({page}) => {
  const content='甲 重句 一\n\n乙 重句 二\n\n末尾';
  const source={...docs[0],content};
  const previous='失去的出处 重句 旧段落被删除';
  const lost=annotationSource('a',previous)(createTextAnchor(previous,6,8));
  const note={id:'restore',documentId:'a',kind:'comment',anchor:lost,color:'yellow',note:'原备注',createdAt:1};
  await page.addInitScript(seed=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed)),{
    imported:[source],activeId:'a',tabSession:{left:group('a')},panels:{right:true,context:'annotations'},annotations:[note],
  });
  await page.goto('/');
  const card=page.locator('.annotation-panel:visible [data-annotation-id="restore"]');
  const saved=async()=> (await noteFor(page,'a'))!;
  for(const useSelection of [true,false]){
    await expect(card.locator('.annotation-warning')).toBeVisible();
    if(useSelection){
      await page.locator('article.markdown-body p').nth(1).evaluate(el=>{
        getSelection()!.setBaseAndExtent(el.firstChild!,4,el.firstChild!,2);
        document.dispatchEvent(new Event('selectionchange'));
      });
      await press(card,'用当前选区重新关联');
    }else{
      await press(card,'查看候选');
      await expect(card.locator('.annotation-candidate')).toHaveCount(2);
      await card.locator('.annotation-candidate').last().click();
    }
    await press(page.locator('.comment-guard:visible'),'确认关联');
    await expect.poll(async()=>describeAnnotation(await saved(),source).availability).toBe('current');
    expect((await saved()).anchor.prefix).toContain('乙');
    await press(card,'撤销关联');
    await expect.poll(async()=>(await saved()).anchor).toEqual(lost);
    expect(describeAnnotation(await saved(),source).availability).toBe('stale');
  }
});

test('R148 · 同名稿重句可核实，旧记录、移错位置、改稿和来源删除分别处理', async ({page}) => {
  const content=[sentence,other,sentence].join('\n\n');
  const imported=docs.slice(0,2).map(doc=>({...doc,content}));
  await page.addInitScript(seed=>{
    if(!localStorage.getItem('r148-seeded')){
      localStorage.setItem('r148-seeded','1');
      localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed));
    }
  },{imported,activeId:'a',tabSession:{left:group('a','b')},panels:{left:true,width:245}});
  const loaded=()=>expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  await page.goto('/');
  await loaded();
  const item=await add(page,'a','核对第二处',1);
  const panel=page.locator('.annotation-panel:visible');
  const box=panel.locator('.annotation-collection');
  const card=(note:string)=>box.locator('.annotation-card').filter({hasText:note});
  const search=async()=>{
    if(!await panel.isVisible()){
      if(!await page.locator('.notes-list .note-row').first().isVisible()) await press(page,'书签与批注');
      await page.locator('.notes-list .note-row').filter({hasText:'核对第二处'}).first().click();
      const thread=page.locator('.thread-card:visible');
      await press(thread,'批注操作');
      await press(thread,'本篇批注');
    }
    if(!await box.isVisible()) await press(panel,'整理已提交批注');
    await box.getByLabel('批注整理查询范围').selectOption('library');
    await press(box,'查找已提交批注');
  };
  await search();
  await expect(card('核对第二处').getByRole('button',{name:'回到已核实批注'})).toBeVisible();
  await card('核对第二处').locator('summary').click();
  await expect(card('核对第二处').locator('details')).toContainText('批注版本：body-v1:');
  await expect(card('核对第二处').locator('details')).toContainText('原句位置：rendered-body:'+item.anchor.start+'-');
  const storageUrl='/@fs/'+resolve('lib/reader-storage.ts').replaceAll('\\','/');
  const replace=async(mode:'copies'|'edit')=>{
    await page.evaluate(async ({url,mode})=>{
      const {ReaderStorage}=await import(/* @vite-ignore */url) as typeof import('../lib/reader-storage');
      const storage=new ReaderStorage();
      try{
        const snapshot=await storage.load();
        const actual=snapshot.annotations![0];
        const {quote,prefix,suffix,start,fingerprint,occurrences}=actual.anchor;
        if(mode==='copies'){
          await storage.save({...snapshot,annotations:[actual,
            {...actual,id:'old',note:'旧数据',anchor:{quote,prefix,suffix,start,fingerprint,occurrences}},
            {...actual,id:'wrong',note:'同名移植',documentId:'b'},
            {...actual,id:'moved',note:'篡改位置',anchor:{...actual.anchor,start:0}},
            {...actual,id:'lost',note:'已删除原稿',documentId:'removed'},
          ]});
        }else{
          await storage.save({...snapshot,imported:snapshot.imported.map(doc=>doc.id==='a'?{...doc,draft:doc.content+'\n\n新增末段'}:doc)});
        }
      }finally{storage.close();}
    },{url:storageUrl,mode});
    await page.reload();await loaded();await search();
  };
  await replace('copies');
  await expect(box.getByRole('button',{name:'回到已核实批注'})).toHaveCount(1);
  for(const note of ['旧数据','同名移植','篡改位置'])await expect(card(note)).toContainText('批注来源版本或位置未知');
  await expect(card('已删除原稿')).toContainText('来源缺失，保留原句');
  await expect(card('已删除原稿').locator('button')).toHaveCount(0);
  await box.getByLabel('整理批注状态').selectOption('unlinked');
  await press(box,'查找已提交批注');
  await expect(box.locator('.annotation-card')).toHaveCount(4);
  await replace('edit');
  await expect(card('核对第二处')).toContainText('来源已过期，保留原句');
  await expect(box.getByRole('button',{name:'回到已核实批注'})).toHaveCount(0);
  await box.getByRole('checkbox',{name:'选择整理记录 a '+item.id,exact:true}).check();
  await press(box,'保存为整理笔记');
  await expect(box).toContainText('已创建整理笔记');
  const note=(await readLibrary(page)).imported.find(doc=>doc.name==='批注整理笔记.md')!;
  expect(note.content).toContain('引用已过期');
  expect(note.content).toContain(sentence);
  expect(note.content).not.toMatch(/#malo-evidence|D:\/Quality|新增末段|同名移植/);
});

test('U02 · 只选重句第二处，离线笔记重开后能回到该句', async ({page}) => {
  const doc = { ...docs[0], content: [sentence,other,sentence].join('\n\n') };
  await page.addInitScript(seed => {
    if (!localStorage.getItem('luna-md-reader-v1'))
      localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed));
  }, { imported:[doc], activeId:'a', tabSession:{left:group('a')}, panels:{left:true,width:245} });
  await page.goto('/');
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  const annotation = await add(page,'a','只在第二处核对',1);
  await press(page,'书签与批注');
  await page.locator('.notes-list .note-row').filter({ hasText:'只在第二处核对' }).click();
  const thread = page.locator('.thread-card:visible');
  await press(thread,'批注操作');
  await press(thread,'本篇批注');
  const panel = page.locator('.annotation-panel:visible');
  await press(panel,'整理已提交批注');
  const collection = panel.locator('.annotation-collection');
  await press(collection,'查找已提交批注');
  await expect(collection.getByRole('button',{name:'回到已核实批注'})).toHaveCount(1);
  await collection.getByRole('checkbox',{name:'选择整理记录 a '+annotation.id,exact:true}).check();
  await page.context().setOffline(true);
  try {
    await press(collection,'保存为整理笔记');
    await expect(collection).toContainText('已创建整理笔记');
  } finally { await page.context().setOffline(false); }
  const note = (await readLibrary(page)).imported.find(item=>item.name==='批注整理笔记.md')!;
  expect(note.content).toContain('只在第二处核对');
  expect(note.content).not.toContain(other);
  expect(note.content).not.toContain('D:/Quality/');
  await page.keyboard.press('Escape');
  await press(page,'返回资料库');
  await page.locator('[data-row-key="d:'+note.id+'"]').click();
  const reference = page.getByRole('link',{name:'回到引用位置',exact:true});
  await expect(reference).toBeVisible();
  await expect.poll(async () => (await readLibrary(page)).activeId).toBe(note.id);
  await page.reload();
  await reference.click();
  await expect.poll(() => page.evaluate(() => {
    const selection=getSelection();
    return selection?.anchorNode?.parentElement?.closest('p')===document.querySelectorAll('article.markdown-body p')[2] && selection?.toString();
  })).toBe(sentence);
});

test('U02 · 双栏源码撤销后从批注卡回到第二处，整理笔记重开不改变另一栏',async({page})=>{
  const a={...docs[0],content:[sentence,docs[0].content,...Array(28).fill('末段')].join('\n\n')};
  const b={...docs[1],content:docs[1].content.replace(sentence,'另一栏的读点。')};
  const seed={imported:[a,b],activeId:'a',tabSession:{left:group('a'),right:group('b')},
    comparison:{left:'a',right:'b',sync:false,ratio:50,focus:'left',positions:{}}};
  await page.addInitScript(seed=>{
    if(!localStorage.getItem('test-initialized')){
      localStorage.setItem('test-initialized','1');
      localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed));
    }
  },seed);
  await page.goto('/');
  const ready=()=>expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  const left=pane(page,'left'),right=pane(page,'right');
  const matches=left.locator('article p').filter({hasText:sentence});
  const peer=right.getByText('另一栏的读点。',{exact:true});
  await ready();
  await focusPane(page,'right');
  await peer.scrollIntoViewIfNeeded();
  await focusPane(page,'left');
  const item=await add(page,'a','只在第二处核对',1);
  await page.keyboard.press('Escape');
  await clickAction(page,'源码编辑');
  const editor=left.locator('.cm-content');
  await editor.press('Control+End');
  await page.keyboard.insertText('暂时补字');
  await expect(editor).toContainText('暂时补字');
  await editor.press('Control+z');
  await expect(editor).not.toContainText('暂时补字');
  await press(page,'返回正文');
  await press(page,'书签与批注');
  await page.locator('.notes-list .note-row').filter({hasText:'只在第二处核对'}).click();
  const thread=page.locator('.thread-card:visible');
  await expect(thread).toHaveAttribute('data-annotation-id',item.id);
  await expect(matches.nth(1)).toBeInViewport();
  await press(thread,'批注操作');
  await press(thread,'本篇批注');
  const panel=page.locator('.annotation-panel:visible');
  await press(panel,'整理已提交批注');
  const collection=panel.locator('.annotation-collection');
  await press(collection,'查找已提交批注');
  await expect(collection.getByRole('button',{name:'回到已核实批注'})).toHaveCount(1);
  await collection.getByRole('checkbox',{name:'选择整理记录 a '+item.id,exact:true}).check();
  await press(collection,'保存为整理笔记');
  await expect(collection).toContainText('已创建整理笔记');
  const note=(await readLibrary(page)).imported.find(x=>x.name==='批注整理笔记.md')!;
  await page.keyboard.press('Escape');
  await press(page,'返回资料库');
  await page.locator('[data-row-key="d:'+note.id+'"]').click();
  const link=left.getByRole('link',{name:'回到引用位置',exact:true});
  await expect(link).toHaveAttribute('href',/^#malo-evidence\//);
  await ready();
  await page.reload();
  await ready();
  await link.click();
  await expect(left).toHaveAttribute('data-link-document','a');
  await expect(matches.nth(1)).toBeInViewport();
  await expect.poll(()=>matches.nth(1).evaluate(el=>el.contains(getSelection()?.anchorNode??null)&&getSelection()?.toString())).toBe(sentence);
  await expect(right).toHaveAttribute('data-link-document','b');
  await expect(peer).toBeInViewport();
});

test('查07 · 跨稿批注卡晚于首帧排版，末句仍在视口内', async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  await page.addInitScript(seed=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed)),{
    imported:docs.slice(0,2),activeId:'a',tabSession:{left:group('a','b')},panels:{left:true,width:245},
    annotations:[{id:'late',documentId:'b',kind:'comment',color:'yellow',anchor:createTextAnchor(sentence,0,sentence.length),note:'核对西站',createdAt:1}],
  });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveAccessibleName('东站');
  await press(page,'书签与批注');
  await page.getByLabel('文档范围',{exact:true}).selectOption('all');
  await page.getByRole('button',{name:'批注',exact:true}).click();
  // Hold the original paragraph spacing until the first scroll correction
  // has run, then allow the real thread styles to reflow the document.
  await page.locator('article p').first().evaluate(p=>{
    const style=document.createElement('style');
    style.id='hold-thread-spacing';
    style.textContent='.reader-scroll[data-thread] .markdown-body p{margin:'+getComputedStyle(p).margin+'!important}';
    document.head.append(style);
    const changes=new MutationObserver(()=>{
      if(!document.querySelector('.reader-scroll[data-thread]'))return;
      changes.disconnect();
      requestAnimationFrame(()=>requestAnimationFrame(()=>style.remove()));
    });
    changes.observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-thread']});
  });
  await page.locator('.notes-list .note-row').filter({hasText:'核对西站'}).click();
  await expect(page.locator('article h1')).toHaveAccessibleName('西站');
  await expect(page.locator('.thread-card:visible')).toHaveAttribute('data-annotation-id','late');
  await expect(page.locator('#hold-thread-spacing')).toHaveCount(0);
  await expect(page.locator('article p').filter({hasText:sentence})).toBeInViewport();
});

test('查07、08 · 同名稿编辑与返回原句，离线摘录只含勾选的已提交记录',async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  await page.addInitScript(seed=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(seed)),{
    imported:docs,activeId:'a',tabSession:{left:group('a','b')},panels:{left:true,width:245},
    annotations:[
      {id:'skip',documentId:'a',kind:'highlight',color:'green',anchor:createTextAnchor(other,0,other.length),note:'',createdAt:1},
      {id:'review',documentId:'c',kind:'comment',color:'yellow',anchor:createTextAnchor(audit,0,audit.length),noteOrigin:'ai',note:'问询站务人员',createdAt:2},
    ],
    marks:[{id:'mark',documentId:'a',heading:'候车室书签',note:'仅存本机的备注',scrollTop:0,percent:1,createdAt:1}],
  });
  await page.goto('/');
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  const a=await add(page,'a','待复核广播');
  await page.locator('.malo-tab[data-document=b] [role=tab]').click();
  await expect(page.locator('article h1')).toHaveAccessibleName('西站');
  const b=await add(page,'b','待复核广播');
  expect(a.id).not.toBe(b.id);
  await press(page,'书签与批注');
  await page.getByLabel('文档范围',{exact:true}).selectOption('all');
  const search=page.getByRole('textbox',{name:'搜索书签与批注'});
  await search.fill('待复核广播');
  const rows=page.locator('.notes-list .note-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({hasText:'西站'})).toHaveCount(1);
  await rows.filter({hasText:'东站'}).click();
  const thread=page.locator('.thread-card:visible');
  await expect(thread).toHaveAttribute('data-annotation-id',a.id);
  await expect(page.locator('article h1')).toHaveAccessibleName('东站');
  const quote=page.locator('article p').filter({hasText:sentence});
  // A resize callback used to restore the old line after the correct first frame.
  const afterLayout=()=>page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await afterLayout();
  await expect(quote).toBeInViewport();
  await expect(thread.locator('.thread-quote')).toHaveText(sentence);
  await page.screenshot({path:info.outputPath('located.png')});
  await page.setViewportSize({width:1300,height:875});
  await afterLayout();
  await expect(quote).toBeInViewport();
  await page.mouse.move(530,430);
  await page.mouse.wheel(0,-630);
  await expect(quote).not.toBeInViewport();
  await page.setViewportSize({width:1440,height:900});
  await afterLayout();
  await expect(quote).not.toBeInViewport();
  await thread.locator('.thread-quote').click();
  await expect(quote).toBeInViewport();
  const edit=async(text:string)=>{
    await press(thread,'批注操作');
    await press(thread,'编辑批注');
    await thread.getByRole('textbox',{name:'编辑批注'}).fill(text);
  };
  await edit('取消的那次编辑');
  await press(thread,'取消');
  await press(page.locator('.comment-guard'),'放弃修改');
  await expect(thread.locator('.thread-body')).toContainText('待复核广播');
  await edit('东站广播已核实');
  await press(thread,'保存');
  const reply=thread.getByRole('textbox',{name:'回复批注'});
  await reply.fill('当晚确实晚点');
  await press(thread,'提交回复');
  await expect(thread.locator('.thread-reply')).toContainText('当晚确实晚点');
  await reply.fill('不发送的私人回复');
  await press(thread,'批注操作');
  await press(thread,'本篇批注');
  const panel=page.locator('.annotation-panel:visible');
  const local=panel.locator('[data-annotation-id="'+a.id+'"]');
  await expect(local.getByRole('textbox',{name:'回复批注'})).toHaveValue('不发送的私人回复');
  const highlight=panel.locator('[data-annotation-id=skip]');
  await press(highlight,'高亮颜色');
  await page.getByRole('menuitemradio',{name:'蓝色'}).click();
  await expect.poll(async()=>(await submitted(page)).find(n=>n.id==='skip')?.color).toBe('blue');
  expect(await noteFor(page,'a')).toMatchObject({id:a.id,anchor:a.anchor,note:'东站广播已核实',color:'yellow'});
  expect(await noteFor(page,'b')).toEqual(b);
  await press(panel,'整理已提交批注');
  const collection=panel.locator('.annotation-collection');
  await expect(collection.locator('.annotation-collection-documents')).toContainText('记录.md · 东站');
  await collection.getByLabel('筛选要加入的资料').fill('西站');
  await expect(collection.getByLabel('加入资料到本次范围')).toContainText('记录.md · 西站');
  await expect(collection.getByLabel('加入资料到本次范围')).not.toContainText('校订.md');
  await collection.getByLabel('批注整理查询范围').selectOption('library');
  await collection.getByLabel('查询已提交批注文字').fill('广播');
  await press(collection,'查找已提交批注');
  await expect(collection.locator('.annotation-card')).toHaveCount(3);
  await expect(collection).not.toContainText('不发送的私人回复');
  const first=collection.getByRole('checkbox',{name:'选择整理记录 a '+a.id,exact:true});
  await first.check();
  await collection.getByRole('checkbox',{name:'选择整理记录 c review',exact:true}).check();
  const pairs=collection.locator('.annotation-card').filter({hasText:sentence});
  await pairs.first().evaluate(el=>el.scrollIntoView({block:'start'}));
  await page.screenshot({path:info.outputPath('sources.png')});
  for(const [index,id] of ['a','b'].entries()){
    const row=pairs.filter({has:page.getByRole('checkbox',{name:'选择整理记录 '+id+' '})});
    await expect(row.getByRole('heading')).toHaveText(index?'记录.md · 西站':'记录.md · 东站');
  }
  await press(collection,'导出所选摘录');
  await expect(page.locator('.export-document')).toContainText('批注摘录 · 2');
  await page.keyboard.press('Escape');
  await expect(collection.getByLabel('查询已提交批注文字')).toHaveValue('广播');
  await expect(collection.locator('input:checked')).toHaveCount(2);
  await expect(first).toBeChecked();
  await press(collection,'导出所选摘录');
  await expect(page.locator('.export-document')).toContainText('批注摘录 · 2');
  await page.context().setOffline(true);
  try {
    expect(await page.evaluate(()=>navigator.onLine)).toBe(false);
    const pending=page.waitForEvent('download');
    await press(page,'导出 Markdown');
    const text=await readFile(await (await pending).path(),'utf8');
    await writeFile(info.outputPath('excerpts.md'),text,'utf8');
    expect(text.match(/^## /gm)).toHaveLength(2);
    for(const item of ['出处：记录.md','资料ID：a；批注ID：'+a.id,sentence,'人工整理','东站广播已核实','已提交回复','当晚确实晚点',
      '出处：校订.md','资料ID：c；批注ID：review',audit,'AI 解释（待核）','问询站务人员'])expect(text).toContain(item);
    for(const excluded of [b.id,'资料ID：b','待复核广播','取消的那次编辑','不发送的私人回复','候车室书签','仅存本机的备注',
      '批注ID：skip',other,'西站','D:/Quality/'])expect(text).not.toContain(excluded);
  }finally{await page.context().setOffline(false);}
  expect(await noteFor(page,'b')).toEqual(b);
  expect((await readLibrary(page)).imported.map(doc=>doc.content)).toEqual(docs.map(doc=>doc.content));
});
