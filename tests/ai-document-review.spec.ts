import { expect, test, type Page } from '@playwright/test';

import { readLibrary } from './support/storage';
import { changeScale, compareWith, focusPane, pane as documentPane, zoomLabel } from './support/malo';
import { rebaseReviewDraft } from '../lib/ai-review-rebase';

const title = '# 河岸巡查';
const original = '居民**提交申请后**，可以领取记录表。';
const revised = '居民**提交申请后**，可领取记录表。';
const last = '工作人员核对水位，并记录水深。';
const documentText = [title, original, last].join('\n\n');
const endpoint = 'https://api.deepseek.com/chat/completions';

async function prepare(page: Page, source = documentText) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[data-open-files]').setInputFiles({
    name: '河岸巡查.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(source),
  });
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '全文 AI', exact: true }).click();
  const workspace = page.locator('.ai-document-sidebar[open]');
  await workspace.getByRole('button', { name: '配置 AI 服务' }).click();
  const settings = page.getByRole('dialog', { name: 'AI 服务', exact: true });
  await settings.getByRole('button', { name: /^服务提供方/ }).click();
  await settings.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await settings.getByLabel('AI API 凭据').fill('local-review-fixture');
  await settings.getByRole('button', { name: '保存并返回' }).click();
  return workspace;
}

async function confirmAdoption(page: Page) {
  const dialog = page.locator('.malo-review-confirm');
  await expect(dialog).toBeVisible();
  for (const check of await dialog.getByRole('checkbox').all()) await check.check();
  await dialog.getByRole('button', {name:/^(确认采纳|采用建议稿排版)/}).click();
  await expect(dialog).toBeHidden();
}

test('a text-only figure round-trip retains its download link and a rejected reply retains readable text', async ({page}) => {
  const source = '水位记录。\n\n![水位图](art/river.png)\n\n[下载原图](art/river.png) · [说明](notes.md)';
  let sent = '', duplicate = false;
  await page.route(endpoint, async route => {
    const message = route.request().postDataJSON().messages.at(-1).content;
    expect(typeof message).toBe('string');
    sent = message.split('\n\n[图片范围')[0];
    const result = duplicate ? '已收到的第一句。\n\n已收到的第二句。\n\n⟦img-1⟧ ⟦img-1⟧' : sent;
    await route.fulfill({json:{choices:[{message:{content:result},finish_reason:'stop'}]}});
  });
  const workspace = await prepare(page,source);
  await workspace.getByRole('button', {name:'润色全文',exact:true}).click();
  await workspace.getByRole('button',{name:'按此图片范围继续'}).click();
  await expect(workspace.getByRole('button',{name:'复制结果',exact:true})).toBeVisible();
  expect(sent).not.toContain('art/river.png');
  expect(sent).toContain('[说明](notes.md)');
  await expect(workspace.locator('.ai-result')).toContainText('下载原图');
  duplicate = true;
  await workspace.getByRole('button', {name:'翻译全文',exact:true}).click();
  await workspace.getByRole('button',{name:'按此图片范围继续'}).click();
  await expect(workspace.getByRole('alert')).toContainText('未完整保留');
  await expect(workspace.locator('.ai-result')).toContainText('已收到的第二句');
  await expect(workspace.getByRole('button',{name:'复制已收到的文字'})).toBeVisible();
  await expect(workspace.getByRole('button',{name:'保存为独立副本'})).toHaveCount(0);
});

test('switching between a multi-level and two-level model keeps the effort control in place',async ({page})=>{
  const workspace=await prepare(page);
  const effort=workspace.getByRole('button',{name:/^思考强度 ·/});
  async function settledEffort(){
    await workspace.evaluate(async el=>{await Promise.allSettled(el.getAnimations({subtree:true}).filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished));});
    return effort.boundingBox();
  }
  const before=await settledEffort();
  const popup=workspace.locator('.ai-service-popup:popover-open');
  await effort.click();
  await expect(popup.getByRole('option')).toHaveText(['disabled','low','high默认','max']);
  if (process.env.MALO_REVIEW_EVIDENCE) await workspace.screenshot({path:process.env.MALO_REVIEW_EVIDENCE+'/multiple-levels.png'});
  await page.keyboard.press('Escape');
  await workspace.getByRole('button',{name:/^选择模型 ·/}).click();
  await popup.getByRole('button',{name:'管理 AI 服务'}).click();
  const settings=page.getByRole('dialog',{name:'AI 服务',exact:true});
  await settings.getByRole('button',{name:/^服务提供方/}).click();
  const plamo = settings.getByRole('button', {name: 'Preferred Networks PLaMo', exact: true});
  await expect(plamo.locator('.ai-brand-icon > svg')).toBeVisible();
  await plamo.click();
  const selected = settings.getByRole('button', {name: /^服务提供方 · Preferred Networks PLaMo$/});
  await expect(selected.locator('.ai-brand-icon > svg')).toBeVisible();
  await settings.getByLabel('AI API 凭据').fill('local-two-level-fixture');
  await settings.getByRole('button',{name:'保存并返回'}).click();
  const model = workspace.getByRole('button', {name: /^选择模型 ·/});
  await expect(model).toContainText('PLaMo');
  await expect(model.locator('.ai-brand-icon > svg')).toBeVisible();
  const after=await settledEffort();
  expect(after!.x).toBeCloseTo(before!.x,0);
  await effort.click();
  await expect(popup.getByRole('option')).toHaveText(['自动','none','medium']);
  if (process.env.MALO_REVIEW_EVIDENCE) await workspace.screenshot({path:process.env.MALO_REVIEW_EVIDENCE+'/two-levels.png'});
});

test('a partial translation can be read, stopped and kept without accepting late text', async ({
  page,
}) => {
  const workspace = await prepare(page);
  await page.evaluate((endpoint) => {
    const oldFetch = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url !== endpoint) return oldFetch(input, options);
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          const frame = (content: string) =>
            controller.enqueue(
              encoder.encode(
                'data: ' +
                  JSON.stringify({ choices: [{ delta: { content } }] }) +
                  '\n\n',
              ),
            );
          frame('First paragraph.');
          options?.signal?.addEventListener(
            'abort',
            () => {
              frame(' Late text.');
              controller.close();
            },
            { once: true },
          );
        },
      });
      return Promise.resolve(
        new Response(body, {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
    };
  }, endpoint);
  await workspace.getByRole('button', {name:'翻译全文', exact: true }).click();
  await expect(workspace.locator('.ai-result')).toHaveText('First paragraph.');
  await workspace.getByRole('button', { name: '对照阅读' }).click();
  const review = page.locator('dialog.ai-review-window[open]');
  await expect(review.locator('[data-side=right]')).toContainText(
    'First paragraph.',
  );
  await review.getByRole('button', { name: '回到 AI' }).click();
  await workspace.getByRole('button', { name: '取消请求' }).click();
  await expect(workspace.locator('.ai-result')).toHaveText('First paragraph.');
  await expect(workspace.getByRole('button', { name: '取消请求' })).toHaveCount(
    0,
  );
});
test('document translation, paragraph acceptance and a plain document summary use their own reading actions', async ({
  page,
}) => {
  let answer =
    '# Riverside inspection\n\nResidents can collect the form after applying.\n\nStaff record the water depth.';
  let requests = 0;
  await page.route(endpoint, async (route) => {
    const data = route.request().postDataJSON();
    expect(data.stream).toBe(true);
    expect(data.messages.at(-1).content).toContain(original);
    requests++;
    await route.fulfill({
      json: {
        choices: [
          {
            message: { role: 'assistant', content: answer },
            finish_reason: 'stop',
          },
        ],
      },
    });
  });
  const workspace = await prepare(page);
  async function submit(label: string) {
    await workspace.getByRole('button', { name: label+'全文', exact: true }).click();
    await expect(workspace.locator('.ai-result')).toBeVisible();
  }
  await submit('翻译');
  await workspace.getByRole('button', { name: '对照阅读' }).click();
  const review = page.locator('dialog.ai-review-window[open]');
  await expect(review.locator('[data-side=left]')).toContainText(
    original.replaceAll('**', ''),
  );
  await expect(review.locator('[data-side=right]')).toContainText(
    'after applying',
  );
  if (process.env.MALO_REVIEW_EVIDENCE) await page.screenshot({path:process.env.MALO_REVIEW_EVIDENCE+'/translation.png'});
  await page.setViewportSize({ width: 430, height: 750 });
  await review.getByRole('button', { name: '译文', exact: true }).click();
  await expect(review.locator('[data-side=right]')).toBeVisible();
  await expect(review.locator('[data-side=left]')).toBeHidden();
  await review.getByRole('button', { name: '回到 AI' }).click();
  await page.setViewportSize({ width: 1200, height: 820 });
  answer = [title, revised, last].join('\n\n');
  await submit('润色');
  await workspace.getByRole('button', { name: '对照修改' }).click();
  await expect(review.locator('del')).toHaveText('以');
  await expect(
    review.locator('[data-side=right] [data-active] strong'),
  ).toHaveText('提交申请后');
  if (process.env.MALO_REVIEW_EVIDENCE) await page.screenshot({path:process.env.MALO_REVIEW_EVIDENCE+'/changes.png'});
  await review.getByRole('button', { name: '采纳此处' }).click();
  await expect(review.getByRole('status')).toContainText('已采纳');
  await review.getByRole('button', { name: '撤销采纳' }).click();
  await expect(review.getByRole('status')).toContainText('已撤销');
  await review.getByRole('button', { name: '回到 AI' }).click();
  answer = '申请后领表，工作人员记录水深。';
  await submit('概括');
  const summary = page.locator('.ai-document-summary:visible');
  await expect(summary).toContainText(answer);
  await expect(summary.getByRole('link')).toHaveCount(0);
  if (process.env.MALO_REVIEW_EVIDENCE) await page.screenshot({path:process.env.MALO_REVIEW_EVIDENCE+'/summary.png'});
  await expect(
    workspace.getByRole('button', { name: /对照阅读|对照修改/ }),
  ).toHaveCount(0);
  expect(requests).toBe(3);
});

test('whole document translation sends the relevant figure and restores protected source in comparison',async ({page})=>{
  const png=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;canvas.getContext('2d')!.fillRect(0,0,16,16);return canvas.toDataURL('image/png');});
  const source=['# 巡查','图 1 标牌决定入口状态。','![图 1 标牌]('+png+')','| 入口 | 水深 |\n|---|---|\n| 北岸 | 12 cm |','```python\nif depth >= 8:\n    flag()\n```','公式 $v=d/t$。','```mermaid\nflowchart LR\n    A[读取] --> B[登记]\n```'].join('\n\n');
  let changed=false, captured=false;
  await page.route(endpoint,async route=>{
    const parts=route.request().postDataJSON().messages.at(-1).content;
    const text=typeof parts==='string'?parts:parts.find((part:{type:string;text:string})=>part.type==='text' && part.text.includes('# 巡查'))?.text;
    captured=Array.isArray(parts) && parts.some((part:{type:string})=>part.type==='image_url');
    const answer=text.split('\n\n[图片范围')[0].replace('# 巡查','# Inspection').replace('A[读取]','A[Read]').replace('B[登记]','B[Record]');
    await route.fulfill({json:{choices:[{message:{content:changed?answer.replace('12 cm','32 cm'):answer},finish_reason:'stop'}]}});
  });
  const workspace=await prepare(page,source);
  const scope = workspace.locator('.document-image-scope');
  await scope.locator(':scope > summary').click();
  const figure = scope.locator('li').first();
  await figure.locator('summary').click();
  await figure.getByRole('combobox').selectOption('image');
  const translate = async () => {
    await workspace.getByRole('button', {name:'翻译全文',exact:true}).click();
    await workspace.getByRole('button', {name:'按此图片范围继续'}).click();
  };
  await translate();
  await expect(workspace.getByRole('button',{name:'复制结果',exact:true})).toBeVisible();
  expect(captured).toBe(true);
  await expect(workspace.locator('.ai-result')).toContainText('if depth >= 8');
  await expect(workspace.locator('.ai-result img')).toHaveCount(1);
  await expect(workspace.locator('.ai-result .katex')).toHaveCount(1);
  await workspace.getByRole('button',{name:'对照阅读'}).click();
  const review=page.locator('dialog.ai-review-window[open]');
  await expect(review.locator('[data-side=right] img')).toHaveCount(1);
  await review.locator('[data-side=right] .mermaid-block').scrollIntoViewIfNeeded();
  await expect(review.locator('[data-side=right] .mermaid-output iframe')).toHaveCount(1,{timeout:20000});
  await review.getByRole('button',{name:'回到 AI'}).click();
  changed=true;
  await workspace.getByRole('button',{name:'概括全文',exact:true}).click();
  await workspace.getByRole('button',{name:'按此图片范围继续'}).click();
  await translate();
  await expect(workspace).toContainText('结果未完整保留原文的段落、对象或表格数据');
  await expect(workspace.getByRole('button',{name:'复制已收到的文字'})).toBeVisible();
  await expect(workspace.getByRole('button',{name:'保存为新文稿'})).toHaveCount(0);
});

test('a reader can pick either revision, copy a drag selection and accept just a single occurrence', async({page})=>{
  const p1='清晨，居民**先到北站**，再到南站领取纸表。';
  const p2='傍晚，值班人员清点器材，并记录天气。';
  const source=[title,p1,p2].join('\n\n');
  const result=[title,p1.replace('北站','东站').replace('南站','西站'),p2.replace('器材','物资')].join('\n\n');
  await page.route(endpoint,route=>route.fulfill({json:{choices:[{message:{content:result},finish_reason:'stop'}]}}));
  const workspace=await prepare(page,source);
  await workspace.getByRole('button', {name:'润色全文',exact:true}).click();
  await workspace.getByRole('button',{name:'对照修改'}).click();
  const review=page.locator('dialog.ai-review-window[open]'),left=review.locator('[data-side=left]'),right=review.locator('[data-side=right]');
  await expect(left.locator('del')).toHaveText(['北','南','器材']);await expect(right.locator('ins')).toHaveText(['东','西','物资']);
  await right.getByText('西',{exact:true}).click();
  await expect(left.locator('del[data-current-change]')).toHaveText('南');
  if(process.env.MALO_REVIEW_EVIDENCE)await review.screenshot({path:process.env.MALO_REVIEW_EVIDENCE+'/all-occurrences.png'});
  await review.getByRole('button',{name:'采纳此处'}).click();
  const draft=async()=>(await readLibrary(page)).imported[0].draft;
  await expect.poll(draft).toBe(source.replace('南站','西站'));
  await review.press('Shift+F3');await expect(right.locator('ins[data-current-change]')).toHaveText('东');
  await review.getByRole('button',{name:'采纳此处'}).click();
  await expect.poll(draft).toBe(source.replace('北站','东站').replace('南站','西站'));
  await left.getByText('南',{exact:true}).click();await review.getByRole('button',{name:'撤销采纳'}).click();
  // Undo follows the last accepted edit even when another change is selected.
  await expect.poll(draft).toBe(source.replace('南站','西站'));
  await review.getByRole('button',{name:'撤销采纳'}).click();
  await expect.poll(async () => (await draft()) ?? source).toBe(source);
  await right.getByText('东',{exact:true}).click();
  await review.getByRole('button',{name:'采纳此处'}).click();
  await expect.poll(draft).toBe(source.replace('北站','东站'));
  await left.getByText('南',{exact:true}).click();
  const rect=await right.locator('strong').filter({hasText:'东站'}).evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);return r.getBoundingClientRect().toJSON();});
  await page.mouse.move(rect.left+1,rect.top+rect.height/2);await page.mouse.down();await page.mouse.move(rect.right-1,rect.top+rect.height/2,{steps:10});await page.mouse.up();
  expect(await page.evaluate(()=>window.getSelection()?.toString())).toContain('东站');
  await expect(left.locator('del[data-current-change]')).toHaveText('南');
});

test('a dragged range accepts or excludes its changes, and the remaining draft or full rewrite is one reversible edit', async ({page}) => {
  const table = '| 地点 | 水深 |\n| --- | --- |\n| 北站 | 2 cm |';
  const p = '在早上先检查北门，然后再检查南门。';
  const q = '值班人员核对记录，并填写日期。';
  const source = [title, table, p, q, '下次复查安排。'].join('\n\n');
  const result = [title, '上午先检查北门，随后检查南门。', q, '下次复查安排。', table, '复核后交接。'].join('\n\n');
  await page.route(endpoint, route => route.fulfill({json:{choices:[{message:{content:result},finish_reason:'stop'}]}}));
  const workspace = await prepare(page,source);
  await workspace.getByRole('button', {name:'重写全文',exact:true}).click();
  await workspace.getByRole('button',{name:'对照修改'}).click();
  const review = page.locator('dialog.ai-review-window[open]'), left = review.locator('[data-side=left]'), right = review.locator('[data-side=right]');
  async function dragText(locator: ReturnType<Page['locator']>) {
    const rect = await locator.evaluate(el => { const range = document.createRange();range.selectNodeContents(el);return range.getBoundingClientRect().toJSON(); });
    await page.mouse.move(rect.left+1, rect.top + rect.height/2);
    await page.mouse.down();
    await page.mouse.move(rect.right-1, rect.top + rect.height/2,{steps:8});
    await page.mouse.up();
  }
  const draft = async () => {const doc=(await readLibrary(page)).imported[0];return doc.draft ?? doc.content;};
  await dragText(left.locator('td').first());
  await expect(review.getByRole('button',{name:'排除选区内 1 处'})).toBeVisible();
  if (process.env.MALO_REVIEW_EVIDENCE) await review.screenshot({path:process.env.MALO_REVIEW_EVIDENCE+'/selection-with-moved-table.png'});
  await review.getByRole('button',{name:'排除选区内 1 处'}).click();
  await expect(right.locator('[data-excluded-change] table')).toHaveCount(1);
  await review.getByRole('button',{name:/采纳其余/}).click();
  await confirmAdoption(page);
  await expect.poll(draft).toBe([title,table,'上午先检查北门，随后检查南门。',q,'下次复查安排。','复核后交接。'].join('\n\n'));
  await review.press('Control+z');
  await expect.poll(draft).toBe(source);
  await review.getByRole('button',{name:/清除排除/}).click();
  await dragText(right.locator('p').filter({hasText:'复核后交接。'}));
  await review.getByRole('button',{name:'采纳选区内 1 处'}).click();
  await confirmAdoption(page);
  await expect.poll(draft).toBe(source+'\n\n复核后交接。');
  await review.getByRole('button',{name:'采纳全文'}).click();
  await confirmAdoption(page);
  await expect.poll(draft).toBe(result);
  await review.getByRole('button',{name:'撤销采纳'}).click();
  await expect.poll(draft).toBe(source+'\n\n复核后交接。');
});

test('a full rewrite in the active visual editor is a single undo step and preserves Markdown bytes', async ({page}) => {
  const p = '早班巡查人员到北门登记。';
  const table = '| Gate | Water |\r\n| ---- | ----: |\r\n| North | 4 cm |';
  const source = [title,p,table,'下午检查排水口。'].join('\r\n\r\n')+'\r\n';
  const result = [title,'下午检查排水口。',table,'早班人员在北门登记。','班长核对记录。'].join('\n\n');
  await page.route(endpoint,route=>route.fulfill({json:{choices:[{message:{content:result},finish_reason:'stop'}]}}));
  const workspace = await prepare(page,source);
  await workspace.getByLabel('关闭 AI 结果').click();
  await page.locator('article.markdown-body:visible').getByText(p,{exact:true}).click();
  const editor = page.locator('.ProseMirror:visible');
  await expect(editor).toBeVisible();
  await page.getByRole('button',{name:'全文 AI',exact:true}).click();
  await workspace.getByRole('button', {name:'重写全文',exact:true}).click();
  await workspace.getByRole('button',{name:'对照修改'}).click();
  const review = page.locator('dialog.ai-review-window[open]');
  await review.getByRole('button',{name:'采纳全文'}).click();
  await confirmAdoption(page);
  await expect(review.getByRole('status')).toContainText('已采纳全文');
  await review.getByRole('button',{name:'回到 AI'}).click();
  await workspace.getByLabel('关闭 AI 结果').click();
  await expect(editor).toContainText('班长核对记录。');
  const draft = async () => {const doc=(await readLibrary(page)).imported[0];return doc.draft ?? doc.content;};
  await editor.press('Control+z');
  await expect.poll(draft).toBe(source);
  expect((await readLibrary(page)).imported[0].content).toBe(source);
});

test('review zoom shares the source scale and keeps the selected change visible', async ({ page }) => {
  const source = Array.from({ length: 48 }, (_, index) => `第 ${index + 1} 站核对原始记录，确认无误后归档。`).join('\n\n');
  const answer = source.replace('第 37 站核对原始记录', '第 37 站复核巡查记录');
  await page.route(endpoint, route => route.fulfill({ json: { choices: [{ message: { content: answer }, finish_reason: 'stop' }] } }));
  const workspace = await prepare(page, source);
  await workspace.getByLabel('关闭 AI 结果').click();
  const documentZoom = page.getByRole('button', { name: '放大文档', exact: true });
  await documentZoom.click();
  await expect(page.getByRole('button', { name: '重置显示大小', exact: true })).toHaveText('110%');
  await page.getByRole('button', { name: '全文 AI', exact: true }).click();
  await workspace.getByRole('button', { name: '润色全文', exact: true }).click();
  await workspace.getByRole('button', { name: '对照修改' }).click();
  const review = page.locator('dialog.ai-review-window[open]');
  const reset = review.getByRole('button', { name: '重置显示大小', exact: true });
  const contents = review.locator('.ai-review-content');
  const zoomedTo = async (value: number) => {
    if (value === 100) await expect(review.locator('.comparison-view-status')).toHaveCount(0);
    else await expect(reset).toHaveText(`${value}%`);
    await expect(contents.nth(0)).toHaveCSS('zoom', String(value / 100));
    await expect(contents.nth(1)).toHaveCSS('zoom', String(value / 100));
  };
  await zoomedTo(110);
  await review.press('F3');
  const mark = review.locator('[data-side=right] [data-current-change]').first();
  const pane = review.locator('[data-side=right] .reader-scroll');
  await expect(mark).toBeInViewport();
  await review.getByRole('button', { name: '放大文档', exact: true }).click();
  await zoomedTo(120);
  await expect(mark).toBeInViewport();
  await pane.press('Control+-');
  await zoomedTo(110);
  await pane.press('Control+=');
  await zoomedTo(120);
  await pane.hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await zoomedTo(130);
  await expect(mark).toBeInViewport();
  await page.setViewportSize({ width: 430, height: 680 });
  await review.getByRole('button', { name: '建议稿', exact: true }).click();
  await pane.press('Control+0');
  await zoomedTo(100);
  await expect(mark).toBeInViewport();
  await review.getByRole('button', { name: '回到 AI' }).click();
  await expect(workspace.getByRole('button', { name: '对照修改' })).toBeVisible();
  const saved = (await readLibrary(page)).imported[0];
  expect(saved.content).toBe(source);
  expect(saved.draft).toBeUndefined();
});

for (const side of ['left', 'right'] as const) {
  test(`review zoom follows the originating ${side} view of a shared draft`, async ({page}) => {
    const answer = documentText.replace(original, revised);
    await page.route(endpoint, route => route.fulfill({
      json: { choices: [{ message: { content: answer }, finish_reason: 'stop' }] },
    }));
    const workspace = await prepare(page);
    await workspace.getByLabel('关闭 AI 结果').click();
    const id = (await readLibrary(page)).imported[0].id;
    await compareWith(page, id, true);
    const left = documentPane(page, 'left'), right = documentPane(page, 'right');
    await focusPane(page, 'left');
    await changeScale(left, '放大文档');
    await focusPane(page, 'right');
    await changeScale(right, '缩小文档');
    await expect(zoomLabel(left)).toHaveText('110%');
    await expect(zoomLabel(right)).toHaveText('90%');
    await focusPane(page, side);
    await documentPane(page, side).getByRole('button', {name: '全文 AI', exact: true}).click();
    await workspace.getByRole('button', {name: '润色全文', exact: true}).click();
    await workspace.getByRole('button', {name: '对照修改'}).click();
    const review = page.locator('dialog.ai-review-window[open]');
    const zoom = side === 'left' ? 110 : 90;
    await expect(review.getByRole('button', {name: '重置显示大小', exact: true})).toHaveText(`${zoom}%`);
    const contents = review.locator('.ai-review-content');
    await expect(contents).toHaveCount(2);
    for (const content of await contents.all()) await expect(content).toHaveCSS('zoom', String(zoom / 100));
    await review.press('Control+0');
    await expect(review.locator('.comparison-view-status')).toHaveCount(0);
    await review.getByRole('button', { name: '回到 AI' }).click();
    await expect(zoomLabel(left)).toHaveText('110%');
    await expect(zoomLabel(right)).toHaveText('90%');
    const saved = (await readLibrary(page)).imported;
    expect(saved).toHaveLength(1);
    expect(saved[0].content).toBe(documentText);
    expect(saved[0].draft).toBeUndefined();
  });
}

test('review merges anchored changes and their undo around untouched manual revisions', () => {
  const expected = '标题\n\n原始记录。\n\n现场备注。';
  const proposed = expected.replace('原始记录', '巡查记录');
  const live = expected.replace('现场备注', '最新现场备注');
  const merged = live.replace('原始记录', '巡查记录');
  expect(rebaseReviewDraft(expected, live, proposed)).toBe(merged);
  expect(rebaseReviewDraft(proposed, merged, expected)).toBe(live);
  expect(rebaseReviewDraft(expected, live.replace('原始记录', '手改记录'), proposed)).toBeNull();
  expect(rebaseReviewDraft(expected, live + '\n\n原始记录。\n\n', proposed)).toBeNull();
});

test('one local decision and its undo rebase beyond the whole-file line limit', () => {
  const first = 'Morning inspection began.';
  const last = 'Original handover note.';
  const note = ' Manual update.';
  const lines = Array.from({ length: 3997 }, (_, index) => `Unchanged station ${index + 1}`);
  const expected = [first, '', ...lines, '', last].join('\r\n');
  const proposed = expected.replace('Morning', 'Evening');
  const live = expected + note;
  const merged = proposed + note;
  expect(rebaseReviewDraft(expected, live, proposed)).toBe(merged);
  expect(rebaseReviewDraft(proposed, merged, expected)).toBe(live);
  expect(rebaseReviewDraft(expected, live.replace(first, 'Afternoon inspection began.'), proposed)).toBeNull();
  expect(rebaseReviewDraft(expected, live + '\r\n\r\n' + first + '\r\n\r\n' + lines[0], proposed)).toBeNull();
});

test('identical source paragraphs retain their positions and review protects overlapping manual edits', async ({page}) => {
  const repeated='核对日期，随后复查。';
  const source=[title,'## 早班',repeated,'## 晚班',repeated,'交接记录。'].join('\n\n');
  const result=source.replace(repeated,'核对水温，随后复查。').replace(repeated,'核对水位，随后复查。');
  await page.route(endpoint,route=>route.fulfill({json:{choices:[{message:{content:result},finish_reason:'stop'}]}}));
  const workspace=await prepare(page,source);
  await workspace.getByRole('button', {name:'重写全文',exact:true}).click();
  const compare=workspace.getByRole('button',{name:'对照修改'});
  await compare.click();
  const review=page.locator('dialog.ai-review-window[open]');
  const mark=review.locator('[data-side=right] ins').filter({hasText:'水位'});
  async function selectSecondChange() {
    const rect=await mark.boundingBox();
    await page.mouse.move(rect!.x+1,rect!.y+rect!.height/2);
    await page.mouse.down();
    await page.mouse.move(rect!.x+rect!.width-1,rect!.y+rect!.height/2,{steps:8});
    await page.mouse.up();
  }
  await selectSecondChange();
  await review.getByRole('button',{name:'排除选区内 1 处'}).click();
  await review.getByRole('button',{name:'回到 AI'}).click();
  await workspace.getByLabel('关闭 AI 结果').click();
  const trigger=page.locator('.ai-document-trigger:visible').and(page.getByRole('button',{name:/全文 AI|查看 AI 结果/}));
  await trigger.click();
  await compare.click();
  await expect(mark).toHaveAttribute('data-excluded-change','');
  await selectSecondChange();
  await review.getByRole('button',{name:'恢复选区内 1 处'}).click();
  await expect(mark).not.toHaveAttribute('data-excluded-change','');
  await mark.click();
  await review.getByRole('button',{name:'采纳此处'}).click();
  const draft=async()=>{const doc=(await readLibrary(page)).imported[0];return doc.draft??doc.content;};
  const changed=source.replace('## 晚班\n\n'+repeated,'## 晚班\n\n核对水位，随后复查。');
  await expect.poll(draft).toBe(changed);
  await review.getByRole('button',{name:'回到 AI'}).click();
  await workspace.getByLabel('关闭 AI 结果').click();
  await page.locator('article.markdown-body:visible').getByText('交接记录。',{exact:true}).click();
  const editor=page.locator('.ProseMirror:visible');
  await editor.press('Control+End');
  await page.keyboard.insertText('现场补记。');
  await expect.poll(draft).toBe(changed+'现场补记。');
  await trigger.click();
  await compare.click();
  await review.getByRole('button',{name:'采纳全文'}).click();
  await confirmAdoption(page);
  await expect.poll(draft).toBe(result+'现场补记。');
  await review.getByRole('button',{name:'撤销采纳'}).click();
  await expect.poll(draft).toBe(changed+'现场补记。');
  await review.getByRole('button',{name:'回到 AI'}).click();
  await workspace.getByLabel('关闭 AI 结果').click();
  await editor.getByText('核对水位，随后复查。',{exact:true}).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('手工核对。');
  const edited = changed.replace('核对水位，随后复查。','核对水位，随后复查。手工核对。') + '现场补记。';
  await expect.poll(draft).toBe(edited);
  await trigger.click();
  await compare.click();
  await review.getByRole('button',{name:'撤销采纳'}).click();
  await expect(review.getByRole('status')).toContainText('原稿已变化');
  expect(await draft()).toBe(edited);
  expect((await readLibrary(page)).imported[0].content).toBe(source);
});
