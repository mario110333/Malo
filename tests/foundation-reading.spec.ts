import { test, expect, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { readLibrary } from './support/storage';
import { installSaveRecoveryNative, type SaveUiWindow } from './support/save-recovery-native';
import { compareWith, changeScale, documentMenu, zoomLabel } from './support/malo';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const pane = (page: Page, side: 'left' | 'right') => page.locator(`.compare-pane[data-side=${side}]`);
const second = '这句相同。';
const source = '# 城市\n\n' + second + '\n\n' + second + '\n\n' + '正文。\n\n'.repeat(120);

async function open(page: Page, settings = {}, plain = false) {
  await page.addInitScript(({source, settings, plain}) => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      settings, activeId: 'a', imported: [
        {id:'a', name:plain ? 'README.txt' : 'README.md', content:source, origin:'本地导入', addedAt:1},
        {id:'b', name:'README.md', content:'# 第二篇\n\n钟声', origin:'本地导入', addedAt:2},
        {id:'c', name:'第三篇.md', content:'# 第三篇', origin:'本地导入', addedAt:3},
      ],
    }));
  }, {source, settings, plain});
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('.markdown-body p').first()).toBeVisible();
}

async function openSource(page: Page) {
  await documentMenu(page).click();
  await page.getByRole('menuitem', {name:'Markdown 源码', exact:true}).click();
  await expect(page.locator('.cm-content')).toBeVisible();
}

async function markRight(page: Page) {
  const left = pane(page, 'left'), right = pane(page, 'right');
  await right.locator('.compare-scroll').hover();
  await page.mouse.wheel(0, 980);
  await expect.poll(() => right.locator('.compare-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(650);
  await expect(left).toHaveAttribute('data-active', 'true');
  await right.getByRole('button', { name:'添加书签', exact:true }).click();
  await expect(right.getByRole('button',{name:'管理此处书签'})).toBeVisible();
  await expect(left).toHaveAttribute('data-active', 'true');
  await expect(left).toHaveAttribute('data-editing', 'true');
  await expect.poll(async () => (await readLibrary(page)).marks?.[0]?.scrollTop ?? 0).toBeGreaterThan(650);
  expect(await left.locator('.compare-scroll').evaluate(el => el.scrollTop)).toBe(0);
}

test('H02 C01 left input survives a right bookmark and a delayed save acknowledgement for two README files', async ({page}, info) => {
  await page.setViewportSize({width:952,height:592});
  await installSaveRecoveryNative(page,'normal');
  const copies = await Promise.all(['记录','展览'].map(async (folder, index) => {
    const original = await readFile(resolve('output/2026-12-18-Malo-3.0/试读材料', folder, 'README.md'),'utf8')
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return '# ' + folder + '\n\n' + folder + '里的第一段。\n\n' + source;
      });
    const content = original + (index ? '\n\n' + '钟声。\n\n'.repeat(100) : '');
    const filePath = info.outputPath(folder,'README.md').replaceAll('\\','/');
    await mkdir(dirname(filePath), {recursive:true});
    await writeFile(filePath,content);
    return {id:'copy-'+index, origin:'本地导入', addedAt:index+1, content, name:'README.md', filePath,
      assetRoot:filePath.slice(0,filePath.lastIndexOf('/')+1), fileVersion:'v1', fileKind:'markdown', encoding:'utf-8', lineEnding:'lf'};
  }));
  const originalRight = await readFile(copies[1].filePath);
  await page.addInitScript(imported => localStorage.setItem('luna-md-reader-v1', JSON.stringify({imported,activeId:'copy-0'})),copies);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state','saved');
  const writes: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  // Only the two isolated copies are eligible. Never write a path received from a web page.
  await page.exposeFunction('holdReceipt', async (path: string, content: string) => {
    const copy = copies.find(item => item.filePath === path.replaceAll('\\','/'));
    if (!copy) throw new Error('Unexpected write target');
    await writeFile(copy.filePath,content);
    writes.push(copy.id);
    await wait;
  });
  await page.evaluate(() => {
    const bridge = window as unknown as SaveUiWindow & {holdReceipt: (path:string, content:string)=>Promise<void>};
    bridge.saveRecoveryNative.beforeReply = bridge.holdReceipt;
  });
  await compareWith(page,'copy-1');
  const left = pane(page,'left');
  await left.locator('article p').first().click();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.insertText('先写入');
  await markRight(page);
  expect((await readLibrary(page)).marks?.[0].documentId).toBe('copy-1');
  await page.keyboard.press('Control+s');
  try {
    await expect.poll(() => writes).toEqual(['copy-0']);
    await left.locator('.ProseMirror').focus();
    await page.keyboard.insertText('回执前继续写');
    await expect(left.locator('.ProseMirror')).toContainText('回执前继续写');
  } finally {
    release();
  }
  const saved = await readFile(copies[0].filePath,'utf8');
  expect(saved).toContain('先写入');
  expect(saved).not.toContain('回执前继续写');
  await expect.poll(async () => (await readLibrary(page)).imported.find(d=>d.id==='copy-0')?.content).toBe(saved);
  await expect.poll(async () => (await readLibrary(page)).imported.find(d=>d.id==='copy-0')?.draft).toContain('回执前继续写');
  expect((await readLibrary(page)).imported.find(d=>d.id==='copy-1')?.draft).toBeUndefined();
  expect(await readFile(copies[1].filePath)).toEqual(originalRight);
  expect(writes).toEqual(['copy-0']);
});

test('same draft retains two reading positions and zooms, an editable selection and a single undo history across swaps', async ({page}) => {
  await open(page);
  await compareWith(page,'a',true);
  const left = pane(page,'left'), right = pane(page,'right');
  await expect(right.locator('article p').first()).toHaveText(second);
  await changeScale(right,'放大文档');
  await expect(zoomLabel(right)).toHaveText('110%');
  await expect(zoomLabel(left)).toHaveText('100%');
  await left.locator('article p').first().click();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.insertText('只改一次');
  await expect(right.locator('article')).toContainText('只改一次');
  await markRight(page);
  expect((await readLibrary(page)).marks?.[0].documentId).toBe('a');
  const oldPane = await left.elementHandle();
  // Selecting text across a move must not lose the editor's undo history.
  const editor = left.locator('.ProseMirror');
  const oldEditor = await editor.elementHandle();
  await editor.focus();
  // Let the editor reconcile the native selection after panel focus returns.
  await expect(editor).toBeFocused();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByRole('button',{name:'更多选区命令', exact:true})).toBeVisible();
  const selected = await page.evaluate(() => getSelection()?.toString());
  expect(selected).toBeTruthy();
  expect(await right.locator('.compare-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(650);
  for (const [editing, reference] of [[right,left],[left,right]]) {
    await button(page,'交换文档').click();
    await expect(editing).toHaveAttribute('data-active','true');
    await expect(editing.locator('.ProseMirror')).toContainText('只改一次');
    expect(await editing.evaluate((el,old) => el === old, oldPane)).toBe(true);
    expect(await editing.locator('.ProseMirror').evaluate((el,old) => el === old, oldEditor)).toBe(true);
    expect((await left.boundingBox())!.x).toBeLessThan((await right.boundingBox())!.x);
    await editing.locator('.ProseMirror').focus();
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(selected);
    await expect(zoomLabel(reference)).toHaveText('110%');
    await expect(zoomLabel(editing)).toHaveText('100%');
    await expect.poll(() => reference.locator('.compare-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(650);
  }
  await button(page,'撤销').click();
  await expect(left.locator('.ProseMirror')).not.toContainText('只改一次');
  await expect(right.locator('article')).not.toContainText('只改一次');
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
});

for (const comparison of [false,true]) {
  test('hidden formatting retains source return through short and narrow windows, comparison=' + comparison, async ({page}) => {
    await open(page,{ formatToolbarVisible:false });
    if (comparison) await compareWith(page,'b');
    await expect(page.locator('.editor-format-tools')).toHaveCount(0);
    await openSource(page);
    const editor=page.locator('.cm-content');
    await editor.press('Control+End'); await editor.press('Enter'); await page.keyboard.insertText('末句在这里');
    for (const width of [821,820,819,580,470,819,820,821,952]) {
      await page.setViewportSize({ width, height:width===470?360:592 });
      await expect(button(page,'返回正文')).toBeInViewport();
      await expect(editor).toHaveCount(1);
      await expect(page.locator('.editor-format-tools')).toHaveCount(0);
    }
    await button(page,'返回正文').click();
    await expect(page.locator('.ProseMirror')).toContainText('末句在这里');
    await expect(page.locator('.cm-content')).toHaveCount(0);
  });
}

test.describe('comparison source size', () => {
  test.use({ deviceScaleFactor: 1.5 });
  test('the same source area recovers the same preview in both directions at each boundary', async ({page}) => {
    await page.setViewportSize({width:1440, height:592});
    await open(page);
    await compareWith(page,'b');
    await openSource(page);
    await button(page,'源码预览').click();
    const area = page.locator('.compare-source-layout.has-preview');
    const source = area.locator('.cm-content');
    await source.press('Control+End');
    await page.keyboard.insertText('保留末行');
    const settle = async (width:number, height:number) => {
      await page.setViewportSize({width,height});
      return area.evaluate(async el => {
        for (let i=0; i<5; i++) await new Promise(requestAnimationFrame);
        return { width:el.clientWidth, height:el.clientHeight, stacked:el.classList.contains('is-stacked'),compact:el.classList.contains('is-compact') };
      });
    };
    const initial = await settle(1440,592);
    // Measure the usable pane. A viewport breakpoint would depend on the
    // title, footer and divider insets, each owned by a different component.
    const widthAt580 = 1440 - (initial.width - 580) * 2;
    const heightAt280 = 592 - (initial.height - 280);
    for (const delta of [1,0,-1,0,1]) {
      const measure = await settle(widthAt580 + 2 * delta,592);
      expect(measure.width).toBe(580 + delta);
      expect(measure.compact).toBe(false);
      expect(measure.stacked).toBe(delta < 0);
      await expect(source).toBeVisible();
    }
    for (const delta of [1,0,-1,0,1]) {
      const measure = await settle(1440,heightAt280 + delta);
      expect(measure.compact).toBe(delta < 0);
      await expect(source).toBeVisible();
    }
    for (const width of [952,901,900,899,821,820,819,721,720,719,561,560,559,470,559,560,561,719,720,721,819,820,821,899,900,901,952]) {
      await settle(width,592);
      await expect(button(page,'返回正文')).toBeInViewport();
      expect(await page.locator('.reading-view-toolbar').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    }
    for (const height of [409,408,407,360,407,408,409]) {
      await settle(470,height);
      expect(await area.locator('.cm-scroller').evaluate(el=>el.clientHeight)).toBeGreaterThanOrEqual(64);
      await expect(button(page,'返回正文')).toBeInViewport();
    }
    await expect(source).toContainText('保留末行');
    await expect(page.locator('.cm-content')).toHaveCount(1);
  });
});

for (const viaSelection of [false,true]) {
  test('reversed selection of only the second duplicate is formatted via ' + (viaSelection?'selection':'standby'), async ({page}) => {
    await open(page);
    const paragraph = page.locator('.markdown-body p').nth(1);
    const line = await paragraph.evaluate(el => {
      const range = document.createRange();range.selectNodeContents(el);
      const r = range.getBoundingClientRect(); return {x:r.left,y:r.top+r.height/2,right:r.right};
    });
    await page.mouse.move(line.right-1,line.y);await page.mouse.down();
    await page.mouse.move(line.x+1,line.y,{steps:10});await page.mouse.up();
    await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe(second);
    await expect(page.locator('.ProseMirror')).toHaveCount(0);
    const owner = page.locator(viaSelection ? '.selection-bubble' : '.workspace-editor-slot');
    await owner.getByRole('button',{name:/^加粗/}).click();
    const editor = page.locator('.ProseMirror');
    await expect(editor.locator('p').nth(1).locator('strong')).toHaveText(second);
    await expect(editor.locator('p').first().locator('strong')).toHaveCount(0);
    await expect(page.locator('.editor-format-tools')).toHaveCount(1);
    await button(page,'撤销').click();
    await expect(editor.locator('strong')).toHaveCount(0);
  });
}

test('plain text never offers rich format buttons and Ctrl+B cannot change text or add a bookmark', async ({page}) => {
  await open(page,{},true);
  await expect(button(page,'加粗')).toHaveCount(0);
  await page.locator('.markdown-body p').first().click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  await expect(button(page,'加粗')).toHaveCount(0);
  await page.keyboard.press('Control+b');
  await page.keyboard.insertText('字面');
  await expect(page.locator('.ProseMirror')).toContainText('字面');
  await expect(page.locator('.ProseMirror strong')).toHaveCount(0);
  await documentMenu(page).click();
  await expect(page.getByRole('menuitem', {name:'Markdown 源码'})).toHaveCount(0);
  await expect(button(page,'字符格式')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toHaveCount(0);
  await expect(page.locator('.ProseMirror')).not.toContainText('**');
  expect((await readLibrary(page)).marks ?? []).toHaveLength(0);
});
