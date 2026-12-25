import { expect, test, type Page } from '@playwright/test';
import type { IntegrationStatus } from '../lib/windows-integration';
import { clickAction } from './support/actions';

const incomplete: IntegrationStatus = {
  registered: false,
  userRegistered: true,
  machineRegistered: false,
  requiresElevation: true,
  needsRepair: true,
  canRepair: true,
  conflict: false,
  repairStatus: null,
  issues: ['registration-missing'],
  fileTypes: [
    {
      extension: '.md',
      expectedProgId: 'MaloPreview.Markdown',
      currentProgId: 'MaloPreview.Markdown',
      state: 'dedicated',
    },
    {
      extension: '.markdown',
      expectedProgId: 'MaloPreview.Markdown',
      currentProgId: 'Applications\\Malo.exe',
      state: 'generic',
    },
    {
      extension: '.txt',
      expectedProgId: 'MaloPreview.Text',
      currentProgId: 'Other.Text',
      state: 'other',
    },
  ],
};
type MockState = {
  result: IntegrationStatus;
  error: string;
  delay: number;
  wrongRequest: boolean;
  invalidResult: boolean;
  requests: { requestId: string; operation: string }[];
};
async function setup(page: Page, desktop = true, theme = 'light') {
  await page.addInitScript(
    ({ desktop, theme, result }) => {
      localStorage.setItem(
        'luna-md-reader-v1',
        JSON.stringify({ settings: { theme } }),
      );
      if (!desktop) return;
      const listeners = new Set<(event: MessageEvent) => void>();
      const state = {
        result,
        error: '',
        delay: 25,
        wrongRequest: false,
        invalidResult: false,
        requests: [] as { requestId: string; operation: string }[],
      };
      Object.assign(window, {
        __integration: state,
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
              if (!message.startsWith('shell-integration:')) return;
              const request = JSON.parse(message.slice(18));
              state.requests.push(request);
              const reply = {
                type: 'shell-integration-result',
                requestId: request.requestId,
                result: state.invalidResult ? {} : state.result,
                error: state.error || null,
              };
              if (state.wrongRequest)
                listeners.forEach((listener) =>
                  listener({
                    data: { ...reply, requestId: 'unrelated' },
                  } as MessageEvent),
                );
              setTimeout(
                () =>
                  listeners.forEach((listener) =>
                    listener({ data: reply } as MessageEvent),
                  ),
                state.delay,
              );
            },
          },
        },
      });
    },
    { desktop, theme, result: incomplete },
  );
  await page.goto('/');
  await clickAction(page, '阅读设置');
  await page.getByRole('button', { name: '通用', exact: true }).click();
}
async function state(page: Page, patch: Partial<MockState>) {
  await page.evaluate(
    (patch) =>
      Object.assign(
        (window as unknown as { __integration: MockState }).__integration,
        patch,
      ),
    patch,
  );
}
const section = (page: Page) =>
  page.getByRole('region', { name: 'Windows 文件关联' });
const output = (page: Page) => section(page).locator('output');
const button = (page: Page, name: string) =>
  section(page).getByRole('button', { name, exact: true });

test('association check correlates replies and repair preserves default states and settings', async ({
  page,
}) => {
  await setup(page);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __integration: MockState }).__integration
          .requests.length,
    ),
  ).toBe(0);
  await expect(button(page, '修复应用登记')).toBeDisabled();
  await state(page, { wrongRequest: true, delay: 400 });
  await button(page, '检查关联').click();
  await expect(section(page)).toHaveAttribute('aria-busy', 'true');
  await expect(button(page, '正在检查…')).toBeDisabled();
  await expect(button(page, '打开默认应用设置')).toBeDisabled();
  await expect(output(page)).toContainText('.md：Malo 专用关联');
  await expect(output(page)).toContainText('.markdown：通用 Malo 关联');
  await expect(output(page)).toContainText('.txt：其他应用');
  await expect(button(page, '修复应用登记')).toBeEnabled();
  await state(page, {
    delay: 25,
    result: {
      ...incomplete,
      registered: true,
      machineRegistered: true,
      requiresElevation: false,
      needsRepair: false,
      issues: [],
      repairStatus: 'repaired',
    },
  });
  await button(page, '修复应用登记').click();
  await expect(output(page)).toContainText(
    '应用登记已修复；当前默认应用未被更改',
  );
  await expect(output(page)).toContainText('.txt：其他应用');
  await expect(button(page, '修复应用登记')).toBeDisabled();
  await button(page, '打开默认应用设置').click();
  await expect(output(page)).toContainText('已打开 Windows 默认应用设置');
  await expect(output(page)).toContainText('请在那里确认默认选择');
  await expect(page.locator('.settings-window')).toBeVisible();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __integration: MockState }
      ).__integration.requests.map((request) => request.operation),
    ),
  ).toEqual(['check', 'repair', 'settings']);
});

test('portable and conflicting copies cannot repair; failures allow a fresh check', async ({
  page,
}) => {
  await setup(page);
  for (const [issue, text] of [
    ['portable', '当前为便携副本'],
    ['conflict', '登记冲突'],
  ]) {
    await state(page, {
      result: {
        ...incomplete,
        canRepair: false,
        conflict: issue === 'conflict',
        issues: [issue],
      },
    });
    await button(page, '检查关联').click();
    await expect(button(page, '修复应用登记')).toBeDisabled();
    await expect(section(page)).toContainText(text);
  }
  await state(page, { result: incomplete });
  await button(page, '检查关联').click();
  await expect(button(page, '修复应用登记')).toBeEnabled();
  await state(page, { error: 'resources-missing' });
  await button(page, '修复应用登记').click();
  await expect(output(page)).toContainText('登记所需资源不完整');
  await expect(button(page, '修复应用登记')).toBeDisabled();
  for (const error of [
    'access-denied',
    'rollback-incomplete',
    'unexpected private path',
  ]) {
    await state(page, { error });
    await button(page, '检查关联').click();
    await expect(output(page)).toContainText(
      error === 'access-denied'
        ? '请检查权限后重试'
        : error === 'rollback-incomplete'
          ? '回滚未完整完成'
          : '关联操作失败',
    );
    await expect(output(page)).not.toContainText('unexpected private path');
  }
  await state(page, {
    error: '',
    result: {
      ...incomplete,
      fileTypes: incomplete.fileTypes.map((file) => ({
        ...file,
        currentProgId: null,
        state: 'unknown',
      })),
    },
  });
  await button(page, '检查关联').click();
  await expect(output(page)).toContainText('未知（未确认当前默认应用）');
  await expect(button(page, '修复应用登记')).toBeEnabled();
  await expect(page.locator('.settings-window')).toBeVisible();
});

test('missing machine registration requests administrator approval and cancellation can be checked again', async ({
  page,
}) => {
  await setup(page);
  await page.clock.install();
  await state(page, { delay: 0 });
  await button(page, '检查关联').click();
  await page.clock.fastForward(1);
  await expect(output(page)).toContainText('系统级应用登记尚未完整');
  await expect(section(page)).toContainText('需要管理员确认');
  await state(page, { delay: 20000, error: 'elevation-cancelled' });
  await button(page, '修复应用登记').click();
  await page.clock.fastForward(16000);
  await expect(section(page)).toHaveAttribute('aria-busy', 'true');
  await expect(output(page)).not.toContainText('超时');
  await page.clock.fastForward(5000);
  await expect(output(page)).toContainText('已取消管理员授权');
  await expect(button(page, '修复应用登记')).toBeDisabled();
  await state(page, { delay: 0, error: '' });
  await button(page, '检查关联').click();
  await page.clock.fastForward(1);
  await expect(button(page, '修复应用登记')).toBeEnabled();
});

test('timeout and invalid replies clear stale repair permission and can retry', async ({
  page,
}) => {
  await setup(page);
  await page.clock.install();
  await state(page, { delay: 20000 });
  await button(page, '检查关联').click();
  await page.clock.fastForward(16000);
  await expect(output(page)).toContainText('关联操作超时，结果尚未确认');
  await expect(button(page, '修复应用登记')).toBeDisabled();
  await state(page, { delay: 0, invalidResult: true });
  await button(page, '检查关联').click();
  await page.clock.fastForward(1);
  await expect(output(page)).toContainText('关联操作失败');
  await state(page, { invalidResult: false });
  await button(page, '检查关联').click();
  await page.clock.fastForward(1);
  await expect(output(page)).toContainText('.md：Malo 专用关联');
  await page.clock.fastForward(6000);
  await expect(output(page)).toContainText('.md：Malo 专用关联');
});

test('closing or leaving general settings aborts pending feedback without auto-checking', async ({
  page,
}) => {
  await setup(page);
  await state(page, { delay: 300 });
  await button(page, '检查关联').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-window')).not.toBeVisible();
  await clickAction(page, '阅读设置');
  await state(page, { delay: 0 });
  await button(page, '检查关联').click();
  await expect(output(page)).toContainText('.md：Malo 专用关联');
  await page.getByRole('button', { name: '排版', exact: true }).click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await expect(output(page)).toContainText('尚未检查关联');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __integration: MockState }).__integration
          .requests.length,
    ),
  ).toBe(2);
});

test('browser settings hide Windows-only association controls', async ({
  page,
}) => {
  await setup(page, false);
  await expect(section(page)).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: '检查关联', exact: true }),
  ).toHaveCount(0);
});

for (const theme of ['light', 'ink'])
  test(
    'association controls fit narrow settings and retain theme: ' + theme,
    async ({ page }, testInfo) => {
      await setup(page, true, theme);
      await button(page, '检查关联').click();
      await expect(output(page)).toContainText('.md：Malo 专用关联');
      for (const viewport of [
        { width: 960, height: 760 },
        { width: 480, height: 360 },
      ]) {
        await page.setViewportSize(viewport);
        expect(
          await page
            .locator('.settings-window')
            .evaluate((element) => element.scrollWidth <= element.clientWidth),
        ).toBe(true);
        expect(
          await section(page).evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        ).toBe(true);
        for (const name of ['检查关联', '修复应用登记', '打开默认应用设置']) {
          await button(page, name).scrollIntoViewIfNeeded();
          await expect(button(page, name)).toBeInViewport();
        }
        await button(page, '检查关联').focus();
        await expect(button(page, '检查关联')).toBeFocused();
        await page.screenshot({
          path: testInfo.outputPath(
            `windows-integration-${theme}-${viewport.width}.png`,
          ),
        });
      }
    },
  );
