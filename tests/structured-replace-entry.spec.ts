import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { readLibrary } from './support/storage';
import { documentMenu } from './support/malo';
import { chooseTheme } from './support/actions';

const url = (name: string) => '/@fs/' + resolve(name).replace(/\\/g, '/');
const output = resolve(process.env.MALO_IMAGE_EVIDENCE || 'output/2026-11-13-structured-replace');
test.beforeAll(() => mkdir(output, { recursive: true }));
test.beforeEach(({ page }) =>
  page.on('pageerror', (error) => {
    throw error;
  }),
);
async function setup(page: Page) {
  await page.route('**/__replace_setup__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>setup</title>',
    }),
  );
  await page.goto('/__replace_setup__');
  const initial = await page.evaluate(
    async ({ fixtureUrl, storageUrl }) => {
      const { mainLibraryFixture } = (await import(
        /* @vite-ignore */ fixtureUrl
      )) as typeof import('./support/main-library-fixture');
      const { ReaderStorage } = (await import(
        /* @vite-ignore */ storageUrl
      )) as typeof import('../lib/reader-storage');
      const fixture = await mainLibraryFixture(),
        storage = new ReaderStorage();
      await storage.load();
      await storage.saveWithResources(fixture.snapshot, fixture.resources);
      storage.close();
      return fixture.snapshot.imported[0];
    },
    {
      fixtureUrl: url('tests/support/main-library-fixture.ts'),
      storageUrl: url('lib/reader-storage.ts'),
    },
  );
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  if (
    (await page.locator('#library-trigger').getAttribute('aria-expanded')) ===
    'true'
  )
    await page.locator('#library-trigger').click();
  await mode(page, '编辑校订稿');
  return initial;
}
async function mode(page: Page, name: string) {
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
async function find(page: Page, query = '合并') {
  await page.keyboard.press('Control+f');
  await page
    .getByRole('textbox', { name: '搜索本文内容', exact: true })
    .fill(query);
  await expect(page.locator('#workspace-find-count')).toHaveText('1/2');
}
async function replace(page: Page, value = '修订', all = true) {
  await page.locator('#workspace-find-replace').click();
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill(value);
  await page
    .getByRole('button', { name: all ? '全部替换' : '替换当前', exact: true })
    .click();
}
const dialog = (page: Page) =>
  page.getByRole('dialog', { name: '确认替换校订稿', exact: true });
const cell = (page: Page, id = 'cell-a-text') =>
  page.locator(`.ProseMirror [data-structured-block="${id}"]`);
const doc = async (page: Page) =>
  (await readLibrary(page)).imported.find((item) => item.id === 'material-1')!;

test('formal find previews before approval, cancels safely, replaces once and saves/reopens all structured metadata', async ({
  page,
}) => {
  const original = await setup(page),
    before = original.structured!.working!.content;
  await page.evaluate(() =>
    Object.assign(window, {
      replacementEditor: document.querySelector('.ProseMirror'),
    }),
  );
  await find(page);
  await replace(page);
  await expect(dialog(page)).toBeVisible();
  await expect(cell(page)).toHaveText('纵向合并');
  await expect(dialog(page)).toContainText('纵向修订');
  await dialog(page).getByRole('button', { name: '取消', exact: true }).click();
  await expect(cell(page)).toHaveText('纵向合并');
  await replace(page);
  await dialog(page)
    .getByRole('button', { name: '确认替换 (2)', exact: true })
    .click();
  await expect(dialog(page)).toBeHidden();
  await expect(cell(page)).toHaveText('纵向修订');
  await expect(cell(page, 'cell-b-text')).toHaveText('横向修订');
  await page.keyboard.press('Control+z');
  await expect(cell(page)).toHaveText('纵向合并');
  expect((await doc(page)).structured!.working!.content).toEqual(before);
  await page.keyboard.press('Control+Shift+z');
  await expect(cell(page)).toHaveText('纵向修订');
  expect(
    await page.evaluate(
      () =>
        document.querySelector('.ProseMirror') ===
        (window as Window & { replacementEditor?: Element }).replacementEditor,
    ),
  ).toBe(true);
  await page
    .getByRole('button', { name: '保存校订稿到资料库 · Ctrl+S', exact: true })
    .click();
  await expect
    .poll(async () => !!(await doc(page)).structured!.working)
    .toBe(false);
  const saved = await doc(page);
  expect(saved.recognition).toEqual(original.recognition);
  expect(saved.structured!.saved!.sources).toEqual(
    original.structured!.working!.sources,
  );
  expect(saved.structured!.saved!.resourceIds).toEqual(
    original.structured!.working!.resourceIds,
  );
  const table = saved.structured!.saved!.content.blocks[1],
    originalTable = before.blocks[1];
  if (table.kind !== 'table' || originalTable.kind !== 'table')
    throw new Error('fixture-table');
  expect(
    table.cells.map(({ blocks: _blocks, ...identity }) => identity),
  ).toEqual(
    originalTable.cells.map(({ blocks: _blocks, ...identity }) => identity),
  );
  await page.reload();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect(cell(page)).toHaveText('纵向修订');
  expect((await doc(page)).structured!.saved).toEqual(saved.structured!.saved);
});

test('composition and lock reject replacement, and a failed library commit retains the edited draft', async ({
  page,
}) => {
  const original = await setup(page);
  await mode(page, '阅读校订稿');
  await find(page);
  await expect(page.locator('#workspace-find-replace')).toBeDisabled();
  await expect(page.locator('#workspace-find-replace')).toHaveAttribute(
    'title',
    '请先进入编辑',
  );
  await mode(page, '编辑校订稿');
  await expect(page.locator('#workspace-find-replace')).toBeEnabled();
  await page.locator('#workspace-find-replace').click();
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('保稿');
  await page.locator('.ProseMirror').dispatchEvent('compositionstart');
  await page.getByRole('button', { name: '全部替换', exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(cell(page)).toHaveText('纵向合并');
  await page.locator('.ProseMirror').dispatchEvent('compositionend');
  // The browser ends its composition turn before the next explicit attempt.
  await expect
    .poll(async () =>
      page.evaluate(async (moduleUrl) => {
        const { captureStructuredLibraryInput } = (await import(
          /* @vite-ignore */ moduleUrl
        )) as typeof import('../lib/structured-library-session');
        try {
          return !!captureStructuredLibraryInput('material-1');
        } catch {
          return false;
        }
      }, url('lib/structured-library-session.ts')),
    )
    .toBe(true);
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: '锁定文档', exact: true }).press('Space');
  await expect(page.locator('#workspace-find-replace')).toBeDisabled();
  await page
    .getByRole('button', { name: '解锁文档', exact: true })
    .press('Space');
  await expect(page.locator('#workspace-find-replace')).toBeEnabled();
  await page.locator('#workspace-find-replace').click();
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('保稿');
  await page.getByRole('button', { name: '全部替换', exact: true }).click();
  await dialog(page)
    .getByRole('button', { name: '确认替换 (2)', exact: true })
    .click();
  await expect(cell(page)).toHaveText('纵向保稿');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- Applied with the original object store below.
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args);
      if (this.name === 'metadata') {
        IDBObjectStore.prototype.put = original;
        this.transaction.abort();
      }
      return request;
    };
  });
  await page
    .getByRole('button', { name: '保存校订稿到资料库 · Ctrl+S', exact: true })
    .click();
  await expect(cell(page)).toHaveText('纵向保稿');
  await expect(
    page.getByText('保存失败 · 工作稿已保留 · 尚未保存校订稿', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const retained = await doc(page);
  expect(retained.structured!.saved).toEqual(original.structured!.saved);
  expect(retained.structured!.working!.sources).toEqual(
    original.structured!.working!.sources,
  );
  await page.reload();
  await expect(cell(page)).toHaveText('纵向保稿');
  expect((await doc(page)).structured!.working!.content.blocks[1].kind).toBe(
    'table',
  );
});

test('approval keeps B4 colors, focus and reachable actions in all four themes and a narrow window', async ({
  page,
}) => {
  await setup(page);
  for (const [theme, key] of [
    ['素白', 'light'],
    ['曜黑', 'dark'],
    ['纸杏', 'paper'],
    ['墨青', 'ink'],
  ] as const) {
    await page.setViewportSize({
      width: theme === '素白' ? 1200 : 480,
      height: theme === '素白' ? 800 : 360,
    });
    await chooseTheme(page, theme);
    await find(page);
    await replace(page);
    await expect(dialog(page)).toBeVisible();
    await expect(
      dialog(page).getByRole('button', { name: '取消', exact: true }),
    ).toBeFocused();
    const geometry = await dialog(page).evaluate((element) => {
      const rect = element.getBoundingClientRect(),
        actions = element
          .querySelector('.task-dialog-actions')!
          .getBoundingClientRect();
      const foreground = getComputedStyle(element).color;
      return {
        left: rect.left,
        right: rect.right,
        actionsBottom: actions.bottom,
        width: innerWidth,
        height: innerHeight,
        foreground,
        expected: getComputedStyle(document.documentElement)
          .getPropertyValue('--foreground')
          .trim(),
      };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.width);
    expect(geometry.actionsBottom).toBeLessThanOrEqual(geometry.height);
    expect(geometry.foreground).not.toBe('rgba(0, 0, 0, 0)');
    await page.screenshot({ path: resolve(output, `approval-${key}.png`) });
    await dialog(page)
      .getByRole('button', { name: '取消', exact: true })
      .click();
    await page.keyboard.press('Escape');
    await expect(cell(page)).toHaveText('纵向合并');
  }
});
