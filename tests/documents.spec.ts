import { test, expect } from '@playwright/test';
import { readLibrary } from './support/storage';
import { acceptLocalDocument, type ReaderDocument } from '../lib/documents';

test('same native path retains identity after edits and different paths remain distinct', () => {
  const first = acceptLocalDocument(
    [],
    {
      name: 'notes.md',
      content: '# Original',
      filePath: 'D:\\One\\notes.md',
      fileVersion: 'a'.repeat(64),
      encoding: 'utf-8-bom',
      lineEnding: 'lf',
      fileKind: 'markdown',
    },
    'first',
    10,
  );
  const edited = acceptLocalDocument(
    first.documents,
    {
      name: 'notes.md',
      content: '# Changed',
      filePath: 'd:/one/notes.md',
    },
    'unused',
    20,
  );
  expect(edited.document.id).toBe('first');
  expect(edited.document.addedAt).toBe(10);
  expect(edited.documents).toHaveLength(1);
  const another = acceptLocalDocument(
    edited.documents,
    {
      name: 'notes.md',
      content: '# Changed',
      filePath: 'D:\\Two\\notes.md',
    },
    'second',
    30,
  );
  expect(another.documents).toHaveLength(2);
  expect(another.document.id).toBe('second');
});

test('legacy local identity survives while a pathless import stays separate', () => {
  const legacy: ReaderDocument = {
    id: 'old-bookmark-target',
    name: '研究.md',
    content: 'old',
    origin: '本地导入',
    addedAt: 123,
    assetRoot: '\\\\server\\share\\papers',
  };
  const result = acceptLocalDocument(
    [legacy],
    {
      name: '研究.md',
      content: 'new',
      filePath: '\\\\SERVER\\share\\papers\\研究.md',
    },
    'unused',
    999,
  );
  expect(result.document.id).toBe(legacy.id);
  expect(result.document.assetRoot).toBe(legacy.assetRoot);
  expect(result.documents).toHaveLength(1);
  const imported = acceptLocalDocument(
    [{ ...legacy, assetRoot: undefined }],
    {
      name: '研究.md',
      content: 'old',
      filePath: 'D:\\研究.md',
    },
    'native',
    999,
  );
  expect(imported.documents).toHaveLength(2);
});

test('native reopen preserves persisted bookmarks and positions across reload', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const key = 'luna-md-reader-v1';
    if (!localStorage.getItem(key))
      localStorage.setItem(
        key,
        JSON.stringify({
          imported: [
            {
              id: 'legacy',
              name: 'notes.md',
              content: '# Old',
              origin: '本地导入',
              addedAt: 1,
              assetRoot: 'D:\\One',
            },
          ],
          activeId: 'legacy',
          positions: { legacy: { scrollTop: 0, percent: 0, updatedAt: 42 } },
          marks: [
            {
              id: 'bookmark',
              documentId: 'legacy',
              heading: 'Old',
              scrollTop: 0,
              percent: 0,
              note: 'Keep this note',
              createdAt: 1,
            },
          ],
        }),
      );
    const listeners = new Set<(event: { data: unknown }) => void>();
    Object.assign(window, {
      chrome: {
        webview: {
          postMessage: () => {},
          addEventListener: (
            _: string,
            callback: (event: { data: unknown }) => void,
          ) => {
            listeners.add(callback);
            Object.assign(window, {
              __openNative: (data: unknown) => listeners.forEach(listener => listener({ data })),
            });
          },
          removeEventListener: (_: string, callback: (event: { data: unknown }) => void) => listeners.delete(callback),
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('article h1')).toHaveText('Old');
  await page.evaluate(() => {
    (
      window as unknown as { __openNative: (data: unknown) => void }
    ).__openNative({
      type: 'open-document',
      name: 'notes.md',
      content: '# Edited',
      assetRoot: 'D:\\One',
      filePath: 'D:\\One\\notes.md',
      fileVersion: 'a'.repeat(64),
      encoding: 'utf-8-bom',
      lineEnding: 'lf',
      fileKind: 'markdown',
    });
  });
  await expect(page.locator('article h1')).toHaveText('Edited');
  await expect
    .poll(async () => (await readLibrary(page)).imported[0].filePath)
    .toBe('D:\\One\\notes.md');
  await page.reload();
  await expect(page.locator('article h1')).toHaveText('Edited');
  const saved = await readLibrary(page);
  expect(saved.imported).toHaveLength(1);
  expect(saved.imported[0]).toMatchObject({ fileVersion: 'a'.repeat(64), encoding: 'utf-8-bom', lineEnding: 'lf', fileKind: 'markdown' });
  expect(saved.activeId).toBe('legacy');
  expect(saved.marks![0].note).toBe('Keep this note');
  expect(saved.marks![0].documentId).toBe('legacy');
  expect(saved.positions!.legacy).toBeDefined();
});
