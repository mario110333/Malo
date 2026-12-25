import { expect, test, type Locator, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

const word = '重复片段';
const body = (name: string) => `# ${name}\n\n## 编辑章\n\n左端 ${word} 第一处。\n\n右端 ${word} 第二处。\n\n# 后章\n\n后章正文。\n`;

async function open(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[data-open-files]').setInputFiles(['左稿', '右稿'].map(name => ({
    name: name + '.md', mimeType: 'text/plain', buffer: Buffer.from(body(name)),
  })));
  if (await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
}

async function drag(page: Page, paragraph: Locator, reverse = false) {
  await paragraph.scrollIntoViewIfNeeded();
  const rect = await paragraph.evaluate((node, phrase) => {
    const text = [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE && child.textContent?.includes(phrase))!;
    const from = text.textContent!.indexOf(phrase), range = document.createRange();
    range.setStart(text, from); range.setEnd(text, from + phrase.length);
    const rect = range.getBoundingClientRect(); return { x: rect.left + 1, end: rect.right - 1, y: rect.top + rect.height / 2 };
  }, word);
  await page.mouse.move(reverse ? rect.end : rect.x, rect.y); await page.mouse.down();
  await page.mouse.move(reverse ? rect.x : rect.end, rect.y, { steps: 10 }); await page.mouse.up();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(word);
}

async function stored(page: Page, name: string) {
  const doc = (await readLibrary(page)).imported.find(doc => doc.name === name + '.md')!;
  return doc.draft ?? doc.content;
}

async function wheel(page: Page, paragraph: Locator) {
  await paragraph.hover();
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -115); await page.keyboard.up('Control');
}

for (const mode of ['single', 'left', 'right'] as const) test(`cold drag offers formatting and annotations, changes only the exact range, and zooms the hovered editor in ${mode}`, async ({ page }) => {
  await open(page);
  if (mode !== 'single') {
    await page.getByRole('switch', { name: '双文档对照', exact: true }).click();
    await page.locator('.malo-compare-picker button[data-document]').filter({hasText:'右稿'}).click();
  }
  const pane = mode === 'single' ? page.locator('main') : page.locator(`.compare-pane[data-side=${mode}]`);
  const other = mode === 'right' ? '左稿' : '右稿', name = mode === 'right' ? '右稿' : '左稿';
  const reading = pane.locator('article.markdown-body:visible');
  await drag(page, reading.getByText(/第二处/), mode === 'right');
  await expect(pane.locator('.ProseMirror')).toHaveCount(0);
  const bubble = page.locator('.selection-bubble:visible');
  for (const name of ['选区 AI','复制','高亮选中文字','批注','更多选区命令'])
    await expect(bubble.getByRole('button', { name, exact: true })).toBeVisible();
  const italic = mode === 'right', mark = italic ? '*' : '**';
  await bubble.getByRole('button',{name:'更多选区命令'}).click();
  await bubble.getByRole('button',{name:'字符格式'}).click();
  await bubble.getByRole('menuitemcheckbox', { name: italic ? '斜体' : '加粗' }).click();
  const editor = pane.locator('.ProseMirror:visible');
  await expect(editor.getByText(word, { exact: true })).toHaveCount(1);
  await expect.poll(() => stored(page, name)).toBe(body(name).replace('右端 ' + word, '右端 ' + mark + word + mark));
  expect(await stored(page, other)).toBe(body(other));
  await page.keyboard.press('Control+z'); await expect.poll(() => stored(page, name)).toBe(body(name));
  await drag(page, editor.getByText(/第二处/));
  await bubble.getByRole('button', { name: '高亮选中文字' }).click();
  await expect.poll(async () => {
    const state = await readLibrary(page), doc = state.imported.find(doc => doc.name === name + '.md');
    return state.annotations?.map(item => ({ owner: item.documentId === doc?.id, text: item.anchor.quote, context: item.anchor.prefix }));
  }).toEqual([{owner: true, text: word, context: expect.stringContaining('右端 ')}]);
  await expect.poll(() => page.evaluate(() => [...CSS.highlights.values()].flatMap(highlight => [...highlight].map(range => range instanceof Range ? range.toString() : '')))).toContain(word);
  const surface = pane.locator('article.visual-document:visible'); await expect(surface).toHaveCSS('zoom', '1');
  await wheel(page, editor.getByText(/第二处/)); await expect(surface).toHaveCSS('zoom', '1.1');
  if (mode !== 'single') await expect(page.locator(`[data-side=${mode === 'left' ? 'right' : 'left'}] article:visible`)).toHaveCSS('zoom', '1');
  await drag(page, editor.getByText(/第二处/), mode === 'right');
  await bubble.getByRole('button', { name: '选区 AI', exact: true }).click();
  const workspace = page.locator('.selection-ai-panel[open]');
  await expect(workspace).toBeVisible();
  await expect(bubble).toBeHidden();
  await expect(page.locator('.selection-bubble:popover-open:visible')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    const range = [...(CSS.highlights.get('malo-ai-origin') ?? [])][0];
    const origin = range?.startContainer.parentElement;
    return { text: range instanceof Range ? range.toString() : '', paragraph: origin?.textContent, side: origin?.closest<HTMLElement>('[data-side]')?.dataset.side ?? 'single' };
  })).toEqual({ text: word, paragraph: expect.stringContaining('第二处'), side: mode });
  if (mode !== 'single') {
    const owner = (await pane.boundingBox())!, panel = (await workspace.boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(owner.x - 1);
    expect(panel.x + panel.width).toBeLessThanOrEqual(owner.x + owner.width + 1);
  }
});

test('dismissed reading and editor selections clear folding guidance immediately and permit folding', async ({ page }) => {
  await open(page);
  const notice = page.getByText('选区包含本章正文，请先收起选区。', { exact: true });
  for (const visual of [false,true]) {
    if (visual) await page.locator('article:visible').getByText('后章正文。').click({position:{x:15,y:9}});
    const root = visual ? page.locator('.ProseMirror:visible') : page.locator('article.markdown-body:visible');
    const paragraph = root.getByText(/第二处/), fold = root.getByRole('button', {name:'收起章节 · 编辑章',exact:true});
    await drag(page,paragraph); await fold.click(); await expect(notice).toBeVisible();
    await page.keyboard.press(visual ? 'ArrowRight' : 'Escape');
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('');
    await expect(notice).toBeHidden({timeout:700});
    await fold.click(); await expect(paragraph).toBeHidden();
    await root.getByRole('button',{name:'展开章节 · 编辑章',exact:true}).click();
  }
  expect(await stored(page,'左稿')).toBe(body('左稿'));
});

test('480px first-drag controls wrap inside the viewport and the AI dialog returns to the document', async ({page}) => {
  await page.setViewportSize({width:480,height:820});
  await open(page);
  const paragraph=page.locator('article.markdown-body:visible').getByText(/第二处/);
  await drag(page,paragraph);
  const bubble=page.locator('.selection-bubble:visible');
  for(const name of ['更多选区命令','高亮选中文字','批注','选区 AI']) {
    const button=bubble.getByRole('button',{name,exact:true});
    await expect(button).toBeVisible();
    const box=(await button.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(480);
  }
  await bubble.getByRole('button',{name:'选区 AI',exact:true}).click();
  const panel=page.locator('.selection-ai-panel:modal');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(paragraph).toBeVisible();
  expect(await stored(page,'左稿')).toBe(body('左稿'));
});
