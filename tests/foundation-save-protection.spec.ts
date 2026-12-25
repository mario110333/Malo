import { expect, test, type Page } from '@playwright/test';
import { installSaveRecoveryNative, type SaveUiWindow } from './support/save-recovery-native';
import { readLibrary } from './support/storage';
import { compareWith, focusPane } from './support/malo';

const content = '原始内容。\n\n'.repeat(130);
const draft = '写入前的工作稿\n\n' + content;

async function pauseHistory(page: Page, paired = false) {
  await installSaveRecoveryNative(page, 'normal');
  await page.addInitScript(({ content, draft }) => {
    const imported = [{ id: 'a', name: 'a.md', content, draft, origin: '本地导入', addedAt: 1,
      filePath: 'D:/Review/a.md', assetRoot: 'D:/Review/', fileVersion: 'v1', fileKind: 'markdown',
      encoding: 'utf-8', lineEnding: 'lf' }];
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported, activeId: 'a' }));
  }, { content, draft });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  // The startup cover intercepts Ctrl+S even after the restored text renders.
  await expect(page.locator('#root')).toHaveJSProperty('inert', false);
  if (paired) {
    await compareWith(page, 'a', true);
    await focusPane(page, 'left');
  }
  const view = paired ? page.locator('.compare-pane[data-side=right] .compare-scroll') : page.locator('.document-panels .reader-scroll').first();
  await expect(view.locator('article p').first()).toHaveText('写入前的工作稿');
  // Interpose only at the first history preimage. The real transaction and
  // all its validation checks run against the actual loader's module.
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.split('?')[0].endsWith('/lib/reader-storage.ts'))?.name;
    if (!url) throw new Error('This fixture requires the Vite development module graph');
    const { ReaderStorage } = await import(/* @vite-ignore */ url) as typeof import('../lib/reader-storage');
    const original = Reflect.get(ReaderStorage.prototype, 'saveIfCurrent');
    ReaderStorage.prototype.saveIfCurrent = async function (snapshot, current) {
      if (snapshot.imported[0]?.plainHistory?.pending) {
        ReaderStorage.prototype.saveIfCurrent = original;
        await new Promise<void>(release => {
          window.addEventListener('resume-preimage', () => release(), { once: true });
          document.documentElement.dataset.preimage = 'waiting';
          const check = () => {
            if (!current()) document.documentElement.dataset.preimage = 'stale';
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        });
      }
      return original.call(this, snapshot, current);
    };
  });
  await page.keyboard.press('Control+s');
  await expect(page.locator('html')).toHaveAttribute('data-preimage', 'waiting');
  return view;
}

const writes = (page: Page) => page.evaluate(() => (window as unknown as SaveUiWindow).saveRecoveryNative.writes);

for (const paired of [false, true]) test('只有读点变化仍保护原文且文件请求仅一次 ' + (paired ? '对侧滚动' : '单篇'), async ({ page }) => {
  const view = await pauseHistory(page, paired);
  await view.hover();
  await page.mouse.wheel(0, 1400);
  await expect.poll(() => view.evaluate(node => node.scrollTop)).toBeGreaterThan(1000);
  await expect(page.locator('html')).toHaveAttribute('data-preimage', 'stale');
  expect(await writes(page)).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event('resume-preimage')));
  await expect.poll(async () => (await readLibrary(page)).imported[0]?.fileVersion).toBe('saved-1');
  await expect.poll(async () => (await readLibrary(page)).imported[0]?.plainHistory?.entries[0]?.content).toBe(content);
  const saved = await readLibrary(page);
  expect(saved.imported[0].content).toBe(draft);
  if (paired) {
    expect(saved.comparison?.paired?.positions.right?.scrollTop).toBeGreaterThan(1000);
    expect(saved.comparison?.focus).toBe('left');
  } else expect(saved.positions?.a.scrollTop).toBeGreaterThan(1000);
  expect(await writes(page)).toBe(1);
});

test('保存前工作稿变化仍拒绝旧快照，不发送写入，最新修改可再次保存', async ({ page }) => {
  const view = await pauseHistory(page);
  await view.locator('article p').first().click();
  const body = page.locator('.ProseMirror');
  await expect(body).toBeFocused();
  await page.keyboard.insertText('后来输入');
  await expect(body).toContainText('后来输入');
  await expect(page.locator('html')).toHaveAttribute('data-preimage', 'stale');
  await page.evaluate(() => window.dispatchEvent(new Event('resume-preimage')));
  await expect(page.getByRole('alert').filter({ hasText: 'save-history-prepare-failed' })).toBeVisible();
  expect(await writes(page)).toBe(0);
  await expect.poll(async () => (await readLibrary(page)).imported[0].draft).toContain('后来输入');
  const kept = (await readLibrary(page)).imported[0];
  expect(kept.content).toBe(content);
  expect(kept.draft).toContain('后来输入');
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await readLibrary(page)).imported[0].content).toBe(kept.draft);
  expect(await writes(page)).toBe(1);
});
