import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';

const quote = '样本费用为120元。';

async function localProvider() {
  const requests: ServerResponse[] = [];
  const server = createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
    response.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') { response.writeHead(404); response.end(); return; }
    request.resume();
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    requests.push(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local provider unavailable');
  return {
    endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`, requests,
    headers: (index: number) => { requests[index].flushHeaders(); requests[index].write('{"sample":"'+'x'.repeat(4096)+'",'); },
    answer: (value: unknown) => requests[0].end(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }],
    }).slice(1)),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

async function openQuestion(page: Page, endpoint: string) {
  if(process.env.MALO_DEBUG_STATUS){
    page.on('request',r=>{if(r.url().includes('/chat/completions'))console.log('test request',r.method(),r.url());});
    page.on('response',r=>{if(r.url().includes('/chat/completions'))console.log('test response',r.status(),r.url());});
    page.on('requestfailed',r=>{if(r.url().includes('/chat/completions'))console.log('test failure',r.failure());});
  }
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles({
    name: '等待测试.md', mimeType: 'text/plain', buffer: Buffer.from('# 等待测试\n\n' + quote),
  });
  if (await page.locator('#document-library').isVisible()) await page.locator('#library-trigger').click();
  await page.locator('article.markdown-body:visible p').filter({hasText:quote}).evaluate(el => {
    const range=document.createRange(); range.selectNodeContents(el);
    const selected=getSelection()!; selected.removeAllRanges(); selected.addRange(range);
  });
  await page.getByRole('button',{name:'选区 AI',exact:true}).click();
  const workspace=page.locator('.ai-workspace-panel[open]');
  await workspace.getByRole('button',{name:'配置 AI 服务',exact:true}).click();
  const config=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await config.getByRole('button',{name:/^服务提供方 ·/}).click();
  await config.getByRole('button',{name:'自定义兼容服务',exact:true}).click();
  await config.getByLabel('AI 服务地址').fill(endpoint);
  await config.getByLabel('AI 模型').fill('status-test-model');
  await config.getByLabel('AI API 凭据').fill('synthetic-credential');
  await config.getByRole('button',{name:'保存并返回',exact:true}).click();
  await workspace.getByRole('button',{name:'问这段',exact:true}).click();
  return page.locator('.selection-ai-question-panel[open]');
}

async function reopen(page:Page) {
  await page.getByRole('button',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'返回资料问答',exact:true}).click();
}

test('资料问答从同一请求计时，回正文后经真实响应头与完整回复回到原任务',async({page})=>{
  const service=await localProvider();
  try{
    const q=await openQuestion(page,service.endpoint);
    await q.getByLabel('问题',{exact:true}).fill('样本费用如何？');
    await q.getByRole('button',{name:'发送所示片段与问题',exact:true}).click();
    await expect.poll(()=>service.requests.length).toBe(1);
    const status=q.locator('.ai-request-status');
    await expect(status.getByRole('status')).toContainText('等待服务回复');
    await expect(status.getByRole('status')).toContainText('status-test-model');
    await expect(status.getByRole('timer')).toHaveAttribute('aria-live','off');
    const submitted=Date.now();
    await q.getByRole('button',{name:'关闭 AI 结果'}).click();
    await expect(q).toBeHidden();
    await expect.poll(()=>Date.now()-submitted).toBeGreaterThanOrEqual(2100);
    await reopen(page);
    await expect(status.getByRole('timer')).not.toHaveText(/^0:0[01]$/);
    expect(service.requests.length).toBe(1);
    const response=page.waitForResponse(service.endpoint,{timeout:6000});
    service.headers(0);
    expect((await response).ok()).toBe(true);
    await expect(status.getByRole('status')).toContainText('正在接收回复');
    await q.getByRole('button',{name:'关闭 AI 结果'}).click();
    service.answer({statements:[{kind:'evidence',text:'样本费用120元。',citations:[{fragmentId:'e1',quote}]}],gaps:[],conflicts:[]});
    await reopen(page);
    await expect(q.getByLabel('资料问答结果')).toContainText('样本费用120元。');
    await expect(status).toHaveCount(0);
    expect(service.requests.length).toBe(1);
  }finally{service.close();}
});

test('提取可隐藏后从相同视图继续，显式取消和离开任务都不会重发',async({page})=>{
  const service=await localProvider();
  try{
    const q=await openQuestion(page,service.endpoint);
    await q.getByRole('button',{name:'提取字段与表格',exact:true}).click();
    const data=page.locator('.selection-ai-data-panel[open]');
    await data.getByLabel('提取哪些字段或表格').fill('费用');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setViewportSize({width:480,height:360});
    await data.getByRole('button',{name:'发送片段并提取',exact:true}).click();
    await expect.poll(()=>service.requests.length).toBe(1);
    const status=data.locator('.ai-request-status');
    await expect(status.getByRole('status')).toContainText('字段与表格提取');
    await expect(status).toBeInViewport();
    await expect(status.locator('.ai-request-indicator')).toHaveCSS('animation-name','none');
    await data.getByRole('button',{name:'关闭 AI 结果'}).click();
    const response=page.waitForResponse(service.endpoint,{timeout:6000});
    service.headers(0);
    expect((await response).ok()).toBe(true);
    await reopen(page);
    await expect(status.getByRole('status')).toContainText('正在接收回复');
    await data.getByRole('button',{name:'取消请求',exact:true}).click();
    await expect(data).toContainText('已停止接收结果');
    await expect.poll(()=>service.requests[0].destroyed).toBe(true);
    expect(service.requests.length).toBe(1);
    await data.getByRole('button',{name:'确认重新发送原问题与片段'}).click();
    await expect.poll(()=>service.requests.length).toBe(2);
    await expect(status.getByRole('status')).toContainText('等待服务回复');
    await data.getByRole('button',{name:'取消请求并返回资料问答',exact:true}).click();
    await expect(q).toBeVisible();
    await expect.poll(()=>service.requests[1].destroyed).toBe(true);
    expect(service.requests.length).toBe(2);
  }finally{service.close();}
});
