import { compareWith, compareSwitch, documentMenu, focusPane, liveTab, replacePane, undoReplacement } from './support/malo';
import { expect, test, type Page } from '@playwright/test';
import { installSaveRecoveryNative, type SaveUiWindow } from './support/save-recovery-native';
import { readLibrary } from './support/storage';

const path = (id: string) => 'D:/Review/' + id + '/README.md';
async function compare(page: Page, locked = false) {
  const rows = ['a', 'b', 'c'].map((id, index) => ({
    id, name: 'README.md', locked: locked && id === 'b', origin: '本地导入', addedAt: index + 1,
    filePath: path(id), assetRoot: 'D:/Review/' + id + '/', fileVersion: 'v1',
    fileKind: 'markdown', encoding: 'utf-8', lineEnding: 'lf',
    content: '# 稿件 ' + id + '\n\n' + Array.from({ length: 128 }, (_, i) => '第' + (i + 1) + '段 内容 ' + id + '。').join('\n\n'),
  }));
  await installSaveRecoveryNative(page, 'normal');
  await page.addInitScript(imported => localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'a' })), rows);
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await compareWith(page,'b');
  const left = page.locator('.compare-pane[data-side=left]'), right = page.locator('.compare-pane[data-side=right]');
  await expect(left).toHaveAttribute('data-link-document','a');
  await expect(right).toHaveAttribute('data-link-document','b');
  return { left, right };
}

const saves = (page: Page) => page.evaluate(() => {
  const bridge = (window as unknown as SaveUiWindow).saveRecoveryNative;
  return bridge.requests.filter(r => r.operation === 'save' || r.operation === 'save-as').map(r => r.path);
});

for (const first of ['left', 'right'] as const) {
  test('H02 输入交接中只保存新稿，从 ' + first + ' 源码到另一栏正文', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\/(assets\/visual-editor-.*\.js|components\/visual-editor\.tsx.*)$/, async route => {
      await gate;
      await route.continue();
    });
    try {
      const panes = await compare(page);
      const prior = panes[first], next = first === 'left' ? panes.right : panes.left;
      const oldId = first === 'left' ? 'a' : 'b', nextId = oldId === 'a' ? 'b' : 'a';
      await focusPane(page,first);
      await documentMenu(page).click();
      await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
      await prior.locator('.cm-content').press('Control+Home');
      await page.keyboard.insertText('原稿修改');
      await expect(prior.locator('.cm-content')).toContainText('原稿修改');
      await next.locator('article p').first().click();
      const buffer = page.locator('.body-input-buffer');
      await expect(buffer).toBeFocused();
      await expect(buffer).toHaveAttribute('data-document-id', nextId);
      await page.keyboard.insertText('新稿输入');
      await expect(buffer).toHaveValue('新稿输入');
      await page.keyboard.press('Control+s');
      expect(await saves(page)).toEqual([]);
      release();
      await expect(next.locator('.ProseMirror')).toContainText('新稿输入');
      await expect.poll(() => saves(page)).toEqual([path(nextId)]);
      await expect.poll(async () => (await readLibrary(page)).imported.find(d => d.id === nextId)?.content).toContain('新稿输入');
      const old = (await readLibrary(page)).imported.find(d => d.id === oldId);
      expect(old?.fileVersion).toBe('v1');
      expect(old?.draft).toContain('原稿修改');
      expect(await saves(page)).toEqual([path(nextId)]);
    } finally { release(); }
  });
}

test('H02 右栏正文加载失败时保留待输入的字，不回退保存上一稿', async ({ page }) => {
  await page.route(/\/(assets\/visual-editor-.*\.js|components\/visual-editor\.tsx.*)$/, route => route.abort());
  const { left, right } = await compare(page);
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  await left.locator('.cm-content').press('Control+Home');
  await page.keyboard.insertText('待保留');
  await right.locator('article p').first().click();
  const retained = page.locator('.body-input-buffer.is-recovery');
  await expect(retained).toBeFocused();
  await page.keyboard.insertText('等待重试');
  await page.keyboard.press('Control+s');
  await expect(page.getByRole('alert').filter({ hasText: '输入尚未提交，请完成当前输入后重试。' })).toBeVisible({ timeout: 6500 });
  await expect(retained).toHaveValue('等待重试');
  expect(await saves(page)).toEqual([]);
  expect((await readLibrary(page)).imported.find(d => d.id === 'a')?.draft).toContain('待保留');
});

test('H02 等待右栏输入期间用户改选左栏，旧请求停止，重试只保存左栏', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/(assets\/visual-editor-.*\.js|components\/visual-editor\.tsx.*)$/, async route => {
    await gate;
    await route.continue();
  });
  try {
    const { left, right } = await compare(page);
    await right.locator('article p').first().click();
    await expect(page.locator('.body-input-buffer')).toBeFocused();
    await page.keyboard.insertText('右栏未存');
    await page.keyboard.press('Control+s');
    await focusPane(page,'left');
    await expect(left).toHaveAttribute('data-active', 'true');
    release();
    await expect(right.locator('.ProseMirror')).toContainText('右栏未存');
    await expect(page.getByRole('alert').filter({ hasText: '保存目标已切换' })).toBeVisible();
    expect(await saves(page)).toEqual([]);
    await expect(liveTab(page,'left').getByRole('tab')).toBeFocused();
    await expect(left).toHaveAttribute('data-active', 'true');
    await page.keyboard.press('Control+s');
    await expect.poll(() => saves(page)).toEqual([path('a')]);
    await expect.poll(async () => (await readLibrary(page)).imported.find(d => d.id === 'b')?.draft).toContain('右栏未存');
  } finally { release(); }
});

test('H02 左稿未存，明确点入锁定的同名右稿后菜单和快捷键均不指向左稿', async ({ page }) => {
  const { left, right } = await compare(page, true);
  await left.locator('article p').first().click();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.insertText('只留草稿');
  await right.locator('article p').first().click();
  await expect(right).toHaveAttribute('data-active', 'true');
  await documentMenu(page).click();
  await expect(page.locator('.malo-document-identity')).toContainText('右栏');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+s');
  await expect.poll(() => saves(page)).toEqual([path('b')]);
  await expect.poll(async () => (await readLibrary(page)).imported.find(d => d.id === 'a')?.draft).toContain('只留草稿');
});

test('H02 右栏查找借用焦点，退出后仍保存左稿', async ({ page }) => {
  await page.setViewportSize({ width: 952, height: 592 });
  const { left, right } = await compare(page);
  await left.locator('article p').first().click();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.insertText('左修改');
  await page.locator('#workspace-find-trigger').click();
  await page.locator('#workspace-find-scope').click();
  await page.locator('#workspace-find-scope-menu').getByRole('button', { name: '右侧文档', exact: true }).click();
  const query = page.getByRole('textbox', { name: '搜索本文内容', exact: true });
  await query.fill('第67段');
  await expect(page.locator('#workspace-find-count')).toHaveText('1/1');
  await query.press('Enter');
  await expect.poll(() => right.locator('.compare-scroll').evaluate(e => e.scrollTop)).toBeGreaterThan(500);
  await query.press('Escape');
  await expect(page.locator('#workspace-find-trigger')).toBeFocused();
  await page.keyboard.press('Control+s');
  await expect.poll(() => saves(page)).toEqual([path('a')]);
});

async function shared(page: Page) {
  const { left, right } = await compare(page);
  await replacePane(page,'right','a');
  await expect(right.locator('article h1')).toHaveAttribute('aria-label', '稿件 a');
  await focusPane(page,'left');
  await right.locator('.compare-scroll').hover();
  await page.mouse.wheel(0, 2700);
  await expect.poll(() => right.locator('.compare-scroll').evaluate(e => e.scrollTop)).toBeGreaterThan(2300);
  await expect(left).toHaveAttribute('data-active', 'true');
  return { left, right };
}

test('同稿左侧源码与右侧阅读并存，右侧章节命令只折叠正文', async ({ page }) => {
  const { left, right } = await compare(page);
  await replacePane(page,'right','a');
  await focusPane(page,'left');
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  await expect(left.locator('.cm-content')).toBeVisible();
  await focusPane(page,'right');
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: '折叠全部章节', exact: true }).click();
  await expect(right.getByRole('button', { name: '展开章节 · 稿件 a', exact: true })).toBeVisible();
  await expect(left.locator('.cm-content')).toContainText('第1段');
});

for (const leave of ['单篇', '换入再撤回']) {
  test('右栏源码末尾直接经' + leave + '返回正文，保留原位置', async ({ page }) => {
    const { right } = await compare(page);
    await focusPane(page,'right');
    await documentMenu(page).click();
    await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
    await right.locator('.cm-content').press('Control+End');
    await expect.poll(() => right.locator('.cm-scroller').evaluate(el => el.scrollTop)).toBeGreaterThan(1800);
    if (leave === '单篇') {
      await compareSwitch(page).click();
    } else {
      await replacePane(page,'right','c');
      await expect(right.locator('article h1')).toHaveAttribute('aria-label', '稿件 c');
      await undoReplacement(page,'right');
    }
    const view = leave === '单篇' ? page.locator('.document-panels .reader-scroll').first() : right.locator('.compare-scroll');
    await expect(view.locator('article h1')).toHaveAttribute('aria-label', '稿件 b');
    await expect.poll(() => view.evaluate(el => el.scrollTop / (el.scrollHeight - el.clientHeight))).toBeGreaterThan(0.75);
  });
}

test('H03 同稿右栏先滚后聚焦，回单篇保留所选读点', async ({ page }) => {
  const { right } = await shared(page);
  await expect.poll(async () => (await readLibrary(page)).comparison?.paired?.positions.right?.scrollTop ?? 0).toBeGreaterThan(2300);
  await focusPane(page,'right');
  await expect(right).toHaveAttribute('data-active', 'true');
  await compareSwitch(page).click();
  await expect.poll(() => page.locator('.document-panels .reader-scroll').first().evaluate(e => e.scrollTop)).toBeGreaterThan(2100);
});

test('栏05 同稿右栏换入再撤回，恢复原读点并保留左稿后续修改', async ({ page }) => {
  const { left, right } = await shared(page);
  await replacePane(page,'right','c');
  await expect(right.locator('article h1')).toHaveAttribute('aria-label', '稿件 c');
  await left.locator('article p').first().click();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.insertText('期间新写的文字');
  await undoReplacement(page,'right');
  await expect(right).toHaveAttribute('data-link-document','a');
  await expect(right.locator('article')).toContainText('期间新写的文字');
  await expect.poll(() => right.locator('.compare-scroll').evaluate(e => e.scrollTop)).toBeGreaterThan(2100);
  await expect(left.locator('.ProseMirror')).toContainText('期间新写的文字');
  await expect(left.locator('.compare-scroll')).toHaveJSProperty('scrollTop', 0);
});

test('本栏书签等待正文读点，预览失败时按钮和 B 键说明原因，重试后只记本栏', async ({ page }) => {
  const imported = ['a','b'].map(id => ({
    id, name: id + '.md', content: id === 'a' ? '左侧' : ('右文。'.repeat(35) + '\n\n').repeat(1000), origin: '本地导入', addedAt: 1,
  }));
  await page.addInitScript(imported => {
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'a' }));
    const RealWorker = window.Worker;
    let failNext = true;
    window.addEventListener('fail-preview', () => { failNext = false; }, { once: true });
    window.Worker = class extends RealWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (failNext && String(url).includes('markdown-worker')) {
          this.postMessage = ({ id }: { id: number }) => {
            window.addEventListener('fail-preview', () => {
              this.dispatchEvent(new MessageEvent('message', { data: { id, error: true } }));
            }, { once: true });
          };
        }
      }
    };
  }, imported);
  await page.goto('/');
  await compareWith(page,'b');
  const right = page.locator('.compare-pane[data-side=right]');
  await focusPane(page,'right');
  const mark = right.locator('#compare-aux-right-bookmarks').getByRole('button', { name: '添加书签', exact: true });
  await expect(mark).toBeDisabled();
  await expect(mark).toHaveAccessibleDescription(/正在生成预览/);
  await page.evaluate(() => window.dispatchEvent(new Event('fail-preview')));
  await expect(mark).toHaveAccessibleDescription(/预览生成失败/);
  await compareSwitch(page).focus();
  await page.keyboard.press('b');
  await expect(page.locator('output.notice')).toHaveText('预览生成失败，原文和草稿仍保留。');
  expect((await readLibrary(page)).marks ?? []).toHaveLength(0);
  await right.getByRole('button', { name: /预览生成失败/ }).click();
  await expect(mark).toBeEnabled({ timeout: 12000 });
  await mark.click();
  await expect.poll(async () => (await readLibrary(page)).marks?.map(m => m.documentId)).toEqual(['b']);
});
