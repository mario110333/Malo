import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';

const content = fs
  .readFileSync('public/examples/显示测试.md', 'utf8')
  .replace('(reading-diagram.svg)', '(/examples/reading-diagram.svg)');
async function open(page: Page) {
  await page.goto('/');
  await page
    .locator('input[type=file]')
    .setInputFiles({
      name: '语言测试.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(content),
    });
  await expect(page.locator('article h1')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function documentText(page: Page) {
  return page.locator('article').evaluate(article => {
    const copy = article.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[data-reader-tool]').forEach(tool => tool.remove());
    return copy.textContent;
  });
}

test('sidebars toggle independently and settings preserve layout and keyboard focus', async ({
  page,
}) => {
  await open(page);
  await expect(
    page.locator('.top-actions [aria-controls=document-library]'),
  ).toHaveCount(0);
  for (const leftOpen of [true, false, true]) {
    const workspace = page.locator('.workspace');
    if (
      leftOpen &&
      (await workspace.evaluate((el) => el.classList.contains('left-closed')))
    )
      await page.getByRole('button', { name: '展开左侧文档库' }).click();
    if (!leftOpen)
      await page.getByRole('button', { name: '收起左侧文档库' }).click();
    for (let i = 0; i < 3; i++) {
      await page
        .getByRole('button', { name: '展开右侧栏', exact: true })
        .click();
      await expect(
        page.getByRole('button', { name: '收起右侧栏' }),
      ).toHaveAttribute('aria-expanded', 'true');
      expect(
        await workspace.evaluate((el) => !el.classList.contains('left-closed')),
      ).toBe(leftOpen);
      const before = await page.locator('.reading-stage').boundingBox();
      await page.getByRole('button', { name: '阅读设置' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      expect(await page.locator('.reading-stage').boundingBox()).toEqual(
        before,
      );
      await page.keyboard.press('t');
      await expect(workspace).not.toHaveClass(/right-closed/);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).not.toBeVisible();
      await expect(
        page.getByRole('button', { name: '阅读设置' }),
      ).toBeFocused();
      await page.getByRole('button', { name: '收起右侧栏' }).click();
      await expect(workspace).toHaveClass(/right-closed/);
      expect(
        await workspace.evaluate((el) => !el.classList.contains('left-closed')),
      ).toBe(leftOpen);
      await page.locator('.reader-scroll').evaluate((el) => {
        el.scrollTop += 500;
      });
      await page.waitForTimeout(60);
      expect(await workspace.evaluate((el) => el.scrollLeft)).toBe(0);
      if (leftOpen)
        expect((await page.locator('.library-panel').boundingBox())!.x).toBe(0);
    }
  }
  for (const button of await page.locator('button:visible').elementHandles()) {
    if (!await button.isVisible()) continue;
    if ((await button.getAttribute('title'))?.trim()) continue;
    await button.focus();
    await expect(page.getByRole('tooltip')).toBeVisible();
    await expect(page.getByRole('tooltip')).not.toHaveText('');
  }
});

test('English and Traditional Chinese localize controls without changing document text', async ({
  page,
}) => {
  await open(page);
  const originalText = await documentText(page);
  await page.getByRole('button', { name: '阅读设置' }).click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByLabel('界面语言').selectOption('en');
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Settings');
  await expect(page.getByLabel('Interface language')).toHaveValue('en');
  await expect(
    page.getByRole('button', { name: 'Typography', exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: 'work/settings-english.png' });
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await page.getByRole('button', { name: 'Close settings' }).click();
  expect(await documentText(page)).toBe(originalText);
  await page.getByRole('button', { name: 'Show right sidebar' }).focus();
  await expect(page.getByRole('tooltip')).toHaveText('Show right sidebar');
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Settings', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await page.getByLabel('Interface language').selectOption('zh-TW');
  await expect(page.getByRole('dialog')).toHaveAccessibleName('設定');
  await expect(page.getByLabel('介面語言')).toHaveValue('zh-TW');
  await expect(page.getByLabel('作者署名')).toBeVisible();
  await page.screenshot({ path: 'work/settings-traditional-dark.png' });
  await page.getByRole('button', { name: '關閉設定' }).click();
  await expect(page.getByRole('button', { name: '展開右側欄' })).toBeVisible();
  expect(await documentText(page)).toBe(originalText);
});

test('file drops open multiple documents, reject other files and keep the app URL', async ({
  page,
}) => {
  await page.goto('/');
  const originalURL = page.url();
  await expect(page.locator('.reader-shell')).toBeVisible();
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(
      new File(['# First drop\nHello'], 'first.md', { type: 'text/markdown' }),
    );
    data.items.add(
      new File(['# Second drop\nWorld'], 'second.md', {
        type: 'text/markdown',
      }),
    );
    return data;
  });
  await page
    .locator('main')
    .dispatchEvent('dragenter', { dataTransfer: transfer });
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
  await page.locator('main').dispatchEvent('drop', { dataTransfer: transfer });
  await expect(page.locator('.doc-card')).toHaveCount(2);
  await expect(page.locator('article h1')).toHaveAccessibleName('First drop');
  await expect(page.locator('.drop-overlay')).toHaveCount(0);
  await page.locator('main').dispatchEvent('drop', { dataTransfer: transfer });
  // Without a native path, identical filenames still create independent copies.
  await expect(page.locator('.doc-card')).toHaveCount(4);
  const unsupported = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['bad'], 'test.exe'));
    return data;
  });
  await page
    .locator('main')
    .dispatchEvent('drop', { dataTransfer: unsupported });
  await expect(page.locator('.library-status')).toContainText('跳过 1');
  await expect(page.locator('.notice')).toHaveCount(0);
  await page.locator('.library-status').getByRole('button', { name: '查看详情' }).click();
  const dialog = page.getByRole('dialog', {name: '导入结果'});
  await expect(dialog).toContainText('test.exe');
  await expect(dialog.getByRole('button', {name:'完成', exact:true})).toBeInViewport();
  await expect(page).toHaveURL(originalURL);
});

test('desktop drops send original File objects through the native bridge', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.assign(window, {
      chrome: {
        webview: {
          postMessage: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          postMessageWithAdditionalObjects: (message: string, files: File[]) =>
            Object.assign(window, {
              __drop: {
                message,
                names: files.map((file) => file.name),
                isFile: files.every((file) => file instanceof File),
              },
            }),
        },
      },
    }),
  );
  await page.goto('/');
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['# Local'], 'local.md'));
    return data;
  });
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('main').dispatchEvent('drop', { dataTransfer: transfer });
  expect(
    await page.evaluate(
      () => (window as unknown as { __drop: unknown }).__drop,
    ),
  ).toEqual({ message: 'drop-files', names: ['local.md'], isFile: true });
});

test('multilingual fonts load offline and right-to-left paragraphs have correct direction', async ({
  page,
}) => {
  await page.route(/^https?:\/\//, (route) =>
    route.request().url().startsWith('http://127.0.0.1:5178/')
      ? route.continue()
      : route.abort(),
  );
  await open(page);
  await page.getByRole('button', { name: '阅读设置' }).click();
  for (const [label, kind] of [
    ['无衬线', 'Sans'],
    ['有衬线', 'Serif'],
  ]) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    for (const [lang, family, sample] of [
      ['ko', `Noto ${kind} KR Variable`, '독서는'],
      ['ja', `Noto ${kind} JP Variable`, 'ひらがな'],
      [
        'ar',
        kind === 'Sans'
          ? 'Noto Sans Arabic Variable'
          : 'Noto Naskh Arabic Variable',
        'القراءة',
      ],
      ['he', `Noto ${kind} Hebrew Variable`, 'קריאה'],
      ['hi', `Noto ${kind} Devanagari Variable`, 'पढ़ना'],
      ['th', `Noto ${kind} Thai Variable`, 'การอ่าน'],
    ]) {
      expect(
        await page.evaluate(
          ([family, sample]) =>
            document.fonts.check(`18px "${family}"`, sample),
          [family, sample],
        ),
        family,
      ).toBe(true);
      await expect(
        page.locator(`article p[lang=${lang}]`).first(),
      ).toHaveAttribute('dir', 'auto');
    }
    expect(
      await page
        .locator('article p[lang=ar]')
        .first()
        .evaluate((el) => getComputedStyle(el).direction),
    ).toBe('rtl');
    expect(
      await page
        .locator('article p[lang=he]')
        .first()
        .evaluate((el) => getComputedStyle(el).direction),
    ).toBe('rtl');
  }
  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.locator('article p[lang=ko]').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'work/multilingual-cjk.png' });
});

test('language-specific text fonts do not override mathematical glyph fonts', async ({
  page,
}) => {
  await page.goto('/');
  await page
    .locator('input[type=file]')
    .setInputFiles({
      name: 'math-ja.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 数学\n\n日本語の数式 $x^2+1$ を読みます。'),
    });
  await expect(page.locator('article p')).toHaveAttribute('lang', 'ja');
  await expect(page.locator('.katex')).toBeVisible();
  expect(
    await page
      .locator('.katex .mathnormal')
      .first()
      .evaluate((el) => getComputedStyle(el).fontFamily),
  ).toContain('KaTeX');
});
