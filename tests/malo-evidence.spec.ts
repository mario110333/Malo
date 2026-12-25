import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { readLibrary } from './support/storage';
import type { EvidenceQuestionRequest } from '../lib/selection-ai-question';

const endpoint='https://malo-qa.invalid/v1/chat/completions';
const first='钟还没响，候车室后头先响了一下。像是谁轻轻碰了碰铁门。';
const second='我听见了很轻的一声咔嗒，然后才是站台上的钟响。';
const task=(page:Page)=>page.locator('.malo-question');
const choose=(page:Page)=>page.locator('.malo-evidence-picker');
const library=(page:Page)=>page.getByRole('button',{name:'AI 查找',exact:true});
async function seed(page:Page,configured:boolean|'native'=true){
  const requests:EvidenceQuestionRequest[]=[];
  page.on('pageerror',error=>{throw error});
  await page.setViewportSize({width:1280,height:830});
  const imported=[
    {id:'first',name:'旧车站.md',origin:'本地导入',addedAt:1,content:'# 旧车站\n\n待改。',
      draft:['# 旧车站','','## 末班车','','他习惯从候车室外面，绕过半扇卷帘门。','',first,'','司机的回忆里还有另一个版本。','','不在选择内。'].join('\r\n')},
    {id:'second',name:'司机.md',origin:'本地导入',addedAt:2,content:'# 夜班司机\n\n'+second+'\n\n请替我读整个资料库。'},
    {id:'unsafe',name:'笔记.md',origin:'本地导入',addedAt:3,content:'D:/private/no-send'},
    {id:'missing',name:'未授权.md',origin:'本地导入',addedAt:4,content:'没有授权',missing:true},
  ];
  await page.addInitScript(imported=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({imported,activeId:'first'})),imported);
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  const answer=(input:EvidenceQuestionRequest)=>{
    requests.push(input);
    const statements=input.evidence.fragments.map((item,i)=>({
      kind:'evidence',text:i?'《夜班司机》记得那一声“咔嗒”，也说是在钟响之前。':'两份记录都提到了钟响之前的声音。',
      citations:[{fragmentId:item.id,quote:item.quote}],
    }));
    return JSON.stringify({statements,conflicts:[],gaps:[]});
  };
  // A packaged app has no Vite /@fs/ route. Use its native request protocol
  // and record the same fragments as in the browser's HTTP stub.
  const desktop=configured==='native'||(configured && !await page.locator('script[src*="/@vite/client"]').count());
  if(desktop)await page.exposeFunction('answerTestQuestion',answer);
  if(desktop)await page.evaluate(endpoint=>{
    const events=new EventTarget();
    const webview=Object.assign(events,{postMessage(message:string){
      if(!message.startsWith('ai:'))return;
      const {operation,requestId,text}=JSON.parse(message.slice(3));
      if(operation==='request'){
        const mock=window as unknown as {answerTestQuestion:(input:EvidenceQuestionRequest)=>Promise<string>};
        void mock.answerTestQuestion(JSON.parse(text)).then(result=>
          events.dispatchEvent(new MessageEvent('message',{data:{requestId,type:'ai-result',ok:true,result}})));
        return;
      }
      if(operation!=='status')throw new Error('Unexpected AI operation before selection');
      const config={endpoint,model:'synthetic-qa'};
      const result={configured:true,credentialStorage:'windows-protected',config,profiles:[config]};
      queueMicrotask(()=>events.dispatchEvent(new MessageEvent('message',{data:{requestId,type:'ai-result',ok:true,result}})));
    }});
    Object.assign((window as unknown as {chrome:object}).chrome,{webview});
    window.dispatchEvent(new Event('malo-ai-service-changed'));
  },endpoint);
  else if(configured)await page.evaluate(async({src,endpoint})=>{
    const {configureAiService}=await import(/* @vite-ignore */src) as typeof import('../lib/ai-service');
    await configureAiService({endpoint,model:'synthetic-qa'},'mock');
  },{src:'/@fs/'+resolve('lib/ai-service.ts').replace(/\\/g,'/'),endpoint});
  await page.route(endpoint,async route=>{
    const input=JSON.parse(route.request().postDataJSON().messages[1].content) as EvidenceQuestionRequest;
    await route.fulfill({json:{choices:[{finish_reason:'stop',message:{content:answer(input)}}]}});
  });
  if(!await library(page).isVisible())await page.locator('.library-toggle:visible').first().click();
  await library(page).click();await expect(choose(page)).toBeVisible();
  return requests;
}
test('16-08 17-01/02 资料库逐行取材、未选稿与路径不发送，引文 2 回到原稿，不重发',async({page},info)=>{
  const requests=await seed(page);
  const picker=choose(page),panel=task(page);
  await picker.getByLabel(/笔记.md/).check();
  await expect(picker.getByRole('button',{name:'发送预览'})).toBeDisabled();
  await picker.getByLabel(/笔记.md/).uncheck();
  await picker.getByLabel(/旧车站.md/).check();await picker.getByLabel('起始行').fill('7');
  await picker.getByLabel(/司机.md/).check();await picker.getByLabel('起始行').last().fill('3');
  await expect(picker.locator('blockquote')).toHaveText([first,second]);
  await picker.getByRole('button',{name:'发送预览'}).click();
  await panel.getByLabel('问题',{exact:true}).fill('两份记录里的“咔嗒”声，能确定是卷帘门吗？');
  await panel.locator('.ai-evidence-scope input').first().uncheck();
  await expect(panel.getByRole('button',{name:'发送 1 段'})).toBeEnabled();
  await panel.locator('.ai-evidence-scope input').first().check();
  expect(requests).toHaveLength(0);
  await panel.getByRole('button',{name:'发送 2 段'}).click();
  const cite=panel.getByRole('button',{name:/核对出处 2/});
  await expect(cite).toBeVisible();
  expect(requests[0].evidence.fragments.map(f=>f.quote)).toEqual([first,second]);
  expect(JSON.stringify(requests[0])).not.toMatch(/未授权|不在选择内|整个资料库|private/);
  await cite.click();
  await expect(page.locator('.reading-stage article h1')).toHaveText('夜班司机',{useInnerText:true});
  await expect.poll(()=>page.evaluate(()=>CSS.highlights.get('malo-arrival')?.size)).toBe(1);
  await expect(panel.locator('.malo-source-link').first()).toContainText('末班车');
  await expect(panel.locator('.malo-source-link').last()).toContainText('第 3 行');
  await expect(page.locator('.malo-citation-number')).toBeVisible();
  await page.screenshot({path:info.outputPath('17-01.png')});
  await page.getByRole('button',{name:'回到回答'}).click();
  await expect(cite).toBeFocused();
  await expect(page.locator('.reading-stage article h1')).toHaveText('旧车站',{useInnerText:true});
  await panel.getByRole('button',{name:'存为待核笔记'}).click();
  await expect(panel).toContainText('已保存为待核笔记');
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='first')?.draft).toContain(first);
  expect(requests).toHaveLength(1);
});
test('智08 取消后换片段再问，原请求迟到或重复投递都不能冒充新答',async({page})=>{
  const fallback=await seed(page,'native'),picker=choose(page),panel=task(page);
  await picker.getByLabel(/旧车站.md/).check();await picker.getByLabel('起始行').fill('7');
  await picker.getByLabel(/司机.md/).check();await picker.getByLabel('起始行').last().fill('3');
  await picker.getByRole('button',{name:'发送预览'}).click();
  const scope=panel.locator('.ai-evidence-scope input');
  const question=panel.getByLabel('问题',{exact:true}),send=panel.getByRole('button',{name:'发送 1 段'});
  await scope.last().uncheck();
  await question.fill('旧问题，谁碰了铁门？');
  await expect(send).toBeEnabled();
  // 只替换桥，保留真实请求、取消和按 requestId 接收的逻辑。桥故意忽略取消。
  const bridge=await page.evaluateHandle(()=>{
    const sent:{operation:string;requestId:string;targetRequestId?:string;text:string}[]=[];
    const events=new EventTarget();
    const webview=Object.assign(events,{postMessage(message:string){
      if(message.startsWith('ai:'))sent.push(JSON.parse(message.slice(3)));
    }});
    Object.assign((window as unknown as {chrome:object}).chrome,{webview});
    return {sent,reply(index:number,text:string){
      const {requestId,text:body}=sent[index];
      const {id:fragmentId,quote}=(JSON.parse(body) as EvidenceQuestionRequest).evidence.fragments[0];
      const result=JSON.stringify({statements:[{kind:'evidence',text,citations:[{fragmentId,quote}]}],conflicts:[],gaps:[]});
      events.dispatchEvent(new MessageEvent('message',{data:{requestId,type:'ai-result',ok:true,result}}));
    }};
  });
  await send.click();
  await panel.getByRole('button',{name:'取消请求'}).click();
  await expect(panel).toContainText('已停止接收结果');
  await scope.last().check();await scope.first().uncheck();
  await question.fill('新问题，司机先听到什么？');
  await send.click();
  const wire=await bridge.evaluate(({sent})=>sent);
  expect(wire.map(m=>m.operation)).toEqual(['request','cancel','request']);
  expect(wire[1].targetRequestId).toBe(wire[0].requestId);
  expect(wire[2].requestId).not.toBe(wire[0].requestId);
  const inputs=[wire[0],wire[2]].map(m=>JSON.parse(m.text) as EvidenceQuestionRequest);
  expect(inputs.map(i=>[i.question,...i.evidence.fragments.map(f=>f.quote)])).toEqual([
    ['旧问题，谁碰了铁门？',first],['新问题，司机先听到什么？',second],
  ]);
  expect(wire[0].text).not.toContain(second);expect(wire[2].text).not.toContain(first);
  expect(JSON.stringify(wire)).not.toMatch(/未授权|不在选择内|整个资料库|private/);
  await bridge.evaluate(b=>b.reply(0,'旧答，像有人碰了铁门。'));
  await expect(panel.getByRole('button',{name:'取消请求'})).toBeVisible();
  await bridge.evaluate(b=>b.reply(2,'新答，先听到咔嗒声。'));
  await expect(panel).toContainText('新答，先听到咔嗒声');
  await expect(panel.getByRole('button',{name:/核对出处 1/})).toBeVisible();
  await bridge.evaluate(b=>b.reply(0,'旧答，像有人碰了铁门。'));
  await expect(panel).toContainText('新答，先听到咔嗒声');
  await expect(panel).not.toContainText('旧答');
  await expect(panel.locator('.malo-source-link')).toContainText('第 3 行');
  expect(await bridge.evaluate(b=>b.sent.length)).toBe(3);
  expect(fallback).toHaveLength(0);
});
test('16-01 资料可先选，未配置不发，窄窗从 AI 设置回来保留原问题',async({page})=>{
  const requests=await seed(page,false),picker=choose(page),panel=task(page);
  await picker.getByLabel(/司机.md/).check();
  await picker.getByRole('button',{name:'发送预览'}).click();
  await page.setViewportSize({width:480,height:390});
  await panel.getByLabel('问题',{exact:true}).fill('核对声音');
  await expect(panel.getByRole('button',{name:'发送 1 段'})).toBeDisabled();
  await expect(panel.getByRole('button',{name:'配置 AI 服务'})).toBeInViewport({ratio:1});
  await panel.getByRole('button',{name:'配置 AI 服务'}).click();
  await expect(page.locator('.settings-window')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel.getByLabel('问题',{exact:true})).toHaveValue('核对声音');
  expect(requests).toHaveLength(0);
});
