import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';

const require = createRequire(import.meta.url);
const JSZip = require(require.resolve('jszip', { paths: [path.dirname(require.resolve('docx'))] }));
const evidence = path.resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-10-26-md-docx');
const source = `# 办公交付 Word\n\n正文**加粗**与*斜体*，中文 English。行内公式 $x_i^2$，链接[示例](https://example.com)及[本节](#办公交付-word)。脚注[^note]。\n\n1. 编号一\n2. 编号二\n   - 嵌套项目\n\n- [x] 已完成\n- [ ] 未完成\n\n> 引用文字\n\n| 项目 | 结果 |\n|---|---|\n| 中文 | 可编辑 |\n| 第二行 | 保留 |\n\n![蓝色图片](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQMjn7HwADggITbX1ibAAAAABJRU5ErkJggg==)\n\n图1：来源正确的图片。\n\n\`\`\`js\nfunction hello() {\n  return 42;\n}\n\`\`\`\n\n$$\\frac{1}{3}+\\sqrt{x}+\\sqrt[3]{y}$$\n\n$$\\sum_{i=1}^{n}i^2$$\n\n$$\\int_0^1 x^2 dx$$\n\n$$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$$\n\n$$f(x)=\\begin{cases}x^2 & x>0\\\\0 & x\\le0\\end{cases}$$\n\n\`\`\`mermaid\nflowchart LR\n A[开始] --> B[完成]\n\`\`\`\n\n[^note]: 真实脚注内容，保留**格式**。\n`;

test('browser-imported TXT keeps literal syntax through actual DOCX preview and download', async ({ page }) => {
  const content = '# Literal heading\n**literal** $x^2$\n![not an image](missing.png)\n<script>keep literal</script>\nhttps://literal.invalid/';
  await page.goto('/'); await expect(page.locator('main')).toHaveAttribute('data-storage-state', 'saved');
  await page.locator('[data-open-files]').setInputFiles({ name: '字面内容.TXT', mimeType: 'text/plain', buffer: Buffer.from(content) });
  await expect.poll(async () => (await readLibrary(page)).imported.some(doc => doc.name === '字面内容.TXT')).toBe(true);
  const before = (await readLibrary(page)).imported.find(doc => doc.name === '字面内容.TXT')!;
  expect(before.fileKind).toBeUndefined();
  await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('docx');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('实际DOCX已读取');
  const preview = page.frameLocator('iframe[title="实际DOCX内容"]');
  await expect(preview.locator('body')).toContainText('**literal** $x^2$');
  await expect(preview.locator('body')).toContainText('![not an image](missing.png)');
  await expect(preview.locator('math, img, script')).toHaveCount(0);
  const hash = await page.locator('[data-docx-hash]').getAttribute('data-docx-hash');
  const pending = page.waitForEvent('download'); await page.getByRole('button', { name: '导出 Word', exact: true }).click();
  const downloaded = await pending, output = path.resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-11-13-epub-output','literal.docx');
  await downloaded.saveAs(output); const bytes = await fs.readFile(output), crypto = await import('node:crypto');
  expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(hash);
  const zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
  expect(xml).toContain('# Literal heading'); expect(xml).toContain('**literal** $x^2$');
  expect(xml).toContain('![not an image](missing.png)'); expect(xml).toContain('&lt;script&gt;keep literal&lt;/script&gt;');
  expect(xml).not.toMatch(/<m:oMath\b|<w:drawing\b|<w:hyperlink\b/);
  const after = (await readLibrary(page)).imported.find(doc => doc.id === before.id)!;
  expect(after.content).toBe(before.content); expect(after.draft).toBe(before.draft); expect(after.fileKind).toBe(before.fileKind);
  await fs.writeFile(path.resolve(process.env.MALO_TEST_EVIDENCE ?? 'output/2026-11-13-epub-output','literal-docx-artifact.json'), JSON.stringify({ sha256: hash, bytes: bytes.length,
    actualImportWithoutFileKind: true, literalContentPreserved: true, samePreviewAndDownload: true, libraryUnchanged: true, nativeWord: 'not-tested' }, null, 2));
});

test('formal MD creates editable DOCX, previews actual bytes and downloads the same artifact', async ({ page }) => {
  await fs.mkdir(evidence, { recursive: true });
  await page.goto('/');
  await page.locator('[data-open-files]').setInputFiles({ name: '办公交付.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  await clickAction(page, '导出');
  await page.getByLabel('导出格式', { exact: true }).selectOption('docx');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('实际DOCX已读取', { timeout: 45000 });
  const preview = page.locator('[data-docx-hash]'), hash = await preview.getAttribute('data-docx-hash');
  await expect(page.frameLocator('iframe[title="实际DOCX内容"]').locator('body')).toContainText('编号一');
  await expect(page.frameLocator('iframe[title="实际DOCX内容"]').locator('body')).toContainText('真实脚注内容');
  await expect(page.frameLocator('iframe[title="实际DOCX内容"]').locator('math')).toHaveCount(6);
  await expect(page.frameLocator('iframe[title="实际DOCX内容"]').locator('math').first()).toContainText('xi2');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 Word', exact: true }).click();
  const download = await downloading, output = path.join(evidence, 'formal-md.docx'); await download.saveAs(output);
  const bytes = await fs.readFile(output), crypto = await import('node:crypto');
  expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(hash);
  const zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
  expect(xml).toContain('w:numPr'); expect(xml).toContain('w:tbl'); expect(xml).toContain('w:bookmarkStart'); expect(xml).toContain('m:oMath'); expect(xml).toContain('m:f'); expect(xml).toContain('m:rad'); expect(xml).toContain('m:nary'); expect(xml).toContain('m:m>'); expect(xml).toContain('编号一'); expect(xml).toContain('嵌套项目'); expect(xml).toContain('return 42;');
  expect(await zip.file('word/footnotes.xml').async('string')).toContain('真实脚注内容');
  expect(Object.keys(zip.files).filter(name => /word\/media\/.*\.png$/.test(name)).length).toBe(2);
  await page.screenshot({ path: path.join(evidence, 'formal-wide.png') });
  await page.getByRole('button',{name:'横向',exact:true}).click();
  await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await expect(preview).toHaveCount(0);
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state','new');
  await page.setViewportSize({ width: 480, height: 360 });
  await page.getByRole('button', { name: '参数', exact: true }).click();
  await page.screenshot({ path: path.join(evidence, 'formal-narrow-parameters.png') });
  expect(await page.locator('.export-dialog').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await fs.writeFile(path.join(evidence, 'formal-source.md'), source);
  await fs.writeFile(path.join(evidence, 'browser-artifact.json'), JSON.stringify({ hash, bytes: bytes.length, samePreviewAndDownload: true }, null, 2));
});

test('pathless relative images and unsupported formulas block DOCX without changing the source', async ({ page }) => {
  await page.goto('/');
  const content = '# 保留原稿\n\n![同名图片](blue.svg)';
  await page.route('**/blue.svg', route => route.abort());
  await page.locator('[data-open-files]').setInputFiles({ name: '缺少来源.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
  await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('docx');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.missing-resources')).toContainText('blue.svg');
  await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('.markdown-body').first()).toContainText('保留原稿');
  await page.locator('[data-open-files]').setInputFiles({ name: '不支持公式.md', mimeType: 'text/markdown', buffer: Buffer.from('# 公式\n\n$$\\overbrace{x+y}^{n}$$') });
  await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('docx');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('无法转换为可编辑Word公式');
  await expect(page.getByRole('button', { name: '返回修复', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '返回修复', exact: true }).click();
  await expect(page.locator('.export-repair-notice')).toContainText('已定位到源码第3行');
  const editor = page.locator('.cm-content[contenteditable=true]'); await editor.click(); await editor.press('Control+A'); await page.keyboard.insertText('# 公式\n\n$$\\frac{1}{3}$$');
  await page.locator('.export-repair-notice').getByRole('button', { name: '返回导出', exact: true }).click();
  await expect(page.getByLabel('导出格式', { exact: true })).toHaveValue('docx');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('实际DOCX已读取');
});

test('DOCX resolves draft images against their actual origin and never fetches a pathless namesake', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async modulePath => {
    const { generateDocx } = await import(modulePath);
    const requests: { path: string; link: string }[] = [], resources: string[] = [];
    const listeners = new Set<(event: MessageEvent) => void>();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#1234cd"/></svg>';
    const bridge = { addEventListener: (_: string, listener: (event: MessageEvent) => void) => { listeners.add(listener); }, removeEventListener: (_: string, listener: (event: MessageEvent) => void) => { listeners.delete(listener); }, postMessage: (wire: string) => {
      const request = JSON.parse(wire.slice(5)); requests.push({ path: request.path, link: request.link });
      for (const listener of listeners) listener(new MessageEvent('message', { data: { type: 'file-result', requestId: request.requestId, ok: true, result: { content: '', dataUrl: 'data:image/svg+xml;base64,' + btoa(svg) } } }));
    } };
    const doc = { id: 'origin-case', name: 'draft.md', content: '# Saved', draft: '# Draft\n\n![image](blue.svg)', origin: '本地导入', addedAt: 0, filePath: 'D:/new/draft.md', assetRoot: 'D:/new', association: { schema: 1, generation: 'new', draftSource: { id: 'old', generation: 'old', filePath: 'D:/old/draft.md', assetRoot: 'D:/old', unknown: [] } } };
    const artifact = await generateDocx(doc, { paper: 'A4', margin: 18, ignoreMissing: false, fontSize: 11 }, bridge, { onResource: async (_kind: string, source: string) => { resources.push(source); } });
    let pathless = false;
    try { await generateDocx({ id: 'pathless', name: 'a.md', content: '![image](blue.svg)', origin: '本地导入', addedAt: 0 }, { paper: 'A4', margin: 18, ignoreMissing: false, fontSize: 11 }); }
    catch (error) { pathless = error instanceof Error && error.name === 'MissingExportResources'; }
    return { requests, resources, bytes: artifact.byteLength, pathless };
  }, '/@fs/' + path.resolve('lib/document-docx.ts').replaceAll('\\', '/'));
  expect(result.requests).toEqual([{ path: 'D:/old/draft.md', link: 'https://moon-file.local/image?path=D%3A%2Fold%2Fblue.svg' }]);
  expect(result.resources).toEqual(['https://moon-file.local/image?path=D%3A%2Fold%2Fblue.svg']);
  expect(result.bytes).toBeGreaterThan(1000); expect(result.pathless).toBe(true);
});

test('TXT retains literal syntax and long Word tables keep headers and all rows', async ({ page }) => {
  await fs.mkdir(evidence, { recursive: true }); await page.goto('/');
  const artifacts = await page.evaluate(async modulePath => {
    const { generateDocx } = await import(modulePath);
    const sources = { text: '# Literal heading\n1. Literal list\n$x^2$ stays text', long: '# 跨页表\n\n| 行号 | 内容 |\n|---|---|\n' + Array.from({ length: 80 }, (_, index) => `| ${index + 1} | 第${index + 1}行：跨页内容与中文 English |`).join('\n') + '\n\n```text\n' + 'long-code-'.repeat(50) + '\n```\n' };
    const output: Record<string, string> = {};
    for (const [key, content] of Object.entries(sources)) {
      const artifact = await generateDocx({ id: key, name: key + '.md', content, fileKind: key === 'text' ? 'text' : 'markdown', origin: '内置', addedAt: 0 }, { paper: 'A4', margin: 18, ignoreMissing: false, fontSize: 11, pageNumbers: true });
      output[key] = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result.split(',')[1]) : reject(new Error('invalid data URL')); reader.onerror = reject; reader.readAsDataURL(artifact.bytes); });
    }
    return output;
  }, '/@fs/' + path.resolve('lib/document-docx.ts').replaceAll('\\', '/'));
  for (const [key, encoded] of Object.entries(artifacts)) {
    const bytes = Buffer.from(encoded, 'base64'); await fs.writeFile(path.join(evidence, key + '.docx'), bytes);
    const zip = await JSZip.loadAsync(bytes), xml = await zip.file('word/document.xml').async('string');
    if (key === 'text') { expect(xml).toContain('# Literal heading'); expect(xml).toContain('$x^2$ stays text'); expect(xml).not.toContain('<m:oMath>'); expect(xml).not.toContain('<w:numPr>'); }
    else { expect(xml).toContain('w:tblHeader'); expect(xml.match(/<w:tr>/g)).toHaveLength(81); expect(xml).toContain('第80行'); }
  }
});

test('a failed Word preview retains its bytes, supports explicit acceptance and can retry', async ({ page }) => {
  await page.route('**/lib/docx-preview-math.ts*', route => route.fulfill({ contentType: 'text/javascript', body: 'export async function restoreDocxMath(){if(!window.docxPreviewRecovered)throw new Error("preview fixture unavailable");}' }));
  await page.goto('/');
  await page.locator('[data-open-files]').setInputFiles({ name: '预览恢复.md', mimeType: 'text/markdown', buffer: Buffer.from('# 可保留产物\n\n正文不变。') });
  await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('docx');
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('预览失败');
  const hash = await page.locator('[data-docx-hash]').getAttribute('data-docx-hash');
  await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeDisabled();
  await page.getByLabel('接受未预览状态，仍然导出这份DOCX').check();
  await expect(page.getByRole('button', { name: '导出 Word', exact: true })).toBeEnabled();
  const downloading = page.waitForEvent('download'); await page.getByRole('button', { name: '导出 Word', exact: true }).click();
  const download = await downloading, file = path.join(evidence, 'accepted-unpreviewed.docx'); await download.saveAs(file);
  const crypto = await import('node:crypto'); expect(crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')).toBe(hash);
  await page.evaluate(() => { Object.assign(window, { docxPreviewRecovered: true }); });
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('.export-result')).toContainText('实际DOCX已读取');
  expect(await page.locator('[data-docx-hash]').getAttribute('data-docx-hash')).toBe(hash);
  await page.getByLabel('导出格式', { exact: true }).selectOption('html'); await page.getByLabel('导出格式', { exact: true }).selectOption('docx');
  await expect(page.locator('.export-document')).toHaveAttribute('data-export-state', 'prepared');
});

test('cancelling Word preparation discards a late image without changing the source', async ({ page }) => {
  // Export never follows a remote URL. Delay only the embedded image in this
  // private page, and let its real bytes arrive even after AbortController fires.
  const url = source.match(/data:image\/png;base64,[^)]+/)![0];
  const content = '# 保留内容\n\n![held](' + url + ')';
  await page.goto('/');
  await page.locator('[data-open-files]').setInputFiles({ name: '取消准备.md', mimeType: 'text/markdown', buffer: Buffer.from(content) });
  await clickAction(page, '导出'); await page.getByLabel('导出格式', { exact: true }).selectOption('docx');
  await page.evaluate(image=>{
    const fetchBytes = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (input !== image) return fetchBytes(input,init);
      const bytes = await fetchBytes(image);
      const host=document.documentElement;
      await new Promise<void>(resolve => {
        window.addEventListener('deliver-test-image',()=>resolve(),{once:true});
        init?.signal?.addEventListener('abort',()=>{host.dataset.imageState='aborted';},{once:true});
        host.dataset.imageState='waiting';
      });
      host.dataset.imageState='delivered';
      return bytes;
    };
  },url);
  await page.getByRole('button', { name: '更新预览', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-image-state','waiting');
  await page.getByRole('button', { name: '取消准备', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-image-state','aborted');
  await page.evaluate(()=>window.dispatchEvent(new Event('deliver-test-image')));
  await expect(page.locator('html')).toHaveAttribute('data-image-state','delivered');
  await expect(page.locator('.export-result')).toContainText('已取消导出');
  await expect(page.locator('[data-docx-hash]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: '保留内容', exact: true })).toBeVisible();
  const doc = (await readLibrary(page)).imported.find(item=>item.name==='取消准备.md');
  expect(doc?.draft ?? doc?.content).toBe(content);
});
