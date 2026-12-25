import { test, expect } from '@playwright/test';
import { resolveTheme } from '../lib/themes';
import { resolve } from 'node:path';
import type * as HtmlIntake from '../lib/html-intake';
import type * as HtmlContent from '../lib/html-reader-content';

declare global {
  interface Window {
    htmlHarness: { intake: typeof HtmlIntake; content: typeof HtmlContent; render: (session: HtmlIntake.HtmlReaderSession, position?: HtmlContent.HtmlReadingPosition) => void };
    htmlExecuted?: boolean;
  }
}
const harnessUrl = '/@fs/' + resolve('tests/support/html-intake-harness.tsx').replace(/\\/g, '/');
test.beforeEach(async ({ page }) => {
  await page.route('**/__html-intake__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>HTML intake test</title><div id="root" style="height:640px"></div>' }));
  await page.goto('/__html-intake__');
  await page.evaluate(async url => { const harness = await import(/* @vite-ignore */ url) as typeof import('./support/html-intake-harness'); harness.mountHtmlIntakeHarness(); }, harnessUrl);
  await page.waitForFunction(() => !!window.htmlHarness);
});

test('hostile HTML preserves readable structure without scripts, styles, active objects or remote requests', async ({ page }) => {
  const external: string[] = [];
  await page.route('**/*', route => { const url = new URL(route.request().url()); if (!['127.0.0.1', 'localhost'].includes(url.hostname)) { external.push(url.href); return route.abort(); } return route.continue(); });
  const result = await page.evaluate(async () => {
    const { intake } = window.htmlHarness;
    const source = `<html><head><title>Local article</title><meta http-equiv="refresh" content="0;url=https://invalid.test/refresh"><style>@import 'https://invalid.test/css';body{display:none}</style></head><body onload="window.htmlExecuted=true"><h1 id="intro">中文资料</h1><p onclick="window.htmlExecuted=true">Readable <strong>bold</strong> text 😀</p><a href="#intro">Back</a><a href="javascript:window.htmlExecuted=true">Danger</a><img src="https://invalid.test/pixel" onerror="window.htmlExecuted=true"><iframe src="https://invalid.test/frame"></iframe><object data="https://invalid.test/object"></object><script>window.htmlExecuted=true</script><svg><a href="javascript:alert(1)">SVG</a></svg><math><mfrac><mi>x</mi><mn>2</mn></mfrac><annotation-xml encoding="text/html"><img src=x onerror="window.htmlExecuted=true"></annotation-xml></math><table><tr><th>A</th><td>42</td></tr></table></body></html>`;
    const imported = await intake.createHtmlIntake(new Blob([source]), { sourceId: 'html-a', resourceId: 'original-a', name: 'article.html' });
    const root = document.createElement('article'); document.body.append(root);
    const release = intake.mountHtmlContent(root, imported.session);
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const response = { executed: !!window.htmlExecuted, active: root.querySelectorAll('script,style,iframe,object,svg,[onclick],[onerror],[style],[class],[src]').length, text: imported.content, title: imported.title, math: !!root.querySelector('math mfrac'), table: root.querySelector('td')?.textContent, links: Array.from(root.querySelectorAll('a')).map(a => a.getAttribute('href')), codes: imported.session.content.diagnostics.map(d => d.code) };
    release(); root.remove(); return response;
  });
  expect(result.executed).toBe(false); expect(result.active).toBe(0); expect(external).toEqual([]);
  expect(result.text).toContain('Readable bold text 😀'); expect(result.table).toBe('42'); expect(result.math).toBe(true); expect(result.title).toBe('Local article');
  expect(result.links[0]).toMatch(/^#malo-html-/); expect(result.links[1]).toBeNull();
  expect(result.codes).toEqual(expect.arrayContaining(['active-content-removed', 'style-removed', 'external-link-blocked', 'resource-blocked']));
});

test('BOM, declared legacy encoding and fragments decode explicitly; traversal and ambiguous resource paths are rejected', async ({ page }) => {
  const result = await page.evaluate(() => {
    const { decodeHtmlBytes, htmlResourcePath, parseSafeHtml } = window.htmlHarness.content;
    const unicode = '<p>中文 😀</p>', bytes = new Uint8Array(2 + unicode.length * 2); bytes[0] = 255; bytes[1] = 254;
    const view = new DataView(bytes.buffer); for (let i = 0; i < unicode.length; i++) view.setUint16(2 + i * 2, unicode.charCodeAt(i), true);
    const legacy = new Uint8Array([...new TextEncoder().encode('<meta charset="gb18030"><p>'), 0xd6, 0xd0, 0xce, 0xc4, ...new TextEncoder().encode('</p>')]);
    const decoy = decodeHtmlBytes(new TextEncoder().encode('<script>"<meta charset=gb18030>"</script><meta data-charset="gb18030" charset="utf-8"><p>中文</p>'));
    const metadata = parseSafeHtml('<!doctype html><!-- metadata --><html lang="ar" dir="rtl" onload="alert(1)"><p lang="en">English</p></html>');
    return { utf16: decodeHtmlBytes(bytes).html, legacy: parseSafeHtml(decodeHtmlBytes(legacy).html).text, decoy: decoy.encoding, language: metadata.language, direction: metadata.direction, fragment: parseSafeHtml('first <b>second</b>').text, paths: ['../x.png', '%2e%2e/x.png', '%252e%252e/x.png', '%2fetc/x.png', 'C:/x.png', '//remote/x', 'file:///x', 'x\\y.png', 'a//b.png', 'assets/a%20b.png', './a.png'].map(htmlResourcePath) };
  });
  expect(result.utf16).toBe('<p>中文 😀</p>'); expect(result.legacy).toContain('中文'); expect(result.decoy).toBe('utf-8'); expect(result.language).toBe('ar'); expect(result.direction).toBe('rtl'); expect(result.fragment).toBe('first second');
  expect(result.paths).toEqual([null, null, null, null, null, null, null, null, null, 'assets/a b.png', 'a.png']);
});

test('authorized raster resources survive byte-checked reopen and each view releases its own URLs', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { intake } = window.htmlHarness;
    const canvas = document.createElement('canvas'); canvas.width = 12; canvas.height = 8;
    const png = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), 'image/png'));
    const imported = await intake.createHtmlIntake(new Blob(['<h1>Images</h1><img src="assets/pic%20one.png" alt="Sample"><img src="missing.png" alt="Missing">']), { sourceId: 'images', resourceId: 'original-images', name: 'images.html', selectedResources: [{ path: 'assets/pic one.png', bytes: png }] });
    const reopened = await intake.reopenHtml(structuredClone(imported.formatSource), imported.resources);
    const root = document.createElement('article'); document.body.append(root);
    const revoked: string[] = []; const revoke = URL.revokeObjectURL.bind(URL); URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };
    const release = intake.mountHtmlContent(root, reopened);
    const image = root.querySelector('img')!; await image.decode();
    const response = { equal: reopened.content.text === imported.content, imageCount: reopened.images.size, manifest: imported.formatSource.resources.map(r => r.path), width: image.naturalWidth, missing: reopened.content.diagnostics.filter(d => d.code === 'resource-missing').map(d => d.path), url: image.src, revoked: 0, children: -1 };
    release(); release(); response.revoked = revoked.length; response.children = root.childNodes.length; URL.revokeObjectURL = revoke; root.remove();
    const corrupted = imported.resources.map(resource => resource.role === 'owned' ? { ...resource, bytes: new Blob(['forged image']) } : resource);
    let changedResourceRejected = false; try { await intake.reopenHtml(imported.formatSource, corrupted); } catch { changedResourceRejected = true; }
    return { ...response, changedResourceRejected };
  });
  expect(result.equal).toBe(true); expect(result.imageCount).toBe(1); expect(result.manifest).toEqual(['assets/pic one.png']); expect(result.width).toBe(12); expect(result.missing).toEqual(['missing.png']); expect(result.url).toMatch(/^blob:/); expect(result.revoked).toBe(1); expect(result.children).toBe(0); expect(result.changedResourceRejected).toBe(true);
});

test('UTF16 locations distinguish repeated quotes and map emoji, combining characters and cross-node selections', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { intake, content } = window.htmlHarness;
    const imported = await intake.createHtmlIntake(new Blob(['<h1>Chapter</h1><p>重复 😀 é <b>跨</b><i>节点</i></p><p>重复 😀 é 跨节点</p>']), { sourceId: 'positions', resourceId: 'original-positions', name: 'positions.html' });
    const root = document.createElement('article'); document.body.append(root); const release = intake.mountHtmlContent(root, imported.session);
    const second = imported.content.lastIndexOf('重复'), position = content.htmlReadingPosition(imported.session.content, imported.formatSource.source.byteVersion, second);
    const from = imported.content.indexOf('😀'), to = imported.content.indexOf('节点') + 2;
    const range = content.htmlTextRange(root, imported.session.content, from, to)!;
    const selected = content.htmlRangeOffsets(root, imported.session.content, range);
    let splitRejected = false; try { content.htmlReadingPosition(imported.session.content, imported.formatSource.source.byteVersion, from + 1); } catch { splitRejected = true; }
    const response = { selected, visible: range.toString(), quote: imported.content.slice(from, to), splitRejected, invalidRange: content.htmlTextRange(root, imported.session.content, from + 1, to) === null, second, resolved: content.resolveHtmlPosition(imported.session.content, imported.formatSource.source.byteVersion, position), stale: content.resolveHtmlPosition(imported.session.content, '0'.repeat(64), position), mismatch: content.resolveHtmlPosition(imported.session.content, imported.formatSource.source.byteVersion, { ...position, utf16Offset: 0 }) };
    release(); root.remove(); return response;
  });
  expect(result.selected).toEqual({ from: expect.any(Number), to: expect.any(Number), quote: result.quote }); expect(result.visible).toBe(result.quote); expect(result.splitRejected).toBe(true); expect(result.invalidRange).toBe(true); expect(result.resolved).toBe(result.second); expect(result.stale).toBeNull(); expect(result.mismatch).toBeNull();
});

test('reopen rejects changed original/resource bytes, parser drift and cancelled operations', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { intake } = window.htmlHarness;
    const imported = await intake.createHtmlIntake(new Blob(['<p>Saved original</p>']), { sourceId: 'saved', resourceId: 'saved-original', name: 'saved.html' });
    const attempt = async (work: () => Promise<unknown>) => { try { await work(); return 'unexpected-success'; } catch (error) { return error instanceof Error ? error.message : String(error); } };
    const changed = await attempt(() => intake.reopenHtml(imported.formatSource, [{ ...imported.resources[0], bytes: new Blob(['<p>Changed source</p>']) }]));
    const parser = await attempt(() => intake.reopenHtml({ ...imported.formatSource, parserVersion: 'unknown-parser' }, imported.resources));
    const abort = new AbortController(); abort.abort();
    const cancelled = await attempt(() => intake.createHtmlIntake(new Blob(['<p>Cancelled</p>']), { sourceId: 'cancelled', resourceId: 'cancelled-original', name: 'cancelled.html', signal: abort.signal }));
    const budget = await attempt(() => intake.createHtmlIntake(new Blob([new Uint8Array(8 * 1024 * 1024 + 1)]), { sourceId: 'oversize', resourceId: 'oversize-original', name: 'oversize.html' }));
    return { changed, parser, cancelled, budget };
  });
  expect(result.changed).toBe('html-source-changed'); expect(result.parser).toBe('html-parser-version-mismatch'); expect(result.cancelled).not.toBe('unexpected-success'); expect(result.budget).toBe('invalid-html-intake');
});

test('visible reader restores its own position and keeps narrow content and diagnostics readable for both current and legacy themes', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await page.evaluate(async () => {
    document.getElementById('root')!.style.height = '300px';
    const imported = await window.htmlHarness.intake.createHtmlIntake(new Blob(['<style>body{display:none}</style><h1>续读 HTML</h1>' + Array.from({ length: 80 }, (_, index) => `<p>第${index + 1}段 中文 English 😀 ${'可读内容 '.repeat(8)}</p>`).join('') + '<table><tr><td>' + 'wide'.repeat(80) + '</td></tr></table>']), { sourceId: 'view', resourceId: 'view-original', name: 'view.html' });
    const position = window.htmlHarness.content.htmlReadingPosition(imported.session.content, imported.formatSource.source.byteVersion, imported.content.indexOf('第40段'));
    window.htmlHarness.render(imported.session, position);
  });
  await expect(page.locator('.html-reader-body')).toContainText('第40段');
  await expect.poll(() => page.locator('.html-reader').evaluate(view => view.scrollTop)).toBeGreaterThan(100);
  for (const theme of ['light', 'dark', 'paper', 'ink'] as const) {
    const dark = theme === 'dark' || theme === 'ink';
    const foreground = dark ? 'rgb(212, 209, 203)' : 'rgb(44, 51, 50)';
    const background = dark ? 'rgb(28, 28, 29)' : 'rgb(255, 255, 255)';
    const state = await page.evaluate(theme => {
      document.documentElement.className = theme;
      const view = document.querySelector<HTMLElement>('.html-reader')!, notice = document.querySelector<HTMLElement>('.html-reader-notice')!;
      view.scrollTop = 0;
      return { color: getComputedStyle(view).color, background: getComputedStyle(view).backgroundColor, notice: getComputedStyle(notice).color, focus: getComputedStyle(view).getPropertyValue('--focus').trim(), overflow: document.documentElement.scrollWidth > window.innerWidth, content: view.textContent };
    }, 'theme-' + resolveTheme(theme, false, false));
    expect(state.color).toBe(foreground); expect(state.background).toBe(background); expect(state.notice).not.toBe(state.background); expect(state.focus).not.toBe(''); expect(state.overflow).toBe(false); expect(state.content).toContain('HTML 安全重排');
    await page.screenshot({ path: test.info().outputPath(`html-${theme}.png`) });
  }
});

test('portable HTML carries verified image bytes, has no application controls and refuses silent resource loss', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { intake } = window.htmlHarness;
    const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 10;
    const png = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), 'image/png'));
    const imported = await intake.createHtmlIntake(new Blob(['<title>Portable</title><h1 id="top">离线资料</h1><p>正文</p><img src="image.png" alt="离线图"><a href="#top">返回</a><script>window.htmlExecuted=true</script>']), { sourceId: 'portable', resourceId: 'portable-original', name: 'portable.html', selectedResources: [{ path: 'image.png', bytes: png }] });
    const portable = await intake.createPortableHtml(imported.session);
    const html = await portable.bytes.text();
    const incomplete = await intake.createHtmlIntake(new Blob(['<img src="missing.png" alt="缺图">']), { sourceId: 'missing', resourceId: 'missing-original', name: 'missing.html' });
    let lossBlocked = false; try { await intake.createPortableHtml(incomplete.session); } catch (error) { lossBlocked = error instanceof Error && error.message === 'html-portable-missing-resources'; }
    const accepted = await intake.createPortableHtml(incomplete.session, { allowMissingResources: true });
    return { html, missing: portable.missingResources, lossBlocked, acceptedMissing: accepted.missingResources };
  });
  expect(result.missing).toEqual([]); expect(result.lossBlocked).toBe(true); expect(result.acceptedMissing).toEqual(['missing.png']);
  await page.setContent(result.html);
  await expect(page.getByRole('heading', { name: '离线资料' })).toBeVisible();
  expect(await page.locator('img').evaluate(async element => { const image = element as HTMLImageElement; await image.decode(); return { width: image.naturalWidth, src: image.src.startsWith('data:image/png;base64,') }; })).toEqual({ width: 16, src: true });
  expect(await page.locator('script,button,input,iframe,object,[data-malo-resource]').count()).toBe(0);
  expect(await page.evaluate(() => !!window.htmlExecuted)).toBe(false);
});

test('real library save/reopen and independent backup restore retain HTML bytes, images and position; failed commit preserves the prior source', async ({ page }) => {
  const modules = { storage: '/@fs/' + resolve('lib/reader-storage.ts').replace(/\\/g, '/'), backup: '/@fs/' + resolve('lib/library-backup.ts').replace(/\\/g, '/') };
  const result = await page.evaluate(async modules => {
    const { ReaderStorage } = await import(/* @vite-ignore */ modules.storage) as typeof import('../lib/reader-storage');
    const { createCompleteLibraryBackup, readCompleteLibraryBackup } = await import(/* @vite-ignore */ modules.backup) as typeof import('../lib/library-backup');
    const { intake, content } = window.htmlHarness;
    const canvas = document.createElement('canvas'); canvas.width = 20; canvas.height = 14;
    const png = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), 'image/png'));
    const original = new Blob(['<title>落盘 HTML</title><h1>Stored HTML</h1><p>重复原句 😀</p><img src="picture.png" alt="持久图片"><p>重复原句 😀 末尾位置</p>']);
    const imported = await intake.createHtmlIntake(original, { sourceId: 'stored-html-source', resourceId: 'stored-html-original', name: 'stored.html', selectedResources: [{ path: 'picture.png', bytes: png }] });
    const position = content.htmlReadingPosition(imported.session.content, imported.formatSource.source.byteVersion, imported.content.lastIndexOf('重复原句'));
    imported.formatSource.position = position;
    const snapshot = { imported: [{ id: 'html-resource-doc', name: 'stored.html', content: imported.content, origin: '本地导入' as const, addedAt: 1, formatSource: imported.formatSource }], activeId: 'html-resource-doc' };
    const storage = new ReaderStorage({ databaseName: 'malo-library-test-format-html' }); await storage.load();
    await storage.saveWithResources(snapshot, imported.resources); storage.close();
    const reopened = new ReaderStorage({ databaseName: 'malo-library-test-format-html' });
    const loaded = (await reopened.load())!, savedResources = await reopened.resourcesFor(loaded);
    const session = await intake.reopenHtml(loaded.imported[0].formatSource!, savedResources);
    const archive = await createCompleteLibraryBackup(loaded, savedResources);
    const parsed = await readCompleteLibraryBackup(archive);
    const restored = new ReaderStorage({ databaseName: 'malo-library-test-format-html-restored' }); await restored.load();
    await restored.saveWithResources(parsed.snapshot, parsed.resources); restored.close();
    const final = new ReaderStorage({ databaseName: 'malo-library-test-format-html-restored' });
    const restoredSnapshot = (await final.load())!, restoredResources = await final.resourcesFor(restoredSnapshot);
    const restoredSession = await intake.reopenHtml(restoredSnapshot.imported[0].formatSource!, restoredResources);
    const changed = await intake.createHtmlIntake(new Blob(['<p>failed replacement</p>']), { sourceId: 'changed-html-source', resourceId: 'changed-html-original', name: 'changed.html' });
    // oxlint-disable-next-line typescript/unbound-method -- Receiver is retained through apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) { const request = put.apply(this, args); if (this.name === 'metadata') this.transaction.abort(); return request; };
    let rejected = false;
    try { await reopened.saveWithResources({ ...loaded, imported: [{ ...loaded.imported[0], content: changed.content, formatSource: changed.formatSource }] }, changed.resources); } catch { rejected = true; }
    finally { IDBObjectStore.prototype.put = put; reopened.close(); }
    const durable = new ReaderStorage({ databaseName: 'malo-library-test-format-html' });
    const after = (await durable.load())!, afterResources = await durable.resourcesFor(after);
    const preserved = await intake.reopenHtml(after.imported[0].formatSource!, afterResources);
    const response = { sourceEqual: session.formatSource.source.byteVersion === imported.formatSource.source.byteVersion, imageCount: restoredSession.images.size, textEqual: restoredSession.content.text === imported.content, position: restoredSession.formatSource.position, offset: content.resolveHtmlPosition(restoredSession.content, imported.formatSource.source.byteVersion, restoredSession.formatSource.position!), originalUnchanged: await original.text(), rejected, preserved: preserved.content.text === imported.content, resourceIds: afterResources.map(resource => resource.id), archiveVersion: JSON.parse(archive).version };
    window.htmlHarness.render(restoredSession, restoredSession.formatSource.position);
    final.close(); durable.close(); return response;
  }, modules);
  expect(result.sourceEqual).toBe(true); expect(result.imageCount).toBe(1); expect(result.textEqual).toBe(true); expect(result.offset).toBe(result.position!.utf16Offset); expect(result.originalUnchanged).toContain('末尾位置'); expect(result.rejected).toBe(true); expect(result.preserved).toBe(true); expect(result.resourceIds).toEqual(expect.arrayContaining(['stored-html-original', 'stored-html-original-image-0'])); expect(result.resourceIds).not.toContain('changed-html-original'); expect(result.archiveVersion).toBe(4);
  await expect(page.locator('.html-reader-body')).toContainText('末尾位置');
  await expect(page.locator('.html-reader-body img')).toHaveAttribute('src', /^blob:/);
});
