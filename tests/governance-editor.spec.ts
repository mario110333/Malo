import { expect, test, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

async function openPair(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[type=file][accept=".md,.markdown,.txt"]').setInputFiles(
    ['Left', 'Right'].map((name) => ({
      name: `${name}.md`,
      mimeType: 'text/markdown',
      buffer: Buffer.from(`# ${name}\n\n${name} original.\n`),
    })),
  );
  await expect(page.locator('article:visible h1')).toHaveAttribute('aria-label', 'Left');
  await page.getByRole('button', { name: '双文档对照', exact: true }).click();
}

test('editor ownership moves between comparison sides and repeated engine switches keep exact drafts', async ({
  page,
}) => {
  await openPair(page);
  const left = page.locator('[data-side=left]'),
    right = page.locator('[data-side=right]');
  await left.locator('article p').click();
  await expect(left.locator('.ProseMirror')).toBeVisible();
  await left.locator('.ProseMirror').press('Control+End');
  await page.keyboard.insertText(' LEFT_EDIT');
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).imported.find((doc) => doc.name === 'Left.md')
          ?.draft,
    )
    .toContain('LEFT_EDIT');
  const leftDraft = (await readLibrary(page)).imported.find(
    (doc) => doc.name === 'Left.md',
  )!.draft;
  // The other pane acquires the one editor only after committing the first pane.
  await right.locator('article p').click();
  await expect(right.locator('.ProseMirror')).toBeVisible();
  await expect(left.locator('.ProseMirror,.cm-editor')).toHaveCount(0);
  await right.locator('.ProseMirror').press('Control+End');
  await page.keyboard.insertText(' RIGHT_EDIT');
  await expect
    .poll(
      async () =>
        (await readLibrary(page)).imported.find(
          (doc) => doc.name === 'Right.md',
        )?.draft,
    )
    .toContain('RIGHT_EDIT');
  const rightDraft = (await readLibrary(page)).imported.find(
    (doc) => doc.name === 'Right.md',
  )!.draft;
  for (let cycle = 0; cycle < 3; cycle++) {
    await clickAction(page, '源码编辑');
    await expect(right.locator('.cm-content')).toContainText('RIGHT_EDIT');
    await expect(page.locator('.ProseMirror,.cm-editor')).toHaveCount(1);
    await page.getByRole('button', { name: '返回正文', exact: true }).click();
    await expect(right.locator('.ProseMirror')).toContainText('RIGHT_EDIT');
    await expect(page.locator('.ProseMirror,.cm-editor')).toHaveCount(1);
  }
  const documents = (await readLibrary(page)).imported;
  expect(documents.find((doc) => doc.name === 'Left.md')?.draft).toBe(
    leftDraft,
  );
  expect(documents.find((doc) => doc.name === 'Right.md')?.draft).toBe(
    rightDraft,
  );
  await expect(right.locator('.ProseMirror')).toBeFocused();
});

test('failed source preparation retains the visual draft and its first undo', async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/components/markdown-editor.tsx*', async (route) => {
    await gate;
    await route.abort();
  });
  try {
    await openPair(page);
    await page.getByRole('button', { name: '单文档视图', exact: true }).click();
    await clickAction(page, '全文编辑');
    const visual = page.locator('.ProseMirror');
    await visual.press('Control+End');
    await page.keyboard.insertText(' RETAINED');
    await expect
      .poll(
        async () =>
          (await readLibrary(page)).imported.find(
            (doc) => doc.name === 'Left.md',
          )?.draft,
      )
      .toContain('RETAINED');
    const draft = (await readLibrary(page)).imported.find(
      (doc) => doc.name === 'Left.md',
    )!.draft;
    await clickAction(page, '源码编辑');
    await expect(page.locator('.loading-indicator')).toContainText(
      '正在切换编辑视图',
    );
    release();
    await expect(page.locator('.loading-indicator')).toHaveCount(0);
    await expect(visual).toContainText('RETAINED');
    await expect(page.locator('.cm-editor')).toHaveCount(0);
    expect(
      (await readLibrary(page)).imported.find((doc) => doc.name === 'Left.md')
        ?.draft,
    ).toBe(draft);
    await visual.press('Control+z');
    await expect(visual).not.toContainText('RETAINED');
  } finally {
    release();
  }
});
