import { test, expect } from '@playwright/test';
import { renderDocument } from '../lib/markdown';
const source = `---
title: "<script>alert(1)</script>"
---
# Extended

- [x] Finished
- [ ] Pending

> [!NOTE]
> A useful **note**.

Footnote[^one].

[^one]: A footnote with $x^2$.

~~~javascript
const value = '<img src=x onerror=alert(1)>';
~~~

~~~unknown-language
<unsafe>
~~~

~~~mermaid
flowchart LR
  A[开始] --> B[完成]
~~~

~~~mermaid
invalid diagram source
~~~

## After diagrams
The rest of the document remains readable.
`;

test('extensions preserve math and escape source while rendering supported syntax', () => {
  const result = renderDocument(source);
  expect(result.toc.map(item => item.title)).toEqual(['Extended', 'After diagrams']);
  expect(result.html).toContain('class="front-matter"');
  expect(result.html).toContain('class="hljs-keyword"');
  expect(result.html).toContain('&lt;unsafe&gt;');
  expect(result.html).toContain('footnote-ref');
  expect(result.html).toContain('footnote-backref');
  expect(result.html).toContain('katex');
  expect(result.html).toContain('markdown-alert-note');
  expect(result.html.match(/class="task-checkbox"/g)).toHaveLength(2);
  expect(result.html).not.toContain('<script>');
  expect(result.html).not.toContain('<img src=x');
});

test('diagrams render in a script-disabled frame, invalid diagrams keep source, and footnotes return', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles({ name: 'extended.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  await expect(page.locator('.task-checkbox').first()).toBeChecked();
  await expect(page.locator('.task-checkbox').last()).not.toBeChecked();
  await expect(page.locator('.task-checkbox').first()).toBeDisabled();
  await expect(page.locator('.front-matter summary')).toHaveText('文档元数据');
  await page.locator('.mermaid-block').first().scrollIntoViewIfNeeded();
  await expect(page.locator('.mermaid-block').first()).toHaveAttribute('data-diagram-state', 'ready');
  await expect(page.locator('.mermaid-block iframe')).toHaveAttribute('sandbox', '');
  await expect(page.frameLocator('.mermaid-block iframe').locator('svg')).toBeVisible();
  await page.locator('.mermaid-block').last().scrollIntoViewIfNeeded();
  await expect(page.locator('.mermaid-block').last()).toHaveAttribute('data-diagram-state', 'error');
  await expect(page.locator('.mermaid-block').last().locator('details')).toHaveAttribute('open', '');
  await expect(page.locator('article h2')).toHaveText('After diagrams');
  const url = page.url();
  await page.locator('.footnote-ref a').click();
  await expect(page.locator('.footnote-backref')).toBeInViewport();
  await page.locator('.footnote-backref').click();
  await expect(page.locator('.footnote-ref')).toBeInViewport();
  expect(page.url()).toBe(url);
  await page.screenshot({ path: 'work/markdown-extensions.png' });
});

test('relative document links preserve the app and report missing targets', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-storage-state]')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('input[type=file]').setInputFiles([
    { name: 'first.md', mimeType: 'text/markdown', buffer: Buffer.from('# First\n\n[Target](second.md#target)\n\n[Missing](missing.md)') },
    { name: 'second.md', mimeType: 'text/markdown', buffer: Buffer.from('# Second\n\n## Target\nDone') },
  ]);
  await page.locator('.doc-open[title="first.md"]').click();
  const url = page.url();
  await page.locator('article').getByRole('link', { name: 'Target' }).click();
  await expect(page.locator('article h1')).toHaveText('Second');
  await expect(page.locator('#target')).toBeInViewport();
  expect(page.url()).toBe(url);
  await page.locator('.doc-open[title="first.md"]').click();
  await page.locator('article').getByRole('link', { name: 'Missing' }).click();
  await expect(page.getByRole('alert')).toContainText('请先导入');
  await expect(page.locator('article h1')).toHaveText('First');
});
