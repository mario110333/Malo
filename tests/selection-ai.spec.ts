import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { clickAction, chooseTheme } from './support/actions';
const url = (path: string) => '/@fs/' + resolve(path).replace(/\\/g, '/');
const source = '# AI\r\n\r\n相同文本😀。\r\n\r\n相同文本😀。\r\n';
const endpoint = 'https://ai.invalid/v1/chat/completions';
const output = resolve(process.env.MALO_SELECTION_AI_EVIDENCE ?? 'output/2026-10-11-selection-ai');
const panel = (page: Page) => page.locator('.selection-ai-panel');
test('document tools belong to the document and the workbench begins without a selected action',async({page})=>{
  await seed(page);await configure(page);
  const trigger=page.locator('.title-document-access').getByRole('button',{name:'全文 AI'});
  await expect(trigger).toBeVisible();await trigger.click();
  await expect(panel(page).locator('.ai-tool-grid [aria-pressed=true]')).toHaveCount(0);
  await expect(panel(page).getByRole('button',{name:/发送全文/})).toHaveCount(0);
  const workspace=panel(page);await expect(workspace.locator('[data-panel-resize]')).toHaveCount(8);
  await page.mouse.click(12,400);await expect(workspace).not.toBeVisible();
});
test('workspace shows the provider logo, exact DeepSeek release and official effort without opening a menu',async({page})=>{
  await seed(page);
  await page.evaluate(async moduleUrl=>{
    const {configureAiService}=await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/ai-service');
    await configureAiService({providerId:'deepseek',endpoint:'https://api.deepseek.com/chat/completions',model:'deepseek-flash'},'synthetic-test-credential');
  },url('lib/ai-service.ts'));
  await page.getByRole('button',{name:'全文 AI',exact:true}).click();
  const workspace=panel(page);
  const model=workspace.getByRole('button',{name:/^选择模型 ·/});
  await expect(model).toContainText('DeepSeek-V4.1-Flash-1017');
  await expect.poll(()=>model.locator('img').evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const effort=workspace.getByRole('button',{name:/^思考强度 ·/});
  await effort.click();
  await expect(workspace.getByRole('option')).toHaveText(['服务默认','disabled','low','high','max']);
  await workspace.getByRole('option',{name:'max',exact:true}).click();
  await expect(effort).toContainText('max');
  await model.click();
  await workspace.getByRole('option',{name:/DeepSeek-V4-Pro-0813/}).click();
  await expect(model).toContainText('DeepSeek-V4-Pro-0813');
  await expect(effort).toHaveAccessibleName('思考强度 · 服务默认');
});
test('local model changes use only the thinking settings reported by LM Studio',async({page})=>{
  await seed(page);
  const local='http://127.0.0.1:1234';
  await page.route(local+'/api/v1/models',route=>route.fulfill({json:{models:[
    {type:'llm',key:'sample',display_name:'Sample',capabilities:{reasoning:{allowed_options:['off','high']}}},
    {type:'llm',key:'simple',display_name:'Simple'}
  ]}}));
  await page.evaluate(async ({moduleUrl,local})=>{
    const {configureAiService}=await import(/* @vite-ignore */ moduleUrl) as typeof import('../lib/ai-service');
    await configureAiService({providerId:'lmstudio',endpoint:local+'/v1/chat/completions',model:'initial'});
  },{moduleUrl:url('lib/ai-service.ts'),local});
  await page.getByRole('button',{name:'全文 AI',exact:true}).click();
  const workspace=panel(page), menu=workspace.getByRole('button',{name:/^选择模型 ·/}), effort=workspace.getByRole('button',{name:/^思考强度 ·/});
  await expect(effort).toHaveCount(0);
  await menu.click();await workspace.getByRole('button',{name:'读取服务模型列表'}).click();
  await workspace.getByRole('option',{name:'Sample sample',exact:true}).click();
  await effort.click();
  await expect(workspace.getByRole('option')).toHaveText(['服务默认','off','high']);
  await workspace.getByRole('option',{name:'high',exact:true}).click();await expect(effort).toContainText('high');
  await menu.click();await workspace.getByRole('option',{name:'Simple simple',exact:true}).click();
  await expect(menu).toContainText('Simple');await expect(effort).toHaveCount(0);
});
test('pointer drag moves the title and every edge resizes around its opposite edge',async({page})=>{
  await seed(page);await page.getByRole('button',{name:'全文 AI',exact:true}).click();
  const workspace=panel(page), head=workspace.locator('.floating-panel-head h2');
  const drag=async(box:{x:number;y:number;width:number;height:number},dx:number,dy:number)=>{
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y+dy,{steps:6});await page.mouse.up();
  };
  await head.waitFor({state:'visible'});
  await workspace.evaluate(async element=>{await Promise.all(element.getAnimations().map(animation=>animation.finished));});
  const initial=(await workspace.boundingBox())!;
  await drag((await head.boundingBox())!,initial.x<300?120:-120,75);
  await expect.poll(async()=>(await workspace.boundingBox())!.y).toBeCloseTo(initial.y+75,0);
  for(const edge of ['n','s','e','w','ne','sw','nw','se']){
    const before=(await workspace.boundingBox())!;
    const dx=edge.includes('e')?12:edge.includes('w')?-12:0,dy=edge.includes('n')?-6:edge.includes('s')?6:0;
    await drag((await workspace.locator('[data-panel-resize='+edge+']').boundingBox())!,dx,dy);
    await expect.poll(async()=>(await workspace.boundingBox())!.width).toBeCloseTo(before.width+Math.abs(dx),0);
    await expect.poll(async()=>(await workspace.boundingBox())!.height).toBeCloseTo(before.height+Math.abs(dy),0);
    const moved=(await workspace.boundingBox())!;
    expect(moved.x).toBeCloseTo(before.x+Math.min(0,dx),0);expect(moved.y).toBeCloseTo(before.y+Math.min(0,dy),0);
  }
});
test('tool management follows the active palette and a backdrop click returns to the workbench',async({page})=>{
  await seed(page);await chooseTheme(page,'曜黑');await openSourceAI(page);
  await panel(page).getByRole('button',{name:'管理 AI 工具'}).click();
  const dialog=page.getByRole('dialog',{name:'AI 服务'});
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button',{name:'工具管理'})).toHaveAttribute('aria-pressed','true');
  expect(await dialog.evaluate(el=>getComputedStyle(el).getPropertyValue('--modal-surface').trim())).toBe(await page.locator('.reader-shell').evaluate(el=>getComputedStyle(el).getPropertyValue('--modal-surface').trim()));
  await page.mouse.click(8,200);await expect(dialog).not.toBeVisible();await expect(panel(page)).toBeVisible();
});
test.beforeAll(() => mkdir(output, { recursive: true }));
test.beforeEach(({ page }) =>
  page.on('pageerror', (error) => {
    throw error;
  }),
);
async function seed(page: Page, structured = false, rawSource = source) {
  await page.route('**/__ai_fixture__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>AI isolated fixture</title>',
    }),
  );
  await page.goto('/__ai_fixture__');
  const initial = await page.evaluate(
    async ({ storageUrl, fixtureUrl, structured, source }) => {
      const { ReaderStorage } = (await import(
        /* @vite-ignore */ storageUrl
      )) as typeof import('../lib/reader-storage');
      const fixture = structured
        ? await (
            (await import(
              /* @vite-ignore */ fixtureUrl
            )) as typeof import('./support/main-library-fixture')
          ).mainLibraryFixture()
        : {
            snapshot: {
              imported: [],
              activeId: 'ai-doc',
            } as import('../lib/reader-storage').ReaderSnapshot,
            resources: [],
          };
      fixture.snapshot.imported.push({
        id: 'ai-doc',
        name: 'AI.md',
        content: source,
        addedAt: 1,
        origin: '本地导入',
      });
      fixture.snapshot.imported.push({
        id: 'other',
        name: '保留.txt',
        content: '独立人工原文',
        draft: '独立人工草稿',
        addedAt: 2,
        origin: '本地导入',
        fileKind: 'text',
      });
      const storage = new ReaderStorage();
      await storage.load();
      await storage.saveWithResources(fixture.snapshot, fixture.resources);
      storage.close();
      return fixture.snapshot;
    },
    {
      storageUrl: url('lib/reader-storage.ts'),
      fixtureUrl: url('tests/support/main-library-fixture.ts'),
      structured,
      source: rawSource,
    },
  );
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  return initial;
}
async function configure(page: Page) {
  await page.evaluate(
    async ({ moduleUrl, endpoint }) => {
      const { configureAiService } = (await import(
        /* @vite-ignore */ moduleUrl
      )) as typeof import('../lib/ai-service');
      await configureAiService(
        { endpoint, model: 'test-model' },
        'synthetic-credential',
      );
    },
    { moduleUrl: url('lib/ai-service.ts'), endpoint },
  );
}
async function mock(page: Page, result = '改写后的文字😀。') {
  const requests: {
    model: string;
    messages: { role: string; content: string }[];
  }[] = [];
  await page.route(endpoint, async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        choices: [{ message: { content: result }, finish_reason: 'stop' }],
      },
    });
  });
  return requests;
}
async function selectSource(page: Page, line = 2) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+Home');
  for (let i = 0; i < line; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
}
async function openSourceAI(page: Page) {
  await clickAction(page, '源码编辑');
  await selectSource(page);
  await page.getByRole('button', { name: '格式', exact: true }).click();
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await expect(panel(page)).toBeVisible();
}
async function result(page: Page, action = '润色') {
  await panel(page).getByRole('button', { name: action, exact: true }).click();
  await panel(page).getByRole('button',{name:/^发送选区/}).click();
  await expect(panel(page).getByLabel('建议稿')).toBeVisible();
}
async function showPreview(page:Page) {
  const preview=panel(page).locator('.ai-input-preview');
  if(await preview.getAttribute('open')===null)await preview.locator('summary').click();
}
async function selectBody(page: Page, selector: string) {
  await page.locator(selector).evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
}
async function saveTaskAiConfiguration(page: Page) {
  const config = page.getByRole('dialog', {name:'AI 服务',exact:true});
  await expect(config).toBeVisible();
  await config.getByRole('button',{name:/^服务提供方 ·/}).click();
  await config.getByRole('button',{name:'自定义兼容服务',exact:true}).click();
  await config.getByLabel('AI 服务地址').fill(endpoint);
  await config.getByLabel('AI 模型').fill('test-model');
  await config.getByLabel('AI API 凭据').fill('synthetic-credential');
  await config.getByRole('button',{name:'保存并返回',exact:true}).click();
  await expect(config).not.toBeVisible();
  await expect(panel(page)).toBeVisible();
}
test('single AI launcher keep the right selection, fit a narrow viewport and require an explicit send', async ({page}) => {
  await seed(page);
  const requests = await mock(page, 'Translation of the selected passage');
  await page.getByRole('button', {name:'双文档对照',exact:true}).click();
  await selectBody(page, '.compare-pane[data-side="right"] article p:first-of-type');
  const bubble = page.locator('.selection-bubble:visible');
  const star=bubble.getByRole('button',{name:'选区 AI',exact:true});
  await expect(star.locator('svg')).toHaveCount(1);
  for (const name of ['解释','翻译','问这段']) await expect(bubble.getByRole('button',{name,exact:true})).toHaveCount(0);
  await star.focus();await page.keyboard.press('Enter');
  await panel(page).getByRole('button',{name:'翻译',exact:true}).click();
  await panel(page).locator('.ai-input-preview summary').click();
  const held=await panel(page).locator('.ai-input-preview .ai-markdown').innerText();
  expect(held).toBe('独立人工草稿');
  const box = (await panel(page).boundingBox())!, right = (await page.locator('.compare-pane[data-side="right"]').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(right.x-1);
  expect(requests).toHaveLength(0);
  await page.setViewportSize({width:480,height:360});
  const setup = panel(page).getByRole('button',{name:'配置 AI 服务',exact:true});
  await expect(panel(page).getByText('配置后即可使用，当前内容尚未发送。',{exact:true})).toBeVisible();
  await expect(setup).toBeInViewport();
  await expect(panel(page).getByRole('button',{name:'发送选区 · 翻译',exact:true})).toHaveCount(0);
  await setup.click();
  const config=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await config.getByRole('button',{name:'取消',exact:true}).click();
  await showPreview(page);
  await expect(panel(page).locator('.ai-input-preview .ai-markdown')).toHaveText(held);
  await expect(setup).toBeVisible(); expect(requests).toHaveLength(0);
  await setup.click();await saveTaskAiConfiguration(page);
  const send = panel(page).getByRole('button',{name:'发送选区 · 翻译',exact:true});
  await showPreview(page);
  await expect(panel(page).locator('.ai-input-preview .ai-markdown')).toHaveText(held);
  expect(requests).toHaveLength(0);
  await expect(send).toBeInViewport();
  await send.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByLabel('AI 阅读结果')).toHaveText('Translation of the selected passage');
  expect(requests).toHaveLength(1);
  expect(requests[0].messages[1]).toEqual({role:'user',content:held});
  await panel(page).getByRole('button',{name:'关闭 AI 结果',exact:true}).click();
  await expect(panel(page)).not.toBeVisible();
});

test('selection configuration returns to fixed snapshot; reading result saves cited annotation without changing original', async ({
  page,
}) => {
  await seed(page);
  await openSourceAI(page);
  await panel(page).getByRole('button', { name: '配置 AI 服务' }).click();
  await saveTaskAiConfiguration(page);
  await showPreview(page);
  await expect(panel(page).getByLabel('本次发送的文字')).toHaveValue('相同文本😀。');
  await panel(page).getByRole('button', { name: '关闭 AI 结果' }).click();
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  const requests = await mock(page, '选段解释，包含待核对的背景。');
  await selectBody(page, '.markdown-body:visible p:first-of-type');
  const bubble=page.locator('.selection-bubble:visible');
  await bubble.getByRole('button', { name: '选区 AI', exact: true }).click();
  await expect(panel(page).locator('.ai-input-preview summary')).toContainText('选中原文');
  await showPreview(page);
  await expect(panel(page).getByLabel('本次发送的文字')).toHaveValue('相同文本😀。');
  expect(requests).toHaveLength(0);
  await panel(page).getByRole('button',{name:'解释',exact:true}).click();
  await panel(page).getByRole('button', { name: '发送选区 · 解释', exact: true }).click();
  await expect(panel(page).getByLabel('AI 阅读结果')).toContainText('选段解释');
  const saveAnnotation = panel(page).getByRole('button', { name: '保存为批注' });
  await expect(saveAnnotation).toBeEnabled();
  await saveAnnotation.evaluate((button: HTMLButtonElement) => {
    // Exercise repeat activation in the same turn, before React commits disabled.
    button.click();
    button.click();
    button.click();
  });
  await expect(panel(page).getByRole('button', { name: '批注已保存' })).toBeDisabled();
  await expect
    .poll(async () => (await readLibrary(page)).annotations?.[0]?.note)
    .toContain('AI 解释');
  const stored = await readLibrary(page);
  expect(stored.annotations).toHaveLength(1);
  expect(stored.annotations?.[0]?.anchor.quote).toBe('相同文本😀。');
  expect(stored.imported.find((doc) => doc.id === 'ai-doc')?.content).toBe(
    source,
  );
  expect(
    stored.imported.find((doc) => doc.id === 'ai-doc')?.draft,
  ).toBeUndefined();
  expect(requests).toHaveLength(1);
  expect(requests[0].messages[1]).toEqual({
    role: 'user',
    content: '相同文本😀。',
  });
  expect(JSON.stringify(stored)).not.toContain('synthetic-credential');
});
test('whole-document sidebar renders formatted results, opens both revisions and saves an independent copy', async ({page})=>{
  const original='# 计划\n\n**时间**今天确认，费用保持原约定，申请凭证由本人核对。\n\n- 周一提交\n- 周五回复';
  const revised=original.replace('今天','明天').replace('本人','双方');
  await seed(page,false,original);
  await configure(page);
  const requests=await mock(page,revised);
  await page.getByRole('button',{name:'全文 AI',exact:true}).click();
  const workspace=panel(page);
  await expect(workspace.locator('.ai-input-preview .ai-markdown')).toHaveCount(0);
  await expect(workspace).toHaveClass(/ai-document-sidebar/);
  expect(requests).toHaveLength(0);
  await workspace.getByRole('button', {name:'润色全文',exact:true}).click();
  await expect(workspace.getByLabel('建议稿').locator('strong')).toHaveText('时间');
  await expect(workspace.getByLabel('建议稿').locator('li')).toHaveCount(2);
  expect(requests[0].messages[1].content).toBe(original);
  await workspace.getByRole('button',{name:'对照修改'}).click();
  const review=page.getByRole('dialog',{name:'对照修改',exact:true});
  await expect.poll(()=>review.locator('[data-side=left] del').count()).toBeGreaterThanOrEqual(2);
  expect(await review.locator('[data-side=right] ins').allTextContents()).not.toContain('费用保持原约定');
  await review.getByRole('button',{name:'返回 AI'}).click();
  await workspace.getByRole('button',{name:'保存为独立副本'}).click();
  await expect(workspace.getByRole('button',{name:'已保存副本'})).toBeDisabled();
  const library=await readLibrary(page);
  expect(library.imported.find(doc=>doc.id==='ai-doc')?.content).toBe(original);
  expect(library.imported.find(doc=>doc.name.includes('AI 副本'))?.content).toBe(revised);
});
test('a partial table range preserves the selected cells and leaves out neighbouring content',async({page})=>{
  await seed(page);
  const serialized=await page.evaluate(async(moduleUrl)=>{
    const {readingSelectionMarkdown}=await import(/* @vite-ignore */moduleUrl) as typeof import('../lib/ai-reading-markdown');
    const article=document.createElement('article');
    article.innerHTML='<table><tbody><tr><td>隐去甲</td><td><b>周一</b></td><td>120元</td><td>隐去乙</td></tr></tbody></table>';
    const cells=article.querySelectorAll('td'), range=document.createRange();
    range.setStartBefore(cells[1]);range.setEndAfter(cells[2]);
    return readingSelectionMarkdown(range,range.toString());
  },url('lib/ai-reading-markdown.ts'));
  expect(serialized).toBe('| **周一** | 120元 |\n| --- | --- |');
});
test('visual editing sends emphasis and only adopts a suggestion that keeps it',async({page})=>{
  await seed(page,false,'# 日期\n\n确认**周一**到场。');
  await configure(page);
  const requests=await mock(page,'请于**周一**到场。');
  await clickAction(page,'全文编辑');await selectBody(page,'.ProseMirror p');
  await page.getByRole('button',{name:'选区 AI',exact:true}).click();await result(page);
  expect(requests[0].messages[1].content).toContain('**周一**');
  await panel(page).getByRole('button',{name:'审批并替换原选区'}).click();
  await expect(page.locator('.ProseMirror p strong')).toHaveText('周一');
  await expect(page.locator('.ProseMirror p')).toHaveText('请于周一到场。');
  await panel(page).getByRole('button',{name:'撤销本次采纳'}).click();
  await expect(page.locator('.ProseMirror p')).toHaveText('确认周一到场。');
});

test('source approval fixes initial duplicate range despite new selection and isolates one undo with CRLF retained', async ({
  page,
}) => {
  await seed(page);
  await configure(page);
  await mock(page);
  await openSourceAI(page);
  await result(page);
  await panel(page).screenshot({
    path: resolve(output, 'source-ai-wide-white.png'),
  });
  await selectSource(page, 4);
  await panel(page).getByRole('button', { name: '审批并替换原选区' }).click();
  const expected = source.replace('相同文本😀。', '改写后的文字😀。');
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).imported.find((doc) => doc.id === 'ai-doc')
          ?.draft,
    )
    .toBe(expected);
  await panel(page).getByRole('button', { name: '撤销本次采纳' }).click();
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).imported.find((doc) => doc.id === 'ai-doc')
          ?.draft,
    )
    .toBeUndefined();
  expect(
    (await readLibrary(page)).imported.find((doc) => doc.id === 'other')?.draft,
  ).toBe('独立人工草稿');
});
test('source complex syntax and formatted AI output remain auxiliary without changing the draft', async ({
  page,
}) => {
  const raw =
    '# AI\r\n\r\n普通文字。\r\n\r\n```text\r\n代码内容。\r\n```\r\n\r\n$$\r\n公式内容。\r\n$$\r\n\r\n| 项目 | 值 |\r\n| --- | --- |\r\n';
  await seed(page, false, raw);
  await configure(page);
  await mock(page);
  await clickAction(page, '源码编辑');
  for (const line of [5, 9, 12]) {
    await selectSource(page, line);
    await page.getByRole('button', { name: '选区 AI', exact: true }).click();
    await result(page);
    await expect(
      panel(page).getByRole('button', { name: '审批并替换原选区' }),
    ).toBeDisabled();
    await expect(
      panel(page).getByText(/复杂语法或跨行范围仅支持辅助/),
    ).toBeVisible();
    await panel(page).getByRole('button', { name: '关闭 AI 结果' }).click();
  }
  await mock(page, '新段落\n**格式文字**');
  await selectSource(page);
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await result(page);
  await expect(
    panel(page).getByRole('button', { name: '审批并替换原选区' }),
  ).toBeDisabled();
  await expect(panel(page).getByText(/包含换行或Markdown标记/)).toBeVisible();
  const stored = await readLibrary(page);
  expect(stored.imported.find((doc) => doc.id === 'ai-doc')?.content).toBe(raw);
  expect(
    stored.imported.find((doc) => doc.id === 'ai-doc')?.draft,
  ).toBeUndefined();
  expect(stored.imported.find((doc) => doc.id === 'other')?.draft).toBe(
    '独立人工草稿',
  );
});

test('source edit and lock prevent stale approval; cancelled and failed requests never write and explicit retry reuses original snapshot', async ({
  page,
}) => {
  await seed(page);
  await configure(page);
  let resolveRequest: (() => void) | undefined,
    count = 0;
  await page.route(endpoint, async (route) => {
    count++;
    if (count === 1) {
      await new Promise<void>((resolve) => {
        resolveRequest = resolve;
      });
      await route
        .fulfill({
          json: {
            choices: [
              { message: { content: '迟到改写' }, finish_reason: 'stop' },
            ],
          },
        })
        .catch(() => {});
    } else if (count === 2)
      await route.fulfill({
        status: 503,
        body: 'do not display provider body',
      });
    else
      await route.fulfill({
        json: {
          choices: [
            { message: { content: '完整恢复建议' }, finish_reason: 'stop' },
          ],
        },
      });
  });
  await openSourceAI(page);
  await panel(page)
    .getByRole('button', { name: '润色', exact: true })
    .click();
  await panel(page).getByRole('button',{name:/^发送选区/}).click();
  await expect.poll(() => count).toBe(1);
  await panel(page).getByRole('button', { name: '取消请求' }).click();
  resolveRequest!();
  await expect(panel(page).getByText(/已停止接收/)).toBeVisible();
  await panel(page).getByRole('button', { name: '确认重新发送原选区' }).click();
  await expect(panel(page).getByText(/服务拒绝请求/)).toBeVisible();
  expect(await panel(page).textContent()).not.toContain('do not display');
  await panel(page).getByRole('button', { name: '确认重新发送原选区' }).click();
  await expect(panel(page).getByLabel('建议稿')).toHaveText('完整恢复建议');
  await page.getByRole('button', { name: '锁定文档', exact: true }).click();
  await expect(
    panel(page).getByRole('button', { name: '审批并替换原选区' }),
  ).toBeDisabled();
  await page.getByRole('button', { name: '解锁文档', exact: true }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('人工新内容');
  await expect(
    panel(page).getByRole('button', { name: '审批并替换原选区' }),
  ).toBeDisabled();
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).imported.find((doc) => doc.id === 'ai-doc')
          ?.draft,
    )
    .toBe(source + '人工新内容');
  expect(count).toBe(3);
});
test('visual paragraph suggestion preserves heading and isolates later typing from AI undo', async ({
  page,
}) => {
  await seed(page);
  await configure(page);
  await mock(page);
  await clickAction(page, '全文编辑');
  await selectBody(page, '.ProseMirror p:first-of-type');
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await result(page);
  await panel(page).getByRole('button', { name: '审批并替换原选区' }).click();
  await expect(page.locator('.ProseMirror p').first()).toHaveText(
    '改写后的文字😀。',
  );
  await expect(page.locator('.ProseMirror h1')).toHaveText('AI');
  await page.locator('.ProseMirror').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('后续编辑');
  await expect(
    panel(page).getByRole('button', { name: '撤销本次采纳' }),
  ).toBeDisabled();
  await page.locator('.ProseMirror').press('Control+z');
  await expect(page.locator('.ProseMirror')).not.toContainText('后续编辑');
  await page.locator('.ProseMirror').press('Control+z');
  await expect(page.locator('.ProseMirror p').first()).toHaveText(
    '相同文本😀。',
  );
});
test('structured cell replace insert undo preserves table spans provenance human draft and one editor across narrow proofreading', async ({
  page,
}) => {
  const initial = await seed(page, true);
  await configure(page);
  await mock(page, 'AI 单元格建议');
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '编辑校订稿', exact: true }).click();
  await selectBody(page, '.ProseMirror [data-structured-block="cell-a-text"]');
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await result(page);
  await panel(page).getByRole('button', { name: '审批并替换原选区' }).click();
  await expect(
    page.locator('[data-structured-block="cell-a-text"]'),
  ).toHaveText('AI 单元格建议');
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).imported[0].structured!.working!.content
          .blocks[1].provenance,
    )
    .toBe(
      initial.imported[0].structured!.working!.content.blocks[1].provenance,
    );
  await panel(page).getByRole('button', { name: '撤销本次采纳' }).click();
  await expect
    .poll(async () =>
      JSON.stringify(
        (await readLibrary(page)).imported[0].structured!.working!.content,
      ),
    )
    .toBe(JSON.stringify(initial.imported[0].structured!.working!.content));
  await panel(page).getByRole('button', { name: '关闭 AI 结果' }).click();
  await selectBody(page, '.ProseMirror [data-structured-block="cell-a-text"]');
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await result(page);
  await panel(page).getByRole('button', { name: '插入原段落之后' }).click();
  await expect(page.locator('.ProseMirror')).toContainText('AI 单元格建议');
  await panel(page).getByRole('button', { name: '撤销本次采纳' }).click();
  await panel(page).getByRole('button', { name: '关闭 AI 结果' }).click();
  await chooseTheme(page, '墨青');
  await page.setViewportSize({ width: 480, height: 360 });
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page
    .getByRole('menuitem', { name: '原件与稿校对', exact: true })
    .click();
  await selectBody(page, '.ProseMirror [data-structured-block="cell-a-text"]');
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await result(page);
  await expect(panel(page)).toHaveAttribute('data-modal', 'true');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await panel(page).screenshot({
    path: resolve(output, 'structured-ai-narrow-ink.png'),
  });
  const buttons = await panel(page)
    .getByRole('button', { name: '审批并替换原选区' })
    .boundingBox();
  expect(buttons!.x).toBeGreaterThanOrEqual(0);
  expect(buttons!.y + buttons!.height).toBeLessThanOrEqual(360);
  const stored = await readLibrary(page);
  expect(stored.imported[0].structured!.saved).toEqual(
    initial.imported[0].structured!.saved,
  );
  expect(stored.imported[0].recognition).toEqual(
    initial.imported[0].recognition,
  );
  expect(stored.imported.find((doc) => doc.id === 'other')?.draft).toBe(
    '独立人工草稿',
  );
});

test('dual document keeps result on original side; switching editor cannot approve into the other human draft', async ({
  page,
}) => {
  await seed(page);
  await mock(page, '双篇固定建议');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('.compare-pane[data-side="left"]'),
    right = page.locator('.compare-pane[data-side="right"]');
  await left.locator('article p').first().click();
  await expect(left.locator('.ProseMirror')).toBeVisible();
  await selectBody(
    page,
    '.compare-pane[data-side="left"] .ProseMirror p:first-of-type',
  );
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await panel(page).getByRole('button', { name: '配置 AI 服务' }).click();
  await saveTaskAiConfiguration(page);
  await result(page);
  await expect(panel(page).locator('.floating-panel-head')).toContainText(
    '左侧',
  );
  for (const bubble of await page.locator('.selection-bubble:popover-open').all()) {
    await expect(bubble).toHaveCSS('visibility','hidden');
    await expect(bubble).toHaveCSS('pointer-events','none');
  }
  await right.locator('article p').first().click();
  await expect(right.locator('.ProseMirror')).toBeVisible();
  await expect(panel(page)).not.toBeVisible();
  await page.getByRole('button',{name:'视图',exact:true}).click();
  await expect(page.getByRole('menuitem',{name:'返回 AI 结果',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  await left.getByRole('combobox',{name:'左侧文档'}).focus();
  await page.getByRole('button',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'返回 AI 结果',exact:true}).click();
  await expect(panel(page).getByRole('button',{name:'审批并替换原选区'})).toHaveCount(0);
  await expect(panel(page)).toContainText('原编辑视图已结束');
  const sideBox=(await left.boundingBox())!;
  await expect.poll(async()=>{const result=(await panel(page).boundingBox())!;return result.x+result.width;}).toBeLessThanOrEqual(sideBox.x+sideBox.width);
  await panel(page).getByRole('button', { name: '关闭 AI 结果' }).click();
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page
    .getByRole('menuitem', { name: '返回 AI 结果', exact: true })
    .click();
  await expect(panel(page).getByLabel('建议稿')).toHaveText('双篇固定建议');
  const stored = await readLibrary(page);
  expect(
    stored.imported.find((doc) => doc.id === 'ai-doc')?.draft,
  ).toBeUndefined();
  expect(stored.imported.find((doc) => doc.id === 'other')?.draft).toBe(
    '独立人工草稿',
  );
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
});

test('composition blocks AI approval and cross-block ranges stay reading-only without destroying paragraph structure', async ({
  page,
}) => {
  await seed(page);
  await configure(page);
  await mock(page);
  await clickAction(page, '全文编辑');
  await selectBody(page, '.ProseMirror p:first-of-type');
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await result(page);
  await page.locator('.ProseMirror').evaluate((element) =>
    element.dispatchEvent(
      new CompositionEvent('compositionstart', {
        bubbles: true,
        data: '未提交',
      }),
    ),
  );
  await expect(
    panel(page).getByRole('button', { name: '审批并替换原选区' }),
  ).toBeDisabled();
  await page
    .locator('.ProseMirror')
    .evaluate((element) =>
      element.dispatchEvent(
        new CompositionEvent('compositionend', { bubbles: true, data: '' }),
      ),
    );
  await panel(page).getByRole('button', { name: '关闭 AI 结果' }).click();
  await page.locator('.ProseMirror').evaluate((element) => {
    const paragraphs = element.querySelectorAll('p'),
      range = document.createRange();
    range.setStart(paragraphs[0].firstChild!, 0);
    range.setEnd(paragraphs[1].firstChild!, paragraphs[1].textContent!.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.getByRole('button', { name: '选区 AI', exact: true }).click();
  await result(page);
  await expect(
    panel(page).getByRole('button', { name: '审批并替换原选区' }),
  ).toBeDisabled();
  await expect(
    panel(page).getByText(/跨块或复杂对象仅支持阅读辅助/),
  ).toBeVisible();
  await expect(page.locator('.ProseMirror p')).toHaveCount(2);
  expect(
    (await readLibrary(page)).imported.find((doc) => doc.id === 'ai-doc')
      ?.draft,
  ).toBeUndefined();
});

test('narrow AI settings keeps configuration scope explicit and removes credentials without touching the saved human draft', async ({
  page,
}) => {
  await seed(page);
  await page.setViewportSize({ width: 480, height: 360 });
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  const settings = page.locator('.settings-window');
  await settings.getByRole('button', { name: '通用', exact: true }).click();
  await settings.locator('.ai-service-settings h4').scrollIntoViewIfNeeded();
  const privacy=settings.locator('details').filter({has:page.getByText('服务与隐私',{exact:true})});
  await expect(privacy).not.toHaveAttribute('open','');
  await privacy.locator('summary').click();
  await expect(privacy.getByText(/浏览器凭据仅保留在本次会话/)).toBeVisible();
  await privacy.locator('summary').click();
  await settings.screenshot({
    path: resolve(output, 'ai-settings-narrow-intro-white.png'),
  });
  await settings.getByRole('button',{name:/^服务提供方 ·/}).click();
  await settings.getByRole('button',{name:'自定义兼容服务',exact:true}).click();
  await settings.getByLabel('AI 服务地址').fill(endpoint);
  await settings.getByLabel('AI 模型').fill('test-model');
  await settings.getByLabel('AI API 凭据').fill('synthetic-credential');
  await settings.getByRole('button', { name: '保存 AI 配置' }).click();
  await expect(
    settings.getByText('已保存 AI 配置'),
  ).toBeVisible();
  await settings.screenshot({
    path: resolve(output, 'ai-settings-narrow-white.png'),
  });
  expect(
    await settings.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await settings.getByRole('button', { name: '移除 AI 配置' }).click();
  await expect(settings.getByText('AI 配置与凭据已移除。')).toBeVisible();
  await settings.getByLabel('界面语言').selectOption('en');
  expect(
    await settings.locator('.ai-service-settings').textContent(),
  ).not.toMatch(/[\u3400-\u9fff]/);
  await settings.getByLabel('Interface language').selectOption('zh-TW');
  await expect(settings.locator('.ai-service-settings h4')).toContainText('AI');
  await expect(
    settings.getByRole('button', { name: /移除 AI/ }),
  ).toBeDisabled();
  await settings.getByLabel('介面語言').selectOption('zh-CN');
  await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
  await expect(settings).not.toBeVisible();
  const stored = await readLibrary(page);
  expect(JSON.stringify(stored)).not.toContain('synthetic-credential');
  expect(stored.imported.find((doc) => doc.id === 'other')?.draft).toBe(
    '独立人工草稿',
  );
  const status = await page.evaluate(
    async (moduleUrl) =>
      (
        (await import(
          /* @vite-ignore */ moduleUrl
        )) as typeof import('../lib/ai-service')
      ).getAiServiceStatus(),
    url('lib/ai-service.ts'),
  );
  expect(status.configured).toBe(false);
  // The WebView bridge is simulated here. DPAPI corruption/clear is separately
  // exercised against the actual Windows service, without a product profile.
  // Start a component-only page; changing the host of a running product root
  // would invalidate native effects and is not a real platform transition.
  await page.addInitScript(() => {
    const listeners = new Set<(event: { data: unknown }) => void>();
    const chrome =
      (window as Window & { chrome?: { webview?: unknown } }).chrome ?? {};
    chrome.webview = {
      addEventListener: (
        _: string,
        listener: (event: { data: unknown }) => void,
      ) => listeners.add(listener),
      removeEventListener: (
        _: string,
        listener: (event: { data: unknown }) => void,
      ) => listeners.delete(listener),
      postMessage: (message: string) => {
        if (!message.startsWith('ai:')) return;
        const { operation, requestId } = JSON.parse(message.slice(3));
        queueMicrotask(() => {
          const data =
            operation === 'clear'
              ? { type: 'ai-result', requestId, ok: true, result: true }
              : {
                  type: 'ai-result',
                  requestId,
                  ok: false,
                  error: {
                    code: operation === 'configure' ? 'busy' : 'storage-failed',
                  },
                };
          for (const listener of listeners) listener({ data });
        });
      },
    };
    Object.defineProperty(window, 'chrome', {
      value: chrome,
      configurable: true,
    });
  });
  // A real HTML entry under Vite's desktop root gets the normal React preamble;
  // an /@fs/ HTML file is served raw and cannot initialize JSX dependencies.
  await page.goto('/test-fixtures/ai-settings.html');
  const recovery = page.locator('.ai-service-settings');
  await expect(
    recovery.getByText('配置无法读取，可移除损坏配置后重新填写。'),
  ).toBeVisible();
  await expect(
    recovery.getByRole('button', { name: '移除 AI 配置' }),
  ).toBeEnabled();
  await recovery.getByLabel('AI 服务地址').fill(endpoint);
  await recovery.getByLabel('AI 模型').fill('test-model');
  await recovery.getByLabel('AI API 凭据').fill('synthetic-credential');
  await recovery.getByRole('button', { name: '保存 AI 配置' }).click();
  await expect(
    recovery.getByText('请先取消当前 AI 请求，再修改服务配置。'),
  ).toBeVisible();
  await recovery.getByRole('button', { name: '移除 AI 配置' }).click();
  await expect(recovery.getByText('AI 配置与凭据已移除。')).toBeVisible();
  expect(
    (await readLibrary(page)).imported.find((doc) => doc.id === 'other')?.draft,
  ).toBe('独立人工草稿');
});
