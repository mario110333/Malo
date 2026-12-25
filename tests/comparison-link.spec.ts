import { expect, test, type Locator, type Page } from '@playwright/test';
import { readLibrary } from './support/storage';

const chapter = (title: string, count: number) => [
  '## ' + title,
  ...Array.from({ length: count }, (_, i) => title + ' 正文第 ' + i + ' 行。'),
];
const original = [
  '# 初稿',
  ...chapter('第一章 开门前', 27),
  ...chapter('雨夜', 44),
  ...chapter('交接', 50),
];
const revised = [
  '# 修订稿',
  ...chapter('新序', 22),
  ...chapter('第二章 开门前', 43),
  ...chapter('夜雨声', 34),
  ...chapter('交接', 36),
];

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const panes = (page: Page) => ({
  left: page.locator('[data-side=left] .compare-scroll:visible'),
  right: page.locator('[data-side=right] .compare-scroll:visible'),
  progress: button(page, '按进度联动'),
  chapters: button(page, '按章节联动'),
});
const top = (p: Locator) => p.evaluate((e) => e.scrollTop);
const ratio = (p: Locator) =>
  p.evaluate((e) => e.scrollTop / Math.max(1, e.scrollHeight - e.clientHeight));
const settle = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });
const bounds = (p: Locator) =>
  p.evaluate((e) => {
    const end = e.scrollHeight - e.clientHeight;
    return [...e.querySelectorAll('article h2')]
      .map((h, i) =>
        i === 0
          ? 0
          : h.getBoundingClientRect().top -
            e.getBoundingClientRect().top +
            e.scrollTop -
            90,
      )
      .concat(end);
  });
async function atChapter(p: Locator, index: number, part: number) {
  const points = await bounds(p);
  await p.evaluate(
    (e, y) => {
      e.scrollTop = y;
    },
    points[index] + part * (points[index + 1] - points[index]),
  );
}
async function part(p: Locator, index: number) {
  const points = await bounds(p);
  return ((await top(p)) - points[index]) / (points[index + 1] - points[index]);
}

async function openBoard(page: Page) {
  await button(page, '联动方式').click();
  await page.getByRole('menuitem', { name: '章节匹配…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '章节匹配', exact: true });
  await expect(dialog).toBeVisible();
  const action = (name: string) =>
    dialog.getByRole('button', { name, exact: true });
  const list = (side: 'left' | 'right') =>
    dialog.locator(`.chapter-list[data-side=${side}]`);
  const row = (side: 'left' | 'right', index: number) =>
    list(side).locator(`button[data-index="${index}"]`);
  const line = (left: number, right: number) =>
    dialog.locator(
      `.chapter-board svg path[data-left="${left}"][data-right="${right}"]`,
    );
  return {
    dialog,
    action,
    line,
    leftRow: (index: number) => row('left', index),
    rightRow: (index: number) => row('right', index),
    rightRows: list('right').locator('button[data-index]'),
    searches: dialog.locator('input[type=search]'),
    reset: dialog
      .locator('footer')
      .getByRole('button', { name: '恢复自动匹配', exact: true }),
  };
}

async function dragRow(page: Page, from: Locator, to: Locator) {
  const center = async (row: Locator) => {
    await expect(row).toBeInViewport();
    const box = (await row.boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  const start = await center(from),
    end = await center(to);
  await page.mouse.move(...start);
  await page.mouse.down();
  try {
    await page.mouse.move(...end, { steps: 12 });
    await settle(page);
  } finally {
    await page.mouse.up();
  }
}

async function open(
  page: Page,
  first = original,
  second = revised,
  zoom = 100,
) {
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.addInitScript(
    ({ a, b, zoom }) =>
      localStorage.setItem(
        'luna-md-reader-v1',
        JSON.stringify({
          imported: [a, b].map((content, i) => ({
            id: i ? 'right' : 'left',
            name: (i ? '新版' : '原版') + '.md',
            content,
            origin: '本地导入',
            addedAt: i + 1,
          })),
          activeId: 'left',
          comparison: {
            left: 'left',
            right: 'right',
            focus: 'left',
            sync: false,
            ratio: 50,
            positions: {},
            zooms: { right: zoom },
          },
          settings: { followSystemTheme: false },
        }),
      ),
    { a: first.join('\n\n'), b: second.join('\n\n'), zoom },
  );
  await page.goto('/');
  await page.locator('[data-storage-state=saved]').waitFor();
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
  const panesNow = panes(page);
  for (const root of [panesNow.left, panesNow.right])
    await expect(root.locator('article p').first()).toBeVisible();
  await expect
    .poll(
      async () =>
        Object.keys((await readLibrary(page)).comparison?.positions ?? {})
          .length,
    )
    .toBe(2);
  return panesNow;
}

test('progress uses both bars in either direction with unrelated uneven text and folds', async ({
  page,
}) => {
  const { left, right, progress, chapters } = await open(
    page,
    ['# 长文', ...chapter('不同', 560), ...chapter('收尾', 55)],
    revised,
    120,
  );
  const bar = (side: string) =>
    page.locator('[data-side=' + side + '] .reading-progress-track');
  await expect(page.getByRole('button', { name: '配对设置' })).toHaveCount(0);
  await bar('left').fill('36');
  await expect(bar('left')).toHaveValue('36');
  await progress.click();
  await expect(bar('right')).toHaveValue('36');
  await bar('right').fill('72');
  await expect(bar('left')).toHaveValue('72');
  await left.getByRole('button', { name: /收起章节.*不同/ }).click();
  await bar('right').fill('45');
  await expect(bar('left')).toHaveValue('45');
  await bar('left').press('End');
  await expect(bar('right')).toHaveValue('100');
  await expect(chapters).toHaveCount(0);
  await progress.click();
  await bar('left').fill('0');
  await settle(page);
  expect(await ratio(right)).toBeCloseTo(1, 3);
});
test('chapters match across insertions and numbering, pause on gaps and accept a reversible correction', async ({
  page,
}) => {
  const { left, right, chapters } = await open(page, original, revised, 125);
  await atChapter(left, 0, 0.42);
  await settle(page);
  await chooseMode(page, '按章节联动');
  await expect.poll(() => part(right, 1)).toBeCloseTo(0.42, 2);
  const still = await top(right);
  await atChapter(left, 1, 0.6);
  const choose = button(page, '联动方式');
  await expect(choose).toHaveText('未匹配');
  await expect(choose.locator('svg:visible')).toHaveCount(1);
  expect(await top(right)).toBe(still);
  const { dialog, leftRow, rightRow, line, action, reset } =
    await openBoard(page);
  await expect(leftRow(1)).toHaveAccessibleName(/^雨夜/);
  await expect(leftRow(1)).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await top(right)).toBe(still);
  await openBoard(page);
  await leftRow(1).click();
  await expect(leftRow(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(rightRow(2)).toHaveAccessibleName(/^夜雨声/);
  await rightRow(2).click();
  await expect(line(1, 2)).toHaveCount(1);
  expect(await top(right)).toBe(still);
  await action('应用').click();
  await expect.poll(() => part(right, 2)).toBeCloseTo(0.6, 2);
  await atChapter(right, 2, 0.2);
  await expect.poll(() => part(left, 1)).toBeCloseTo(0.2, 2);
  await atChapter(right, 3, 0.75);
  await expect.poll(() => part(left, 2)).toBeCloseTo(0.75, 2);
  await atChapter(left, 1, 0.35);
  await expect.poll(() => part(right, 2)).toBeCloseTo(0.35, 2);
  await openBoard(page);
  await reset.click();
  await expect(line(1, 2)).toHaveCount(0);
  await action('撤销').click();
  await expect(line(1, 2)).toHaveCount(1);
  await reset.click();
  await action('应用').click();
  await expect(choose).toHaveText('未匹配');
  await chooseMode(page, '按进度联动');
  await expect(chapters).toHaveCount(0);
  await expect
    .poll(async () => Math.abs((await ratio(left)) - (await ratio(right))))
    .toBeLessThan(0.001);
});
test('without chapter headings progress stays available and a short text cannot reset the other', async ({
  page,
}) => {
  const { left, right, progress, chapters } = await open(page, original, [
    '只有这一页。',
  ]);
  await expect(chapters).toHaveCount(0);
  await button(page, '联动方式').click();
  await expect(
    page.getByRole('menuitemradio', { name: '按章节联动' }),
  ).toBeDisabled();
  await expect(
    page.getByRole('menuitem', { name: '章节匹配…', exact: true }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await left.evaluate((e) => (e.scrollTop = 1320));
  await settle(page);
  await progress.click();
  await settle(page);
  expect(await top(left)).toBe(1320);
  await right.hover();
  await page.mouse.wheel(0, 250);
  await settle(page);
  expect(await top(left)).toBe(1320);
});

test('removing all chapters stops linking without silently enabling progress', async ({
  page,
}) => {
  const { left, right, progress, chapters } = await open(page);
  await chooseMode(page, '按章节联动');
  await expect(chapters).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => part(right, 1)).toBeCloseTo(0, 2);
  const before = await top(right);
  await left.locator('article p').first().click();
  await left.locator('.ProseMirror').press('Control+a');
  await page.keyboard.insertText('改成无章节的长文。'.repeat(350));
  await left.hover();
  await page.mouse.wheel(0, -500);
  await expect(progress).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.reading-link-switch')).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await button(page, '联动方式').click();
  const chapterMode = page.getByRole('menuitemradio', { name: '按章节联动' });
  await expect(chapterMode).toBeDisabled();
  await expect(chapterMode).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await left.evaluate((e) => (e.scrollTop = 1000));
  await settle(page);
  expect(await top(right)).toBe(before);
  await progress.click();
  await expect
    .poll(async () => Math.abs((await ratio(left)) - (await ratio(right))))
    .toBeLessThan(0.001);
});

test('unmatched chapters open both lists at their own reading positions', async ({
  page,
}) => {
  const extra = Array.from({ length: 15 }, (_, i) =>
    chapter('附记 ' + (i + 1), 8),
  ).flat();
  const { left, right } = await open(page, original, [...revised, ...extra]);
  await page.setViewportSize({ width: 800, height: 390 });
  await settle(page);
  await atChapter(right, 16, 0.2);
  await atChapter(left, 1, 0.3);
  await left.hover();
  await page.mouse.wheel(0, 60);
  await settle(page);
  const positions = () => Promise.all([top(left), top(right)]);
  const before = await positions();
  const { leftRow, rightRow, action } = await openBoard(page);
  await expect(leftRow(1)).toHaveAttribute('aria-current', 'true');
  await expect(rightRow(16)).toBeInViewport({ ratio: 0.9 });
  await action('取消').click();
  await settle(page);
  expect(await positions()).toEqual(before);
});

test('locating a hidden match names the affected filters and preserves the other search', async ({
  page,
}) => {
  await open(page);
  await page.setViewportSize({ width: 480, height: 390 });
  const { leftRow, rightRow, searches, dialog } = await openBoard(page);
  const locate = dialog.locator('.chapter-locate');
  await searches.first().fill('开门');
  await searches.last().fill('交接');
  await leftRow(0).click();
  await expect(locate).toHaveAccessibleName(/^清除右栏筛选并定位.*开门前/);
  await expect(searches.last()).toHaveValue('交接');
  await locate.press('Enter');
  await expect(searches.last()).toHaveValue('');
  await expect(searches.first()).toHaveValue('开门');
  await expect(rightRow(1)).toBeInViewport();
  await expect(leftRow(0)).toBeFocused();
  await searches.first().fill('雨夜');
  await expect(locate).toHaveAccessibleName(/^清除左栏筛选并定位/);
  await searches.last().fill('交接');
  await expect(locate).toHaveAccessibleName(/^清除两栏筛选并定位/);
  await locate.click();
  await expect(searches.first()).toHaveValue('');
  await expect(searches.last()).toHaveValue('');
  await expect(leftRow(0)).toBeFocused();
  await expect(rightRow(1)).toBeInViewport();
});

test('two occupied ends can be reassigned from the right and both original lines return in one undo', async ({
  page,
}) => {
  const { left, right, progress, chapters } = await open(page);
  await atChapter(left, 1, 0.36);
  await settle(page);
  const positions = () => Promise.all([top(left), top(right)]);
  const start = await positions();
  const { dialog, searches, leftRow, rightRow, line, action } =
    await openBoard(page);
  await expect(searches).toHaveCount(0);
  await expect(line(0, 1)).toHaveCount(1);
  await expect(line(2, 3)).toHaveCount(1);
  await dragRow(page, leftRow(0), leftRow(2));
  await expect(line(0, 1)).toHaveCount(1);
  await expect(line(2, 3)).toHaveCount(1);
  await dragRow(page, rightRow(3), leftRow(0));
  await expect(line(0, 3)).toHaveCount(1);
  await expect(line(0, 1)).toHaveCount(0);
  await expect(line(2, 3)).toHaveCount(0);
  await expect(line(2, 1)).toHaveCount(0);
  // Repeating an existing pairing must not consume the next undo.
  await dragRow(page, leftRow(0), rightRow(3));
  await action('撤销').click();
  await expect(line(0, 1)).toHaveCount(1);
  await expect(line(2, 3)).toHaveCount(1);
  await expect(line(0, 3)).toHaveCount(0);

  await dragRow(page, leftRow(1), rightRow(2));
  await expect(line(1, 2)).toHaveCount(1);
  expect(await positions()).toEqual(start);
  await page.keyboard.press('Escape');
  await action('继续修改').click();
  await expect(line(1, 2)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await action('放弃修改').click();
  await expect(dialog).toHaveCount(0);
  await expect(progress).toHaveAttribute('aria-pressed', 'false');
  expect(await positions()).toEqual(start);

  await openBoard(page);
  await expect(line(1, 2)).toHaveCount(0);
  await dragRow(page, leftRow(1), rightRow(2));
  await expect(line(1, 2)).toHaveCount(1);
  await action('应用并按章节联动').click();
  await expect(chapters).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => part(right, 2)).toBeCloseTo(0.36, 2);
  expect(await top(left)).toBe(start[0]);
  await button(page, '交换文档').click();
  await expect(left.locator('article h1')).toContainText('修订稿');
  await openBoard(page);
  await expect(leftRow(2)).toHaveAccessibleName(/^夜雨声/);
  await expect(rightRow(1)).toHaveAccessibleName(/^雨夜/);
  await expect(line(2, 1)).toHaveCount(1);
  await action('取消').click();
});

test('cancelling a filtered match leaves progress mode and an unsaved editor undo intact', async ({
  page,
}) => {
  const extra = Array.from({ length: 18 }, (_, i) =>
    chapter('附录 ' + (i + 1), 3),
  ).flat();
  const { left, right, progress } = await open(page, original, [
    ...revised,
    ...extra,
  ]);
  const draft = async () =>
    (await readLibrary(page)).imported.find((doc) => doc.id === 'left')?.draft;
  await left.locator('article p').first().click();
  const editor = left.locator('.ProseMirror');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('DRAFT');
  await expect.poll(draft).toContain('DRAFT');
  const savedDraft = await draft();
  await progress.click();
  await expect(progress).toHaveAttribute('aria-pressed', 'true');
  await settle(page);
  const positions = () => Promise.all([top(left), top(right)]);
  const start = await positions();
  const { dialog, action, leftRow, rightRow, searches, line } =
    await openBoard(page);
  await leftRow(0).click();
  await searches.last().fill('附录 17');
  await rightRow(20).click();
  await expect(line(0, 20)).toHaveCount(1);
  await action('撤销').click();
  await expect(line(0, 20)).toHaveCount(0);
  await leftRow(0).click();
  await rightRow(20).click();
  await expect(line(0, 20)).toHaveCount(1);
  await action('取消').click();
  await expect(dialog).toHaveCount(0);
  await expect(progress).toHaveAttribute('aria-pressed', 'true');
  await settle(page);
  expect(await positions()).toEqual(start);
  expect(await draft()).toBe(savedDraft);
  await expect(editor).toContainText('DRAFT');
  await openBoard(page);
  await expect(searches.last()).toHaveValue('');
  await expect(line(0, 1)).toHaveCount(1);
  await action('取消').click();
  await editor.press('Control+z');
  await expect(editor).not.toContainText('DRAFT');
  await expect.poll(draft).toBeUndefined();
});

test('chapter correction handles a long outline, duplicate names, pause and return by keyboard', async ({
  page,
}) => {
  const pile = Array.from({ length: 23 }, (_, i) =>
    chapter([4, 8].includes(i) ? '同名章节' : '日记 ' + (i + 1), 16),
  ).flat();
  const { left, right, chapters } = await open(page, original, [
    '# 札记',
    ...pile,
  ]);
  await page.setViewportSize({ width: 480, height: 530 });
  await settle(page);
  const y = (await left.boundingBox())!.y;
  await chooseMode(page, '按章节联动');
  const choose = button(page, '联动方式');
  const { dialog, searches, rightRows, leftRow, rightRow, action } =
    await openBoard(page);
  await expect(searches).toHaveCount(2);
  const search = searches.last();
  await leftRow(0).press('Enter');
  await expect(leftRow(0)).toHaveAttribute('aria-pressed', 'true');
  await search.fill('同名章节');
  await expect(rightRows).toHaveCount(2);
  await expect(rightRow(8)).toHaveAccessibleName(/^同名章节.*目录第 9 项/);
  await expect(leftRow(0)).toHaveAttribute('aria-pressed', 'true');
  await search.press('ArrowDown');
  await expect(rightRows.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rightRow(8)).toBeFocused();
  await page.keyboard.press('Enter');
  await action('应用').press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(choose).toHaveText('');
  await expect.poll(() => part(right, 8)).toBeCloseTo(0, 2);
  await openBoard(page);
  await expect(rightRow(8)).toBeInViewport();
  await leftRow(0).click();
  await action('解除匹配').click();
  await action('应用').click();
  await expect(choose).toHaveText('未匹配');
  const still = await top(right);
  await atChapter(left, 0, 0.5);
  await settle(page);
  expect(await top(right)).toBe(still);
  await openBoard(page);
  await leftRow(0).click();
  await search.fill('日记 18');
  await search.press('ArrowDown');
  await expect(rightRow(17)).toBeFocused();
  await page.keyboard.press('Enter');
  await action('应用').click();
  await expect.poll(() => part(right, 17)).toBeCloseTo(0.5, 2);
  expect((await left.boundingBox())!.y).toBe(y);
  await chapters.click();
  await atChapter(left, 0, 0.2);
  await settle(page);
  expect(await part(right, 17)).toBeCloseTo(0.5, 2);
  await chapters.click();
  await expect.poll(() => part(right, 17)).toBeCloseTo(0.2, 2);
});
test('a navigation gesture links the selected chapter even when its source fits one screen', async ({
  page,
}) => {
  const { left, right } = await open(
    page,
    ['# 简短提纲', ...chapter('序', 1), ...chapter('交接', 1)],
    revised,
  );
  expect(await left.evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(0);
  await chooseMode(page, '按章节联动');
  await page.locator('[data-side=left] .chapter-rail button').last().click();
  await expect.poll(() => part(right, 3)).toBeCloseTo(0, 2);
  const { leftRow, line } = await openBoard(page);
  await expect(leftRow(1)).toHaveAccessibleName(/^交接/);
  await expect(leftRow(1)).toHaveAttribute('aria-current', 'true');
  await expect(line(1, 3)).toHaveCount(1);
  await page.keyboard.press('Escape');
});

test('chapter positions survive deferred layout and a width change without another scroll', async ({
  page,
}) => {
  const block = (name: string) => [
    '## ' + name,
    ...Array.from(
      { length: 95 },
      (_, i) => name + ' ' + i + '。' + '一段文字。'.repeat(18),
    ),
  ];
  const lines = Array.from({ length: 14 }, (_, i) =>
    block('行记 ' + (i + 1)),
  ).flat();
  const { left, right, chapters } = await open(
    page,
    ['# 初稿', ...lines],
    ['# 新版', ...block('序'), ...lines],
    110,
  );
  await expect(left.locator('.reading-chunk').first()).toBeAttached();
  await chooseMode(page, '按章节联动');
  await page.locator('[data-side=left] #compare-progress-outline-left').click();
  await page
    .locator('.compare-toc')
    .getByRole('button', { name: '行记 10', exact: true })
    .click();
  await expect
    .poll(() => part(right, 10), { timeout: 3500 })
    .toBeGreaterThanOrEqual(-0.01);
  await expect
    .poll(async () => Math.abs((await part(left, 9)) - (await part(right, 10))))
    .toBeLessThan(0.02);
  await page.setViewportSize({ width: 990, height: 710 });
  await settle(page);
  await expect
    .poll(async () => Math.abs((await part(left, 9)) - (await part(right, 10))))
    .toBeLessThan(0.02);
  await expect(chapters).toHaveAttribute('aria-pressed', 'true');
});
async function chooseMode(page: Page, name: string) {
  await button(page, '联动方式').click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
}
test('one split control toggles the last mode and exposes both choices by keyboard', async ({
  page,
}) => {
  const { progress, chapters } = await open(page);
  const arrow = button(page, '联动方式');
  await expect(arrow.locator('svg:visible')).toHaveCount(1);
  await expect(
    page.locator('.comparison-toolbar button[aria-pressed]'),
  ).toHaveCount(1);
  await expect(progress).toHaveAttribute('aria-pressed', 'false');
  await progress.click();
  await expect(progress).toHaveAttribute('aria-pressed', 'true');
  await arrow.focus();
  await arrow.press('ArrowDown');
  const option = page.getByRole('menuitemradio', { name: '按进度联动' });
  await expect(option).toBeChecked();
  await expect(option).toBeFocused();
  await option.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(chapters).toHaveAttribute('aria-pressed', 'true');
  await expect(progress).toHaveCount(0);
  await chapters.click();
  await expect(chapters).toHaveAttribute('aria-pressed', 'false');
  await chapters.click();
  await expect(chapters).toHaveAttribute('aria-pressed', 'true');
  await arrow.click();
  await expect(
    page.getByRole('menuitemradio', { name: '按章节联动' }),
  ).toBeChecked();
  await expect(
    page.getByRole('menuitem', { name: '章节匹配…', exact: true }),
  ).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(arrow).toBeFocused();
  await chooseMode(page, '按进度联动');
  await expect(progress).toHaveAttribute('aria-pressed', 'true');
});

test('only active linking is highlighted, including when editing or opening source', async ({
  page,
}) => {
  const { left, progress } = await open(page);
  const group = page.locator('.reading-link-switch');
  const neutral = 'rgba(0, 0, 0, 0)';
  await expect(group).toHaveCSS('background-color', neutral);
  await progress.click();
  await expect(group).not.toHaveCSS('background-color', neutral);
  await left.locator('article p').first().click();
  await page.keyboard.insertText('新增');
  await expect(group).toHaveAttribute('data-paused', 'true');
  await expect(group).toHaveCSS('background-color', neutral);
  await button(page, '视图').click();
  await page
    .getByRole('menuitem', { name: 'Markdown 源码', exact: true })
    .click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(group).toHaveCSS('background-color', neutral);
  await button(page, '联动方式').click();
  await expect(
    page.getByRole('menuitem', { name: '章节匹配…', exact: true }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await button(page, '返回正文').click();
  await expect(left.locator('.ProseMirror')).toContainText('新增');
  await left.hover();
  await page.mouse.wheel(0, 170);
  await expect(group).not.toHaveCSS('background-color', neutral);
});

test('dragging scrolls just the destination list, Escape cancels, and keyboard undo stays local', async ({
  page,
}) => {
  const contents = Array.from({ length: 90 }, (_, i) =>
    chapter('附录 ' + (i + 1), 1),
  ).flat();
  await open(page, original, ['# 新版', ...contents]);
  const { dialog, rightRows, leftRow, rightRow, line, action } =
    await openBoard(page);
  const targets = dialog.locator('.chapter-list[data-side=right]');
  const area = (await targets.boundingBox())!;
  await leftRow(1).hover();
  await page.mouse.down();
  try {
    await page.mouse.move(area.x + area.width / 2, area.y + area.height - 4, {
      steps: 6,
    });
    await expect.poll(() => top(targets)).toBeGreaterThan(160);
    await expect.poll(() => rightRows.count()).toBeLessThan(16);
    await page.keyboard.press('Escape');
  } finally {
    await page.mouse.up();
  }
  await expect(dialog).toBeVisible();
  await expect(action('撤销')).toHaveCount(0);
  await leftRow(1).press('Enter');
  await dialog.locator('input[type=search]').last().press('ArrowDown');
  await page.keyboard.press('End');
  await expect(rightRow(89)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(line(1, 89)).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(line(1, 89)).toHaveCount(0);
  await action('取消').click();
});
