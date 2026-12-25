import { clickAction } from './support/actions';
import { test, expect } from '@playwright/test';

test('first-open thumbs are visible and focus restoration never starts a peek', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('input[data-open-files]').setInputFiles({
    name: 'focus.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# 标题\n\n' + '检查当前阅读位置和设置界面。'.repeat(200),
    ),
  });
  await expect(page.locator('article h1')).toBeVisible();
  await clickAction(page, '阅读设置');
  const dialog = page.getByRole('dialog');
  const thumbs = dialog.locator('[data-slot=slider-thumb]');
  await expect(thumbs).toHaveCount(3);
  await expect(dialog.locator('#settings-font-weight option')).toHaveCount(15);
  for (const thumb of await thumbs.all()) {
    await expect(thumb).toHaveCSS('visibility', 'visible');
    expect(
      await thumb.evaluate((el) => el.getBoundingClientRect().width),
    ).toBeGreaterThanOrEqual(12);
  }
  const slider = page.getByRole('slider', { name: '字号', exact: true });
  await slider.focus();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await dialog.evaluate(el=>{
    const observer = new MutationObserver(records=>{
      if(el.classList.contains('is-peeking') || records.some(record=>record.oldValue?.includes('is-peeking'))){
        el.setAttribute('data-observed-peek','true');observer.disconnect();
      }
    });
    observer.observe(el,{attributeFilter:['class'],attributeOldValue:true});
  });
  await slider.press('ArrowRight');
  await expect(dialog).toHaveAttribute('data-observed-peek','true');
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  await slider.dispatchEvent('focusin');
  await expect(dialog).not.toHaveClass(/is-peeking/);
  const number = page.getByRole('spinbutton', { name: '字号数值' });
  await number.focus();
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await number.fill('21');
  await expect(dialog).toHaveClass(/is-peeking/);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await number.dispatchEvent('focusin');
  await expect(dialog).not.toHaveClass(/is-peeking/);
  await expect(page.locator('.font-preview-scroll')).toHaveCSS(
    'scrollbar-width',
    'none',
  );
  await expect(page.locator('.settings-page')).toHaveCSS(
    'scrollbar-width',
    'thin',
  );
  await page.screenshot({ path: test.info().outputPath('settings-1.4.1.png') });
});

test('peeking hides all other settings and their scrollbar without moving the active control', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('input[data-open-files]').setInputFiles({
    name: 'clean.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 文档\n\n' + '正文预览。'.repeat(300)),
  });
  await expect(page.locator('article h1')).toBeVisible();
  await clickAction(page, '阅读设置');
  // Base UI's accessible range input is visually clipped and extends below
  // the track; use the visible thumb as the pointer target.
  const thumb = page.locator('[data-layout=width] [data-slot=slider-thumb]');
  await thumb.scrollIntoViewIfNeeded();
  const box = (await thumb.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  for (const selector of [
    '.settings-window-head',
    '.settings-nav',
    '.font-settings-grid',
    '.layout-foot',
    '[data-layout=fontSize]',
    '[data-layout=lineHeight]',
  ]) {
    await expect(page.locator(selector)).toHaveCSS('opacity', '0');
  }
  await expect(page.locator('.settings-page')).toHaveCSS(
    'scrollbar-color',
    'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)',
  );
  const after = (await thumb.boundingBox())!;
  expect(Math.abs(after.y - box.y)).toBeLessThan(1);
  await page.screenshot({ path: test.info().outputPath('peek-1.4.1.png') });
  await page.mouse.up();
  await expect(page.getByRole('dialog')).not.toHaveClass(/is-peeking/, {
    timeout: 500,
  });
});
