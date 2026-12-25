import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { vitePath } from './support/vite-path';
import { renderDocument } from '../lib/markdown';
import type { ReadingAnchor } from '../lib/reading-anchor';

const content = fs
  .readFileSync('public/examples/显示测试.md', 'utf8')
  .replace('(reading-diagram.svg)', '(/examples/reading-diagram.svg)');
async function open(page: Page) {
  await page.goto('/');
  await page.locator('input[type=file][accept*=".md"]').setInputFiles({
    name: '显示测试.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(content),
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Malo 显示测试', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
test('math parsing, fenced code, headings and local asset mapping', () => {
  const result = renderDocument(content, 'D:/examples');
  expect(result.html.match(/class="katex"/g)?.length).toBe(13);
  expect(result.html).toContain('math-error');
  expect(result.html).toContain('moon-file.local/image?path=');
  expect(result.html).not.toContain('<script>');
  expect(result.toc.some((t) => t.title === '这不是目录标题')).toBe(false);
  expect(new Set(result.toc.map((t) => t.id)).size).toBe(result.toc.length);
  expect(result.toc.some((t) => t.level === 6)).toBe(true);
});

test('renders math and images; tracks chapter and changes all heading fonts', async ({
  page,
}) => {
  await open(page);
  await expect(page.locator('.katex').first()).toBeVisible();
  await expect(page.locator('pre')).toContainText('$$ \\frac{1}{2} $$');
  await page.getByRole('button', { name: '展开右侧栏', exact: true }).click();
  await page
    .locator('.toc-list button')
    .filter({ hasText: '二、本地图片' })
    .click();
  await expect(page.locator('.toc-list [aria-current=location]')).toContainText(
    '二、本地图片',
  );
  await expect(page.locator('article img')).toBeVisible();
  expect(
    await page
      .locator('article img')
      .evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      ),
  ).toBe(true);
  await page.screenshot({ path: 'work/reader-image.png' });
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  for (const [label, family] of [
    ['无衬线', 'Noto Sans'],
    ['得意黑', 'Smiley Sans'],
    ['楷体', 'KaiTi'],
    ['仿宋', 'FangSong'],
    ['有衬线', 'Noto Serif'],
  ]) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p'])
      expect(
        await page
          .locator(`article ${tag}`)
          .first()
          .evaluate((el) => getComputedStyle(el).fontFamily),
      ).toContain(family);
    if (label === '得意黑') {
      expect(
        await page.evaluate(() =>
          document.fonts.check('18px "Smiley Sans"', '得意黑'),
        ),
      ).toBe(true);
      await expect(
        page.getByRole('slider', { name: '字体粗细', exact: true }),
      ).toBeDisabled();
    }
  }
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '深色', exact: true }).click();
  await page.screenshot({ path: 'work/reader-dark-settings.png' });
});

async function rememberLine(page: Page) {
  return page.evaluate(async modulePath => {
    const { captureAnchor } = await import(/* @vite-ignore */ modulePath);
    const view = document.querySelector('.reader-scroll') as HTMLElement;
    const anchor = captureAnchor(view);
    (
      window as unknown as Window & { __testAnchor: ReadingAnchor }
    ).__testAnchor = anchor;
    return anchor?.y;
  }, vitePath('lib/reading-anchor.ts'));
}
async function drift(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  return page.evaluate(() => {
    const a = (window as unknown as Window & { __testAnchor: ReadingAnchor })
      .__testAnchor;
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(a.node, a.offset + 1);
    return Math.abs(
      range.getBoundingClientRect().top -
        document.querySelector('.reader-scroll')!.getBoundingClientRect().top -
        a.y,
    );
  });
}
test('first visible text stays anchored through layout controls and full zoom range', async ({
  page,
}) => {
  await open(page);
  const zoom = page.locator('.reading-zoom-reset');
  await expect(zoom).toHaveText('100%');
  for (const [name, steps, target] of [
    ['缩小文档', 5, '50%'],
    ['放大文档', 15, '200%'],
  ] as const) {
    await rememberLine(page);
    const button = page.getByRole('button', { name, exact: true });
    for (let i = 0; i < steps; i++) await button.click();
    await expect(zoom).toHaveText(target);
    expect(await drift(page), `document start ${target}`).toBeLessThanOrEqual(2);
  }
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '恢复默认排版', exact: true }).click();
  await page.evaluate(() => {
    const view = document.querySelector('.reader-scroll')!;
    const paragraph = [...document.querySelectorAll('article p')].find((p) =>
      p.textContent?.startsWith('在本段中间'),
    )!;
    view.scrollTop +=
      paragraph.getBoundingClientRect().top -
      view.getBoundingClientRect().top +
      130;
  });
  await page.waitForTimeout(150);
  for (const [label, keys] of [
    ['字号', ['End', 'Home']],
    ['行距', ['End', 'Home']],
    ['版心', ['End', 'Home']],
    ['字体粗细', ['End', 'Home']],
  ] as [string, string[]][]) {
    for (const key of keys) {
      await rememberLine(page);
      await page.getByRole('slider', { name: label, exact: true }).focus();
      await page.keyboard.press(key);
      expect(await drift(page), `${label} ${key}`).toBeLessThanOrEqual(2);
    }
  }
  await expect(zoom).toHaveText('200%');
  await rememberLine(page);
  await page.getByRole('button', { name: '恢复默认排版', exact: true }).click();
  expect(await drift(page)).toBeLessThanOrEqual(2);
  await expect(zoom).toHaveText('200%');
  const savedTop = await page
    .locator('.reader-scroll')
    .evaluate((el) => el.scrollTop);
  await page.reload();
  await expect(zoom).toHaveText('200%');
  await page.waitForTimeout(300);
  expect(
    Math.abs(
      (await page.locator('.reader-scroll').evaluate((el) => el.scrollTop)) -
        savedTop,
    ),
  ).toBeLessThan(2);
});

test('desktop settings and window buttons send commands; resume can be disabled', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const messages: string[] = [];
    Object.assign(window, {
      __windowMessages: messages,
      chrome: {
        webview: {
          postMessage: (message: string) => messages.push(message),
          addEventListener: () => {},
          removeEventListener: () => {},
        },
      },
    });
  });
  await open(page);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByLabel('启动窗口模式').selectOption('fullscreen');
  await page.getByLabel('打开文档时继续上次阅读').uncheck();
  await page.getByLabel('作者署名').fill('阅读者');
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.getByRole('button', { name: '最小化', exact: true }).click();
  await page.getByRole('button', { name: '最大化或还原', exact: true }).click();
  await page.keyboard.press('F11');
  await page.keyboard.press('Escape');
  const messages = await page.evaluate(
    () =>
      (window as unknown as { __windowMessages: string[] }).__windowMessages,
  );
  for (const message of [
    'ready',
    'startup:fullscreen',
    'minimize-window',
    'maximize-window',
    'toggle-fullscreen',
    'exit-fullscreen',
  ])
    expect(messages).toContain(message);
  await page.locator('.reader-scroll').evaluate((el) => {
    el.scrollTop = 1500;
  });
  await page.waitForTimeout(100);
  await page.reload();
  await expect(page.locator('article h1')).toBeVisible();
  await page.waitForTimeout(200);
  expect(
    await page.locator('.reader-scroll').evaluate((el) => el.scrollTop),
  ).toBe(0);
  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await expect(page.getByLabel('启动窗口模式')).toHaveValue('fullscreen');
  await expect(page.getByLabel('作者署名')).toHaveValue('阅读者');
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.locator('.reader-scroll').evaluate((el) => {
    el.scrollTop = 650;
  });
  await page.screenshot({ path: 'work/reader-math-desktop.png' });
});

test('save-as resources include real Markdown images but exclude fenced and inline code', () => {
  const source = '![中文](<笔记.assets/a%20b.png>)\n\n`![code](secret.png)`\n\n```md\n![code](other.png)\n```\n\n![ref][id]\n\n[id]: reference.png';
  const result = renderDocument(source, 'D:/notes');
  expect(result.imagePaths).toEqual(['%E7%AC%94%E8%AE%B0.assets/a%20b.png', 'reference.png']);
  expect(result.html).toContain(encodeURIComponent('D:/notes/笔记.assets/a b.png'));
  expect(result.html).not.toContain(encodeURIComponent('D:/notes/%E7'));
});
