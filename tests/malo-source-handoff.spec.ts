import { expect, test, type Locator, type Page } from '@playwright/test';
import { group, start } from './support/malo-window';
import { documentMenu, pane } from './support/malo';
import { readLibrary } from './support/storage';

const line = '班次 A23 进站。';
const raw = '# 站台\r\n\r\n' + line + '\n\n' + line + '\r\n\r\n末段。\n';
const doc = (id: string, content: string) => ({ id, name: id + '.md', content, origin: '本地导入', addedAt: 1 });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function toSource(page: Page) {
  await documentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Markdown 源码', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.matches('.cm-content'));
}

test('single source zoom ignores horizontal Ctrl wheel input', async ({ page }) => {
  await start(page, { activeId: 'a', imported: [doc('a', raw)], tabSession: { left: group('a') },
    settings: { sourceZoom: 100 } }, 640, 620);
  await toSource(page);
  const source = page.locator('.cm-scroller');
  await source.evaluate(el => {
    for (const [deltaX, deltaY] of [[60, 0], [0, -60]]) {
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaX, deltaY }));
    }
  });
  await expect.poll(async () => (await readLibrary(page)).settings?.sourceZoom).toBe(110);
});

test('paired source zoom counts consecutive wheel steps in the same frame', async ({ page }) => {
  await start(page, {
    activeId: 'a', imported: [doc('a', raw), doc('b', '右侧原文')],
    tabSession: { left: group('a'), right: group('b') },
    comparison: { left: 'a', right: 'b', ratio: 50, focus: 'left', sync: false, positions: {} },
    settings: { sourceZoom: 100 },
  });
  await toSource(page);
  const source = pane(page, 'left').locator('.cm-scroller');
  const other = pane(page, 'right').locator('.compare-scroll');
  const otherSize = await other.evaluate(el => getComputedStyle(el).fontSize);
  await source.evaluate(el => {
    for (let i = 0; i < 2; i++) {
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -60 }));
    }
  });
  await expect.poll(async () => (await readLibrary(page)).settings?.sourceZoom).toBe(120);
  await expect(other).toHaveCSS('font-size', otherSize);
  await page.keyboard.press('Control+0');
  await expect.poll(async () => (await readLibrary(page)).settings?.sourceZoom).toBe(100);
  expect((await readLibrary(page)).imported.map(item => item.draft)).toEqual([undefined, undefined]);
});

test('second backward range survives a mixed-ending source and preview round trip', async ({ page }) => {
  // The first key interrupts the animation. Read its state before the app's
  // interruption listener, without pausing the animation or focusing the editor.
  await page.addInitScript(() => {
    window.addEventListener('keydown', event => {
      if (event.key !== 'Shift' || !document.activeElement?.matches('.cm-content')) return;
      if (performance.getEntriesByName('source-key').length) return;
      const motion = document.getAnimations().find(animation => animation.id === 'malo-source');
      performance.mark('source-key', { detail: {
        time: motion?.currentTime, duration: motion?.effect?.getTiming().duration,
      } });
    }, true);
  });
  await start(page, { activeId: 'a', imported: [doc('a', raw)], tabSession: { left: group('a') } });
  const body = page.locator('.ProseMirror');
  await page.locator('article.markdown-body p').first().click();
  await expect(body).toBeFocused();
  const second = body.locator('p').nth(1);
  await second.evaluate(p => getSelection()!.setBaseAndExtent(p.firstChild!, 6, p.firstChild!, 3));
  const range = () => page.evaluate(() => {
    const s = getSelection()!;
    const point = (node: Node | null, offset: number) => {
      if (!node) return null;
      const row = (node instanceof Element ? node : node.parentElement)?.closest('p,.cm-line');
      if (!row) return null;
      const part = document.createRange();
      part.selectNodeContents(row);
      part.setEnd(node, offset);
      return [[...row.parentElement!.children].indexOf(row), part.toString().length];
    };
    return [s.toString(), s.direction, point(s.anchorNode, s.anchorOffset), point(s.focusNode, s.focusOffset)];
  });
  const session = () => page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/editor-session.ts'))!.name;
    const api = await import(/* @vite-ignore */ url) as typeof import('../lib/editor-session');
    return [api.editorValue('a'), api.editorCommands('a'), document.querySelectorAll('.cm-editor,.ProseMirror').length];
  });
  const unchanged = [raw, { undo: false, redo: false }, 1];
  const selected = ['A23', 'backward', [2, 6], [2, 3]];
  await expect.poll(range).toEqual(selected);
  await expect.poll(session).toEqual(unchanged);
  await toSource(page);
  expect(await range()).toEqual(['A23', 'backward', [4, 6], [4, 3]]);
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(range).toEqual(['23', 'backward', [4, 6], [4, 4]]);
  const key = await page.evaluate(() => (performance.getEntriesByName('source-key')[0] as PerformanceMark).detail);
  console.log('First source key', key);
  expect(key.duration).toBe(160);
  expect(key.time).toBeLessThan(160);
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(range).toEqual(['A23', 'backward', [4, 6], [4, 3]]);
  expect(await session()).toEqual(unchanged);
  await button(page, '源码预览').click();
  await expect.poll(() => page.evaluate(() => [...CSS.highlights.get('source-selection') ?? []]
    .filter(r => r instanceof Range).map(r => [r.toString(), r.startContainer.parentElement?.closest('p')?.previousElementSibling?.tagName])))
    .toEqual([['A23', 'P']]);
  await button(page, '返回正文').click();
  await expect(body).toBeFocused();
  await expect.poll(range).toEqual(selected);
  expect(await session()).toEqual(unchanged);
  expect(await page.evaluate(() => CSS.highlights.has('source-selection'))).toBe(false);
  const [saved] = (await readLibrary(page)).imported;
  expect(saved.content).toBe(raw);
  expect(saved.draft).toBeUndefined();
});

test('10-04 source sync has a visible line and never changes the document pair', async ({ page }, info) => {
  const imported = ['a', 'b'].map(id => doc(id, Array.from({ length: 72 }, (_, i) => '第 ' + i + ' 段，来自 ' + id + '。').join('\n\n')));
  await start(page, {
    activeId: 'a', imported, tabSession: { left: group('a'), right: group('b') },
    comparison: { left: 'a', right: 'b', ratio: 50, focus: 'left', sync: true, positions: {} },
    settings: { theme: 'dark', followSystemTheme: false },
  }, 1260, 824);
  await toSource(page);
  await button(page, '源码预览').click();
  const left = pane(page, 'left');
  const other = pane(page, 'right').locator('.compare-scroll');
  const source = left.locator('.cm-scroller');
  const preview = left.locator('.source-preview');
  const header = left.locator('.preview-object-head');
  const sync = header.getByRole('button', { name: '同步滚动', exact: true });
  const top = (view: Locator) => view.evaluate(el => el.scrollTop);
  const settle = () => page.evaluate(async () => {
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
  });
  const checkMode = async (on: boolean) => {
    await expect(sync).toHaveAttribute('aria-pressed', String(on));
    await expect(sync.locator('svg')).toHaveAttribute('data-symbol', on ? 'sync' : 'unsync');
    const line = await sync.evaluate(el => {
      const rule = getComputedStyle(el, '::after');
      return rule.content !== 'none' && rule.borderBottomStyle === 'solid' && parseFloat(rule.borderBottomWidth) > 0;
    });
    expect(line).toBe(on);
    await expect(page.locator('.malo-relation')).toHaveAttribute('data-paused', 'true');
    await expect.poll(async () => {
      const { comparison, settings } = await readLibrary(page);
      return [comparison?.sync, settings?.sourceSync, settings?.sourceAutoReveal, settings?.sourceViewport];
    }).toEqual([true, on, true, true]);
  };
  await expect(preview).toBeVisible();
  await other.evaluate(el => { el.scrollTop = 435; });
  await header.screenshot({ path: info.outputPath('on.png') });
  await checkMode(true);
  await source.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => top(preview)).toBeGreaterThan(50);
  await preview.hover();
  await page.mouse.wheel(0, 420);
  await expect.poll(() => top(source)).toBeGreaterThan(400);
  await settle();
  expect(await top(source)).toBeGreaterThan(400);
  const target = await top(preview);
  await sync.click();
  await header.screenshot({ path: info.outputPath('off.png') });
  await checkMode(false);
  const independent = await top(source);
  await preview.hover();
  await page.mouse.wheel(0, 280);
  await expect.poll(() => top(preview)).toBeGreaterThan(target + 100);
  await settle();
  expect(await top(source)).toBe(independent);
  await sync.click();
  await checkMode(true);
  await expect.poll(() => top(source)).toBeGreaterThan(independent + 50);
  expect(await top(other)).toBe(435);
  await expect(pane(page, 'right')).toHaveAttribute('data-link-document', 'b');
  const snapshot = await readLibrary(page);
  expect(snapshot.imported.map(d => [d.id, d.content, d.draft])).toEqual(imported.map(d => [d.id, d.content, undefined]));
});
