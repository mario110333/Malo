import { readFile } from 'node:fs/promises';
import { createTextAnchor } from '../lib/annotations';
import { compareWith, documentMenu, focusPane } from './support/malo';
import { expect, test, type Page } from '@playwright/test';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const query = (page: Page) => page.getByRole('textbox', { name: '搜索本文内容', exact: true });

async function seed(page: Page, withNotes = false) {
  const quote = '站台记录 记录号-20。';
  const annotations = withNotes ? [{
    id:'a20', documentId:'draft', kind:'comment', color:'yellow', note:'听清站名',
    anchor:createTextAnchor(quote,0,quote.length), createdAt:1,
    replies:[{id:'r20',text:'已复核音量',createdAt:2}],
  }] : [];
  await page.addInitScript(notes => {
    const content = '# Station\n\n' + Array.from({ length: 90 }, (_, index) =>
      `站台记录 记录号-${index + 1}。 ${'脚步与钟声。'.repeat(12)}${notes.length && (index === 0 || index === 19) ? '[^note]' : ''}`,
    ).join('\n\n') + '\n\n[^note]: 附录里的旁注。';
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      activeId: 'draft', annotations: notes,
      imported: [
        { id: 'draft', name: 'README.md', origin: '本地导入', addedAt: 1, content },
        { id: 'peer', name: 'README.md', origin: '本地导入', addedAt: 2, content: '# Reference' },
      ],
    }));
  }, annotations);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.getByRole('heading', { name: 'Station', exact: true })).toBeVisible();
}

async function scope(page: Page, name: string) {
  await page.locator('#workspace-find-scope').click();
  await page.locator('#workspace-find-scope-menu').getByRole('button', { name, exact: true }).click();
}

test('two views of one draft keep independent hits, focus and return locations across a swap', async ({ page }) => {
  await seed(page);
  await compareWith(page,'peer');
  const left = page.locator('.compare-pane[data-side=left]');
  const right = page.locator('.compare-pane[data-side=right]');
  await page.locator('.malo-link-mode .action-menu > button').click();
  await page.getByRole('menuitem',{name:'换入文档'}).click();
  await page.getByRole('menuitem',{name:/^换入右栏/}).click();
  await page.locator('button[data-shared="draft"]').click();
  await expect(right.locator('article h1')).toHaveAttribute('aria-label', 'Station');
  await focusPane(page,'left');
  await expect(left).toHaveAttribute('data-active', 'true');
  await page.locator('#workspace-find-trigger').click();
  await query(page).fill('记录号-11。');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await scope(page, '右侧文档');
  await expect(query(page)).toHaveValue('');
  await query(page).fill('记录号-70。');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await query(page).press('Enter');
  const top = (side: 'left' | 'right') =>
    (side === 'left' ? left : right).locator('.compare-scroll').evaluate(el => el.scrollTop);
  await expect.poll(() => top('right')).toBeGreaterThan(1500);
  expect(await top('left')).toBe(0);
  await expect(left).toHaveAttribute('data-active', 'true');
  await button(page, '交换文档').click();
  await expect(page.locator('#workspace-find-scope')).toHaveText('左栏 · 正文');
  await expect(query(page)).toHaveValue('记录号-70。');
  await button(page, '回到查找前').click();
  await expect.poll(() => top('left')).toBeLessThan(2);
  await scope(page, '右侧文档');
  await expect(query(page)).toHaveValue('记录号-11。');
  await query(page).press('Escape');
  await expect(page.locator('#workspace-find-trigger')).toBeFocused();
  // A shortcut from a pane-local control returns to that control, without moving the input target.
  const origin = left.locator('#compare-aux-left-bookmarks button').first();
  await origin.press('Control+f');
  await expect(query(page)).toHaveValue('记录号-70。');
  await query(page).press('Escape');
  await expect(origin).toBeFocused();
  await expect(right).toHaveAttribute('data-active', 'true');
});

test('source selection seeds find inside the correct view and survives the toolbar breakpoints', async ({ page }) => {
  await seed(page);
  await compareWith(page,'peer');
  await focusPane(page,'right');
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  const source = page.locator('.compare-pane[data-side=right] .cm-content');
  await expect(source).toBeVisible();
  await source.focus();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('Control+f');
  await expect(query(page)).toHaveValue('# Reference');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  for (const width of [1181, 1180, 1179, 821, 820, 819, 470, 819, 820, 821, 1179, 1180, 1181]) {
    await page.setViewportSize({ width, height: width === 470 ? 360 : 592 });
    await expect.poll(() => page.locator('.reading-view-toolbar').evaluate(el =>
      el.getAttribute('data-compact') === String(el.clientWidth < 820))).toBe(true);
    await expect(page.locator('.compact-find')).toHaveAttribute('data-floating', 'true');
    await expect(query(page)).toBeFocused();
    await expect(query(page)).toHaveValue('# Reference');
    if (width < 1180) {
      await expect.poll(() => page.locator('#workspace-find-controls').evaluate(el => {
        const rect = el.getBoundingClientRect();
        const toolbar = document.querySelector('.reading-view-toolbar')!.getBoundingClientRect();
        const borrowed = el.closest<HTMLElement>('.compact-find')?.dataset.borrowed === 'true';
        const bound = borrowed ? document.querySelector('.malo-pair')!.getBoundingClientRect().left : innerWidth;
        return rect.left >= 0 && rect.right <= bound && rect.top >= (borrowed ? toolbar.top : toolbar.bottom) && rect.bottom <= innerHeight;
      })).toBe(true);
    }
  }
  await query(page).press('Escape');
  await expect(source).toBeFocused();
});

test('I03 · 20 → 第二处脚注 → 16 分钟 → 留下回复草稿 → 21 → 离线导出已提交摘录', async ({ page }) => {
  await page.clock.install();
  await seed(page, true);
  await page.keyboard.press('Control+f');
  await scope(page, '资料库内容');
  const dialog = page.locator('.library-content-search');
  const field = dialog.getByRole('textbox', { name: '搜索资料库内容' });
  await field.fill('站台记录');
  const results = dialog.locator('[data-library-result]');
  await expect(results).toHaveCount(40);
  await results.nth(19).click();
  const note = page.locator('.reader-scroll .footnote-ref a').nth(1);
  await expect(note).toBeInViewport();
  const citationTop = await note.evaluate(el=>el.getBoundingClientRect().top);
  await note.click();
  const back = page.getByRole('link', {name:'回到引文'});
  await expect(back).toHaveAttribute('href','#'+await note.getAttribute('id'));
  await expect(back).toBeInViewport();
  const marked = () => page.evaluate(() => [...CSS.highlights.get('malo-reading-origin') ?? []]
    .map(range => range.startContainer.parentElement?.closest('.footnote-item')?.id ||
      (range.startContainer as HTMLElement).id));
  await expect.poll(marked).toEqual([await back.evaluate(el=>el.closest('.footnote-item')?.id)]);
  await page.clock.fastForward(610);
  expect(await marked()).toEqual([]);
  await page.clock.fastForward(16 * 60 * 1000);
  await back.click();
  await expect(note).toBeInViewport();
  await expect(note).toBeFocused();
  await expect.poll(marked).toEqual([await note.getAttribute('id')]);
  await expect.poll(async()=>Math.abs(await note.evaluate(el=>el.getBoundingClientRect().top)-citationTop)).toBeLessThan(2);
  const pin = page.locator('.malo-annotation-pin');
  await expect(pin).toBeInViewport();
  await pin.click();
  expect(await marked()).toEqual([]);
  const reply = page.getByRole('textbox', {name:'回复批注'});
  await reply.fill('尚未提交的速度备注');
  await page.keyboard.press('Escape');
  await expect(reply).toBeHidden();
  await button(page, '返回结果').click();
  await expect(field).toHaveValue('站台记录');
  await expect(results.nth(19)).toBeFocused();
  await expect(results.nth(19)).toBeInViewport();
  await page.keyboard.press('ArrowDown');
  await expect(results.nth(20)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#workspace-find-count')).toHaveText('21/90');
  await expect(page.locator('article p').filter({ hasText: '记录号-21。' })).toBeInViewport();
  await button(page,'回到查找前').click();
  await expect.poll(()=>page.locator('.reader-scroll:visible').first().evaluate(el=>el.scrollTop)).toBeLessThan(2);

  await button(page,'书签与批注').click();
  await page.locator('.note-kinds').getByRole('button',{name:'批注',exact:true}).click();
  await page.locator('.notes-list').getByRole('button',{name:'查看批注'}).click();
  await expect(reply).toHaveValue('尚未提交的速度备注');
  await button(page,'批注操作').click();
  await button(page,'本篇批注').click();
  await button(page,'选择摘录').click();
  await page.getByRole('checkbox',{name:'选择当前结果',exact:true}).check();
  await button(page,'导出所选 (1)').click();
  const exportExcerpt = button(page,'导出摘录');
  await expect(exportExcerpt).toBeEnabled();
  await page.context().setOffline(true);
  try {
    expect(await page.evaluate(()=>navigator.onLine)).toBe(false);
    const saving = page.waitForEvent('download');
    await exportExcerpt.click();
    const text = await readFile(await (await saving).path(),'utf8');
    for (const label of ['站台记录 记录号-20。','听清站名','已复核音量']) expect(text).toContain(label);
    expect(text).not.toMatch(/尚未提交的速度备注|记录号-21|Reference/);
  } finally {
    await page.context().setOffline(false);
  }
});
