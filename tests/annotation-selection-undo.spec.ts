import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { readLibrary } from './support/storage';

const sentence = '值班记录写明，周五在 16:30 完成交接。';

async function dragTime(page: Page, paragraph: Locator) {
  const box = await paragraph.evaluate((p) => {
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf('16:30');
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 5);
      const rect = range.getBoundingClientRect();
      return {
        left: rect.left + 1,
        right: rect.right - 1,
        y: rect.top + rect.height / 2,
      };
    }
    throw new Error('missing time in fixture');
  });
  await page.mouse.move(box.left, box.y);
  await page.mouse.down();
  await page.mouse.move(box.right, box.y, { steps: 7 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => getSelection()?.toString()))
    .toBe('16:30');
  await expect(page.locator('.selection-bubble:visible')).toHaveCount(1);
}

async function openBook(page: Page, dual: boolean, tail = '') {
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const rightText = sentence.replace('16:30', '17:00');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    {
      name: '原版.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 原版\n\n' + sentence + '\n\n' + sentence + tail),
    },
    ...(dual
      ? [
          {
            name: '新版.md',
            mimeType: 'text/markdown',
            buffer: Buffer.from('# 新版\n\n' + rightText),
          },
        ]
      : []),
  ]);
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  await expect(page.locator('article:visible p').nth(1)).toHaveText(sentence);
  if (!dual) return page.locator('article:visible');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('[data-side=left]'),
    right = page.locator('[data-side=right]');
  await expect(right.locator('article p').first()).toHaveText(rightText);
  return left;
}

test('the annotation panel follows the active body after editing and undo', async ({ page }) => {
  const body = await openBook(page, false, '\n\n## 末章\n\n交班结束。');
  await dragTime(page, body.locator('p').nth(1));
  await page.locator('.selection-bubble:visible').getByRole('button', { name: '批注', exact: true }).click();
  await page.getByLabel('批注内容', { exact: true }).fill('返程班组');
  await page.getByRole('button', { name: '提交批注', exact: true }).click();
  const quote = page.locator('#reading-context:not([inert]) .annotation-quote');
  const showPanel = async () => {
    const trigger = page.locator('#document-aux-annotations');
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    await expect(quote).toBeVisible();
  };
  await expect(quote).toBeEnabled();
  await body.locator('p').nth(1).click();
  await expect(page.locator('.ProseMirror')).toBeFocused();
  await showPanel();
  await expect(quote).toBeEnabled();
  await dragTime(page, page.locator('.ProseMirror p').nth(1));
  await page.keyboard.type('17:45');
  await expect(page.locator('.ProseMirror p').nth(1)).toContainText('17:45');
  await showPanel();
  await expect(quote).toBeDisabled();
  await page.locator('.ProseMirror').press('Control+z');
  await expect(page.locator('.ProseMirror p').nth(1)).toHaveText(sentence);
  await showPanel();
  await expect(quote).toBeEnabled();
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('.annotation-warning')).toHaveCount(0);
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await showPanel();
  await expect(quote).toBeEnabled();
  await expect(page.locator('.ProseMirror h2')).toHaveAttribute('id', '末章');
  await expect.poll(() => page.locator('.ProseMirror p').nth(1).evaluate(p => {
    const marks = CSS.highlights.get('visual-comments');
    return marks && Array.from(marks, r => r instanceof Range && [r.toString(), p.contains(r.startContainer)]);
  })).toEqual([['16:30', true]]);
});

test('returning to a commented document keeps its open notes instead of covering the passage with the outline', async ({ page }) => {
  const body = await openBook(page, false);
  await dragTime(page, body.locator('p').nth(1));
  await page.locator('.selection-bubble:visible').getByRole('button', { name: '批注', exact: true }).click();
  await page.getByLabel('批注内容', { exact: true }).fill('原版第二处');
  await page.getByRole('button', { name: '提交批注', exact: true }).click();
  const notes = page.locator('#document-aux-annotations');
  const card = page.locator('#reading-context:not([inert]) .comment-content');
  await expect(card).toHaveText('原版第二处');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: '排班核对.md', mimeType: 'text/markdown', buffer: Buffer.from('# 核对\n\n' + sentence),
  });
  const switcher = page.getByRole('button', { name: '切换文档', exact: true });
  await expect(switcher).toContainText('排班核对.md');
  await expect(notes).toHaveAttribute('aria-expanded', 'true');
  await expect(card).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('moon-comments'))).toBe(false);
  await switcher.click();
  await page.locator('#document-library .library-search input').fill('原版.md');
  await page.locator('#document-library .doc-card').getByText('原版.md', { exact: true }).click();
  await expect(switcher).toContainText('原版.md');
  await expect(card).toHaveText('原版第二处');
  await expect.poll(async () => (await readLibrary(page)).panels?.context).toBe('annotations');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.reload();
  await expect(card).toHaveText('原版第二处');
  await expect(page.locator('#reading-progress-outline')).toHaveAttribute('aria-expanded', 'false');
});

for (const dual of [false, true]) {
  test(`first continuous replacement is a single undo in ${dual ? 'comparison' : 'reading'}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const body = await openBook(page, dual);
    await dragTime(page, body.locator('p').nth(1));
    await expect(page.locator('.ProseMirror:visible')).toHaveCount(0);
    await page.keyboard.press('1');
    const editor = page.locator('.ProseMirror:visible'),
      second = editor.locator('p').nth(1);
    // Cross the cold-input handoff before continuing the same word.
    await expect(second).toHaveText(sentence.replace('16:30', '1'));
    await page.keyboard.type('6:45', { delay: 40 });
    await expect(second).toHaveText(sentence.replace('16:30', '16:45'));
    await page.keyboard.press('Control+z');
    await expect(second).toHaveText(sentence, { timeout: 1200 });
    await expect(editor.locator('p').first()).toHaveText(sentence);
    await page.keyboard.press('Control+y');
    await expect(second).toHaveText(sentence.replace('16:30', '16:45'));
    await expect
      .poll(
        async () =>
          (await readLibrary(page)).imported.find(
            (doc) => doc.name === '原版.md',
          )?.draft,
      )
      .toContain(sentence.replace('16:30', '16:45'));
    expect(errors).toEqual([]);
  });
}

test('comparison keeps one live selection across replacement, undo and highlighting the second occurrence', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const left = await openBook(page, true),
    right = page.locator('[data-side=right]');
  const rightText = sentence.replace('16:30', '17:00');
  await left.locator('article p').nth(1).click();
  const editor = left.locator('.ProseMirror:visible'),
    second = editor.locator('p').nth(1);
  await expect(second).toHaveText(sentence);
  await dragTime(page, second);
  await page.keyboard.type('16:45', { delay: 65 });
  await expect(second).toHaveText(sentence.replace('16:30', '16:45'));
  await page.keyboard.press('Control+z');
  await expect(second).toHaveText(sentence);
  await expect(editor.locator('p').first()).toHaveText(sentence);
  await page.keyboard.press('ArrowRight');
  await dragTime(page, second);
  await page
    .locator('.selection-bubble:visible')
    .getByRole('button', { name: '高亮选中文字' })
    .click();
  await expect
    .poll(async () => (await readLibrary(page)).annotations?.length)
    .toBe(1);
  const snapshot = await readLibrary(page),
    annotation = snapshot.annotations![0];
  expect(annotation.documentId).toBe(
    snapshot.imported.find((doc) => doc.name === '原版.md')!.id,
  );
  expect(annotation.anchor.quote).toBe('16:30');
  expect(annotation.anchor.start).toBeGreaterThan(sentence.length);
  await expect(right.locator('article p').first()).toHaveText(rightText);
  expect(errors).toEqual([]);
});

test('reflow keeps the last typed line on screen but respects scrolling away', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  const paragraph =
    '沿着窗边，把当天归还的书按到店时间重新摆好，留意遗漏的借阅单。';
  const content = Array.from({ length: 64 }, (_, i) =>
    i === 38 ? sentence : i + ' ' + paragraph,
  ).join('\n\n');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    {
      name: '长文.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(content),
    },
    {
      name: '参考.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('参考文稿'),
    },
  ]);
  await expect(page.locator('article:visible p').nth(38)).toHaveText(sentence);
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('[data-side=left] .compare-scroll:visible');
  const line = left.locator('article p').nth(38);
  await line.evaluate((el) =>
    el.scrollIntoView({ block: 'center', behavior: 'instant' }),
  );
  await line.click();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('OK');
  await expect(line).toContainText('OK');
  await expect(line).toBeInViewport();
  await page.setViewportSize({ width: 640, height: 750 });
  await expect(line).toBeInViewport({ timeout: 1500 });
  await left.hover();
  await page.mouse.wheel(0, -9000);
  await expect.poll(() => left.evaluate((el) => el.scrollTop)).toBe(0);
  await page.setViewportSize({ width: 1360, height: 860 });
  await expect(left.locator('article p').first()).toBeInViewport();
  await page.waitForTimeout(220);
  await expect(line).not.toBeInViewport();
  await expect(left.locator('.ProseMirror')).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(line).toHaveText(sentence);
});

test('a click in a long repeated paragraph keeps its exact character through activation', async ({
  page,
}) => {
  const repeated = [
    '## 开门前',
    '放好清单。',
    sentence,
    '请留下联系方式。',
    '## 晚班交接',
    '核对接班人。',
    sentence,
    '保管柜台的钥匙。',
  ];
  const long = Array.from(
    { length: 3000 },
    (_, i) =>
      i +
      ' 读者可以在窗边看书，需要延期归还的书目请先在柜台登记。请写明离店时间。',
  );
  const content = [...repeated, ...long].join('\n\n');
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.goto('/');
  await page.locator('[data-storage-state=saved]').waitFor();
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    {
      name: '长文原稿.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(content),
    },
    {
      name: '另一篇.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('另一篇'),
    },
  ]);
  if (await page.locator('#document-library').isVisible())
    await page.locator('#library-trigger').click();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const left = page.locator('[data-side=left] article:visible');
  const matches = left.locator('p').filter({ hasText: '值班记录写明' });
  const second = matches.nth(1);
  await expect(second).toHaveText(sentence);
  const at = sentence.indexOf('16:30') + 3;
  await second.click({ trial: true });
  const point = await second.evaluate((el, at) => {
    const range = document.createRange();
    range.setStart(el.firstChild!, at);
    range.setEnd(el.firstChild!, at + 1);
    const r = range.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    return { x: r.left + 1 - b.left, y: r.top + r.height / 2 - b.top };
  }, at);
  await second.click({ position: point });
  await expect(left.locator('.ProseMirror')).toBeFocused();
  const updated = sentence.slice(0, at) + 'X' + sentence.slice(at);
  await page.keyboard.type('X');
  await expect(second).toHaveText(updated, { timeout: 1600 });
  await expect(matches.first()).toHaveText(sentence);
  await page.keyboard.press('Control+z');
  await expect(second).toHaveText(sentence);
  await expect(page.locator('[data-side=right] article p')).toHaveText(
    '另一篇',
  );
});

test('cached annotation text invalidates before mutation delivery and refuses detached range comparisons', async ({
  page,
}) => {
  await page.goto('/');
  const result = await page.evaluate(
    async (url) => {
      const { annotationTextCache, anchorFromSelection } = (await import(
        /* @vite-ignore */ url
      )) as typeof import('../lib/annotations');
      const article = document.createElement('article');
      article.className = 'visual-document';
      article.innerHTML =
        '<div class="ProseMirror"><p>same</p><p>same</p></div>';
      document.body.append(article);
      const cache = annotationTextCache(article);
      try {
        const original = cache.read(),
          reused = original === cache.read();
        const p = article.querySelectorAll('p')[1];
        p.replaceChildren(document.createTextNode('same'));
        const range = document.createRange();
        range.selectNodeContents(p);
        const stale = anchorFromSelection(article, range, original);
        const immediate = cache.read();
        const current = anchorFromSelection(article, range, immediate);
        (p.firstChild as Text).data = 'next';
        await Promise.resolve();
        const changed = cache.read();
        return {
          reused,
          stale,
          refreshed: immediate !== original,
          quote: current?.quote,
          start: current?.start,
          text: changed.text,
        };
      } finally {
        cache.clear();
        article.remove();
      }
    },
    '/@fs/' + resolve('lib/annotations.ts').replaceAll('\\', '/'),
  );
  expect(result).toEqual({
    reused: true,
    stale: null,
    refreshed: true,
    quote: 'same',
    start: 5,
    text: 'same\nnext',
  });
});
