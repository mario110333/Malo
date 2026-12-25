import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';

const output = resolve(process.env.MALO_AI_UI_EVIDENCE_DIR ?? 'output/2026-11-13-selection-ai-evidence');
const panel = (page: Page) => page.locator('.selection-ai-question-panel');
async function fixture(page: Page, single = false) {
  page.on('pageerror', error => { throw error; });
  const fixtureUrl = '/@fs/' + resolve('tests/selection-ai-question-fixture.html').replaceAll('\\', '/');
  await page.goto(fixtureUrl + (single ? '?single=1' : ''));
  await page.getByRole('button', { name: '打开资料问答', exact: true }).click();
  await expect(panel(page)).toBeVisible();
}
test.beforeAll(() => mkdir(output, { recursive: true }));

test('question result keeps two exact versioned sources, saved/copy identity and stale navigation protection', async ({ page }) => {
  await fixture(page);
  const scope = panel(page).locator('.ai-evidence-scope');
  await expect(scope.locator('summary').first()).toHaveText('发送范围 · 2 份资料');
  await expect(scope.locator('blockquote').first()).toContainText('费用为120元/月');
  expect(await page.evaluate(() => window.evidenceFixture.requests.length)).toBe(0);
  await scope.locator('summary').first().click();
  await panel(page).getByLabel('问题', { exact: true }).fill('每月费用和生效日期？');
  await panel(page).getByRole('button', { name: '发送 2 段', exact: true }).click();
  await expect(panel(page).getByLabel('依据资料的 AI 陈述（待核）').first()).toBeVisible();
  const citations = panel(page).locator('.ai-question-answer .ai-citation');
  const direct=citations.first().getByRole('button',{name:/^回到引用位置 · 合同 · 页 2/});
  await expect(direct).toContainText('合同');
  await expect(direct).toContainText('页 2');
  await expect(panel(page).locator('.ai-conflict .malo-inline-cite')).toHaveCount(2);
  await expect(citations.first().locator('.ai-original-source')).toBeHidden();
  await direct.click();
  expect(await page.evaluate(() => window.evidenceFixture.locations.length)).toBe(1);
  await citations.first().getByRole('button',{name:'引用原句 1'}).click();
  await expect(citations.first().locator('.ai-cited-text')).toContainText('120元/月');
  await expect(citations.first().locator('.ai-original-source')).toContainText('版本 saved:7');
  await expect(citations.first().locator('.ai-original-source')).toContainText('1'.repeat(64));
  await panel(page).getByRole('button', { name: '存为待核笔记' }).click();
  await expect(panel(page)).toContainText('已保存为待核笔记');
  await page.getByRole('button', { name: '模拟原稿版本变化' }).click();
  await expect(citations.nth(0).getByRole('button', { name: '回到引用位置' })).toBeDisabled();
  await expect(direct).toContainText('原文已变');
  await expect(citations.first().locator('.ai-cited-text')).toBeVisible();
  await expect(panel(page).getByRole('button', { name: '存为待核笔记' })).toBeDisabled();
  await panel(page).getByRole('button', { name: '复制含出处回答' }).click();
  const state = await page.evaluate(() => window.evidenceFixture);
  expect(state.requests).toHaveLength(1);
  expect(state.requests[0].evidence.fragments).toHaveLength(2);
  expect(state.requests[0].allowGeneralKnowledge).toBe(false);
  expect(state.notes[0]).toContain('第 2 页');
  expect(state.copied[0]).toContain('已过期，保留发起时引用');
  expect(state.copied[0]).toContain('补充协议');
  await page.screenshot({ path: resolve(output, 'question-wide-stale.png') });
});

test('collapsed question scope and compact source buttons keep general knowledge distinct', async ({ page }) => {
  await fixture(page);
  await page.setViewportSize({ width: 480, height: 640 });
  const dialog = panel(page);
  await dialog.getByLabel('问题', {exact:true}).fill('比较合同费用。');
  await dialog.getByRole('checkbox', {name:/一般知识/u}).check();
  await page.screenshot({path:resolve(output,'question-before-send-480.png')});
  await dialog.getByRole('button', {name:'发送 2 段',exact:true}).click();
  const answer = dialog.locator('.ai-question-answer');
  const evidence=answer.getByLabel('出处',{exact:true});
  const general = answer.locator('section').filter({has:page.getByRole('heading',{name:'一般知识（未由所选资料支持）',exact:true})});
  const send=dialog.getByRole('button',{name:'发送 2 段',exact:true});
  await expect(send).toHaveCount(0);await expect(answer.getByText('回答对应问题：比较合同费用。')).toHaveCount(0);
  await expect(evidence.getByRole('button',{name:/^回到引用位置/u})).toHaveCount(2);
  await expect(general).toContainText('一般知识示例。');
  await expect(general.locator('.ai-citation')).toHaveCount(0);
  await expect(evidence.locator('details[open]')).toHaveCount(0);
  expect((await evidence.getByRole('button',{name:/^回到引用位置/u}).first().boundingBox())!.height).toBeGreaterThanOrEqual(32);
  const summary=evidence.getByRole('button',{name:'引用原句 1'});
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(32);
  await evidence.getByRole('button',{name:/^回到引用位置/u}).first().focus();
  await page.keyboard.press('Tab');await expect(summary).toBeFocused();
  expect(await summary.evaluate(el=>el.matches(':focus-visible')&&
    (getComputedStyle(el).outlineStyle!=='none'||getComputedStyle(el).boxShadow!=='none'))).toBe(true);
  await page.keyboard.press('Enter');await expect(evidence.locator('.ai-cited-text').first()).toBeVisible();
  await page.keyboard.press('Space');await expect(evidence.locator('.ai-cited-text').first()).toBeHidden();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth+1)).toBe(true);
  await page.screenshot({path:resolve(output,'question-citations-480.png')});
  const input=dialog.getByLabel('问题',{exact:true});
  await dialog.getByRole('button',{name:/检查或调整所选资料/}).click();await expect(input).toBeFocused();
  expect(await page.evaluate(()=>window.evidenceFixture.requests.length)).toBe(1);
  await input.fill('比较合同日期。');await expect(send).toBeEnabled();
  await expect(dialog.getByRole('button',{name:'返回上次结果'})).toHaveAccessibleDescription('比较合同费用。');
  await dialog.getByRole('checkbox',{name:/一般知识/u}).uncheck();await expect(send).toBeEnabled();
  await send.click();await expect(send).toHaveCount(0);await expect(general).toHaveCount(0);
  const requests=await page.evaluate(()=>window.evidenceFixture.requests);
  expect(requests.map(r=>r.allowGeneralKnowledge)).toEqual([true,false]);
});

test('visible extraction requires per-value review and copies real CSV/MD with conflicts and missing fields', async ({ page }) => {
  await fixture(page);
  await panel(page).getByRole('button', { name: '提取字段与表格', exact: true }).click();
  const data = page.locator('.selection-ai-data-panel');
  await expect(data).toBeVisible();
  const scope = data.locator('.ai-evidence-scope');
  await expect(scope.locator('summary').first()).toHaveText('发送范围 · 2 份资料');
  await scope.locator('summary').first().click();
  await expect(scope.locator('blockquote')).toHaveCount(2);
  await expect(scope.locator('blockquote').last()).toContainText('150元/月');
  await scope.locator('summary').first().click();
  expect(await page.evaluate(() => window.evidenceFixture.dataRequests.length)).toBe(0);
  await data.getByLabel('提取哪些字段或表格', { exact: true }).fill('提取编号、日期和月费用。');
  await data.getByRole('button', { name: '发送片段并提取', exact: true }).click();
  await expect(data.getByRole('button', { name: '复制已核对 CSV' })).toBeDisabled();
  const cards = data.locator('.ai-data-card');
  await cards.filter({ has: page.getByRole('heading', { name: '编号', exact: true }) }).getByRole('radio').check();
  await cards.filter({ has: page.getByRole('heading', { name: '日期', exact: true }) }).getByRole('radio').check();
  await cards.filter({ has: page.getByRole('heading', { name: '费用信息 / 月费用 · row-1', exact: true }) }).getByRole('radio', { name: /150/u }).check();
  await data.getByRole('button', { name: '复制已核对 CSV' }).click();
  let state = await page.evaluate(() => window.evidenceFixture);
  expect(state.copied.at(-1)).toContain('A-001');
  expect(state.copied.at(-1)).toContain('费用信息 / 月费用');
  expect(state.copied.at(-1)).toContain('未提供日期');
  expect(state.copied.at(-1)).not.toContain('冲突候选');
  await data.getByRole('button', { name: '完整复核记录', exact:true }).click();
  await data.getByRole('button', { name: '复制已核对 CSV' }).click();
  state = await page.evaluate(() => window.evidenceFixture);
  expect(state.copied.at(-1)).toContain('120');
  expect(state.copied.at(-1)).toContain('150');
  expect(state.copied.at(-1)).toContain('冲突候选');
  await data.getByRole('button', { name: '复制已核对 MD' }).click();
  await expect(data).toContainText('尚未保存为文件');
  state = await page.evaluate(() => window.evidenceFixture);
  expect(state.copied.at(-1)).toContain('补充协议');
  expect(state.dataRequests[0].task).toBe('extract-fields');
  expect(state.dataRequests[0].allowGeneralKnowledge).toBe(false);
  await page.setViewportSize({ width: 480, height: 360 });
  await expect(data.locator('.ai-footer output').filter({ hasText: '已复制已核对结果' })).toBeInViewport({ ratio: 1 });
  const footer = await data.locator('.ai-footer').boundingBox();
  expect(footer!.y + footer!.height).toBeLessThanOrEqual(360);
  await page.screenshot({ path: resolve(output, 'extraction-480.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: '模拟原稿版本变化' }).click();
  await expect(data.getByRole('button', { name: '复制已核对 CSV' })).toBeDisabled();
  await expect(data).toContainText('150');
});

test('rejected, cancelled and late extraction replies retain reviewed values, the request and output scope', async ({page}) => {
  await fixture(page);
  await panel(page).getByRole('button',{name:'提取字段与表格'}).click();
  const data=page.locator('.selection-ai-data-panel'), question=data.getByLabel('提取哪些字段或表格');
  const run=async (value:string) => {
    await question.fill(value);
    await data.getByRole('button',{name:'发送片段并提取',exact:true}).click();
  };
  await run('第一次提取');
  await data.getByRole('radio',{name:'A-001'}).check();
  await data.getByRole('radio',{name:/120\s*元/u}).check();
  const csv=data.getByRole('button',{name:'复制已核对 CSV'});
  await csv.click();
  const baseline=await page.evaluate(()=>window.evidenceFixture.copied[0]);
  expect(baseline).toContain('"120"');expect(baseline).not.toContain('"150"');
  const pending=page.waitForEvent('download');
  await data.getByRole('button',{name:'下载已核对 CSV'}).click();
  const download=await pending;
  const {readFile}=await import('node:fs/promises');
  expect(await readFile(await download.path(),'utf8')).toBe(baseline);
  for (const value of ['错误表格','网络失败','等待取消']) {
    await run(value);
    if (value==='等待取消') {
      await data.getByRole('button',{name:'取消请求',exact:true}).click();
      await page.evaluate(()=>window.evidenceFixture.releaseLate?.());
    }
    await expect(data.getByRole('radio',{checked:true})).toHaveCount(2);
    await data.getByRole('button',{name:'返回上次结果'}).click();
    await expect(question).toHaveValue('第一次提取');
    await csv.click();
    expect(await page.evaluate(()=>window.evidenceFixture.copied.at(-1))).toBe(baseline);
  }
  expect(await page.evaluate(()=>window.evidenceFixture.dataRequests.length)).toBe(4);
  await page.getByRole('button',{name:'模拟原稿版本变化'}).click();
  await expect(csv).toBeDisabled();
  await expect(data.getByRole('radio',{checked:true})).toHaveCount(2);
});

test('retrying a rejected answer or metadata request keeps the question, consent and selected suggestions',async({page})=>{
  await fixture(page);
  const input=panel(page).getByLabel('问题',{exact:true}), general=panel(page).getByRole('checkbox',{name:/一般知识/});
  await input.fill('原问题');await general.check();
  await panel(page).getByRole('button',{name:'发送 2 段'}).click();
  await expect(panel(page).locator('.ai-result').last()).toHaveText('一般知识示例。');
  for(const question of ['错误引用','网络失败']){
    await panel(page).getByRole('button',{name:/检查或调整所选资料/}).click();
    await input.fill(question);await general.uncheck();
    await panel(page).getByRole('button',{name:'发送 2 段'}).click();
    await panel(page).getByRole('button',{name:'返回上次结果'}).click();
    await expect(panel(page).locator('.malo-asked')).toHaveText('原问题');
    await panel(page).getByRole('button',{name:/检查或调整所选资料/}).click();
    await expect(input).toHaveValue('原问题');await expect(general).toBeChecked();
    await panel(page).getByRole('button',{name:'返回上次结果'}).click();
    await expect(panel(page).locator('.ai-result').last()).toHaveText('一般知识示例。');
  }
  expect(await page.evaluate(()=>window.evidenceFixture.requests.length)).toBe(3);
  await fixture(page,true);
  await panel(page).getByRole('button',{name:'整理资料信息'}).click();
  const data=page.locator('.selection-ai-data-panel'), field=data.getByLabel('元数据建议要求');
  await field.fill('标题');
  await data.getByRole('button',{name:'获取元数据建议'}).click();
  const first=data.getByRole('checkbox').first();
  await first.check();await field.fill('网络失败');
  await data.getByRole('button',{name:'获取元数据建议'}).click();
  await data.getByRole('button',{name:'返回上次结果'}).click();
  await expect(field).toHaveValue('标题');await expect(first).toBeChecked();
  expect(await page.evaluate(()=>window.evidenceFixture.dataRequests.length)).toBe(2);
  expect(await page.evaluate(()=>window.evidenceFixture.metadataApprovals)).toEqual([]);
});

test('visible metadata keeps original values on failure and adopts only explicit fields in a narrow panel', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await fixture(page, true);
  await panel(page).getByRole('button', { name: '整理资料信息', exact: true }).click();
  const data = page.locator('.selection-ai-data-panel');
  await data.getByRole('button', { name: '获取元数据建议', exact: true }).click();
  const title = data.locator('.ai-data-card').filter({ has: page.getByRole('heading', { name: '资料显示名', exact: true }) });
  await expect(title).toContainText('原值：旧标题');
  await expect(data.getByRole('button', { name: '采纳所选库字段' })).toBeDisabled();
  await title.getByRole('checkbox').check();
  await page.evaluate(() => { window.evidenceFixture.failMetadata = true; });
  await data.getByRole('button', { name: '采纳所选库字段' }).click();
  await expect(data).toContainText('采纳未完成，原值与建议仍保留');
  await expect(page.getByTestId('library-metadata')).toHaveText('旧标题 · 旧标签');
  await expect(title.getByRole('checkbox')).toBeChecked();
  await expect(data.locator('.ai-data-card').filter({ has: page.getByRole('heading', { name: '日期建议', exact: true }) }).getByRole('checkbox')).toHaveCount(0);
  for (const theme of ['light', 'dark', 'paper', 'ink']) {
    await page.evaluate(value => { document.documentElement.className = `theme-${value}`; }, theme);
    const footer = await data.locator('.ai-footer').boundingBox();
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(360);
    expect(await data.evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
    await page.screenshot({ path: resolve(output, `metadata-480-${theme}.png`) });
  }
  await page.evaluate(() => { window.evidenceFixture.failMetadata = false; });
  await data.getByRole('button', { name: '采纳所选库字段' }).click();
  await expect(data).toContainText('已采纳所选库字段');
  await expect(page.getByTestId('library-metadata')).toHaveText('服务合同 · 旧标签');
  const state = await page.evaluate(() => window.evidenceFixture);
  expect(state.metadataApprovals.at(-1)?.changes).toEqual({ displayName: '服务合同' });
  expect(state.metadataApprovals.at(-1)?.documentId).toBe('doc-0');
  expect(state.dataRequests[0].task).toBe('suggest-metadata');
});

test('480x360 long answers retain fixed actions across light and dark themes and cancellation requires explicit retry', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await fixture(page);
  await panel(page).getByLabel('问题', { exact: true }).fill('长结果');
  await panel(page).getByRole('button', { name: '发送 2 段', exact: true }).click();
  await expect(panel(page).getByLabel('依据资料的 AI 陈述（待核）').first()).toBeVisible();
  for(const theme of ['light','dark']){
    await page.evaluate(value => { document.documentElement.className = `theme-${value}`; }, theme);
    const footer = panel(page).locator('.ai-footer');
    await expect(footer).toBeVisible();
    const bounds = await footer.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(360);
    const overflow = await panel(page).evaluate(element => element.scrollWidth > element.clientWidth + 1);
    expect(overflow).toBe(false);
    await page.screenshot({ path: resolve(output, `question-480-${theme}.png`) });
  }
  await panel(page).getByRole('button', { name: '关闭 AI 结果' }).click();
  await page.getByRole('button', { name: '打开资料问答', exact: true }).click();
  await panel(page).getByRole('button',{name:/检查或调整所选资料/}).click();
  await panel(page).getByLabel('问题', { exact: true }).fill('等待服务');
  await panel(page).getByRole('button', { name: '发送 2 段', exact: true }).click();
  await panel(page).getByRole('button', { name: '取消请求', exact: true }).click();
  await expect(panel(page).getByRole('button', { name: '确认重新发送原问题与片段' })).toBeEnabled();
  expect(await page.evaluate(() => window.evidenceFixture.requests.length)).toBe(2);
  await panel(page).getByRole('button', { name: '确认重新发送原问题与片段' }).click();
  expect(await page.evaluate(() => window.evidenceFixture.requests.length)).toBe(3);
  await panel(page).getByRole('button', { name: '取消请求', exact: true }).click();
  await panel(page).getByRole('button', { name: '返回上次结果', exact: true }).click();
  await expect(panel(page).locator('.malo-asked')).toHaveText('长结果');
  await expect(panel(page).locator('.ai-result')).toContainText('这是需要人工核对的长结果。');
  await panel(page).getByRole('button', { name: '关闭 AI 结果', exact: true }).click();
  await expect(panel(page)).not.toBeVisible();
});
