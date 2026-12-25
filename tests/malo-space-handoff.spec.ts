import {expect,test,type Page} from '@playwright/test';
import {group} from './support/malo-window';
import {installNativeSourceMock,type NativeSourceMock} from './support/native-source-mock';
import {documentMenu,liveTab,pane,focusPane} from './support/malo';
import {readLibrary} from './support/storage';

type Message={operation:string;requestId:string;path:string;sourcePath:string;links:string[];targetRequestId?:string};
type Fake = Window & {records:Message[]; mode:string; release?:()=>void; effects:unknown[]};
const space=(page:Page)=>page.locator('.ms-world:visible');
const trigger=(page:Page)=>page.locator('.ms-launch');
const access=(page:Page)=>page.evaluate(()=>(window as unknown as Fake).records.filter(r=>r.operation.startsWith('space-')));
const mode=(page:Page,value:string)=>page.evaluate(value=>{(window as unknown as Fake).mode=value;},value);

async function setup(page:Page,right='B',width=1440,repeatLink=false,common=false) {
  await page.setViewportSize({width,height:830});
  await installNativeSourceMock(page);
  const imported=['A','B','C','D','TXT','blank'].map((id,i)=>{
    const name=id+(id==='TXT'?'.txt':'.md');
    const passage='河面上**最后一盏**渔灯\n逐渐消失在夜色里。';
    const content=common && id==='C'
      ? '# C\n\n开头。\n\n'+passage+'\n\n'+'过渡段落。\n\n'.repeat(70)+passage
      : common && id==='D' ? '# D\n\n河面上最后一盏渔灯逐渐消失在夜色里。'
      : '# '+id+'\n\n'+id+' 的第一个段落。\n\n'+
      (id==='B'?'[去 C](C.md)\n\n[去 A](A.md)\n\n':'')+
      (id==='B'&&repeatLink?'[再到 C](C.md)\n\n':'')+
      Array.from({length:45},(_,i)=>id+' 的第 '+(i+1)+' 行资料。').join('\n\n');
    return {id,name,content,origin:'本地导入',addedAt:i+1,fileKind:id==='TXT'?'text':'markdown',
      ...(id==='blank'?{sourceKind:'untitled',filePath:undefined}:{sourceKind:'local',filePath:'D:\\Malo\\'+name,fileVersion:'a'.repeat(64),assetRoot:'D:\\Malo\\'}),
      ...(id==='A'?{draft:content+'\n\n未保存的 A'}:{})};
  });
  await page.addInitScript(initial=>{
    const w=window as unknown as Fake;
    w.mode='';w.records=[];w.effects=[];
    const animate=Object.getOwnPropertyDescriptor(Element.prototype, 'animate')!.value as Element['animate'];
    Element.prototype.animate=function(frames,options){
      if(this.classList.contains('ms-overlay'))w.effects.push({frames,options});
      return animate.call(this,frames,options);
    };
    const listeners=new Set<(e:{data:unknown})=>void>();
    const emit=(data:unknown)=>listeners.forEach(fn=>fn({data}));
    let sources:NativeSourceMock|undefined;
    const match=(path:string)=>initial.imported.find(d=>d.filePath?.toLowerCase()===path?.replaceAll('/','\\').toLowerCase());
    Object.assign(window,{chrome:{webview:{
      addEventListener:(_:string,fn:(e:{data:unknown})=>void)=>listeners.add(fn),
      removeEventListener:(_:string,fn:(e:{data:unknown})=>void)=>listeners.delete(fn),
      postMessage:(msg:string)=>{
        if(typeof msg!=='string')return;
        sources??=window.createNativeSourceMock({emit,resolveDocument:()=>null});window.__nativeSourceMock=sources;
        if(sources.handle(msg)||!msg.startsWith('file:'))return;
        const req=JSON.parse(msg.slice(5)) as Message;w.records.push(req);
        const ok=(result:unknown)=>emit({type:'file-result',requestId:req.requestId,ok:true,result});
        const fail=()=>emit({type:'file-result',requestId:req.requestId,ok:false,error:{code:'not-opened'}});
        if(req.operation==='stat') {
          const reply=()=>ok({filePath:req.path,exists:!!match(req.path),fileVersion:match(req.path)?'a'.repeat(64):null});
          if(w.mode==='hold')w.release=reply;
          else if(w.mode==='revoke')queueMicrotask(fail);
          else queueMicrotask(reply);
        } else if(req.operation==='space-list'&&w.mode==='dense'){
          const paths=Array.from({length:972},(_,i)=>'D:\\Extra\\g'+i+'.md');
          queueMicrotask(()=>ok({paths,roots:['D:\\Extra'],limited:false,skipped:0,next:null}));
        } else if(req.operation==='space-list')queueMicrotask(()=>ok({paths:initial.common?['D:\\Malo\\D.md']:[],roots:initial.common?['D:\\Malo']:[],limited:false,skipped:0,next:null}));
        else if(req.operation==='space-read')queueMicrotask(()=>ok({files:req.links.map(path=>{
          const dense=w.mode==='dense'&&/[/\\]g(\d+)\.md$/.exec(path);
          if(dense){
            const id=Number(dense[1]),base=id-id%162;
            const links=[1,2,5,7,11,19].map(n=>'[链接](g'+(base+(id+n)%162)+'.md)');
            if(id===base)links.push('[跨](g'+((id+162)%972)+'.md)');
            return {path:'D:\\Extra\\g'+id+'.md',version:'a'.repeat(64),fragment:'',content:'# 文件 '+id+'\n'+links.join('\n')};
          }
          const file=match(decodeURIComponent(path));
          return file?{path:file.filePath,version:'a'.repeat(64),fragment:'',content:file.content}:{path,error:'not-found'};
        })}));
        else if(req.operation==='space-open')queueMicrotask(()=>w.mode==='deny'||!match(req.sourcePath)?fail():ok({filePath:req.sourcePath}));
        else queueMicrotask(fail);
      },
    }}});
    localStorage.setItem('luna-md-reader-v1',JSON.stringify(initial));
  },{activeId:right,imported,common,settings:{theme:'light',followSystemTheme:false},
    comparison:{left:'A',right,focus:'right',ratio:61,sync:false,positions:{}},
    tabSession:{left:{...group('A','D'),tabs:[{id:'A',zoom:110},{id:'D'}]},right:group(right)}});
  page.on('pageerror',err=>{throw err;});
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await expect(pane(page,'right')).toHaveAttribute('data-link-document',right);
  await expect(pane(page,'right').locator('article.markdown-body')).toContainText(right);
}
async function list(page:Page) {
  const world=space(page);
  await expect(world).toHaveAttribute('data-done','true');
  if(!await world.getByLabel('输入标题或路径').isVisible())await world.getByRole('button',{name:'找文件'}).click();
  const target=world.locator('.ms-file').filter({has:page.locator('[title$="C.md"]')});
  await expect(target).toHaveCount(1);
  return target;
}
const exit=async(page:Page)=>{
  await space(page).getByRole('button',{name:'返回阅读',exact:true}).click();
  await expect(space(page)).toHaveCount(0);
};

for (const key of ['Enter','Escape'] as const) test('空04 输入法确认不穿透空间查找 '+key,async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await setup(page);
  await trigger(page).click();
  await list(page);
  const world=space(page), find=world.getByLabel('输入标题或路径');
  await find.fill('C.md');
  await expect(world.locator('.ms-file')).toHaveCount(1);
  const start=await world.getAttribute('data-selected');
  for(const [isComposing,keyCode] of [[true,13],[false,229]] as const){
    const accepted=await find.evaluate((el,args)=>el.dispatchEvent(new KeyboardEvent('keydown',{...args,bubbles:true,cancelable:true})),{key,keyCode,isComposing});
    expect(accepted).toBe(true);
    await expect(find).toBeFocused();
    expect(await world.getAttribute('data-selected')).toBe(start);
  }
  await find.press(key);
  if(key==='Escape')await expect(find).toBeHidden();
  else await expect(world).toHaveAttribute('data-selected','D:\\Malo\\C.md');
  await exit(page);
});
test('空04 画布的组字键与长按回车均不进入阅读',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await setup(page);
  await trigger(page).click();
  const world=space(page);
  await list(page);
  await world.locator('.ms-file [title$="B.md"]').click();
  const canvas=world.locator('canvas.space-scene');
  await canvas.focus();
  for(const key of ['ArrowLeft','Enter'])for(const args of [{isComposing:true},{keyCode:229}]){
    expect(await canvas.evaluate((el,opts)=>el.dispatchEvent(new KeyboardEvent('keydown',{...opts,bubbles:true,cancelable:true})),{key,...args})).toBe(true);
  }
  await canvas.dispatchEvent('keydown',{key:'Enter',repeat:true});
  await expect(world).toBeVisible();
  await canvas.press('Enter');
  await expect(world).toHaveCount(0);
  await expect(page.locator('.reader-scroll:visible article h1').first()).toHaveAccessibleName('B');
});

test('空04 群组数字连击只展开，不读取缩放途中移到原位置的文稿',async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await setup(page);
  await mode(page,'dense');
  // Record the first group number drawn each frame, in canvas coordinates.
  await page.evaluate(()=>{
    const proto=CanvasRenderingContext2D.prototype;
    // oxlint-disable-next-line typescript/unbound-method -- Applied to the canvas that draws the number.
    const draw=proto.fillText;
    let frame:string|undefined;
    proto.fillText=function(label,x,y,width){
      const canvas=this.canvas;
      if(canvas.classList.contains('space-scene')&&label==='81'&&frame!==canvas.dataset.frames){
        frame=canvas.dataset.frames;
        const pt=new DOMPoint(x,y).matrixTransform(this.getTransform());
        canvas.dataset.testPoint=JSON.stringify({x:pt.x*canvas.clientWidth/canvas.width,y:pt.y*canvas.clientHeight/canvas.height});
      }
      if(width===undefined)draw.call(this,label,x,y);
      else draw.call(this,label,x,y,width);
    };
  });
  await trigger(page).click();
  const world=space(page),canvas=world.locator('canvas.space-scene');
  await expect(canvas).toHaveAttribute('data-projected','975');
  for(let i=0;i<4;i++)await canvas.press('-');
  await expect(canvas).toHaveAttribute('data-pose',/^[^,]+,[^,]+,0\.42297,/);
  await expect(canvas).toHaveAttribute('data-test-point',/.+/);
  const position=JSON.parse((await canvas.getAttribute('data-test-point'))!) as {x:number;y:number};
  const before=await canvas.getAttribute('data-pose');
  await canvas.click({position,clickCount:3,delay:25});
  const back=world.locator('.ms-group-back');
  await expect(back).toBeVisible();
  await back.click();
  await expect(canvas).toHaveAttribute('data-pose',before!);
  expect(await world.getAttribute('data-selected')).toBeNull();
  expect((await access(page)).filter(r=>r.operation==='space-open')).toEqual([]);
  await exit(page);
});

test('空05 双指间移入的鼠标不参与手势，松开双指后立即响应滚轮',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await setup(page);
  await trigger(page).click();
  const canvas=space(page).locator('canvas.space-scene');
  await expect(canvas).toHaveAttribute('data-projected','3');
  const results=await canvas.evaluate(async element=>{
    const c=element as HTMLCanvasElement, r=c.getBoundingClientRect();
    const wait=()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    const emit=(type:string,id:number,x:number,pointerType='touch')=>c.dispatchEvent(
      new PointerEvent(type,{pointerType,pointerId:id,clientX:r.left+x,clientY:r.top+300,bubbles:true,cancelable:true}));
    const wheel=()=>c.dispatchEvent(new WheelEvent('wheel',{clientX:r.left+300,clientY:r.top+300,deltaY:-100,bubbles:true,cancelable:true}));
    // Synthetic touch IDs are unknown to Chromium. Only replace capture on this
    // test canvas. Production gesture handlers, rendering and wheel are intact.
    const capture=Object.getOwnPropertyDescriptor(c,'setPointerCapture');
    c.setPointerCapture=()=>{};
    try{
      emit('pointerdown',100,250);emit('pointerdown',101,360);
      emit('pointermove',101,400);await wait();
      const pinch=c.dataset.pose;
      emit('pointermove',1,670,'mouse');wheel();await wait();
      const during=c.dataset.pose;
      emit('pointerup',100,250);emit('pointerup',101,400);
      wheel();await wait();
      return {pinch,during,after:c.dataset.pose};
    }finally{
      if(capture) Object.defineProperty(c,'setPointerCapture',capture);
      else Reflect.deleteProperty(c,'setPointerCapture');
    }
  });
  expect(results.during).toBe(results.pinch);
  expect(results.after).not.toBe(results.pinch);
  await exit(page);
});

test('空06 共同原文跨行加粗，点第二处跳到后段并保留空间选择',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await setup(page,'B',1440,false,true);
  await trigger(page).click();
  const world=space(page);
  await list(page);
  await world.locator('.ms-file [title$="D.md"]').click();
  const file=await list(page);
  await file.locator('button').first().hover();
  const card=world.locator('.ms-evidence');
  await expect(card).toContainText('共同原文');
  await expect(card.locator('.ms-evidence-nav span')).toHaveText('1 / 2');
  await card.getByRole('button',{name:'下一处引用'}).click();
  await expect(card.locator('.ms-evidence-nav span')).toHaveText('2 / 2');
  const source=card.locator('.ms-evidence-open').first();
  await expect(source).toContainText('第 148 行');
  await expect(source.locator('mark')).toHaveText('河面上最后一盏渔灯逐渐消失在夜色里。');
  await source.click();
  const lines=page.locator('.reader-scroll:visible article p').filter({hasText:'河面上'});
  await expect(lines).toHaveCount(2);
  await expect(lines.last()).toBeInViewport();
  await expect(lines.first()).not.toBeInViewport();
  await page.keyboard.press('Control+w');
  await expect(world).toHaveAttribute('data-selected','D:\\Malo\\D.md');
  await exit(page);
});

test('24-01／02 · TXT 不借用另一栏，先另存，准备取消和权限失败均不展开，减少动态直切',async({page})=>{
  await setup(page,'TXT',952);
  await page.keyboard.press('Alt+g');
  await expect(page.locator('.notice')).toContainText('当前栏不支持');
  await expect(space(page)).toHaveCount(0);
  await focusPane(page,'left');
  await mode(page,'hold');await trigger(page).click();
  await expect(page.locator('.ms-preparing')).toContainText('正在打开空间');
  await page.keyboard.press('Escape');
  await page.evaluate(()=>(window as unknown as Fake).release?.());
  await expect(trigger(page)).toBeFocused();
  await mode(page,'revoke');await trigger(page).click();
  await expect(page.locator('.ms-preparing')).toContainText('无法进入空间');
  expect(await access(page)).toEqual([]);
  await expect(trigger(page)).toBeFocused();
  await page.emulateMedia({reducedMotion:'reduce'});
  await mode(page,'');await page.locator('.ms-preparing').getByRole('button',{name:'重试'}).click();
  await expect(space(page)).toBeVisible();
  await exit(page);
  expect(await page.evaluate(()=>(window as unknown as Fake).effects)).toEqual([]);
});
test('24-01 · 无路径先另存，取消不授权和写回',async({page})=>{
  await setup(page,'blank');
  await trigger(page).click();
  await expect(page.locator('dialog[open]')).toContainText('另存为本地 Markdown');
  await page.keyboard.press('Escape');
  expect(await access(page)).toEqual([]);
  expect(await page.evaluate(()=>(window as unknown as Fake).records.some(r=>r.operation.startsWith('save')))).toBe(false);
});

test('24-02／03 · 入口圆心与最远角，右栏入图、读 C 改稿、一次回图再一次还原双栏',async({page},info)=>{
  await setup(page);
  const hist=(await readLibrary(page)).tabSession;
  const origin=await trigger(page).boundingBox();
  const left=pane(page,'left').locator('.compare-scroll');
  await left.evaluate(el=>{el.scrollTop=420;});
  await page.keyboard.press('Alt+g');
  const target=await list(page);
  const controls=page.locator('.window-controls button');
  await expect(controls).toHaveCount(3);
  expect(await controls.evaluateAll(items=>items.every(item=>{
    const r=item.getBoundingClientRect();
    return !item.closest('[inert]')&&item.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }))).toBe(true);
  const effects=await page.evaluate(()=>(window as unknown as Fake).effects) as {frames:{clipPath:string}[]}[];
  const x=origin!.x+origin!.width/2,y=origin!.y+origin!.height/2;
  expect(effects.at(-1)!.frames).toEqual([0,Math.hypot(1440-x,y)].map(r=>({clipPath:'circle('+r+'px at '+x+'px '+y+'px)'})));
  expect((await access(page)).every(r=>r.path.endsWith('B.md'))).toBe(true);
  await target.locator('.ms-square').click();
  await expect(liveTab(page)).toHaveAttribute('data-document','C');
  await expect(page.locator('.malo-tab')).toHaveCount(1);
  await page.locator('.reader-scroll:visible article p').first().click();
  const editor=page.locator('.ProseMirror:visible');
  await expect(editor).toBeVisible();
  await editor.press('Control+End');
  await page.keyboard.insertText('临时阅读也保留');
  await expect.poll(async()=>(await readLibrary(page)).imported.find(d=>d.id==='C')?.draft).toContain('临时阅读也保留');
  expect((await readLibrary(page)).tabSession).toEqual(hist);
  await page.screenshot({path:info.outputPath('24-03.png')});
  await liveTab(page).getByRole('button',{name:/关闭阅读/}).click();
  await expect(space(page)).toBeVisible();
  await exit(page);
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','B');
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','A');
  await expect(liveTab(page,'left').locator('.malo-unsaved')).toBeVisible();
  await expect.poll(()=>left.evaluate(el=>el.scrollTop)).toBeCloseTo(420,0);
  await expect(page.locator('.ms-overlay, .space-scene')).toHaveCount(0);
  const after=await readLibrary(page);
  expect(after.tabSession).toEqual(hist);
  expect(after.imported.find(d=>d.id==='C')?.draft).toContain('临时阅读也保留');
  expect(await page.evaluate(()=>(window as unknown as Fake).records.some(r=>r.operation.startsWith('save')))).toBe(false);
});

for(const source of [false,true]) test(
  'U05 空间返回后首键 · '+(source?'左栏源码不得抢右侧标签焦点':'左栏可视编辑不得抢右侧反向选区'),
  async({page})=>{
    await page.emulateMedia({reducedMotion:'reduce'});
    await setup(page);
    const left=pane(page,'left'),right=pane(page,'right');
    const text=async(id:string)=>{
      const doc=(await readLibrary(page)).imported.find(item=>item.id===id)!;
      return doc.draft??doc.content;
    };
    const a=await text('A')+'续稿', b=await text('B');
    await focusPane(page,'left');
    if(source){
      await documentMenu(page).click();
      await page.getByRole('menuitem',{name:'Markdown 源码',exact:true}).click();
    }else await left.locator('article p').first().click();
    await left.locator(source?'.cm-content':'.ProseMirror').press('Control+End');
    await page.keyboard.insertText('续稿');
    await expect.poll(()=>text('A')).toBe(a);
    await focusPane(page,'right');
    const focus=source?liveTab(page,'right').getByRole('tab'):right.locator('article.markdown-body');
    const selection=()=>page.evaluate(()=>{
      const s=getSelection();
      return [s?.toString(),s?.direction];
    });
    if(!source){
      const bounds=await focus.locator('p').first().evaluate(el=>{
        const range=document.createRange();
        range.setStart(el.firstChild!,3);
        range.setEnd(el.firstChild!,6);
        const rect=range.getBoundingClientRect();
        return {left:rect.left+1,right:rect.right-1,y:rect.top+rect.height/2};
      });
      await page.mouse.move(bounds.right,bounds.y);
      await page.mouse.down();
      await page.mouse.move(bounds.left,bounds.y,{steps:8});
      await page.mouse.up();
      await expect.poll(selection).toEqual(['第一个','backward']);
    }
    await expect(focus).toBeFocused();
    await trigger(page).click();
    await (await list(page)).locator('.ms-square').click();
    await expect(liveTab(page)).toHaveAttribute('data-document','C');
    await liveTab(page).getByRole('button',{name:/关闭阅读/}).click();
    await expect(space(page)).toBeVisible();
    await exit(page);
    await expect(right).toHaveAttribute('data-active','true');
    await expect(focus).toBeFocused();
    if(!source)await expect.poll(selection).toEqual(['第一个','backward']);
    await page.keyboard.type('Q');
    if(source)await expect(focus).toBeFocused();
    await expect.poll(()=>text('B')).toBe(source?b:b.replace('第一个','Q'));
    expect(await text('A')).toBe(a);
  },
);

async function openTemporaryC(page:Page) {
  await setup(page);
  await trigger(page).click();
  await (await list(page)).locator('.ms-square').click();
  await expect(liveTab(page)).toHaveAttribute('data-document','C');
  await expect(page.locator('.reader-scroll:visible article h1')).toHaveAccessibleName('C');
}

test('K26 临时阅读首次打开立即关闭，无需手动重试',async({page})=>{
  await openTemporaryC(page);
  await page.keyboard.press('Control+w');
  await expect(space(page)).toBeVisible();
  await expect(page.locator('.ms-preparing')).toHaveCount(0);
  await exit(page);
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','B');
});

// A short read lock leaves the real save transaction pending. Never change
// its inputs or result. The caller releases it as soon as the UI changes.
async function holdSpaceSave(page:Page){
  return page.evaluateHandle(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Called on the original database.
    const transaction=IDBDatabase.prototype.transaction;
    let locked=false,aborted=false;
    IDBDatabase.prototype.transaction=function(...args){
      if(args[1]!=='readwrite'||this.name!=='moonreader-library')return transaction.apply(this,args);
      IDBDatabase.prototype.transaction=transaction;
      const store=transaction.call(this,'metadata','readonly').objectStore('metadata');
      locked=true;
      const until=performance.now()+5000;
      const hold=()=>{
        if(locked&&performance.now()<until)store.count().onsuccess=hold;
      };
      hold();
      const write=transaction.apply(this,args);
      write.addEventListener('abort',()=>{aborted=true;});
      return write;
    };
    return {locked:()=>locked,aborted:()=>aborted,release:()=>{
      IDBDatabase.prototype.transaction=transaction;
      locked=false;
    }};
  });
}

for(const change of ['读点','正文'])test('K26 关闭保留期间修改'+change+'，只允许读点自动重试',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await openTemporaryC(page);
  await expect.poll(async()=>(await readLibrary(page)).positions?.C?.scrollTop).toBe(0);
  const before=(await readLibrary(page)).imported.find(doc=>doc.id==='C')!;
  const view=page.locator('.reader-scroll:visible'),editor=page.locator('.ProseMirror:visible');
  if(change==='正文'){
    await view.locator('article p').first().click();
    await editor.press('Control+End');
    await page.keyboard.insertText('先写');
    await expect.poll(async()=>(await readLibrary(page)).imported.find(doc=>doc.id==='C')?.draft).toBe(before.content+'先写');
  }
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const gate=await holdSpaceSave(page);
  try{
    await page.keyboard.press('Control+w');
    await expect.poll(()=>gate.evaluate(state=>state.locked())).toBe(true);
    await expect(page.locator('.ms-preparing')).toContainText('正在打开空间');
    if(change==='正文'){
      await page.keyboard.insertText('后写');
      await expect(editor).toContainText('先写后写');
    }else{
      await view.evaluate(el=>{el.scrollTop=360;});
      await expect.poll(()=>view.evaluate(el=>el.scrollTop)).toBeGreaterThan(300);
    }
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  }finally{
    await gate.evaluate(state=>state.release());
  }
  await expect.poll(()=>gate.evaluate(state=>state.aborted())).toBe(true);
  await gate.dispose();
  if(change==='正文'){
    const issue=page.locator('.ms-preparing');
    await expect(issue).toContainText('保存或输入需要处理');
    await expect(space(page)).toHaveCount(0);
    await expect(liveTab(page)).toHaveAttribute('data-document','C');
    await expect(editor).toContainText('先写后写');
    await issue.getByRole('button',{name:'重试'}).click();
  }
  await expect(space(page)).toBeVisible();
  const state=await readLibrary(page),after=state.imported.find(doc=>doc.id==='C')!;
  expect(after.content).toBe(before.content);
  expect(after.draft).toBe(change==='正文'?before.content+'先写后写':before.draft);
  if(change==='读点')expect(state.positions?.C?.scrollTop).toBeGreaterThan(300);
  expect(state.imported.find(doc=>doc.id==='A')?.draft).toContain('未保存的 A');
  await exit(page);
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','B');
  expect(await page.evaluate(()=>(window as unknown as Fake).records.some(req=>req.operation.startsWith('save')))).toBe(false);
});

test('K26 临时阅读的本机稿保留失败，返回空间和原工作区都要先留在原稿，恢复后能重试',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await setup(page);
  const readA=async()=>(await readLibrary(page)).imported.find(doc=>doc.id==='A')!;
  const before=await readA();
  await trigger(page).click();
  await list(page);
  await space(page).locator('.ms-file').filter({has:page.locator('[title$="A.md"]')}).locator('.ms-square').click();
  await expect(liveTab(page)).toHaveAttribute('data-document','A');
  await page.locator('.reader-scroll:visible article p').first().click();
  const editor=page.locator('.ProseMirror:visible');
  await editor.press('Control+End');
  const fault=await page.evaluateHandle(()=>{
    // oxlint-disable-next-line typescript/unbound-method -- Apply with the original store as receiver.
    const put=IDBObjectStore.prototype.put;
    let count=0;
    IDBObjectStore.prototype.put=function(...args){
      const req=put.apply(this,args);
      if(this.name==='documents'&&args[0]?.id==='A'&&args[0].draft?.endsWith('临时修改')){
        count++;
        this.transaction.abort();
      }
      return req;
    };
    return {count:()=>count,restore:()=>{IDBObjectStore.prototype.put=put;}};
  });
  const issue=page.locator('.ms-preparing');
  const stayed=async()=>{
    await expect(issue).toContainText('保存或输入需要处理');
    await expect(space(page)).toHaveCount(0);
    await expect(liveTab(page)).toHaveAttribute('data-document','A');
    await expect(editor).toContainText('临时修改');
    expect((await readA()).draft).toBe(before.draft);
  };
  try{
    await page.keyboard.insertText('临时修改');
    await expect(page.locator('main')).toHaveAttribute('data-storage-state','error');
    await liveTab(page).getByRole('button',{name:/关闭阅读/}).click();
    await stayed();
    const attempts=await fault.evaluate(state=>state.count());
    await issue.getByRole('button',{name:'回到原工作区'}).click();
    await expect.poll(()=>fault.evaluate(state=>state.count())).toBeGreaterThan(attempts);
    await stayed();
  }finally{
    await fault.evaluate(state=>state.restore());
    await fault.dispose();
  }
  await issue.getByRole('button',{name:'重试'}).click();
  await expect(space(page)).toBeVisible();
  expect((await readA()).draft).toBe(before.draft+'临时修改');
  await exit(page);
  await expect(pane(page,'left').locator('article')).toContainText('临时修改');
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','B');
  expect((await readA()).content).toBe(before.content);
  expect(await page.evaluate(()=>(window as unknown as Fake).records.some(req=>req.operation.startsWith('save')))).toBe(false);
});

test('24-03 · 非默认镜头精简，核对第二处引用，回到同一文件和原镜头',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await setup(page,'B',1440,true);
  await trigger(page).click();
  const world=space(page), canvas=world.locator('canvas.space-scene');
  await list(page);
  await world.locator('.ms-file [title$="B.md"]').click();
  await expect(world).toHaveAttribute('data-selected','D:\\Malo\\B.md');
  await expect(canvas).toHaveAttribute('data-pose',/.+/);
  const pose=()=>canvas.getAttribute('data-pose');
  const home=await pose();
  await world.getByRole('button',{name:'放大空间'}).click();
  await expect.poll(pose).not.toBe(home);
  const zoomed=await pose();
  await world.getByRole('button',{name:'精简',exact:true}).click();
  await expect(world).toHaveAttribute('data-simple','true');
  const target=await list(page);
  await expect(target).toHaveAttribute('data-out','2');
  await target.locator('button').first().hover();
  const card=world.locator('.ms-evidence');
  await expect(card).toHaveAttribute('data-file','D:\\Malo\\C.md');
  const nav=card.locator('.ms-evidence-nav span');
  await expect(nav).toHaveText('1 / 2');
  await card.getByRole('button',{name:'下一处引用'}).click();
  await expect(nav).toHaveText('2 / 2');
  const source=card.locator('.ms-evidence-open').first();
  await expect(source.locator('mark')).toHaveText('再到 C');
  await source.click();
  const arrival=page.locator('.reader-scroll:visible article a[data-citation-arrival]');
  await expect(arrival).toHaveText('再到 C');
  await expect(arrival).toBeInViewport();
  await page.keyboard.press('Control+w');
  await expect(world).toHaveAttribute('data-simple','true');
  await expect(world).toHaveAttribute('data-selected','D:\\Malo\\B.md');
  await world.getByRole('button',{name:'全览',exact:true}).click();
  await expect(world).toHaveAttribute('data-simple','false');
  await expect.poll(pose).toBe(zoomed);
  await exit(page);
  await expect(pane(page,'right')).toHaveAttribute('data-active','true');
  await expect(liveTab(page,'left').locator('.malo-unsaved')).toBeVisible();
});

test('24-04／05 · 失权不换稿，明确放到右栏，左稿和撤回入口保留',async({page})=>{
  await setup(page);
  await trigger(page).click();const target=await list(page);
  await mode(page,'deny');
  await target.locator('.ms-square').click();
  await expect(space(page).locator('..').locator('.ms-status')).toContainText('未完成');
  await mode(page,'');
  await target.locator('button').first().hover();
  await page.getByRole('button',{name:/在右栏打开 C/}).first().click();
  const confirmation=page.locator('dialog[open]').filter({hasText:'换入工作区'});
  await expect(confirmation).toContainText('B.md');
  const before=(await access(page)).filter(m=>m.operation==='space-open');
  await confirmation.locator('[data-cancel-confirmation]').click();
  await expect(confirmation).toHaveCount(0);
  expect((await access(page)).filter(m=>m.operation==='space-open')).toEqual(before);
  await target.locator('button').first().hover();
  await page.getByRole('button',{name:/在右栏打开 C/}).first().click();
  await confirmation.getByRole('button',{name:'放到右栏'}).click();
  await expect(space(page)).toHaveCount(0);
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','C');
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','A');
  await expect(liveTab(page,'left').locator('.malo-unsaved')).toBeVisible();
  await page.getByRole('button',{name:'撤销替换',exact:true}).click();
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','B');
});


test('24-05 · 重入撤权后旧核验成功不得回显，确认换右栏时失权仍还原原稿',async({page})=>{
  await setup(page);
  const left=pane(page,'left').locator('.compare-scroll');
  await left.evaluate(el=>{el.scrollTop=420;});
  const original=await readLibrary(page);
  const home=async()=>{
    await expect(page.locator('.ms-overlay, .space-scene')).toHaveCount(0);
    await expect(liveTab(page,'left')).toHaveAttribute('data-document','A');
    await expect(liveTab(page,'right')).toHaveAttribute('data-document','B');
    await expect(liveTab(page,'left').locator('.malo-unsaved')).toBeVisible();
    await expect.poll(()=>left.evaluate(el=>el.scrollTop)).toBeCloseTo(420,0);
    const state=await readLibrary(page);
    expect(state.tabSession).toEqual(original.tabSession);
    expect(state.comparison).toMatchObject({left:'A',right:'B',focus:'right',ratio:61});
    expect(state.imported.find(doc=>doc.id==='A')?.draft).toBe(original.imported.find(doc=>doc.id==='A')?.draft);
  };
  await trigger(page).click();
  await (await list(page)).locator('.ms-square').click();
  await expect(liveTab(page)).toHaveAttribute('data-document','C');
  await page.keyboard.press('Control+w');
  await expect(space(page)).toBeVisible();
  await exit(page);
  await home();

  const records=()=>page.evaluate(()=>(window as unknown as Fake).records);
  const previous=await access(page);
  await mode(page,'hold');
  await page.keyboard.press('Alt+g');
  await expect.poll(()=>page.evaluate(()=>!!(window as unknown as Fake).release)).toBe(true);
  const held=(await records()).filter(r=>r.operation==='stat').at(-1)!;
  expect(held.path).toBe('D:\\Malo\\B.md');
  await page.keyboard.press('Escape');
  await expect(trigger(page)).toBeFocused();
  expect(await records()).toContainEqual(expect.objectContaining({operation:'cancel-request',targetRequestId:held.requestId}));
  await mode(page,'revoke');
  await trigger(page).click();
  const problem=page.locator('.ms-preparing');
  await expect(problem).toContainText('无法进入空间');
  const denied=(await records()).filter(r=>r.operation==='stat').at(-1)!;
  expect(denied.path).toBe(held.path);
  expect(denied.requestId).not.toBe(held.requestId);
  await page.evaluate(async()=>{
    (window as unknown as Fake).release!();
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
  await expect(problem).toContainText('无法进入空间');
  expect(await access(page)).toEqual(previous);
  await home();

  await mode(page,'');
  await problem.getByRole('button',{name:'重试'}).click();
  const target=await list(page);
  await expect(page.locator('.ms-overlay')).toHaveCount(1);
  await target.locator('button').first().hover();
  await page.getByRole('button',{name:/在右栏打开 C/}).first().click();
  const confirm=page.locator('dialog[open]').filter({hasText:'换入工作区'});
  await expect(confirm).toContainText('B.md');
  await mode(page,'deny');
  await confirm.getByRole('button',{name:'放到右栏'}).click();
  await expect(space(page).locator('..').locator('.ms-status')).toContainText('未完成');
  const opens=(await access(page)).slice(previous.length).filter(r=>r.operation==='space-open');
  expect(opens).toMatchObject([{path:held.path,sourcePath:'D:\\Malo\\C.md'}]);
  await expect(page.locator('.pane-replacement')).toHaveCount(0);
  await exit(page);
  await home();
  expect((await records()).some(r=>r.operation.startsWith('save'))).toBe(false);
});

test('24-03／04 · 临时工作区连换十次，Ctrl+W 一步回图，已在原左栏的稿件只定位',async({page})=>{
  await setup(page);
  const before=(await readLibrary(page)).tabSession;
  await trigger(page).click();
  await (await list(page)).locator('.ms-square').click();
  await expect(liveTab(page)).toHaveAttribute('data-document','C');
  for(let i=0; i<10; i++){
    const id=i%2?'C':'D';
    await page.locator('.malo-library .doc-open').filter({hasText:id+'.md'}).click();
    await expect(liveTab(page)).toHaveAttribute('data-document',id);
  }
  await page.keyboard.press('Control+w');
  await expect(space(page)).toBeVisible();
  await list(page);
  const a=space(page).locator('.ms-file').filter({has:page.locator('[title$="A.md"]')});
  await a.locator('button').first().hover();
  await page.getByRole('button',{name:/在右栏打开 A/}).first().click();
  const confirm=page.locator('dialog[open]').filter({hasText:'定位已打开的文稿'});
  await expect(confirm).toContainText('左栏');
  await confirm.getByRole('button',{name:'定位',exact:true}).click();
  await expect(space(page)).toHaveCount(0);
  await expect(liveTab(page,'left')).toHaveAttribute('data-document','A');
  await expect(liveTab(page,'right')).toHaveAttribute('data-document','B');
  await expect(pane(page,'left')).toHaveAttribute('data-active','true');
  await expect(page.locator('.pane-replacement')).toHaveCount(0);
  expect((await readLibrary(page)).tabSession).toEqual(before);
});
