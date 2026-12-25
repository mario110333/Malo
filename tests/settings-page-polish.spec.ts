import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { IntegrationStatus } from '../lib/windows-integration';
import { readLibrary } from './support/storage';
import { clickAction } from './support/actions';

const { version: appVersion, maloChannel } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string; maloChannel: string };

const integrationStatus: IntegrationStatus = {
  registered: true,
  userRegistered: true,
  machineRegistered: true,
  requiresElevation: false,
  needsRepair: false,
  canRepair: true,
  conflict: false,
  repairStatus: null,
  issues: [],
  fileTypes: ['.md', '.markdown', '.txt'].map((extension) => ({
    extension,
    expectedProgId: extension === '.txt' ? 'MaloPreview.Text' : 'MaloPreview.Markdown',
    currentProgId: extension === '.txt' ? 'MaloPreview.Text' : 'MaloPreview.Markdown',
    state: 'dedicated',
  })),
};

async function setup(page: Page, desktop = false, theme = 'light') {
  await page.addInitScript(
    ({ desktop, theme, result }) => {
      if (!localStorage.getItem('settings-polish-seeded')) {
        localStorage.setItem('settings-polish-seeded', 'true');
        localStorage.setItem(
          'luna-md-reader-v1',
          JSON.stringify({ settings: { theme } }),
        );
      }
      if (!desktop) return;
      const listeners = new Set<(event: MessageEvent) => void>();
      const commands: string[] = [];
      Object.assign(window, {
        __settingsCommands: commands,
        chrome: {
          webview: {
            addEventListener: (
              _: string,
              listener: (event: MessageEvent) => void,
            ) => listeners.add(listener),
            removeEventListener: (
              _: string,
              listener: (event: MessageEvent) => void,
            ) => listeners.delete(listener),
            postMessage: (message: string) => {
              commands.push(message);
              if (!message.startsWith('shell-integration:')) return;
              const request = JSON.parse(message.slice(18));
              setTimeout(
                () =>
                  listeners.forEach((listener) =>
                    listener({
                      data: {
                        type: 'shell-integration-result',
                        requestId: request.requestId,
                        result,
                        error: null,
                      },
                    } as MessageEvent),
                  ),
                0,
              );
            },
          },
        },
      });
    },
    { desktop, theme, result: integrationStatus },
  );
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
}

async function openSettings(page: Page, category: '通用' | '关于') {
  await clickAction(page, '阅读设置');
  const dialog = page.locator('.settings-window');
  await dialog
    .getByRole('button', {
      name: category === '关于' ? '关于Malo' : category,
      exact: true,
    })
    .click();
  return dialog;
}

test('about shows the fixed developer and version without an empty annotation identity field', async ({
  page,
}) => {
  await setup(page);
  const dialog = await openSettings(page, '关于');
  await expect(dialog.locator('.about-brand')).toContainText('Malo · 马洛');
  const label = maloChannel === 'development' ? '开发版 · ' : '';
  await expect(dialog.locator('.about-version')).toHaveText(`${label}v${appVersion}`);
  await expect(dialog.locator('.about-developer strong')).toHaveText('malioe');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await expect(dialog.getByText('恢复与身份', { exact: true })).toHaveCount(0);
  await expect(
    dialog.getByRole('heading', { name: '字体与开源许可', exact: true }),
  ).toBeVisible();
  const licenses = dialog.locator('.license-section');
  await expect(licenses).toContainText('Malo · GPL-3.0-only');
  await expect(licenses).toContainText('Smiley Sans · atelierAnchor');
  await expect(licenses).not.toContainText('Liu Peng');
  await expect(
    dialog.getByRole('button', { name: '检查更新', exact: true }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: '通用', exact: true }).click();
  await expect(
    dialog.getByRole('heading', { name: '恢复保存副本', exact: true }),
  ).toBeVisible();
});

test('general author credit and reading switches persist while developer credit remains malioe', async ({
  page,
}) => {
  await setup(page);
  const dialog = await openSettings(page, '通用');
  const author = dialog.getByRole('textbox', { name: '作者署名', exact: true });
  await expect(author).toHaveValue('');
  await expect(author).toHaveAccessibleDescription('用于批注和回复。');
  await author.fill('我的批注署名');
  await dialog
    .getByRole('checkbox', { name: '选择文字后显示悬浮工具栏', exact: true })
    .uncheck();
  await dialog
    .getByRole('checkbox', { name: '打开文档时继续上次阅读', exact: true })
    .uncheck();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('moonreader-author')))
    .toBe('我的批注署名');
  await expect
    .poll(async () => (await readLibrary(page)).settings)
    .toMatchObject({
      selectionToolbar: false,
      resumeReading: false,
    });
  await dialog.getByRole('button', { name: '关于Malo', exact: true }).click();
  await expect(dialog.locator('.about-developer strong')).toHaveText('malioe');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await page.reload();
  const reopened = await openSettings(page, '通用');
  await expect(
    reopened.getByRole('textbox', { name: '作者署名', exact: true }),
  ).toHaveValue('我的批注署名');
  await expect(
    reopened.getByRole('checkbox', {
      name: '选择文字后显示悬浮工具栏',
      exact: true,
    }),
  ).not.toBeChecked();
  await expect(
    reopened.getByRole('checkbox', {
      name: '打开文档时继续上次阅读',
      exact: true,
    }),
  ).not.toBeChecked();
});

test('480 by 360 desktop settings keep long descriptions and actions reachable without horizontal overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await setup(page, true, 'dark');
  const dialog = await openSettings(page, '通用');
  const author = dialog.getByRole('textbox', { name: '作者署名', exact: true });
  await author.fill('含有很长中文的批注署名'.repeat(8));
  const integration = dialog.getByRole('region', {
    name: 'Windows 文件关联',
    exact: true,
  });
  await integration
    .getByRole('button', { name: '检查关联', exact: true })
    .click();
  await expect(integration.locator('output')).toContainText(
    '系统级应用登记完整。',
  );
  await integration
    .getByRole('button', { name: '打开默认应用设置', exact: true })
    .click();
  await expect(integration.locator('output')).toContainText(
    '已打开 Windows 默认应用设置',
  );
  const bounds = await dialog.evaluate((el) => {
    const panel = el.querySelector('.settings-page')!;
    const rect = el.getBoundingClientRect();
    return {
      dialogFits:
        el.scrollWidth <= el.clientWidth + 1 &&
        rect.left >= 0 &&
        rect.right <= innerWidth,
      panelFits: panel.scrollWidth <= panel.clientWidth + 1,
      panelScrolls: panel.scrollHeight > panel.clientHeight,
    };
  });
  expect(bounds).toEqual({
    dialogFits: true,
    panelFits: true,
    panelScrolls: true,
  });
  const close = dialog.getByRole('button', { name: '关闭设置', exact: true });
  const closeBounds = (await close.boundingBox())!;
  expect(closeBounds.y).toBeGreaterThanOrEqual(0);
  expect(closeBounds.y + closeBounds.height).toBeLessThanOrEqual(360);
  await close.click();
  const general = await openSettings(page, '通用');
  await general.getByRole('button', { name: '选择副本', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __settingsCommands: string[] })
          .__settingsCommands,
    ),
  ).toContain('recover-file-copy');
});
