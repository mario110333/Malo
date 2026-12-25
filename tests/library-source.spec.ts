import { test, expect } from '@playwright/test';
import { acceptLocalDocument, type ReaderDocument } from '../lib/documents';
import { documentSourceLabel, documentSourceLabels, documentSourcePath } from '../lib/document-source';
import { readLibrary } from './support/storage';

const t = (key: string) => key;
const doc = (id: string, filePath?: string, extra: Partial<ReaderDocument> = {}): ReaderDocument => ({
  id, name: 'README.md', content: `# ${id}`, origin: '本地导入', addedAt: 1, filePath, ...extra,
});

test('same-name sources use the shortest distinct parent and retain absolute roots when needed', () => {
  const docs = [doc('a', 'C:\\甲\\项目\\README.md'), doc('b', 'C:\\乙\\项目\\README.md'), doc('c', 'D:\\其他\\README.md')];
  const labels = documentSourceLabels(docs, t);
  expect(labels.get('a')).toBe('甲/项目');
  expect(labels.get('b')).toBe('乙/项目');
  expect(labels.get('c')).toBe('其他');
  const roots = [doc('c-root', 'C:\\README.md'), doc('d-root', 'D:\\README.md')];
  expect(documentSourceLabel(roots[0], roots, t)).toBe('C:/');
  expect(documentSourceLabel(roots[1], roots, t)).toBe('D:/');
  const network = [doc('net-a', '\\\\server-a\\share\\README.md'), doc('net-b', '\\\\server-b\\share\\README.md')];
  expect(documentSourceLabel(network[0], network, t)).toBe('//server-a/share');
  expect(documentSourceLabel(network[1], network, t)).toBe('//server-b/share');
});

test('copies and built-in contents never imply a live link from an imported path', () => {
  const copy = doc('copy', undefined, { importedPath: 'D:/原文/README.md', sourceKind: 'imported' });
  const builtin = doc('builtin', undefined, { origin: '内置', sourceKind: 'built-in' });
  const legacy = doc('legacy', undefined, { assetRoot: 'D:/原文' });
  expect(documentSourcePath(copy)).toBeUndefined();
  expect(documentSourceLabel(copy, [copy, builtin, legacy], t)).toBe('独立副本');
  expect(documentSourceLabel(builtin, [copy, builtin, legacy], t)).toBe('内置内容');
  expect(documentSourcePath(legacy)).toBe('D:/原文/README.md');
  expect(documentSourceLabel(legacy, [copy, builtin, legacy], t)).toBe('原文');
});

test('display aliases and Windows case variations are disambiguated without changing IDs or drafts', () => {
  const docs = [
    doc('a', 'D:/甲/notes.md', { name: 'notes.md', displayName: '学习', draft: '# 我的草稿' }),
    doc('b', 'D:/乙/README.md', { displayName: '学习' }),
    doc('c', 'd:/甲/NOTES.md', { name: 'NOTES.md', displayName: '学习', draft: '# 另一份草稿' }),
  ];
  const before = JSON.stringify(docs);
  expect([...documentSourceLabels(docs, t).values()]).toEqual(['甲', '乙', '甲']);
  expect(JSON.stringify(docs)).toBe(before);
  expect(docs.map(item => item.id)).toEqual(['a', 'b', 'c']);
});

test('same-name copy and native files keep separate identities while a changed reopen preserves its draft', () => {
  const copy = doc('copy', undefined, { draft: '# 副本草稿' });
  const a = acceptLocalDocument([copy], { name: 'README.md', content: '# 相同内容', filePath: 'D:/甲/README.md' }, 'a', 10);
  const b = acceptLocalDocument(a.documents, { name: 'README.md', content: '# 相同内容', filePath: 'D:/乙/README.md' }, 'b', 20);
  const withDraft = b.documents.map(item => item.id === 'a' ? { ...item, draft: '# 本机修改' } : item);
  const reopen = acceptLocalDocument(withDraft, { name: 'README.md', content: '# 外部更新', filePath: 'd:\\甲\\README.md' }, 'unused', 30);
  expect(reopen.documents.map(item => item.id)).toEqual(['copy', 'a', 'b']);
  expect(reopen.document.id).toBe('a');
  expect(reopen.document.content).toBe('# 相同内容');
  expect(reopen.document.draft).toBe('# 本机修改');
  expect(documentSourceLabel(copy, reopen.documents, t)).toBe('独立副本');
});

test('library and recent switcher expose same-name sources and opening retains the original records', async ({ page }) => {
  const docs = [
    doc('a', 'D:/甲/项目/README.md', { content: '# 甲', lastOpened: 300, draft: '# 甲草稿' }),
    doc('b', 'D:/乙/项目/README.md', { content: '# 乙', lastOpened: 200 }),
    doc('copy', undefined, { content: '# 副本', addedAt: 400 }),
  ];
  await page.addInitScript(docs => localStorage.setItem('luna-md-reader-v1', JSON.stringify({
    imported: docs, activeId: 'a',
    workspace: { folders: [], roots: [], expanded: ['library', 'local'], sort: 'import', excludedPaths: [] },
  })), docs);
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  if (!await page.locator('[data-row-key="d:b"]').isVisible()) await page.locator('#library-trigger').click();
  await expect(page.locator('[data-row-key="d:a"] .library-source')).toHaveText('甲/项目');
  await expect(page.locator('[data-row-key="d:b"] .library-source')).toHaveText('乙/项目');
  await expect(page.locator('[data-row-key="d:copy"] .library-source')).toHaveText('独立副本');
  await expect(page.locator('[data-row-key="d:a"] .doc-open')).toHaveAttribute('title', 'D:/甲/项目/README.md');
  await page.locator('#library-trigger').click();
  await page.locator('.document-switcher').getByRole('button', { name: '切换文档', exact: true }).click();
  const items = page.locator('#document-library .doc-card');
  await expect(items.locator('.library-source')).toHaveText(['甲/项目', '乙/项目']);
  await expect(items.filter({ hasText: '独立副本' })).toHaveCount(0);
  await items.filter({ hasText: '乙/项目' }).click();
  await expect(page.locator('.document-switcher > .action-menu > button')).toContainText('乙/项目');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  const saved = await readLibrary(page);
  expect(saved.imported.map(item => item.id)).toEqual(['a', 'b', 'copy']);
  expect(saved.imported.find(item => item.id === 'a')?.draft).toBe('# 甲草稿');
  expect(saved.imported.find(item => item.id === 'copy')?.filePath).toBeUndefined();
});
