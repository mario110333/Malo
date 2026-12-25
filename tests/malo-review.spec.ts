import { test,expect } from '@playwright/test';
import { resolve } from 'node:path';
import { readLibrary } from './support/storage';
import { documentMenu } from './support/malo';
import { group } from './support/malo-window';

const changes=[
  ['清晨六点，钟声在空荡的候车室里回响。先是很轻的咔嗒，接着才是长长的一声。','清晨六点，钟声响彻空荡的候车室。先是很轻的咔嗒，接着才是长长的一声。'],
  ['老站长说，从前要等最后一声钟响过去，才念下一班车的去向。','老站长说，从前要等钟声落尽，才念下一班车的去向。'],
  ['地名一个接着一个，像一条慢慢展开的路。','地名一个接着一个，像一条在耳边铺开的路。'],
  ['我把录音倒回去，又听了一遍。报站声响起之前，能听见他把搪瓷杯轻轻搁在木桌上。','我把录音倒回去重听。报站声响起之前，能听见他把搪瓷杯轻轻搁在木桌上。'],
  ['第一班列车缓缓驶过河桥，雨棚下面的鸽子飞了起来。','第一班列车驶过河桥，雨棚下面的鸽子飞了起来。'],
];
const draft=(apply:(i:number)=>boolean)=>['# 站台的钟',...changes.slice(0,4).map((pair,i)=>pair[+apply(i)]),'## 站台广播',
  changes[4][+apply(4)],'有人在站台尽头招手，直到最后一节车厢消失在弯道里。'].join('\n\n');
test('17-07 逐处审阅、排除第二处、确认其余、撤销整批仍保留排除',async({page},info)=>{
  const source=draft(()=>false),result=draft(()=>true);
  const endpoint='https://malo-review.invalid/v1/chat/completions';
  let calls=0;
  await page.route(endpoint,route=>{calls++;return route.fulfill({json:{choices:[{message:{content:result},finish_reason:'stop'}]}})});
  await page.setViewportSize({width:1280,height:830});
  page.on('pageerror',error=>{throw error});
  await page.addInitScript(content=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({activeId:'book',
    imported:[{id:'book',name:'旧站口述记录.md',content,origin:'本地导入',addedAt:1}]})),source);
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.evaluate(async({src,endpoint})=>{
    const {configureAiService}=await import(/* @vite-ignore */src) as typeof import('../lib/ai-service');
    await configureAiService({endpoint,model:'review-model'},'mock');
  },{src:'/@fs/'+resolve('lib/ai-service.ts').replace(/\\/g,'/'),endpoint});
  await page.getByRole('button',{name:'全文 AI',exact:true}).click();
  const panel=page.locator('.ai-document-sidebar[open]');
  await panel.getByRole('button',{name:'润色全文'}).click();
  await panel.getByRole('button',{name:'对照修改'}).click();
  const review=page.locator('.ai-review-window[open]');
  const current=async()=>{const doc=(await readLibrary(page)).imported[0];return doc.draft??doc.content;};
  await review.getByRole('button',{name:'下一处'}).click();
  await expect(review.locator('.malo-review-order[data-current-change]')).toHaveAttribute('data-index','1');
  await expect(review.locator('.ai-review-pane[data-side=left] [data-block][data-active]')).toContainText('最后一声钟响过去');
  await page.screenshot({path:info.outputPath('17-07.png'),animations:'disabled'});
  await expect(review.locator('.ai-review-navigation')).toContainText('第 2 / 5 处');
  await review.getByRole('button',{name:'排除',exact:true}).click();
  await review.getByRole('button',{name:/采纳其余 · 4 处/}).click();
  await expect(page.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  expect(await current()).toBe(source);
  await page.getByRole('button',{name:'确认采纳 4 处'}).click();
  await expect.poll(current).toBe(draft(i=>i!==1));
  await review.getByRole('button',{name:'撤销采纳'}).click();
  await expect.poll(current).toBe(source);
  await expect(review.getByRole('button',{name:/采纳其余 · 4 处/})).toBeEnabled();
  await page.setViewportSize({width:480,height:490});
  await review.getByRole('button',{name:'建议稿',exact:true}).click();
  await expect(review.locator('[data-side=right]')).toBeVisible();
  await expect(review.getByRole('button',{name:'恢复',exact:true})).toBeVisible();
  await review.getByRole('button',{name:'回到 AI'}).click();
  await expect(panel).toBeVisible();
  expect(calls).toBe(1);
});

test('智02/05 解释只读，排除后改原文，锁定与同处冲突均不覆盖，其他段可采纳和撤销',async({page})=>{
  const source=draft(()=>false),explanation='听见咔嗒声在先，再听见长鸣。';
  const endpoint='https://malo-review.invalid/v1/chat/completions',sent:string[]=[];
  await page.route(endpoint,route=>{
    sent.push(route.request().postDataJSON().messages.at(-1).content);
    const content=sent.length===1?explanation:draft(()=>true);
    return route.fulfill({json:{choices:[{message:{content},finish_reason:'stop'}]}});
  });
  page.on('pageerror',error=>{throw error});
  await page.setViewportSize({width:1280,height:830});
  await page.addInitScript(content=>localStorage.setItem('luna-md-reader-v1',JSON.stringify({activeId:'book',
    imported:[{id:'book',name:'旧站口述记录.md',content,origin:'本地导入',addedAt:1}]})),source);
  await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.evaluate(async({src,endpoint})=>{
    const {configureAiService}=await import(/* @vite-ignore */src) as typeof import('../lib/ai-service');
    await configureAiService({endpoint,model:'review-model'},'mock');
  },{src:'/@fs/'+resolve('lib/ai-service.ts').replace(/\\/g,'/'),endpoint});
  const current=async()=>{
    const {id,content,draft,locked}=(await readLibrary(page)).imported[0];
    return {id,content,current:draft??content,locked:!!locked};
  };
  const expected=(current:string,locked=false)=>({id:'book',content:source,current,locked});
  await expect(page.locator('#startup-shell,#root[inert]')).toHaveCount(0);
  const first=page.locator('article.markdown-body:visible').getByText(changes[0][0],{exact:true});
  await first.evaluate(el=>{
    const s=getSelection()!,range=document.createRange();
    range.selectNodeContents(el);s.removeAllRanges();s.addRange(range);
  });
  await page.getByRole('button',{name:'选区 AI',exact:true}).click();
  const selection=page.locator('.selection-ai-panel[open]');
  await selection.getByRole('button',{name:'解释',exact:true}).click();
  expect(sent).toHaveLength(0);
  await selection.getByRole('button',{name:/^发送选区/}).click();
  await expect(selection.locator('.ai-result')).toContainText(explanation);
  expect(sent[0]).toContain(changes[0][0]);expect(sent[0]).not.toContain(changes[1][0]);
  expect(await current()).toEqual(expected(source));
  await selection.getByLabel('关闭 AI 结果').click();
  const trigger=page.locator('.ai-document-trigger:visible');
  const panel=page.locator('.ai-document-sidebar[open]'),review=page.locator('.ai-review-window[open]');
  const compare=panel.getByRole('button',{name:'对照修改'});
  const choose=(i:number)=>review.locator('.malo-review-order[data-index="'+i+'"]').first().click();
  const accept=review.getByRole('button',{name:'采纳此处'});
  const close=review.getByRole('button',{name:'关闭审阅'});
  await trigger.click();
  await panel.getByRole('button',{name:'润色全文'}).click();
  await compare.click();
  await choose(1);await review.getByRole('button',{name:'排除',exact:true}).click();
  await close.click();
  expect(await current()).toEqual(expected(source));
  await first.click();
  const editor=page.locator('.ProseMirror:visible');
  await editor.getByText(changes[0][0],{exact:true}).click();
  await page.keyboard.press('Home');await page.keyboard.press('Shift+End');
  const handwritten='清晨七点，钟声响过，随即短促一响。';
  await page.keyboard.insertText(handwritten);
  const edited=source.replace(changes[0][0],handwritten);
  await expect.poll(current).toEqual(expected(edited));
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'锁定文档',exact:true}).click();
  await expect.poll(current).toEqual(expected(edited,true));
  await trigger.click();await compare.click();await choose(3);await accept.click();
  await expect(review.locator('output')).toContainText('已锁定');
  await close.click();
  expect(await current()).toEqual(expected(edited,true));
  await page.getByRole('button',{name:'解锁文档'}).click();
  await expect.poll(current).toEqual(expected(edited));
  await trigger.click();await compare.click();await choose(0);await accept.click();
  await expect(review.locator('output')).toContainText('原稿已变化');
  await expect(review.getByRole('button',{name:'撤销采纳'})).toBeDisabled();
  expect(await current()).toEqual(expected(edited));
  await choose(3);await accept.click();
  await expect.poll(current).toEqual(expected(edited.replace(changes[3][0],changes[3][1])));
  await review.getByRole('button',{name:'撤销采纳'}).click();
  await expect.poll(current).toEqual(expected(edited));
  await choose(1);await expect(review.getByRole('button',{name:'此处已排除'})).toBeDisabled();
  expect(sent).toHaveLength(2);
});

test('智08 换栏后结束帧外的文字不展示，失败不改两份同名稿', async ({page}) => {
  // Only catalog services request streaming. Intercept the loopback provider in memory.
  const endpoint='http://localhost:11434/v1/chat/completions';
  const imported=['a','b'].map((id,i)=>({
    id,name:'同名.md',content:i?'南门的秘密。':'北门清晨开放。',origin:'本地导入',addedAt:i+1,
  }));
  await page.addInitScript(state=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(state)),{
    activeId:'a', imported, tabSession:{left:group('a'),right:group('b')},
    comparison:{left:'a',right:'b',ratio:50,focus:'left',sync:false,positions:{}},
  });
  const sent:string[]=[];
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(endpoint,async route=>{
    expect(route.request().postDataJSON().stream).toBe(true);
    sent.push(route.request().postData()!);
    await gate;
    await route.fulfill({contentType:'text/event-stream',body:[
      'data: {"choices":[{"delta":{"content":"仅作参考。"},"finish_reason":"stop"}]}',
      'data: {"choices":[{"delta":{"content":"不应显示。"}}]}',
      'data: [DONE]', '',
    ].join('\n\n')});
  });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  await page.evaluate(async({src,endpoint})=>{
    const {configureAiService}=await import(/* @vite-ignore */src) as typeof import('../lib/ai-service');
    await configureAiService({endpoint,model:'review-model'},'mock');
  },{src:'/@fs/'+resolve('lib/ai-service.ts').replace(/\\/g,'/'),endpoint});
  const panel=page.locator('.ai-document-sidebar[open]');
  await page.locator('button[data-ai-document=a]').click();
  await panel.getByRole('button',{name:'润色全文'}).click();
  try {
    await expect.poll(()=>sent.length).toBe(1);
    expect(sent[0]).toContain(imported[0].content);
    expect(sent[0]).not.toContain(imported[1].content);
    await page.getByRole('button',{name:'交换文档',exact:true}).click();
    await expect(page.locator('.compare-pane[data-side=right] button[data-ai-document=a]')).toBeVisible();
  } finally { release(); }
  await expect(panel).toContainText('服务未返回完整文字');
  await expect(panel.locator('.ai-result')).toHaveText('仅作参考。');
  await expect(panel.getByRole('button',{name:'对照修改'})).toHaveCount(0);
  await expect(page.getByText('不应显示。')).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect((await readLibrary(page)).imported.map(d=>[d.id,d.content,d.draft])).toEqual(imported.map(d=>[d.id,d.content,undefined]));
});
