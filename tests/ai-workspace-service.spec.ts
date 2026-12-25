import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chooseTheme } from './support/actions';

const moduleUrl = '/@fs/' + resolve('lib/ai-service.ts').replaceAll('\\', '/');
const evidence = resolve(
  process.env.MALO_SERVICE_MENU_EVIDENCE ?? 'output/2026-12-01-ai-service-menu',
);
const local = 'http://127.0.0.1:1234';
const longName = 'Local research model ' + 'extended context '.repeat(7);

async function prepare(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: '阅读札记.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 阅读札记\n\n这段正文用于核对模型菜单。'),
  });
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  await page.evaluate(
    async ({ moduleUrl, local, longName }) => {
      const { configureAiService } = (await import(
        /* @vite-ignore */ moduleUrl
      )) as typeof import('../lib/ai-service');
      await configureAiService(
        {
          providerId: 'deepseek',
          endpoint: 'https://api.deepseek.com/chat/completions',
          model: 'deepseek-flash',
        },
        'fixture-only',
      );
      await configureAiService({
        providerId: 'lmstudio',
        endpoint: local + '/v1/chat/completions',
        model: 'local/alpha',
        modelName: longName,
        modelReasoningLevels: ['high', 'off', 'medium', 'low'],
      });
    },
    { moduleUrl, local, longName },
  );
}

async function inside(popup: Locator, workspace: Locator) {
  const box = (await popup.boundingBox())!,
    owner = (await workspace.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(owner.x);
  const viewport = await workspace.evaluate((el) => ({
    modal: el.matches(':modal'),
    height: innerHeight,
  }));
  expect(box.y).toBeGreaterThanOrEqual(viewport.modal ? owner.y : 0);
  expect(box.x + box.width).toBeLessThanOrEqual(owner.x + owner.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(
    (viewport.modal ? owner.y + owner.height : viewport.height) + 1,
  );
}

async function allChoicesFit(options: Locator) {
  expect(
    await options.evaluateAll((nodes) =>
      nodes.every((el) => {
        const box = el.getBoundingClientRect(),
          list = el.closest('[role=listbox]')!.getBoundingClientRect();
        const surface = el.closest('[popover]')!.getBoundingClientRect();
        return (
          box.top >= Math.max(list.top, surface.top) - 1 &&
          box.bottom <= Math.min(list.bottom, surface.bottom) + 1
        );
      }),
    ),
  ).toBe(true);
}

async function menuScreenshot(
  workspace: Locator,
  popup: Locator,
  filename: string,
) {
  const panel = (await workspace.boundingBox())!,
    menu = (await popup.boundingBox())!;
  const left = Math.floor(Math.max(0, Math.min(panel.x, menu.x) - 8));
  const top = Math.floor(Math.max(0, Math.min(panel.y, menu.y) - 8));
  await workspace
    .page()
    .screenshot({
      path: resolve(evidence, filename),
      clip: {
        x: left,
        y: top,
        width: Math.ceil(
          Math.max(panel.x + panel.width, menu.x + menu.width) - left + 8,
        ),
        height: Math.ceil(
          Math.max(panel.y + panel.height, menu.y + menu.height) - top + 8,
        ),
      },
    });
}

for (const width of [1180, 360])
  test(
    'model and effort menus preserve controls and document geometry at width ' +
      width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 780 });
      await prepare(page);
      let gets = 0,
        posts = 0;
      await page.route(local + '/**', async (route) => {
        if (route.request().method() !== 'GET') {
          posts++;
          return route.abort();
        }
        gets++;
        return route.fulfill({
          json: {
            models: Array.from({ length: 155 }, (_, i) => ({
              type: 'llm',
              key: 'fixture/catalog-' + i,
              display_name: 'Research model ' + i,
            })),
          },
        });
      });
      await page.getByRole('button', { name: '全文 AI', exact: true }).click();
      const workspace = page.locator('.ai-workspace-panel[open]');
      await workspace.evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((a) => a.finished));
      });
      const trigger = workspace.getByRole('button', { name: /^选择模型 ·/ });
      const strength = workspace.getByRole('button', { name: /^思考强度 ·/ });
      const tools = workspace.getByRole('button', { name: '管理 AI 工具' });
      const content = workspace.locator('.ai-content'),
        menu = workspace.locator('.ai-service-popup:popover-open');
      const initial = await Promise.all(
        [tools, strength, content].map((el) => el.boundingBox()),
      );
      await expect
        .poll(() =>
          trigger
            .locator('strong')
            .evaluate((el) => el.scrollWidth > el.clientWidth),
        )
        .toBe(true);
      await trigger.focus();
      await trigger.press('ArrowDown');
      await expect(menu).toBeVisible();
      await inside(menu, workspace);
      expect(
        await Promise.all(
          [tools, strength, content].map((el) => el.boundingBox()),
        ),
      ).toEqual(initial);
      await workspace.getByRole('button', { name: '读取服务模型列表' }).click();
      const modelOptions = menu
        .getByRole('listbox', { name: '选择模型' })
        .getByRole('option');
      await expect(modelOptions).toHaveCount(100);
      await menu.getByRole('button', { name: '显示更多型号' }).click();
      await expect(modelOptions).toHaveCount(156);
      expect(
        await menu
          .locator('.ai-model-options')
          .evaluate((el) => el.scrollHeight > el.clientHeight),
      ).toBe(true);
      const filter = menu.getByRole('searchbox', { name: '查找模型' });
      await filter.fill('unknown-no-match');
      await expect(menu.getByText('没有匹配的模型')).toBeVisible();
      await filter.fill('catalog-154');
      await expect(modelOptions).toHaveAccessibleName(
        'Research model 154 fixture/catalog-154',
      );
      await filter.press('ArrowDown');
      await expect(modelOptions).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await expect(workspace).toBeVisible();
      await strength.click();
      await inside(menu, workspace);
      expect(await menu.getByRole('option').allTextContents()).toEqual([
        '自动',
        'off',
        'low',
        'medium',
        'high',
      ]);
      const effortOptions = menu.getByRole('option');
      const [first, second] = await Promise.all([effortOptions.nth(0).boundingBox(), effortOptions.nth(1).boundingBox()]);
      expect(second!.x).toBeGreaterThan(first!.x);
      expect(second!.y).toEqual(first!.y);
      await effortOptions.first().focus();
      await page.keyboard.press('ArrowRight');
      await expect(effortOptions.nth(1)).toBeFocused();
      await page.keyboard.press('End');
      await expect(menu.getByRole('option', { name: 'high' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(strength).toContainText('high');
      await expect(strength).toBeFocused();
      await strength.click();
      await menu.getByRole('option',{name:'medium',exact:true}).click();
      await expect(strength).toContainText('medium');
      expect(await strength.locator(':scope > span:last-of-type').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      await strength.click();
      await workspace.locator('.floating-panel-head h2').click();
      await expect(menu).toHaveCount(0);
      await expect(workspace).toBeVisible();
      expect({ gets, posts }).toEqual({ gets: 1, posts: 0 });
    },
  );

test('model identities and official effort options follow all four workspace palettes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 820 });
  await prepare(page);
  await mkdir(evidence, { recursive: true });
  const workspace = page.locator('.ai-workspace-panel[open]');
  const colors = new Set<string>();
  for (const theme of ['素白', '曜黑', '纸杏', '墨青']) {
    await chooseTheme(page, theme);
    await page.getByRole('button', { name: '全文 AI', exact: true }).click();
    const trigger = workspace.getByRole('button', { name: /^选择模型 ·/ });
    await trigger.click();
    const popup = workspace.locator('.ai-service-popup:popover-open');
    const services = popup.getByRole('combobox', { name: '服务提供方' });
    if (theme === '素白')
      await services.selectOption('https://api.deepseek.com/chat/completions');
    await expect(trigger).toContainText('DeepSeek-V4.1-Flash-1017');
    await expect(
      popup.getByRole('option', { name: /DeepSeek-V4-Pro-0813/ }),
    ).toBeVisible();
    colors.add(
      await popup.evaluate((el) => getComputedStyle(el).backgroundColor),
    );
    await inside(popup, workspace);
    await allChoicesFit(
      popup.getByRole('listbox', { name: '选择模型' }).getByRole('option'),
    );
    if (theme === '曜黑')
      await menuScreenshot(workspace, popup, 'model-picker-dark.png');
    const close = popup.getByRole('option', {
      name: /DeepSeek-V4.1-Flash-1017/,
    });
    await close.press('Escape');
    const effort = workspace.getByRole('button', { name: /^思考强度 ·/ });
    await expect(effort).toHaveText('high');
    expect(await effort.locator(':scope > span:last-of-type').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await effort.click();
    await expect(popup.getByRole('option')).toHaveText([
      'disabled',
      'low',
      'high默认',
      'max',
    ]);
    await allChoicesFit(popup.getByRole('option'));
    if (theme === '纸杏')
      await menuScreenshot(workspace, popup, 'effort-menu-paper.png');
    if(theme==='墨青') {
      await popup.getByRole('option',{name:'disabled',exact:true}).click();
      await expect(effort).toContainText('disabled');
      await expect.poll(()=>effort.locator(':scope > span:last-of-type').evaluate(el=>({required:el.scrollWidth,visible:el.clientWidth,css:getComputedStyle(el).fontSize})).then(box=>box.required>box.visible?box:true)).toBe(true);
    } else await page.keyboard.press('Escape');
    await expect(effort).toBeFocused();
    await workspace.getByRole('button', { name: '关闭 AI 结果' }).click();
  }
  expect(colors.size).toBe(4);
});
