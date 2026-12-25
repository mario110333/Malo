import {test,expect,type Page,type Locator} from '@playwright/test';
import {group} from './support/malo-window';
import {focusPane,pane} from './support/malo';
import {installNativeSourceMock} from './support/native-source-mock';
import {readLibrary} from './support/storage';

type Config = {endpoint:string; model:string};
type Dispatch = Config & {text:string; instruction:string};
type Trial = Window & {
  calls:Dispatch[]; profiles:Config[]; invalidatePair:()=>void; revoked?:boolean;
  hold?:boolean; replies:Array<(body:string)=>void>; cancelled:number;
};
const data=(page:Page)=>page.evaluate(()=>(window as unknown as Trial).calls);
const press=(scope:Page|Locator,name:string)=>scope.getByRole('button',{name,exact:true}).click();
const question='两段原文哪里相同？';
const selection='右侧人工草稿';
const draft='左侧私人草稿，未勾选';

test.beforeEach(async({page})=>{
  test.setTimeout(25000);
  page.setDefaultTimeout(4000);
  page.on('pageerror',e=>{throw e});
  await page.emulateMedia({reducedMotion:'reduce'});
  await installNativeSourceMock(page);
  const imported=['A','B','C'].map((id,i)=>{
    const name=id+'.md';
    const content='# '+id+'\n\n'+(id==='B'?selection+'保留。\n\n[去 C](C.md)\n\n[去 A](A.md)':id+' 的第一个段落。');
    return {id,name,origin:'本地导入',fileKind:'markdown',addedAt:i+1,sourceKind:'local',fileVersion:'a'.repeat(64),
      filePath:'D:\\Malo\\'+name,assetRoot:'D:\\Malo\\',content,...(id==='A'?{draft:content+'\n\n'+draft}:{})};
  });
  // Fake the local native bridge. Never touch a system credential, file or HTTP endpoint.
  await page.addInitScript(initial=>{
    const w=window as unknown as Trial;
    w.calls=[];w.profiles=[];w.replies=[];w.cancelled=0;
    const listeners=new Set<(e:{data:unknown})=>void>();
    const emit=(data:unknown)=>listeners.forEach(fn=>fn({data}));
    const sources=window.createNativeSourceMock({emit,resolveDocument:()=>null});
    const match=(path:string)=>initial.imported.find(doc=>doc.filePath.toLowerCase()===decodeURIComponent(path).replaceAll('/','\\').toLowerCase());
    w.invalidatePair=()=>{
      const target=initial.imported[2]; target.fileVersion='b'.repeat(64); target.content='# C\n\n已更换原件。';
    };
    Object.assign(window,{chrome:{webview:{
      addEventListener:(_:string,fn:(e:{data:unknown})=>void)=>listeners.add(fn),
      removeEventListener:(_:string,fn:(e:{data:unknown})=>void)=>listeners.delete(fn),
      postMessage:(message:string)=>{
        if(typeof message!=='string'||sources.handle(message))return;
        if(message.startsWith('ai:')){
          const request=JSON.parse(message.slice(3));
          const ok=(result:unknown)=>queueMicrotask(()=>emit({type:'ai-result',requestId:request.requestId,ok:true,result}));
          switch(request.operation){
            case 'status': return ok({configured:!!w.profiles[0],credentialStorage:'windows-protected',
              config:w.profiles[0]??null,profiles:w.profiles.slice()});
            case 'configure': case 'store-profile': {
              const cfg=request.config;
              w.profiles=w.profiles.filter(p=>p.endpoint!==cfg.endpoint);
              if(request.operation==='configure')w.profiles.unshift(cfg);else w.profiles.push(cfg);
              return ok(true);
            }
            case 'request': {
              const {endpoint,model}=w.profiles[0];
              w.calls.push({endpoint,model,text:request.text,instruction:request.instruction});
              if(w.hold){w.replies.push(ok);return;}
              return ok('本地模拟回复。');
            }
            case 'cancel': w.cancelled++;return;
            default: throw new Error('unexpected AI operation '+request.operation);
          }
        }
        if(!message.startsWith('file:'))return;
        const req=JSON.parse(message.slice(5));
        const ok=(result:unknown)=>queueMicrotask(()=>emit({type:'file-result',requestId:req.requestId,ok:true,result}));
        if(req.operation==='stat')return ok({filePath:req.path,exists:!!match(req.path),fileVersion:match(req.path)?.fileVersion??null});
        if(req.operation==='space-list')return ok({paths:[],roots:[],limited:false,skipped:0,next:null});
        if(req.operation==='space-read')return ok({files:req.links.map((path:string)=>{
          if(w.revoked)return {path,error:'outside-scope'};
          const doc=match(path);
          return doc?{path:doc.filePath,version:doc.fileVersion,fragment:'',content:doc.content}:{path,error:'not-found'};
        })});
        queueMicrotask(()=>emit({type:'file-result',requestId:req.requestId,ok:false,error:{code:'not-opened'}}));
      },
    }}});
    localStorage.setItem('luna-md-reader-v1',JSON.stringify(initial));
  },{activeId:'B',imported,comparison:{left:'A',right:'B',focus:'right',ratio:55,sync:false,positions:{}},
    tabSession:{left:group('A'),right:group('B')}});
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await expect(pane(page,'right').locator('article.markdown-body')).toContainText(selection);
});

async function configure(page:Page,provider:'DeepSeek'|'OpenAI'|'cancel'){
  const settings=page.locator('.settings-window');
  await expect(settings).toBeVisible();
  if(provider==='cancel')await press(settings,'取消');
  else{
    await settings.getByRole('button',{name:/^服务提供方 ·/}).click();
    await press(page,provider);
    await settings.getByLabel('AI API 凭据').fill('synthetic-only-'+provider);
    await press(settings,'保存并返回');
  }
  await expect(settings).toBeHidden();
  expect(await data(page)).toEqual([]);
}

async function check(page:Page,expected:string) {
  await expect(page.getByText('本地模拟回复。',{exact:true}).first()).toBeVisible();
  const recorded=await data(page);
  expect(recorded).toHaveLength(1);
  expect(recorded[0].endpoint).toBe('https://api.openai.com/v1/chat/completions');
  expect(recorded[0].model).toBeTruthy();
  expect(recorded[0].text).toBe(expected);
  expect(recorded[0].instruction).toContain(question);
  expect(JSON.stringify(recorded)).not.toMatch(/左侧私人草稿|D:\\|synthetic-only|已更换原件/);
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='A')?.draft).toContain(draft);
  await test.info().attach('isolated-receiver',{body:JSON.stringify({preview:expected,recorded}),contentType:'application/json'});
}

test('L03 右栏选段取消、设置、换服务不自动发送，仅提交明确显示的选区与问题',async({page})=>{
  await focusPane(page,'right');
  const right=pane(page,'right');
  await right.locator('article p').first().evaluate(el=>getSelection()!.setBaseAndExtent(el.firstChild!,0,el.firstChild!,el.textContent!.length));
  await press(page,'选区 AI');
  const panel=page.locator('.selection-ai-panel:visible');
  const expand=async()=>{if(!await panel.locator('.ai-input-preview[open]').count())await panel.locator('.ai-input-preview summary').click();};
  const text=panel.getByRole('textbox',{name:'本次发送的文字'});
  await expand();
  await text.fill(selection);
  for(const mode of ['cancel','DeepSeek'] as const){
    await press(panel,'配置 AI 服务');await configure(page,mode);
    await expand();await expect(text).toHaveValue(selection);
    await expect(right).toHaveAttribute('data-active','true');
  }
  await press(panel,'解释');
  const input=panel.getByLabel('就所选内容提问');
  await input.fill(question);
  await panel.getByRole('button',{name:/^选择模型 ·/}).click();
  await press(page,'管理 AI 服务');
  await configure(page,'OpenAI');
  await expect(input).toHaveValue(question);
  await expand();await expect(text).toHaveValue(selection);
  await expect(panel.getByRole('button',{name:/^选择模型 ·/})).toHaveAttribute('title',/openai/i);
  await press(panel,'发送选区 · 解释');
  await check(page,selection);
});

async function explain(page:Page){
  await page.locator('.ms-launch').click();
  const world=page.locator('.ms-world:visible');
  await expect(world).toHaveAttribute('data-done','true');
  if(!await world.getByLabel('输入标题或路径').isVisible())await press(world,'找文件');
  await world.locator('.ms-file [title$="B.md"]').click();
  if(!await world.getByLabel('输入标题或路径').isVisible())await press(world,'找文件');
  await world.locator('.ms-file').filter({has:page.locator('[title$="C.md"]')}).locator('button').first().hover();
  await world.locator('.ms-evidence').getByRole('button',{name:/AI 解释/}).click();
  const dialog=page.getByRole('dialog',{name:'解释两段原文'});
  await expect(dialog).toBeVisible();
  const text=await dialog.locator('pre').innerText();
  const input=dialog.getByLabel('具体问题');
  await input.fill(question);
  await expect(dialog.getByRole('button',{name:'发送这两段'})).toBeDisabled();
  for (const mode of ['cancel','DeepSeek','OpenAI'] as const){
    await press(dialog,mode==='OpenAI'?'管理 AI 服务':'配置 AI 服务');
    await configure(page,mode);
    await expect(input).toHaveValue(question);
    await expect(dialog.locator('pre')).toHaveText(text);
  }
  await expect(dialog.locator('small')).toContainText('api.openai.com');
  return {dialog,text};
}

test('L03 空间两段取消、配置、换服务保留原问句，只向最终目的地提交一次',async({page})=>{
  const {dialog,text}=await explain(page);
  await press(dialog,'发送这两段');
  await check(page,text);
});

test('L03 空间两段在设置往返后原件换版时不发送旧预览',async({page})=>{
  const {dialog}=await explain(page);
  await page.evaluate(()=>(window as unknown as Trial).invalidatePair());
  await press(dialog,'发送这两段');
  await expect(dialog).toContainText('原文已变化');
  expect(await data(page)).toEqual([]);
});

test('L03 空间两段窄窗口可操作，权限撤回后不再发送',async({page})=>{
  const {dialog}=await explain(page);
  await page.setViewportSize({width:480,height:360});
  await dialog.locator('footer').scrollIntoViewIfNeeded();
  for(const name of ['管理 AI 服务','关闭','发送这两段']){
    await expect(dialog.getByRole('button',{name,exact:true})).toBeInViewport({ratio:1});
  }
  expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(()=>{(window as unknown as Trial).revoked=true;});
  await press(dialog,'发送这两段');
  await expect(dialog).toContainText('原文已变化');
  await expect(dialog.getByLabel('具体问题')).toHaveValue(question);
  expect(await data(page)).toEqual([]);
});

test('L03 空间发送时发现目的地已静默变化，即使同一模型也须重新核对',async({page})=>{
  const {dialog}=await explain(page);
  await page.evaluate(()=>{
    const w=window as unknown as Trial;
    w.profiles[0]={endpoint:'https://receiver.invalid/v1/chat/completions',model:w.profiles[0].model};
  });
  await press(dialog,'发送这两段');
  await expect(dialog).toContainText('模型设置已改变');
  await expect(dialog.getByLabel('具体问题')).toHaveValue(question);
  expect(await data(page)).toEqual([]);
});

test('L03 空间更换服务可立即重试，旧请求迟到不覆盖新结果',async({page})=>{
  const {dialog,text}=await explain(page);
  await page.evaluate(()=>{(window as unknown as Trial).hold=true;});
  await press(dialog,'发送这两段');
  await expect.poll(async()=>(await data(page)).length).toBe(1);
  const next=await page.evaluate(()=>{
    const w=window as unknown as Trial;
    w.profiles.reverse();
    window.dispatchEvent(new Event('malo-ai-service-changed'));
    const {endpoint,model}=w.profiles[0];
    return {endpoint,model};
  });
  await expect(dialog.locator('small')).toContainText(next.endpoint+' · '+next.model);
  await expect(dialog.getByLabel('具体问题')).toHaveValue(question);
  expect(await page.evaluate(()=>(window as unknown as Trial).cancelled)).toBe(1);
  expect(await data(page)).toHaveLength(1);
  await press(dialog,'发送这两段');
  await expect.poll(async()=>(await data(page)).length).toBe(2);
  const [first,second]=await data(page);
  expect(first.endpoint).not.toBe(second.endpoint);
  expect(second).toMatchObject({...next,text});
  expect(second.instruction).toContain(question);
  await page.evaluate(()=>(window as unknown as Trial).replies[1]('新回复'));
  await expect(dialog).toContainText('新回复');
  await page.evaluate(async()=>{
    (window as unknown as Trial).replies[0]('已取消的旧回复');
    await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
  });
  await expect(dialog).not.toContainText('已取消的旧回复');
  await expect(dialog).toContainText('新回复');
  expect(await data(page)).toHaveLength(2);
});
