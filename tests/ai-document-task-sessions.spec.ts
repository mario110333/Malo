import { test, expect, type Page, type Route } from '@playwright/test';

const endpoint = 'https://api.deepseek.com/chat/completions';
const aSource = '# 北站记录\n\n潮位平稳，上午巡视北门。';
const bSource = '# 南站记录\n\n路面积水，下午复查南门。';
const panel = (page: Page) => page.locator('.ai-document-sidebar[open]');
const summarize = (page:Page) => panel(page).getByRole('button', {name:'概括全文', exact:true});
const reply = (route: Route, text: string) =>
  route.fulfill({
    json: {
      choices: [
        {
          message: { role: 'assistant', content: text },
          finish_reason: 'stop',
        },
      ],
    },
  });

async function prepare(page: Page) {
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    {
      name: '北站记录.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(aSource),
    },
    {
      name: '南站记录.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(bSource),
    },
  ]);
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const buttons = page.locator('.compare-pane .ai-document-trigger');
  await expect(buttons).toHaveCount(2);
  const ids = await buttons.evaluateAll((items) =>
    items.map((item) => (item as HTMLElement).dataset.aiDocument),
  );
  const [a, b] = ids.map((id) =>
    page.locator('button[data-ai-document="' + id + '"]'),
  );
  await a.click();
  const workspace = panel(page);
  await expect(workspace).toContainText('北站记录.md');
  await workspace.getByRole('button', { name: '配置 AI 服务' }).click();
  const settings = page.getByRole('dialog', { name: 'AI 服务', exact: true });
  await settings.getByLabel('AI API 凭据').fill('isolated-ui-example');
  await settings.getByRole('button', { name: '保存并返回' }).click();
  await expect(
    workspace.getByRole('button', { name: '解释全文', exact: true }),
  ).toBeVisible();
  return { a, b, workspace };
}

test('pending, unread and previously read full-document tasks follow document identity across pane swaps', async ({
  page,
}) => {
  const held: Route[] = [];
  await page.route(endpoint, (route) => {
    held.push(route);
  });
  const { a, b, workspace } = await prepare(page);
  await workspace.getByRole('button', { name: '解释全文', exact: true }).click();
  await expect.poll(() => held.length).toBe(1);
  expect(held[0].request().postDataJSON().messages.at(-1).content).toContain(
    aSource,
  );
  await b.click();
  await expect(workspace).toContainText('南站记录.md · 全文 · 右侧');
  await expect(a).toHaveAccessibleName('查看 AI 进度');
  await expect(workspace.getByRole('button', { name: '取消请求' })).toHaveCount(
    0,
  );
  await expect(summarize(page)).toBeDisabled();
  await expect(workspace).toContainText('北站记录.md · 完成当前请求后可发送。');
  await b.click();
  await expect(workspace).toHaveCount(0);
  await expect(b).toHaveAccessibleName('全文 AI');
  await expect(b.locator('.lucide-circle-check')).toHaveCount(0);
  await page.getByRole('button', { name: '交换文档', exact: true }).click();
  await expect(
    page.locator('[data-side=right] .ai-document-trigger'),
  ).toHaveAccessibleName('查看 AI 进度');
  await b.click();
  await expect(workspace).toContainText('南站记录.md · 全文 · 左侧');
  await expect(summarize(page)).toBeDisabled();
  await reply(held[0], '北站先核对门岗，再沿岸巡视。');
  await expect(a).toHaveAccessibleName('查看 AI 结果');
  await expect(summarize(page)).toBeEnabled();
  await expect(workspace.locator('.ai-result')).toHaveCount(0);
  await summarize(page).click();
  await expect.poll(() => held.length).toBe(2);
  expect(held[1].request().postDataJSON().messages.at(-1).content).toContain(
    bSource,
  );
  await a.click();
  await expect(workspace).toContainText('北站记录.md · 全文 · 右侧');
  await expect(workspace.locator('.ai-result')).toHaveText(
    '北站先核对门岗，再沿岸巡视。',
  );
  await expect(b).toHaveAccessibleName('查看 AI 进度');
  await a.click();
  await expect(workspace).toHaveCount(0);
  await expect(a).toHaveAccessibleName('全文 AI');
  await expect(a.locator('.lucide-circle-check')).toHaveCount(0);
  await reply(held[1], '南门下午复查积水。');
  await expect(b).toHaveAccessibleName('查看 AI 结果');
  await b.click();
  await expect(workspace.locator('.ai-result')).toHaveText(
    '南门下午复查积水。',
  );
  await b.click();
  await expect(workspace).toHaveCount(0);
  await expect(b).toHaveAccessibleName('全文 AI');
  await a.click();
  await expect(workspace.locator('.ai-result')).toHaveText(
    '北站先核对门岗，再沿岸巡视。',
  );
  expect(held.length).toBe(2);
});

test('editing the source keeps the old result readable and one refresh sends only the latest document', async ({page}) => {
  const held:Route[]=[];
  await page.route(endpoint,route=>{held.push(route);});
  const {a,workspace}=await prepare(page);
  expect(held).toHaveLength(0);
  await workspace.getByRole('button',{name:'解释全文',exact:true}).click();
  await expect.poll(()=>held.length).toBe(1);
  await reply(held[0],'首版说明。');
  await expect(workspace.locator('.ai-result')).toHaveText('首版说明。');
  await a.click();
  const left=page.locator('.compare-pane[data-side=left]');
  await left.locator('article.markdown-body > p').first().click();
  const editor=left.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  await editor.press('Control+End');
  await page.keyboard.insertText('新增的巡查记录。');
  await a.click();
  await expect(workspace.locator('.ai-result-heading')).toContainText('基于修改前的正文');
  await expect(workspace.locator('.ai-result')).toHaveText('首版说明。');
  expect(held).toHaveLength(1);
  const refresh=workspace.getByRole('button',{name:'用最新正文解释'});
  await refresh.click();
  await expect.poll(()=>held.length).toBe(2);
  expect(held[1].request().postDataJSON().messages.at(-1).content).toContain('新增的巡查记录。');
  await held[1].fulfill({status:403,json:{error:{message:'fixture'}}});
  await expect(workspace.locator('.ai-result')).toHaveText('首版说明。');
  await refresh.click();
  await expect.poll(()=>held.length).toBe(3);
  await reply(held[2],'新版说明。');
  await expect(workspace.locator('.ai-result')).toHaveText('新版说明。');
  await expect(refresh).toHaveCount(0);
  await a.click();await a.click();
  await expect(workspace.locator('.ai-result')).toHaveText('新版说明。');
  expect(held).toHaveLength(3);
});

test('the open workspace follows its document on swap and streaming text stays with its request', async ({page}) => {
  const {a, b, workspace} = await prepare(page);
  await page.evaluate((endpoint) => {
    const original = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url !== endpoint) return original(input, options);
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          const send = (data: string) => controller.enqueue(encoder.encode('data: ' + data + '\n\n'));
          const frame = (content: string) => send(JSON.stringify({choices:[{delta:{content}}]}));
          frame('北门已查。');
          window.addEventListener('finish-fixture-stream',() => {
            frame('沿岸复核。');
            send(JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]}));
            send('[DONE]');
            controller.close();
          },{once:true});
        },
      });
      return Promise.resolve(new Response(body,{headers:{'Content-Type':'text/event-stream'}}));
    };
  },endpoint);
  await workspace.getByRole('button',{name:'解释全文',exact:true}).click();
  await expect(workspace.locator('.ai-result')).toHaveText('北门已查。');
  await page.getByRole('button',{name:'交换文档',exact:true}).click();
  await expect(workspace).toContainText('北站记录.md · 全文 · 右侧');
  await expect(a).toHaveAttribute('aria-expanded','true');
  await expect(b).toHaveAttribute('aria-expanded','false');
  await a.click();
  await expect(workspace).toHaveCount(0);
  await b.click();
  await expect(workspace).toContainText('南站记录.md · 全文 · 左侧');
  await expect(workspace.locator('.ai-result')).toHaveCount(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('finish-fixture-stream')));
  await expect(a).toHaveAccessibleName('查看 AI 结果');
  await expect(workspace.locator('.ai-result')).toHaveCount(0);
  await a.click();
  await expect(workspace.locator('.ai-result')).toHaveText('北门已查。沿岸复核。');
  await a.click();
  await expect(a).toHaveAccessibleName('全文 AI');
});

test('a failed background task reports its own document and its retry sends the matching source', async ({
  page,
}) => {
  const held: Route[] = [];
  await page.route(endpoint, (route) => {
    held.push(route);
  });
  const { a, b, workspace } = await prepare(page);
  await workspace.getByRole('button', { name: '解释全文', exact: true }).click();
  await expect.poll(() => held.length).toBe(1);
  await b.click();
  await held[0].fulfill({
    status: 403,
    json: { error: { message: 'fixture failure' } },
  });
  await expect(a).toHaveAccessibleName('查看 AI 请求');
  await expect(
    workspace.getByRole('button', { name: '确认重新发送全文' }),
  ).toHaveCount(0);
  await a.click();
  await expect(workspace).toContainText('北站记录.md');
  await workspace.getByRole('button', { name: '确认重新发送全文' }).click();
  await expect.poll(() => held.length).toBe(2);
  expect(held[1].request().postDataJSON().messages.at(-1).content).toContain(
    aSource,
  );
  await reply(held[1], '北门巡查完成。');
  await expect(workspace.locator('.ai-result')).toHaveText('北门巡查完成。');
  await a.click();
  await expect(a).toHaveAccessibleName('全文 AI');
  await b.click();
  await expect(workspace).toContainText('南站记录.md');
  await expect(workspace.locator('.ai-result')).toHaveCount(0);
});

test('a selection request never changes the full-document badge or opens as the document task', async ({
  page,
}) => {
  const held: Route[] = [];
  await page.route(endpoint, (route) => {
    held.push(route);
  });
  const { a, b, workspace } = await prepare(page);
  await a.click();
  await expect(workspace).toHaveCount(0);
  const right = page
    .locator('.compare-pane[data-side="right"] article p')
    .first();
  await right.evaluate((el) => {
    const s = window.getSelection()!,
      r = document.createRange();
    r.selectNodeContents(el);
    s.removeAllRanges();
    s.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
  });
  const bubble = page.locator('.selection-bubble:visible');
  await bubble.getByRole('button', { name: '选区 AI', exact: true }).click();
  const selection = page.locator(
    '.selection-ai-panel[open]:not(.ai-document-sidebar)',
  );
  await selection.getByRole('button', { name: '解释', exact: true }).click();
  await selection.getByRole('button', { name: /^发送选区/ }).click();
  await expect.poll(() => held.length).toBe(1);
  await selection.getByRole('button', { name: '继续阅读' }).click();
  await expect(b).toHaveAccessibleName('全文 AI');
  await expect(b.locator('.lucide-clock-3')).toHaveCount(0);
  await b.click();
  await expect(workspace).toContainText('南站记录.md · 全文 · 右侧');
  await expect(workspace.getByRole('button', { name: '取消请求' })).toHaveCount(
    0,
  );
  await reply(held[0], '南门下午核看积水。');
  await expect(workspace.locator('.ai-result')).toHaveCount(0);
  await b.click();
  await expect(b).toHaveAccessibleName('全文 AI');
  await page.getByRole('button', { name: '视图', exact:true }).click();
  await page.getByRole('menuitem', { name: '返回 AI 结果', exact:true }).click();
  await expect(selection.locator('.ai-result')).toHaveText('南门下午核看积水。');
  expect(held).toHaveLength(1);
});
