import { test, expect, type Page } from '@playwright/test';
import { group, sample, start } from './support/malo-window';
import { readLibrary } from './support/storage';
import { compareWith, documentMenu, pane } from './support/malo';
import type { SaveUiWindow } from './support/save-recovery-native';

const original = '#标题\r\n\r\n-列表\n\n**合法加粗**\r\n';
async function raw(page: Page, id='a') {
  const doc = (await readLibrary(page)).imported.find(doc => doc.id === id)!;
  return doc.draft ?? doc.content;
}

test('reading review makes a missing space visible and confirms only the checked fix, with one undo', async ({page}, info) => {
  const data = sample();
  data.imported[0].content = original;
  await start(page, data, 920, 720);
  const notice = page.locator('.format-diagnostic-notice');
  await expect(notice).toContainText('第1行 · 井号后没有空格');
  await notice.getByText('查看建议').click();
  const dialog = page.locator('.format-review-dialog');
  const issue = dialog.locator('.format-review-item').filter({hasText:'MDF-02'});
  await expect(issue.getByRole('checkbox')).toBeDisabled();
  await issue.getByText('按标题补一个空格').click();
  await page.screenshot({path:info.outputPath('choice.png')});
  await expect(issue.getByRole('checkbox')).toBeEnabled();
  await expect(issue.getByRole('checkbox')).not.toBeChecked();
  await expect(issue.locator('.format-review-diff mark').last()).toBeVisible();
  await issue.getByText('查看渲染预览').click();
  await expect(issue.locator('.format-render-preview h1')).toHaveText('标题');
  await issue.getByRole('checkbox').check();
  await expect.poll(() => raw(page)).toBe(original);
  await dialog.getByText('应用所选1处').click();
  await expect(notice).toContainText('已修复1处');
  await expect(notice).toContainText('尚未保存');
  await expect.poll(() => raw(page)).toBe(original.replace('#标题','# 标题'));
  await notice.getByText('撤销修复').click();
  await expect(notice).toContainText('已撤销');
  await expect.poll(() => raw(page)).toBe(original);
});

async function reviewHeading(page: Page, content: string, narrowPane = false) {
  const data = sample();
  data.imported[0].content = content;
  await start(page, narrowPane ? {
    ...data, comparison:{left:'d',right:'a',focus:'right',sync:false,ratio:65,positions:{}},
    tabSession:{left:group('d'),right:group('a')},
  } : data, 920, 720);
  await page.locator('.format-diagnostic-notice').getByText('查看建议').click();
  const dialog = page.locator('.format-review-dialog');
  const items = dialog.locator('.format-review-item');
  const headings = items.filter({hasText:'MDF-02'});
  const first = headings.first();
  await first.getByText('按标题补一个空格').click();
  await first.getByRole('checkbox').check();
  await expect(dialog.getByText('应用所选1处')).toBeEnabled();
  return {dialog, items, headings, first};
}

test('format decisions survive style display changes but not an explicit recheck', async ({page}) => {
  const content = original + '\n第一行\r\n第二行';
  const {dialog, items, first} = await reviewHeading(page, content);
  const style = dialog.getByLabel('显示结构与换行建议');
  await style.check();
  await expect(items.filter({hasText:'MDF-09'})).toBeVisible();
  await expect(first.getByRole('checkbox')).toBeChecked();
  await style.uncheck();
  await expect(first.getByText('按标题补一个空格')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByText('应用所选1处')).toBeEnabled();
  await dialog.getByText('重新检查').click();
  await expect(first.getByRole('checkbox')).toBeDisabled();
  await expect(first.getByRole('checkbox')).not.toBeChecked();
  expect(await raw(page)).toBe(content);
});

test('format decisions cannot return after style suggestions truncate the original result', async ({page}) => {
  const content = '普通正文\n'.repeat(105) + '\n#标题';
  const {dialog, first} = await reviewHeading(page, content);
  const style = dialog.getByLabel('显示结构与换行建议');
  await style.check();
  await expect(dialog.getByText(/仅完成部分检查/)).toBeVisible();
  await expect(first).toHaveCount(0);
  await style.uncheck();
  await expect(first.getByRole('checkbox')).toBeDisabled();
  await expect(first.getByRole('checkbox')).not.toBeChecked();
  expect(await raw(page)).toBe(content);
});

test('format decisions stay revoked after restoring a single ignored suggestion until reapproved', async ({page}) => {
  const {dialog, first} = await reviewHeading(page, original);
  await first.getByText('定位源码').click();
  await expect(page.locator('.cm-content')).toBeFocused();
  await page.locator('.format-diagnostic-notice').getByText('查看建议').click();
  await dialog.getByLabel('显示结构与换行建议').check();
  await expect(first.getByRole('checkbox')).toBeChecked();
  await first.getByText('本次忽略').click();
  await expect(first).toHaveCount(0);
  await dialog.getByText('恢复已忽略提示').click();
  await expect(first.getByRole('checkbox')).toBeDisabled();
  await expect(first.getByRole('checkbox')).not.toBeChecked();
  await expect(dialog.getByText('应用所选0处')).toBeDisabled();
  expect(await raw(page)).toBe(original);
  await first.getByText('按标题补一个空格').click();
  await first.getByRole('checkbox').check();
  await dialog.getByText('应用所选1处').click();
  await expect.poll(() => raw(page)).toBe(original.replace('#标题','# 标题'));
  await page.locator('.format-diagnostic-notice').getByText('撤销修复').click();
  await expect.poll(() => raw(page)).toBe(original);
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});

test('format decisions revoke only the ignored instances and apply one unrelated patch', async ({page}) => {
  const content = original + '\n#标题\r\n';
  const {dialog, items, first, headings} = await reviewHeading(page, content);
  const restore = dialog.getByText('恢复已忽略提示');
  const second = headings.last();
  await second.getByText('按标题补一个空格').click();
  await second.getByRole('checkbox').check();
  await second.getByText('本次忽略').click();
  await expect(headings).toHaveCount(1);
  await expect(first.getByRole('checkbox')).toBeChecked();
  await restore.click();
  await expect(headings).toHaveCount(2);
  await expect(first.getByRole('checkbox')).toBeChecked();
  await expect(second.getByRole('checkbox')).not.toBeChecked();
  await second.getByText('按标题补一个空格').click();
  await second.getByRole('checkbox').check();
  const list = items.filter({hasText:'MDF-03'});
  await list.getByText('按列表补一个空格').click();
  await list.getByRole('checkbox').check();
  await expect(dialog.getByText('应用所选3处')).toBeEnabled();
  await first.getByText('本篇暂不提示此规则').click();
  await expect(headings).toHaveCount(0);
  await restore.click();
  await expect(headings).toHaveCount(2);
  await expect(headings.getByRole('checkbox', {checked:true})).toHaveCount(0);
  await expect(list.getByRole('checkbox')).toBeChecked();
  await dialog.getByText('应用所选1处').click();
  const notice = page.locator('.format-diagnostic-notice');
  await expect(notice).toContainText('已修复1处');
  await expect(notice).toContainText('尚未保存');
  await expect.poll(() => raw(page)).toBe(content.replace('-列表','- 列表'));
  expect((await readLibrary(page)).imported[0].content).toBe(content);
  await notice.getByText('撤销修复').click();
  await expect.poll(() => raw(page)).toBe(content);
  expect(await page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes)).toBe(0);
});

test('format decisions cannot be replayed after locking and unlocking the original source', async ({page}) => {
  const {first} = await reviewHeading(page, original);
  await first.getByText('定位源码').click();
  const editor = page.locator('.cm-content');
  await expect(editor).toBeFocused();
  await documentMenu(page).click();
  await page.getByRole('menuitem',{name:'锁定文档',exact:true}).click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await page.getByRole('button',{name:'解锁文档'}).click();
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await page.locator('.format-diagnostic-notice').getByText('查看建议').click();
  await expect(first.getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByText('应用所选0处')).toBeDisabled();
  expect(await raw(page)).toBe(original);
});

for (const change of ['source revision', 'editor session', 'editor session in a narrow pane']) {
  test('format decisions expire on a different ' + change + ' even at the same heading', async ({page}, info) => {
    const narrow = change.endsWith('narrow pane');
    const {first} = await reviewHeading(page, original, narrow);
    await first.getByText('定位源码').click();
    const editor = page.locator('.cm-content');
    await expect(editor).toBeFocused();
    if (change === 'source revision') {
      await editor.press('Control+End');
      await editor.press('x');
      await expect.poll(() => raw(page)).toBe(original + 'x');
    } else {
      await page.getByRole('button',{name:'返回正文',exact:true}).click();
      const body = page.locator('.ProseMirror');
      await expect(body).toBeFocused();
      const tools = page.locator('.selection-bubble:popover-open');
      await expect(tools).toBeVisible();
      const notice = page.locator('.format-diagnostic-notice');
      await expect(notice).toBeVisible();
      // The late notice moves the first line down. Both controls must stay clickable
      // with the source marker still selected and without a window resize.
      if (narrow) await expect(tools).toHaveAttribute('data-compact','');
      await expect.poll(() => tools.evaluate(el => {
        const line = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
        return el.getBoundingClientRect().top >= line.bottom;
      }), {timeout:1500}).toBe(true);
      await page.screenshot({path:info.outputPath('selected-heading.png')});
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('#');
      const more = tools.getByRole('button',{name:'更多选区命令'});
      await more.click({trial:true,timeout:1500});
    }
    await page.locator('.format-diagnostic-notice').getByText('查看建议').click({timeout:2500});
    await expect(first.getByRole('checkbox')).toBeDisabled();
    await expect(first.getByRole('checkbox')).not.toBeChecked();
    expect(await raw(page)).toBe(change === 'source revision' ? original + 'x' : original);
  });
}

test('source lookup and return retain the pending suggestion without changing the text',async({page})=>{
  const data=sample(); data.imported[0].content=original;
  await start(page,data);
  const notice=page.locator('.format-diagnostic-notice');
  await notice.getByText('查看建议').click();
  const issue=page.locator('.format-review-item').filter({hasText:'MDF-02'});
  await issue.getByText('按标题补一个空格').click();
  await issue.getByRole('checkbox').check();
  await issue.getByText('定位源码').click();
  await expect.poll(()=>page.evaluate(()=>window.getSelection()?.toString())).toBe('#');
  // Cross the automatic 900 ms idle check before returning.
  await page.waitForTimeout(1100);
  await notice.getByText('查看建议').click();
  await expect(issue.getByRole('checkbox')).toBeChecked();
  await issue.getByText('保持原文').click();
  await expect(issue.getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByText('应用所选0处')).toBeDisabled();
  expect(await raw(page)).toBe(original);
});

test('same names in split view keep review, location and undo on the initiating side',async ({page})=>{
  const data = sample();
  data.imported[0].name=data.imported[3].name='同名.md';
  data.imported[0].content=original;
  data.imported[3].content='第一段\n\n**推荐方向： **正文\n';
  await start(page, {...data,comparison:{left:'a',right:'d',focus:'left',sync:false,ratio:50,positions:{}},tabSession:{left:group('a','b'),right:group('d')}});
  const right=page.locator('.compare-pane[data-side=right]');
  await right.getByText('查看建议').click();
  const dialog=right.locator('.format-review-dialog');
  const issue=dialog.locator('.format-review-item').filter({hasText:'MDF-01'});
  await issue.getByRole('checkbox').check();
  await dialog.getByText('应用所选1处').click();
  await expect(right.locator('.cm-content')).toBeVisible();
  await expect.poll(()=>raw(page,'d')).toBe('第一段\n\n**推荐方向：** 正文\n');
  expect(await raw(page)).toBe(original);
  await right.getByText('撤销修复').click();
  await expect.poll(()=>raw(page,'d')).toBe(data.imported[3].content);
});

test('narrow view exposes invisible characters and selects the exact reference in source',async ({page}, info)=>{
  const data=sample();
  data.imported[0].content='前面\u200b后面\r\n\r\n这个 [原文][lost] 引用没有定义。';
  await start(page, data, 500, 620);
  await page.getByText('查看建议').click();
  const dialog=page.locator('.format-review-dialog');
  await expect(dialog.locator('mark').filter({hasText:'U+200B'})).toBeVisible();
  const missing=dialog.locator('.format-review-item').filter({hasText:'MDF-08'});
  await expect(missing.locator('mark')).toHaveText('[原文][lost]');
  await expect(dialog.getByText('前往源码修复')).toBeInViewport();
  await page.screenshot({path:info.outputPath('missing.png')});
  await missing.getByText('定位源码').click();
  await expect(page.locator('.cm-content')).toBeFocused();
  await expect.poll(()=>page.evaluate(()=>window.getSelection()?.toString())).toBe('[原文][lost]');
  expect(await raw(page)).toBe(data.imported[0].content);
});

test('transfer the source editor for a shared draft before approving from the opposite pane',async({page})=>{
  const data=sample(); data.imported[0].content=original;
  await start(page,data); await compareWith(page,'a',true);
  const left=pane(page,'left'), right=pane(page,'right');
  await left.getByText('查看建议').click();
  await left.getByText('前往源码修复').click();
  await expect(left.locator('.cm-content')).toBeVisible();
  await left.getByRole('button',{name:'取消',exact:true}).click();
  await right.getByText('查看建议').click();
  const issue=right.locator('.format-review-item').filter({hasText:'MDF-02'});
  await issue.getByText('按标题补一个空格').click();
  await issue.getByRole('checkbox').check();
  await right.getByText('应用所选1处').click();
  await expect(right.locator('.cm-content')).toBeFocused();
  await expect(left.locator('.cm-content')).toHaveCount(0);
  await expect.poll(()=>raw(page)).toBe(original.replace('#标题','# 标题'));
  await right.getByText('撤销修复').click();
  await expect.poll(()=>raw(page)).toBe(original);
});

test('locked review can be inspected but never applied',async({page})=>{
  const data=sample();
  Object.assign(data.imported[0],{content:original,locked:true});
  await start(page,data);
  await page.getByText('查看建议').click();
  const item=page.locator('.format-review-item').first();
  await expect(item.getByRole('checkbox')).toBeDisabled();
  await expect(item.getByText('按标题补一个空格')).toBeDisabled();
  await expect(page.getByText('前往源码修复')).toBeDisabled();
  await item.getByText('查看渲染预览').click();
  await expect(item.locator('.format-render-preview h1')).toHaveText('标题');
  expect(await raw(page)).toBe(original);
});
