import { expect, test, type Locator, type Page } from '@playwright/test';
import { sample, start } from './support/malo-window';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';

async function holdKey(page: Page, key: string) {
  await page.keyboard.down(key);
  await page.keyboard.down(key);
  await page.keyboard.down(key);
  await page.keyboard.up(key);
}

// Some IMEs report the final key with isComposing already false. Commands
// must leave that key to the IME, then handle the next ordinary key normally.
async function composing(target: Locator, key: string, ctrlKey = false) {
  for (const flags of [{isComposing: true}, {keyCode: 229}]) {
    const handled = await target.evaluate((node, init) => {
      const event = new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, ...init,
      });
      return !node.dispatchEvent(event);
    }, {key, ctrlKey, ...flags});
    expect(handled, key + ' ' + JSON.stringify(flags)).toBe(false);
  }
}

test('W105 IME final keys cannot rename, move or remove a library row', async ({ page }) => {
  await start(page,sample());
  const row = page.locator('[data-row-key="d:b"]');
  if (!await row.isVisible()) await page.locator('#library-trigger').click();
  await row.focus();
  await row.press('ArrowUp');
  await page.keyboard.press('ArrowDown');
  await expect(row).toHaveAttribute('aria-selected','true');
  await composing(row,'ArrowUp');
  await expect(row).toBeFocused();
  await composing(row,'Delete');
  await composing(row,'F2');
  const field = page.getByRole('textbox',{name:'修改库内显示名'});
  await expect(field).toHaveCount(0);
  await row.press('F2');
  await field.fill('候选新名称');
  await composing(field,'Enter');
  await composing(field,'Escape');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('候选新名称');
  expect((await readLibrary(page)).imported.find(doc=>doc.id==='b')?.displayName).toBeUndefined();
  await holdKey(page, 'Enter');
  await expect.poll(async () => (await readLibrary(page)).imported.find(doc=>doc.id==='b')?.displayName).toBe('候选新名称');
  expect((await readLibrary(page)).activeId).toBe('a');
  await row.press('Enter');
  await expect.poll(async () => (await readLibrary(page)).activeId).toBe('b');
});

test('W106 IME Ctrl+Enter cannot submit a draft comment', async ({ page }) => {
  await start(page,sample());
  await page.locator('article p').first().evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  const bubble = page.locator('.selection-bubble:popover-open');
  const color = bubble.getByRole('button',{name:'选择高亮颜色',exact:true});
  await composing(color,'ArrowDown');
  await expect(bubble.getByRole('menuitem',{name:'管理批注颜色'})).toHaveCount(0);
  await bubble.getByRole('button',{name:'批注',exact:true}).click();
  const field = page.getByRole('textbox',{name:'批注内容'});
  await field.fill('只提交一次');
  await composing(field,'Enter',true);
  await expect(field).toHaveValue('只提交一次');
  expect((await readLibrary(page)).annotations ?? []).toHaveLength(0);
  await field.press('Control+Enter');
  await expect.poll(async () => (await readLibrary(page)).annotations?.map(note=>[note.documentId,note.note])).toEqual([['a','只提交一次']]);
  await page.locator('.malo-annotation-pin').first().click();
  const reply = page.getByRole('textbox',{name:'回复批注'});
  await reply.fill('再核对一次');
  await composing(reply,'Enter',true);
  await expect(reply).toHaveValue('再核对一次');
  await reply.press('Control+Enter');
  await expect.poll(async () => (await readLibrary(page)).annotations?.[0].replies?.length).toBe(1);
});

test('W106 IME confirmation cannot insert a source table',async ({ page }) => {
  await start(page,sample());
  await clickAction(page,'源码编辑');
  await page.locator('.cm-content').press('Control+End');
  await page.getByRole('button',{name:'插入',exact:true}).click();
  await page.getByRole('button',{name:'插入表格',exact:true}).click();
  const grid = page.getByRole('grid',{name:'选择表格行列'});
  await expect(grid).toBeVisible();
  await grid.focus();
  await composing(grid,'ArrowRight');
  await composing(grid,'Enter');
  await expect(grid).toBeFocused();
  expect((await readLibrary(page)).imported[0].draft).toBeUndefined();
  await grid.press('Enter');
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('|');
});

test('W105 held F11 and Escape keys each send one fullscreen command',async ({ page }) => {
  await start(page,sample());
  const commands = await page.evaluate(() => {
    const host = (window as unknown as {chrome:{webview:{postMessage:(message:string)=>void}}}).chrome.webview;
    const sent:string[] = [];
    const original = host.postMessage;
    try {
      host.postMessage = message => sent.push(message);
      for (const key of ['F11','Escape']) {
        for (const flags of [{keyCode:229},{isComposing:true},{},{repeat:true},{repeat:true}]) {
          window.dispatchEvent(new KeyboardEvent('keydown',{key,cancelable:true,...flags}));
        }
      }
    } finally {
      host.postMessage = original;
    }
    return sent;
  });
  expect(commands).toEqual(['toggle-fullscreen','exit-fullscreen']);
});

test('W105 Escape closes focused search and leaves the reading outline open', async ({ page }) => {
  await start(page,sample());
  const outline = page.locator('.malo-outline-panel[open]');
  await page.keyboard.press('t');
  await expect(outline).toBeVisible();
  await page.keyboard.press('Control+f');
  const field = page.getByRole('textbox',{name:'搜索本文内容',exact:true});
  await field.fill('原句');
  await composing(field,'Escape');
  await expect(field).toBeFocused();
  await holdKey(page, 'Escape');
  await expect(field).toBeHidden();
  await expect(outline).toBeVisible();
  const filter = outline.getByLabel('筛选标题');
  await filter.fill('文稿');
  await holdKey(page, 'Escape');
  await expect(filter).toHaveValue('');
  await expect(outline).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(outline).toBeHidden();
});
