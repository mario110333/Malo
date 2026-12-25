import { clickAction } from './support/actions';
import { test, expect } from '@playwright/test';
import { readLibrary } from './support/storage';
import { applyTextChanges } from '../lib/editor-text';

type Job = { id: number; source: string };
type WorkerHarness = {
  calls: {
    worker: {
      onmessage: ((event: { data: unknown }) => void) | null;
      terminated: boolean;
    };
    job: Job;
  }[];
};
const paragraph = '中文 **bold** and Markdown. '.repeat(20) + '\n\n';

test('background preview drops obsolete results, isolates documents and retains source on errors', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const harness: WorkerHarness = { calls: [] };
    Object.assign(window, { __previewWorker: harness });
    window.Worker = class {
      onmessage = null;
      onerror = null;
      terminated = false;
      postMessage(job: Job) {
        if (typeof job.source === 'string') harness.calls.push({ worker: this, job });
      }
      terminate() {
        this.terminated = true;
      }
    } as unknown as typeof Worker;
  });
  await page.goto('/');
  await page
    .locator('input[data-open-files]')
    .setInputFiles({
      name: 'long.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Original\n\n' + paragraph.repeat(250)),
    });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __previewWorker: WorkerHarness })
            .__previewWorker.calls.length,
      ),
    )
    .toBe(1);
  await clickAction(page, '源码编辑');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.click();
  await editor.press('Control+Home');
  await editor.press('!');
  await expect
    .poll(async () =>
      (await readLibrary(page)).imported[0]?.draft?.startsWith('!'),
    )
    .toBe(true);
  await page.evaluate(() => {
    const first = (window as unknown as { __previewWorker: WorkerHarness })
      .__previewWorker.calls[0];
    first.worker.onmessage!({
      data: { id: first.job.id, result: { html: '<h1>STALE</h1>', toc: [], imagePaths: [] } },
    });
  });
  await expect(page.locator('article.markdown-body')).not.toContainText(
    'STALE',
  );
  // Source-only editing pauses hidden preview work. Resume the visible preview
  // before expecting the latest job, and keep the cancelled result rejection.
  await page.getByRole('button', { name: '源码预览', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __previewWorker: WorkerHarness })
            .__previewWorker.calls.length,
      ),
    )
    .toBe(2);
  await page.evaluate(() => {
    const second = (window as unknown as { __previewWorker: WorkerHarness })
      .__previewWorker.calls[1];
    second.worker.onmessage!({
      data: {
        id: second.job.id,
        result: { html: '<h1>Current</h1>', toc: [], imagePaths: [] },
      },
    });
  });
  await expect(page.locator('article.markdown-body')).toContainText('Current');
  await page
    .locator('input[data-open-files]')
    .setInputFiles({
      name: 'other.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Other\n\n' + paragraph.repeat(250)),
    });
  await expect(page.locator('article.markdown-body')).not.toContainText(
    'Current',
  );
  // Leaving a source preview can enqueue a reading render of the previous
  // draft before the imported tab takes over. Fail the new tab's own job.
  const otherJobs = () => page.evaluate(() =>
    (window as unknown as { __previewWorker: WorkerHarness }).__previewWorker.calls
      .filter(call => call.job.source.startsWith('# Other\n')).length);
  await expect.poll(otherJobs).toBe(1);
  await page.evaluate(() => {
    const job = (window as unknown as { __previewWorker: WorkerHarness })
      .__previewWorker.calls.find(call => !call.worker.terminated && call.job.source.startsWith('# Other\n'))!;
    job.worker.onmessage!({ data: { id: job.job.id, error: true } });
  });
  await expect(page.getByRole('alert')).toContainText('预览生成失败');
  const state = await readLibrary(page);
  expect(state.imported.find(doc => doc.name === 'other.md')?.content).toBe('# Other\n\n' + paragraph.repeat(250));
  expect(state.imported.find(doc => doc.name === 'long.md')?.draft).toMatch(/^!/);
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect.poll(otherJobs).toBe(2);
  await clickAction(page, '源码编辑');
  await expect(editor).toContainText('Other');
});

test('real background renderer preserves syntax and long-document heading navigation', async ({
  page,
}) => {
  await page.goto('/');
  const content =
    '# Long\n\n$\\frac{1}{2}$\n\n' +
    paragraph.repeat(250) +
    // Give the target room to reach the top even on tall desktop viewports.
    '\n## Tail\n\n' + paragraph.repeat(12) + 'End of document';
  await page
    .locator('input[data-open-files]')
    .setInputFiles({
      name: 'real.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(content),
    });
  await expect(page.locator('.markdown-body h1')).toHaveText('Long', { useInnerText: true });
  await expect(page.locator('.markdown-body .katex')).toHaveCount(1);
  await page.getByRole('button', { name: '本文目录', exact: true }).click();
  await page.locator('.toc-list button').filter({ hasText: 'Tail' }).click();
  await expect
    .poll(() =>
      page
        .locator('#tail')
        .evaluate((el) =>
          Math.abs(
            el.getBoundingClientRect().top -
              document.querySelector('.reader-scroll')!.getBoundingClientRect()
                .top,
          ),
        ),
    )
    .toBeLessThan(150);
  const id = (await readLibrary(page)).imported.find(doc => doc.name === 'real.md')!.id;
  await expect.poll(async () => (await readLibrary(page)).positions?.[id]?.anchor?.block ?? 0)
    .toBeGreaterThan(240);
  await page.reload();
  await expect(page.locator('#tail')).toHaveText('Tail', { useInnerText: true });
  await expect
    .poll(() =>
      page
        .locator('#tail')
        .evaluate((el) =>
          Math.abs(
            el.getBoundingClientRect().top -
              document.querySelector('.reader-scroll')!.getBoundingClientRect()
                .top,
          ),
        ),
    )
    .toBeLessThan(150);
  await clickAction(page, '源码预览');
  const editor = page.getByRole('textbox', { name: 'Markdown 源码' });
  await editor.click();
  await editor.press('Control+Home');
  await editor.press('ArrowRight');
  await editor.press('ArrowRight');
  await page.keyboard.type('Edited ');
  await expect(page.locator('.markdown-body h1')).toHaveText('Edited Long', { useInnerText: true });
  await expect
    .poll(async () =>
      (await readLibrary(page)).imported[0]?.draft?.startsWith('# Edited Long'),
    )
    .toBe(true);
});

test('offset conversion matches a reference across mixed endings and multiple edits', () => {
  const raw = 'ab😀\r\ncd\ref\ngh'.repeat(2000);
  const offsets: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    offsets.push(i);
    if (raw[i] === '\r' && raw[i + 1] === '\n') i++;
  }
  offsets.push(raw.length);
  for (let n = 0; n < 100; n++) {
    const changes = [
      { from: n * 3, to: n * 3 + 2, text: '中文\n' },
      { from: 9000 + n * 7, to: 9004 + n * 7, text: '' },
    ];
    let cursor = 0,
      expected = '';
    for (const change of changes) {
      expected +=
        raw.slice(cursor, offsets[change.from]) +
        change.text.replace(/\n/g, '\r\n');
      cursor = offsets[change.to];
    }
    expected += raw.slice(cursor);
    expect(applyTextChanges(raw, changes)).toBe(expected);
  }
});
