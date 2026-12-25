import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { seedOriginalReading as seed } from './support/original-reading-fixture';
import { chooseTheme } from './support/actions';
import { readLibrary } from './support/storage';

const url = (name: string) => '/@fs/' + resolve(name).replace(/\\/g, '/');
const output = resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-11-13-original-reading');
test.beforeAll(() => mkdir(output, { recursive: true }));
test.beforeEach(({ page }) =>
  page.on('pageerror', (error) => {
    throw error;
  }),
);
const outline = (page: Page) =>
  page.getByRole('combobox', { name: '原件目录', exact: true });
const zoom = (page: Page) =>
  page.getByRole('combobox', { name: '原件倍率', exact: true });

test('actual PDF outline resolves named destinations, page jump and rotated zoom without changing manuscript or original bytes', async ({
  page,
}) => {
  const original = await seed(page);
  await page.locator('.malo-proof-slot').getByRole('button',{name:'原件',exact:true}).click();
  await expect(
    outline(page).getByRole('option', {
      name: 'Second actual · 2',
      exact: true,
    }),
  ).toHaveCount(1);
  await expect(
    outline(page).getByRole('option', {
      name: 'External · 无法定位',
      exact: true,
    }),
  ).toHaveJSProperty('disabled', true);
  await outline(page).selectOption('0');
  await expect(
    page.getByRole('spinbutton', { name: '原件页码', exact: true }),
  ).toHaveValue('2');
  await expect
    .poll(async () => {
      const image = await page.locator('.original-page-image').boundingBox();
      return image ? image.width / image.height : 0;
    })
    .toBeCloseTo(4 / 3, 1);
  await zoom(page).selectOption('page');
  await expect
    .poll(
      async () =>
        (await page.locator('.original-page-image').boundingBox())?.width ?? 0,
    )
    .toBeGreaterThan(100);
  const fitted = await page.locator('.original-page-image').boundingBox(),
    pane = await page.locator('.structured-original-pane').boundingBox();
  expect(fitted!.width).toBeLessThanOrEqual(pane!.width);
  expect(fitted!.height).toBeLessThanOrEqual(pane!.height);
  await zoom(page).selectOption('200');
  await expect
    .poll(
      async () =>
        (await page.locator('.original-page-image').boundingBox())?.width,
    )
    .toBeCloseTo(((400 * 4) / 3) * 2, 0);
  await zoom(page).selectOption('width');
  const number = page.getByRole('spinbutton', {
    name: '原件页码',
    exact: true,
  });
  await number.fill('1');
  await number.press('Enter');
  await expect(number).toHaveValue('1');
  await expect
    .poll(async () => {
      const image = await page.locator('.original-page-image').boundingBox();
      return image ? image.width / image.height : 0;
    })
    .toBeCloseTo(3 / 4, 1);
  await number.fill('99');
  await number.press('Enter');
  await expect(number).toHaveValue('1');
  const beforeReload = (await readLibrary(page)).imported.find(
    (doc) => doc.id === original.id,
  )!;
  expect(beforeReload.structured).toEqual(original.structured);
  await page.reload();
  await expect(page.locator('.original-page-image img')).toBeVisible();
  const afterReload = (await readLibrary(page)).imported.find(
    (doc) => doc.id === original.id,
  )!;
  expect(afterReload.structured).toEqual(original.structured);
  const retained = await page.evaluate(
    async ({ moduleUrl, document }) => {
      const { ReaderStorage } = (await import(
        /* @vite-ignore */ moduleUrl
      )) as typeof import('../lib/reader-storage');
      const storage = new ReaderStorage();
      await storage.load();
      try {
        return (await storage.resourcesFor({ imported: [document] })).find(
          (resource) => resource.id === 'original-image',
        )?.byteVersion;
      } finally {
        storage.close();
      }
    },
    { moduleUrl: url('lib/reader-storage.ts'), document: afterReload },
  );
  expect(retained).toBe(original.structured!.saved!.sources[0].byteVersion);
});

test('original reading controls keep page and manuscript in four themes and a narrow proofreading tab', async ({
  page,
}) => {
  const original = await seed(page);
  for (const [name, key] of [
    ['素白', 'light'],
    ['曜黑', 'dark'],
    ['纸杏', 'paper'],
    ['墨青', 'ink'],
  ] as const) {
    await page.setViewportSize({
      width: name === '素白' ? 1200 : 480,
      height: name === '素白' ? 800 : 360,
    });
    await chooseTheme(page, name);
    await expect(page.locator('.settings-window')).toBeHidden();
    if (name !== '素白')
      await page.getByRole('button', { name: '原件', exact: true }).click();
    await expect(zoom(page)).toBeVisible();
    await zoom(page).selectOption('page');
    await expect
      .poll(
        async () =>
          (await page.locator('.original-page-image').boundingBox())?.height ??
          0,
      )
      .toBeGreaterThanOrEqual(80);
    await expect(outline(page)).toBeVisible();
    await expect(
      page.getByRole('spinbutton', { name: '原件页码', exact: true }),
    ).toHaveValue('1');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (name !== '素白') {
      await zoom(page).selectOption('100');
      await page.locator('.original-page-image').scrollIntoViewIfNeeded();
    }
    await page.screenshot({ path: resolve(output, `controls-${key}.png`) });
    expect(
      (await readLibrary(page)).imported.find((doc) => doc.id === original.id)!
        .structured,
    ).toEqual(original.structured);
  }
});
