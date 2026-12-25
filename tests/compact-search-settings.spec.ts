import { test, expect, type Page } from '@playwright/test';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  type Settings,
} from '../lib/settings';
import { readLibraryBackup, mergeLibraryBackup } from '../lib/library-backup';
import { clickAction } from './support/actions';

const typography = {
  font: 'serif',
  fontSize: 22,
  fontWeight: 550,
  lineHeight: 185,
  width: 820,
  zoom: 110,
};
async function storedSettings(page: Page) {
  return page.evaluate(
    () =>
      new Promise<Settings>((resolve, reject) => {
        const request = indexedDB.open('moonreader-library');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction('metadata'),
            state = tx.objectStore('metadata').get('state');
          tx.oncomplete = () => {
            db.close();
            resolve(state.result?.settings);
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
}
async function seedDocument(page: Page, legacyValue: unknown = true) {
  await page.addInitScript(
    (values) => {
      if (localStorage.getItem('compact-settings-seeded')) return;
      localStorage.setItem(
        'luna-md-reader-v1',
        JSON.stringify({
          imported: [
            {
              id: 'compact-settings',
              name: '月面观测札记.md',
              content:
                '# 月面观测札记\n\n' + '阅读与编辑保留原有排版。'.repeat(100),
              origin: '本地导入',
              addedAt: 1,
            },
          ],
          activeId: 'compact-settings',
          settings: values,
        }),
      );
      localStorage.setItem('compact-settings-seeded', 'true');
    },
    { ...DEFAULT_SETTINGS, ...typography, keepSearchExpanded: legacyValue },
  );
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
}
async function openAppearance(page: Page) {
  await clickAction(page, '阅读设置');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: '外观', exact: true })
    .click();
}

test('retired search preference is ignored for true, false and malformed values while remaining settings normalize', () => {
  const defaults = normalizeSettings();
  expect(defaults).not.toHaveProperty('keepSearchExpanded');
  expect(defaults.formatToolbarVisible).toBe(true);
  expect(defaults.followSystemTheme).toBe(true);
  for (const oldValue of [true, false, 0, 1, 'true', null, undefined, {}, []]) {
    const normalized = normalizeSettings({
      theme: 'dark',
      ...typography,
      keepSearchExpanded: oldValue,
    } as Partial<Settings>);
    expect(normalized).not.toHaveProperty('keepSearchExpanded');
    expect(normalized).toMatchObject({
      theme: 'dark',
      ...typography,
      formatToolbarVisible: true,
      followSystemTheme: false,
    });
  }
  for (const value of [false, true, 0, 1, 'false', null, undefined, {}, []]) {
    expect(
      normalizeSettings({ formatToolbarVisible: value } as Partial<Settings>)
        .formatToolbarVisible,
    ).toBe(value !== false);
  }
});

test('legacy library backup merge drops retired search key and preserves current typography and annotation colors', () => {
  const currentSettings = {
    ...DEFAULT_SETTINGS,
    ...typography,
    theme: 'dark',
    formatToolbarVisible: false,
    keepSearchExpanded: true,
    annotationColors: [{ name: '已有颜色', value: '#123456' }],
  } as Settings;
  const incoming = readLibraryBackup(
    JSON.stringify({
      format: 'moonreader-library-backup',
      version: 2,
      snapshot: {
        imported: [],
        settings: {
          theme: 'paper',
          keepSearchExpanded: 'true',
          fontSize: 16,
          annotationColors: [{ name: '备份颜色', value: '#abcdef' }],
        },
      },
    }),
  );
  const merged = mergeLibraryBackup(
    { imported: [], settings: currentSettings },
    incoming,
    () => 'backup-id',
  );
  expect(merged.settings).not.toHaveProperty('keepSearchExpanded');
  expect(merged.settings).toMatchObject({
    ...typography,
    theme: 'dark',
    formatToolbarVisible: false,
    annotationColors: [
      { name: '已有颜色', value: '#123456' },
      { name: '备份颜色', value: '#abcdef' },
    ],
  });
});

test('legacy preference stays retired through actual storage, theme change and workspace reload', async ({
  page,
}) => {
  await seedDocument(page);
  const search = page.getByRole('textbox', {
    name: '搜索本文内容',
    exact: true,
  });
  await expect(search).toHaveCount(0);
  expect(await storedSettings(page)).not.toHaveProperty('keepSearchExpanded');
  await openAppearance(page);
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('switch', { name: '始终显示搜索栏', exact: true }),
  ).toHaveCount(0);
  const system = dialog.getByRole('switch', { name: '跟随系统', exact: true });
  await system.uncheck();
  await system.focus();
  await system.press('Space');
  await expect(system).toBeChecked();
  await expect
    .poll(async () => (await storedSettings(page)).followSystemTheme)
    .toBe(true);
  await dialog.getByRole('button', { name: '曜黑', exact: true }).click();
  await expect
    .poll(async () => (await storedSettings(page)).theme)
    .toBe('dark');
  expect(await storedSettings(page)).toMatchObject({
    ...typography,
    followSystemTheme: false,
  });
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.keyboard.press('Control+f');
  await search.fill('阅读');
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await expect(search).toHaveCount(0);
  const stored = await storedSettings(page);
  expect(stored).not.toHaveProperty('keepSearchExpanded');
  expect(
    Object.keys(stored).some((key) => /query|history|searchTerm/i.test(key)),
  ).toBe(false);
  await openAppearance(page);
  await expect(
    dialog.getByRole('button', { name: '曜黑', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    dialog.getByRole('switch', { name: '始终显示搜索栏', exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole('button', { name: '素白', exact: true }).click();
  await expect
    .poll(async () => (await storedSettings(page)).theme)
    .toBe('light');
  expect(await storedSettings(page)).toMatchObject({
    ...typography,
    followSystemTheme: false,
  });
});

test('appearance retains four palettes, narrow bounds and typography peek after search setting removal', async ({
  page,
}) => {
  await seedDocument(page, false);
  await openAppearance(page);
  const dialog = page.getByRole('dialog');
  for (const [label, theme, rgb] of [
    ['素白', 'light', 'rgb(226, 232, 239)'],
    ['曜黑', 'dark', 'rgb(48, 57, 52)'],
  ] as const) {
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('main')).toHaveClass(
      new RegExp(`theme-${theme}`),
    );
    await expect(dialog.locator('.theme-sample.active')).toHaveCSS(
      'background-color',
      rgb,
    );
    const geometry = await dialog.evaluate((el) => {
      const rect = el.getBoundingClientRect(),
        buttons = [...el.querySelectorAll('.theme-sample')].map((button) =>
          button.getBoundingClientRect(),
        );
      return {
        width: rect.width,
        height: rect.height,
        heights: buttons.map((b) => b.height),
        tops: buttons.map((b) => b.top),
        blur: getComputedStyle(el, '::backdrop').backdropFilter,
      };
    });
    expect(geometry.width).toBe(930);
    expect(geometry.height).toBe(653);
    expect(geometry.heights).toEqual([128, 128, 128, 128]);
    expect(new Set(geometry.tops).size).toBe(2);
    expect(geometry.blur).toBe('blur(7px)');
  }
  const colors = dialog.getByRole('region', { name: '批注配色', exact: true });
  await expect(colors).toBeVisible();
  await expect(colors.locator('.base-color-list .color-dot')).toHaveCount(6);
  await expect(
    dialog.getByRole('button', { name: /批注配色|返回主题/ }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 480, height: 760 });
  expect(
    await dialog.evaluate((el) => {
      const page = el.querySelector('.settings-page')!;
      return (
        page.scrollWidth > page.clientWidth + 1 ||
        [...el.querySelectorAll('.theme-sample')].some((child) => {
          const rect = child.getBoundingClientRect();
          return rect.left < 0 || rect.right > innerWidth;
        })
      );
    }),
  ).toBe(false);
  await colors.getByLabel('颜色名称', { exact: true }).fill('窄窗颜色');
  await colors.getByLabel('自定义颜色', { exact: true }).fill('#87aaba');
  await colors.getByRole('button', { name: '添加颜色', exact: true }).click();
  await expect
    .poll(async () => (await storedSettings(page)).annotationColors)
    .toEqual([{ name: '窄窗颜色', value: '#87aaba' }]);
  expect(
    await dialog
      .locator('.settings-page')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await page.setViewportSize({ width: 480, height: 360 });
  await colors
    .getByRole('button', { name: '删除颜色 窄窗颜色', exact: true })
    .click();
  await expect
    .poll(async () => (await storedSettings(page)).annotationColors)
    .toEqual([]);
  expect(
    await dialog
      .locator('.settings-page')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await dialog.getByRole('button', { name: '排版', exact: true }).click();
  const slider = dialog.getByRole('slider', { name: '字号', exact: true });
  await slider.focus();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await slider.press('ArrowRight');
  await expect(dialog).toHaveClass(/is-peeking/);
  await expect(dialog).not.toHaveClass(/is-peeking/);
});
