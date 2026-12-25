import { clickAction } from './support/actions';
import { test, expect, chromium } from '@playwright/test';
import { readLibrary } from './support/storage';
import { createTemporaryProfile, completeTemporaryProfile } from './support/temporary-workspace';

test('a committed draft survives abrupt termination of its isolated browser process', async () => {
  const owner = await createTemporaryProfile();
  const profile = owner.directory;
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  let succeeded = false;
  let failure: string | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, { channel: 'msedge', headless: true });
    const page = context.pages()[0];
    await page.goto('http://127.0.0.1:5178');
    await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
    await clickAction(page, '新建 Markdown');
    await clickAction(page, '源码编辑');
    await page.getByRole('textbox', { name: 'Markdown 源码' }).fill('# Crash recovery\n\n中文草稿');
    await expect.poll(async () => (await readLibrary(page)).imported[0]?.draft).toBe('# Crash recovery\n\n中文草稿');
    const cdp = await context.browser()!.newBrowserCDPSession();
    const info = await cdp.send('SystemInfo.getProcessInfo');
    const browser = info.processInfo.find(process => process.type === 'browser');
    expect(browser).toBeDefined();
    // PID comes exclusively from this test's newly launched, isolated browser.
    process.kill(browser!.id, 'SIGKILL');
    await expect.poll(() => context!.browser()!.isConnected()).toBe(false);
    await context.close().catch(() => {});
    context = await chromium.launchPersistentContext(profile, { channel: 'msedge', headless: true });
    const restored = context.pages()[0];
    await restored.goto('http://127.0.0.1:5178');
    await expect(restored.locator('article h1')).toHaveText('Crash recovery');
    expect((await readLibrary(restored)).imported[0]).toMatchObject({ content: '', draft: '# Crash recovery\n\n中文草稿' });
    succeeded = true;
  } catch (error) {
    failure = String(error);
    throw error;
  } finally {
    await Promise.resolve(context?.close())
      .catch(error => { succeeded = false; failure = String(error); throw error; })
      .finally(() => completeTemporaryProfile(owner, succeeded, failure));
  }
});
