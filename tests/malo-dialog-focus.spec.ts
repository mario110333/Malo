import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { clickAction } from './support/actions';
import { documentMenu, liveTab } from './support/malo';
import { sample, start } from './support/malo-window';

test('W108 弹窗跳过隐藏、锁定和禁用项，结束时释放监听', async ({page}) => {
  await start(page, sample());
  const result = await page.evaluate(async url => {
    const {openTaskModal} = await import(/* @vite-ignore */url) as typeof import('../lib/dialog-focus');
    const dialog = document.createElement('dialog');
    dialog.innerHTML = '<button disabled>禁用</button><button hidden>隐藏</button><button>首</button>' +
      '<button>末</button><button inert>锁定</button><button style="visibility:hidden">不可见</button>';
    document.body.append(dialog);
    const originalAdd = Reflect.get(document, 'addEventListener');
    const originalRemove = Reflect.get(document, 'removeEventListener');
    const active = new Set<EventListenerOrEventListenerObject>();
    document.addEventListener = function (type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions | boolean) {
      if (type === 'keydown') active.add(listener);
      originalAdd.call(document, type, listener, options);
    };
    document.removeEventListener = function (type: string, listener: EventListenerOrEventListenerObject, options?: EventListenerOptions | boolean) {
      if (type === 'keydown') active.delete(listener);
      originalRemove.call(document, type, listener, options);
    };
    try {
      const trace = [];
      for (let i = 0; i < 2; i++) {
        const cleanup = openTaskModal(dialog);
        const first = dialog.querySelectorAll('button')[2];
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', {key:'Tab', shiftKey:true, bubbles:true, cancelable:true}));
        const name = document.activeElement?.textContent;
        const count = active.size;
        cleanup();
        trace.push([name, count, active.size]);
      }
      return trace;
    } finally {
      document.addEventListener = originalAdd;
      document.removeEventListener = originalRemove;
      dialog.remove();
    }
  }, '/@fs/' + resolve('lib/dialog-focus.ts').replace(/\\/g,'/'));
  expect(result).toEqual([['末',1,0],['末',1,0]]);
});

test('W108 导出首尾循环，任务入口已移除时回到当前标签', async ({page}) => {
  await start(page, sample());
  await documentMenu(page).click();
  await page.getByRole('menuitem', {name:'导出',exact:true}).click();
  const output = page.getByRole('dialog', {name:'导出文档'});
  await output.getByLabel('导出格式').selectOption('html');
  await output.getByRole('button', {name:'收起导出'}).click();
  await page.locator('.malo-tasks').getByRole('button', {name:/返回导出/}).click();
  const first = output.getByRole('button', {name:'收起导出'});
  await first.focus();
  await page.keyboard.press('Shift+Tab');
  expect(await output.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await expect(first).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await page.setViewportSize({width:470,height:360});
  await page.keyboard.press('Escape');
  await expect(output).toBeHidden();
  await expect(page.locator('.malo-tasks')).toHaveCount(0);
  await expect(liveTab(page).getByRole('tab')).toBeFocused();
});

test('W108 嵌套的设置确认独立循环，收起后仍能访问外层操作', async ({page}) => {
  await start(page, sample());
  await clickAction(page,'阅读设置');
  const settings = page.locator('.settings-window[open]');
  await settings.getByRole('button', {name:'AI 服务',exact:true}).click();
  await settings.getByRole('button', {name:'工具管理',exact:true}).click();
  await settings.getByRole('button', {name:'新建工具',exact:true}).click();
  await settings.getByLabel('工具名称').fill('练习');
  await settings.getByRole('button', {name:'关闭设置'}).click();
  const guard = page.getByRole('dialog', {name:'保存 AI 设置？'});
  const stay = guard.getByRole('button', {name:'继续编辑'});
  await stay.focus();
  for (const key of ['Shift+Tab','Shift+Tab','Tab','Tab','Tab','Tab','Tab','Tab']) {
    await page.keyboard.press(key);
    expect(await guard.evaluate(el => el.contains(document.activeElement))).toBe(true);
  }
  await stay.click();
  await expect(guard).toBeHidden();
  await expect(settings.getByLabel('工具名称')).toHaveValue('练习');
  await page.keyboard.press('Tab');
  expect(await settings.evaluate(el => el.contains(document.activeElement))).toBe(true);
});
