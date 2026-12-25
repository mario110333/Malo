import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { readLibrary } from './support/storage';

async function seed(page: Page, content: string) {
  await page.addInitScript(
    (content) =>
      localStorage.setItem(
        'luna-md-reader-v1',
        JSON.stringify({
          imported: [
            {
              id: 'spacing',
              name: 'spacing.md',
              content,
              origin: '本地导入',
              addedAt: 1,
            },
          ],
          activeId: 'spacing',
          settings: {
            theme: 'dark',
            followSystemTheme: false,
            font: 'sans',
            fontSize: 18,
            lineHeight: 195,
            width: 760,
          },
        }),
      ),
    content,
  );
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.evaluate(() => document.fonts.ready);
  return page.locator('.reader-scroll article');
}
async function geometry(root: Locator, selector: string) {
  return root.evaluate((root, selector) => {
    const top = root.getBoundingClientRect().y;
    return Array.from(root.querySelectorAll(selector)).map((el) => {
      const box = el.getBoundingClientRect();
      return [box.y - top, box.height, box.width];
    });
  }, selector);
}
function sameGeometry(before: number[][], after: number[][]) {
  expect(after).toHaveLength(before.length);
  for (let i = 0; i < before.length; i++)
    for (let j = 0; j < 3; j++)
      expect(Math.abs(after[i][j] - before[i][j])).toBeLessThanOrEqual(1);
}

test('first click preserves image paragraphs and explicit line breaks at 120 percent, keeping image keyboard editing usable', async ({
  page,
}) => {
  const image = 'http://127.0.0.1:5178/branding/app-128.png';
  const content = `# 图片排版\n\n![Malo](${image})\n\n定位段落\n\n行末图片 ![末尾](${image})\n\n第一行  \n第二行  \n\n后续定位段落`;
  const read = await seed(page, content);
  await read
    .locator('img')
    .evaluateAll((images) =>
      Promise.all(images.map((img) => (img as HTMLImageElement).decode())),
    );
  await page.getByRole('button', { name: '放大文档', exact: true }).click();
  await page.getByRole('button', { name: '放大文档', exact: true }).click();
  const before = await geometry(read, 'h1,p,img');
  await read.locator('p').filter({ hasText: '定位段落' }).first().click();
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  await editor
    .locator('img:not(.ProseMirror-separator)')
    .evaluateAll((images) =>
      Promise.all(images.map((img) => (img as HTMLImageElement).decode())),
    );
  sameGeometry(
    before,
    await geometry(editor, 'h1,p,img:not(.ProseMirror-separator)'),
  );
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toBeUndefined();
  await editor.locator('img:not(.ProseMirror-separator)').first().click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('图片后文字');
  await expect(editor).toContainText('图片后文字');
  await page.keyboard.press('Control+z');
  await expect(editor).not.toContainText('图片后文字');
  expect((await readLibrary(page)).imported[0].content).toBe(content);
});

for (const first of ['首段落', '## 首标题']) {
  test(`first block ${first} and common headings, lists, quotes and tables keep their reading geometry`, async ({
    page,
  }) => {
    const content = `${first}\n\n定位段落\n\n# 一级\n\n## 二级\n\n### 三级\n\n#### 四级\n\n##### 五级\n\n###### 六级\n\n- 紧列表一\n- 紧列表二\n\n1. 松列表一\n\n2. 松列表二\n\n> 引用段落\n\n---\n\n| 表头 | 内容 |\n| --- | --- |\n| 行名 | 表格数据 |\n\n结束定位段落`;
    await page.setViewportSize({ width: 480, height: 800 });
    const read = await seed(page, content);
    const selector =
      'h1,h2,h3,h4,h5,h6,p:not(li p):not(td p):not(th p),ul,ol,blockquote,hr,table';
    const before = await geometry(read, selector);
    const rootY = (await read.boundingBox())!.y;
    await read.locator('p').filter({ hasText: '定位段落' }).first().click();
    const editor = page.locator('.ProseMirror');
    await expect(editor).toBeVisible();
    sameGeometry(before, await geometry(editor, selector));
    expect(
      Math.abs((await editor.boundingBox())!.y - rootY),
    ).toBeLessThanOrEqual(1);
  });
}

test('code retains horizontal scrolling and copying, and code edits undo without serializing its tool', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const code = 'const value = "' + '很长的单行代码'.repeat(30) + '";';
  const content = `# 代码排版\n\n定位段落\n\n\`\`\`js\n${code}\n\`\`\`\n\n代码之后`;
  const read = await seed(page, content);
  const before = await geometry(read, 'h1,p,pre');
  await read.locator('p').first().click();
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  sameGeometry(before, await geometry(editor, 'h1,p,pre'));
  await editor.getByRole('button', { name: '复制代码', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(code);
  await editor.locator('pre code').click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toContain(code + '!');
  await page.keyboard.press('Control+z');
  await expect(editor.locator('pre code')).toHaveText(code);
  expect((await readLibrary(page)).imported[0].content).toBe(content);
});

test('protected math and task previews keep geometry and their source action remains keyboard accessible', async ({
  page,
}) => {
  const content =
    '# 特殊内容\n\n定位段落\n\n$$x^2$$\n\n- [x] 任务一\n- [ ] 任务二\n\n> [!NOTE]\n> 提示内容\n\n后续定位段落';
  const read = await seed(page, content);
  const before = await geometry(read, 'h1,p,ul,blockquote');
  await read.locator('p').first().click();
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  sameGeometry(before, await geometry(editor, 'h1,p,ul,blockquote'));
  const action = editor
    .getByRole('button', { name: '修改此内容', exact: true })
    .first();
  await action.focus();
  await expect(action).toBeFocused();
  await expect(action).toHaveCSS('opacity', '1');
  await action.press('Enter');
  const source = page.getByRole('textbox', {
    name: '此内容的 Markdown',
    exact: true,
  });
  await expect(source).toBeVisible();
  await source.fill('$$y^2$$');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(editor.locator('.preserved-markdown').first()).toContainText(
    'x',
  );
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toBeUndefined();
});

test('long document chunk boundaries use the same paragraph gap after first activation', async ({
  page,
}) => {
  const content =
    '# 长文\n\n' +
    Array.from(
      { length: 500 },
      (_, i) =>
        `段落${i}：${'检查长文分组边界的阅读和编辑间距。'.repeat(14)}\n\n`,
    ).join('');
  expect(content.length).toBeGreaterThan(100000);
  const read = await seed(page, content);
  await expect(read.locator('.reading-chunk').first()).toBeVisible();
  const gap = async (root: Locator) =>
    root.evaluate((root) => {
      const paragraphs = root.querySelectorAll('p');
      const last = paragraphs[19].getBoundingClientRect();
      const next = paragraphs[20].getBoundingClientRect();
      return next.y - last.bottom;
    });
  await read.locator('p').nth(20).scrollIntoViewIfNeeded();
  const before = await gap(read);
  await read.locator('p').nth(20).click();
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  expect(Math.abs((await gap(editor)) - before)).toBeLessThanOrEqual(1);
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toBeUndefined();
});

test('embedded PNG stays decoded and keeps its dimensions after first activation', async ({
  page,
}) => {
  const src = `data:image/png;base64,${readFileSync('public/branding/app-128.png').toString('base64')}`;
  const content = `# 嵌入图片\n\n![Malo](${src})\n\n定位段落`;
  const read = await seed(page, content);
  await read
    .locator('img')
    .evaluate((img) => (img as HTMLImageElement).decode());
  const before = await geometry(read, 'h1,p,img');
  await read.locator('p').filter({ hasText: '定位段落' }).click();
  const editor = page.locator('.ProseMirror');
  const image = editor.locator('img:not(.ProseMirror-separator)');
  await expect(image).toHaveAttribute('src', src);
  await image.evaluate((img) => (img as HTMLImageElement).decode());
  sameGeometry(
    before,
    await geometry(editor, 'h1,p,img:not(.ProseMirror-separator)'),
  );
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].draft)
    .toBeUndefined();
});
