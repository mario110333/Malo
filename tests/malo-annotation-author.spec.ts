import { expect, test, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { sample, start } from './support/malo-window';
import { readLibrary } from './support/storage';

async function openAuthor(page: Page) {
  await clickAction(page, '阅读设置');
  const dialog = page.locator('.settings-window[open]');
  await dialog.getByRole('button', {name:'通用', exact:true}).click();
  return {
    input: dialog.getByLabel('作者署名'),
    close: () => dialog.getByRole('button', {name:'关闭设置'}).click(),
  };
}

async function post(page: Page) {
  await page.locator('article p').first().evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.locator('.selection-bubble:popover-open').getByRole('button', {name:'批注', exact:true}).click();
  const draft = page.getByRole('textbox', {name:'批注内容'});
  await draft.fill('第一处');
  await draft.press('Control+Enter');
  await expect.poll(async () => (await readLibrary(page)).annotations?.[0]?.note).toBe('第一处');
}

test('W084 批注与回复各用提交时的署名，改名与清空不回填历史', async ({page}) => {
  await start(page, sample());
  const first = '小甲🐦', second = 'Second📚'.repeat(24);
  const change = async (value: string) => {
    const {input, close} = await openAuthor(page);
    await input.fill(value);
    await close();
  };
  const note = async () => (await readLibrary(page)).annotations?.[0];
  const thread = page.locator('.thread-card');
  const reply = page.getByRole('textbox', {name:'回复批注'});
  const pin = page.locator('.malo-annotation-pin').first();
  await change('  ' + first + '  ');
  await post(page);
  expect((await note())?.author).toBe(first);
  await change(second);
  await pin.click();
  await expect(thread.locator('.thread-body small')).toContainText(first);
  await reply.fill('小记');
  await reply.press('Control+Enter');
  await expect.poll(async () => (await note())?.replies?.[0]?.author).toBe(second);
  await expect(thread.locator('.thread-reply small')).toContainText(second);
  expect(await thread.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await change('   ');
  await page.reload();
  await expect(page.locator('#root:not([inert])')).toHaveCount(1);
  await pin.click();
  await reply.fill('匿名');
  await reply.press('Control+Enter');
  await expect.poll(async () => (await note())?.replies?.length).toBe(2);
  const saved = await note();
  expect(saved?.author).toBe(first);
  expect(saved?.replies?.[0]?.author).toBe(second);
  expect(saved?.replies?.[1]?.author).toBeUndefined();
  await expect(thread.locator('.thread-reply small').last()).toContainText('我');
});

test('W084 署名偏好写入失败有提示，本次提交仍取内存中的署名', async ({page}) => {
  await start(page, sample());
  const {input, close} = await openAuthor(page);
  const restore = await page.evaluateHandle(() => {
    const setItem = Reflect.get(Storage.prototype, 'setItem');
    Storage.prototype.setItem = function(key: string, value: string) {
      if (key === 'moonreader-author') throw new DOMException('full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
    return () => { Storage.prototype.setItem = setItem; };
  });
  try {
    await input.fill('本次署名');
    await expect(page.getByText('本次设置有未保存的修改。', {exact:true})).toBeVisible();
    await close();
  } finally {
    await restore.evaluate(reset => reset());
    await restore.dispose();
  }
  await post(page);
  expect((await readLibrary(page)).annotations?.[0]?.author).toBe('本次署名');
  await page.reload();
  await expect(page.locator('#root:not([inert])')).toHaveCount(1);
  await expect((await openAuthor(page)).input).toHaveValue('');
  expect((await readLibrary(page)).annotations?.[0]?.author).toBe('本次署名');
});
