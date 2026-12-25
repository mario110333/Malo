import { test as base, expect, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { SourceRetainerFeedbackHarness } from './support/source-retainer-feedback-fixture';

const origin = 'http://127.0.0.1:5212';
const fixtureUrl = '/@fs/' + resolve('tests/support/source-retainer-feedback-fixture.tsx').replaceAll('\\', '/');
const binary = [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const test = base.extend({
  context: async ({ playwright }, provide, testInfo) => {
    const profile = resolve(process.env.MALO_FEEDBACK_RUN!, 'profiles', sha256(Buffer.from(testInfo.testId)).slice(0, 12));
    const intendedParent = resolve(dirname(profile));
    const marker = randomUUID();
    await mkdir(profile, { recursive: true });
    await writeFile(resolve(profile, '.feedback-owner'), marker);
    let context: Awaited<ReturnType<typeof playwright.chromium.launchPersistentContext>> | undefined;
    try {
      context = await playwright.chromium.launchPersistentContext(profile, {
        channel: 'msedge', headless: true, baseURL: origin, viewport: { width: 900, height: 700 },
      });
      await testInfo.attach('browser-runtime.json', { body: JSON.stringify({ channel: 'msedge', version: context.browser()?.version(),
        profile, profileLength: profile.length }, null, 2), contentType: 'application/json' });
      await provide(context);
    }
    finally {
      if (context) await context.close();
      const actual = await realpath(profile);
      expect(dirname(actual).toLowerCase()).toBe(intendedParent.toLowerCase());
      expect(actual.toLowerCase()).toBe(resolve(profile).toLowerCase());
      expect(await readFile(resolve(actual, '.feedback-owner'), 'utf8')).toBe(marker);
      if (context) await rm(actual, { recursive: true, force: false });
      expect(existsSync(profile)).toBe(!context);
      await testInfo.attach('profile-release.json', { body: JSON.stringify({ profile, contextClosed: !!context,
        verifiedOwned: true, removed: !!context, databaseCreated: false,
        launchFailureProfileKeptForOwnedProcessCheck: !context }, null, 2), contentType: 'application/json' });
    }
  },
});

const capture = new WeakMap<Page, { errors: string[]; requests: string[]; bodies: Promise<void>[];
  responses: { url: string; bytes: number; sha256: string; attachment: string }[] }>();
test.beforeEach(async ({ page }, testInfo) => {
  const observed = { errors: [] as string[], requests: [] as string[], bodies: [] as Promise<void>[],
    responses: [] as { url: string; bytes: number; sha256: string; attachment: string }[] };
  capture.set(page, observed);
  page.on('pageerror', error => observed.errors.push(error.message));
  page.on('request', request => observed.requests.push(request.url()));
  page.on('response', response => {
    if (!response.ok() || !['script', 'document'].includes(response.request().resourceType())) return;
    const attachment = `served-${observed.bodies.length.toString().padStart(2, '0')}.txt`;
    observed.bodies.push((async () => {
      const bytes = await response.body();
      observed.responses.push({ url: response.url(), bytes: bytes.length, sha256: sha256(bytes), attachment });
      await testInfo.attach(attachment, { body: bytes, contentType: 'text/plain' });
    })());
  });
  await page.route('**/__source_retainer_feedback__', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html><head><title>isolated source-retainer hook</title></head><body><div id="root"></div></body></html>' }));
  await page.clock.install({ time: new Date('2026-10-17T00:00:00+08:00') });
  await page.goto('/__source_retainer_feedback__');
  await page.evaluate(async url => {
    const fixture = await import(/* @vite-ignore */ url) as typeof import('./support/source-retainer-feedback-fixture');
    window.sourceRetainerFeedback = await fixture.mountSourceRetainerFeedback();
  }, fixtureUrl);
});
test.afterEach(async ({ page }, testInfo) => {
  const observed = capture.get(page)!;
  const beforeCleanup = await page.evaluate(() => window.sourceRetainerFeedback?.snapshot());
  const released = await page.evaluate(() => window.sourceRetainerFeedback?.close());
  await Promise.all(observed.bodies);
  await testInfo.attach('behavior-and-release.json', { body: JSON.stringify({ beforeCleanup, released }, null, 2), contentType: 'application/json' });
  await testInfo.attach('served-runtime.json', { body: JSON.stringify({ requests: observed.requests,
    responses: observed.responses, errors: observed.errors }, null, 2), contentType: 'application/json' });
  expect(observed.errors).toEqual([]);
  expect(observed.requests.every(url => url.startsWith(origin + '/'))).toBe(true);
  expect(observed.requests.some(url => /\/app\/page\.tsx|\/desktop\/main\.tsx|reader-storage|autosave/.test(url))).toBe(false);
  expect(released?.sources.owners).toEqual([]);
  expect(released?.hasRuns).toBe(false);
  expect(released?.pendingJobs).toBe(0);
  expect(Object.values(released?.actions ?? {}).every(action => action.releases === 1)).toBe(true);
});

const snapshot = (page: Page) => page.evaluate(() => window.sourceRetainerFeedback!.snapshot());
const install = (page: Page, id: string, options: Parameters<SourceRetainerFeedbackHarness['install']>[1] = {}) =>
  page.evaluate(({ id, options }) => window.sourceRetainerFeedback!.install(id, options), { id, options });
const idle = (page: Page) => page.evaluate(() => window.sourceRetainerFeedback!.idle());

test('七秒只清提示，独立来源 owner 和 binary 仍在且撤销可执行', async ({ page }) => {
  await install(page, 'timer');
  await expect(page.getByTestId('feedback')).toHaveText('完成:timer');
  await page.clock.runFor(7001);
  await expect(page.getByTestId('feedback')).toHaveText('');
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeEnabled();
  const expired = await snapshot(page);
  expect(expired.undo).toBe('timer');
  expect(expired.sources.owners.map(owner => owner.ownerId)).toEqual(['undo:timer']);
  expect(expired.actions.timer.releases).toBe(0);
  expect(await page.evaluate(() => window.sourceRetainerFeedback!.bytes('timer'))).toEqual(binary);
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await idle(page);
  await expect(page.getByTestId('feedback')).toHaveText('已撤销');
  const restored = await snapshot(page);
  expect(restored.undo).toBeNull(); expect(restored.sources.owners).toEqual([]);
  expect(restored.actions.timer).toMatchObject({ starts: 1, finishes: 1, pinStarts: 1, pinEnds: 1, releases: 1, binarySize: 0 });
  expect(restored.actions.timer.beforeAwait[0]).toEqual({ pinned: true, owners: ['undo:timer'], bytes: binary.length });
});

test('旧 undo 在任何 await 前持 pin，替换后仍保路径和 binary，迟到完成不清新 undo', async ({ page }) => {
  await install(page, 'old', { held: true });
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  const waiting = await snapshot(page);
  expect(waiting.actions.old.beforeAwait[0]).toEqual({ pinned: true, owners: ['undo:old'], bytes: binary.length });
  expect(waiting.hasRuns).toBe(true);
  await install(page, 'fresh');
  const replaced = await snapshot(page);
  expect(replaced.undo).toBe('fresh');
  expect(replaced.sources.owners.map(owner => owner.ownerId)).toEqual(['undo:fresh', 'undo:old']);
  expect(replaced.actions.old).toMatchObject({ disposeCalls: 1, releases: 0, binarySize: binary.length, canContinue: true });
  expect(await page.evaluate(() => window.sourceRetainerFeedback!.bytes('old'))).toEqual(binary);
  await page.evaluate(() => window.sourceRetainerFeedback!.authorize('old'));
  const authorized = await snapshot(page);
  expect(authorized.actions.old.releases).toBe(0);
  expect(authorized.sources.owners.map(owner => owner.ownerId)).toContain('undo:old');
  await page.evaluate(() => window.sourceRetainerFeedback!.finish('old')); await idle(page);
  const completed = await snapshot(page);
  expect(completed.undo).toBe('fresh'); expect(completed.feedback).toBe('完成:fresh');
  expect(completed.actions.old).toMatchObject({ starts: 1, finishes: 1, pinEnds: 1, releases: 1, binarySize: 0, canContinue: false });
  expect(completed.sources.owners.map(owner => owner.ownerId)).toEqual(['undo:fresh']);
  expect(completed.events.find(event => event.action === 'old' && event.stage === 'run-finished')).toMatchObject({ releases: 0, pinned: true });
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await idle(page);
  expect((await snapshot(page)).actions.fresh).toMatchObject({ starts: 1, releases: 1 });
});

test('false 与抛错失败都可重试，同一同步时隙的快速双调用只派一次', async ({ page }) => {
  await install(page, 'retry', { outcomes: ['false', 'throw', 'success'] });
  for (const expectedStarts of [1, 2]) {
    await page.evaluate(() => window.sourceRetainerFeedback!.invoke(2)); await idle(page);
    await expect(page.getByTestId('feedback')).toHaveText('撤销失败，请重试。');
    const failed = await snapshot(page);
    expect(failed.undo).toBe('retry'); expect(failed.hasRuns).toBe(false);
    expect(failed.actions.retry).toMatchObject({ starts: expectedStarts, finishes: expectedStarts,
      pinStarts: expectedStarts, pinEnds: expectedStarts, releases: 0, binarySize: binary.length, canContinue: true });
    expect(failed.sources.owners.map(owner => owner.ownerId)).toEqual(['undo:retry']);
  }
  await page.evaluate(() => window.sourceRetainerFeedback!.invoke(2)); await idle(page);
  const success = await snapshot(page);
  expect(success.actions.retry).toMatchObject({ starts: 3, finishes: 3, pinStarts: 3, pinEnds: 3, releases: 1 });
  expect(success.undo).toBeNull(); expect(success.sources.owners).toEqual([]); expect(success.feedback).toBe('已撤销');
});

test('卸载关闭旧 offer，晚 install 立即释放，新旧运行路径只在真实 run 结束后退休', async ({ page }) => {
  await install(page, 'unmount-running', { held: true });
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.evaluate(() => window.sourceRetainerFeedback!.unmount());
  const unmounted = await snapshot(page);
  expect(unmounted.mounted).toBe(false);
  expect(unmounted.actions['unmount-running']).toMatchObject({ disposeCalls: 1, releases: 0, binarySize: binary.length, canContinue: true });
  expect(unmounted.sources.owners.map(owner => owner.ownerId)).toEqual(['undo:unmount-running']);
  await install(page, 'late-install');
  const late = await snapshot(page);
  expect(late.actions['late-install']).toMatchObject({ starts: 0, disposeCalls: 1, releases: 1, binarySize: 0, canContinue: false });
  expect(late.sources.owners.map(owner => owner.ownerId)).toEqual(['undo:unmount-running']);
  expect(await page.evaluate(() => window.sourceRetainerFeedback!.bytes('unmount-running'))).toEqual(binary);
  await page.evaluate(() => window.sourceRetainerFeedback!.authorize('unmount-running'));
  expect((await snapshot(page)).actions['unmount-running'].releases).toBe(0);
  await page.evaluate(() => window.sourceRetainerFeedback!.finish('unmount-running')); await idle(page);
  const ended = await snapshot(page);
  expect(ended.sources.owners).toEqual([]); expect(ended.hasRuns).toBe(false);
  expect(ended.actions['unmount-running']).toMatchObject({ starts: 1, finishes: 1, pinEnds: 1, releases: 1, binarySize: 0 });
});
