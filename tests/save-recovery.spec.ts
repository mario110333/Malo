import { test, expect } from '@playwright/test';

test('a committed save opens fixed-document association recovery without another write in four themes', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  for (const theme of ['light', 'dark', 'paper', 'ink']) {
    await page.goto(`/test-fixtures/save-recovery.html?theme=${theme}`);
    const control = page.locator('.save-control').nth(1);
    await control.getByRole('button', { name: '查看保存问题', exact: true }).click();
    await expect(control.locator('details')).toHaveAttribute('open', '');
    await expect(control.getByRole('button', { name: '另存为', exact: true })).toHaveCount(0);
    await control.getByRole('button', { name: '检查文件变更', exact: true }).click();
    await expect(page.getByTestId('receipt')).toHaveText(JSON.stringify({ documentId: 'right', action: 'check-file' }));
    await expect(page.getByTestId('writes')).toHaveText('0');
    await expect(page.locator('.save-control').first().locator('details')).not.toHaveAttribute('open', '');
  }
});

test('an unknown write offers a complete recovery backup rather than a metadata check or another write', async ({ page }) => {
  await page.goto('/test-fixtures/save-recovery.html?code=source-unconfirmed&outcome=unknown');
  const control = page.locator('.save-control').nth(1);
  await control.getByRole('button', { name: '查看保存问题', exact: true }).click();
  await expect(control.getByRole('button', { name: '检查文件变更', exact: true })).toHaveCount(0);
  await control.getByRole('button', { name: '导出完整恢复备份', exact: true }).click();
  await expect(page.getByTestId('receipt')).toHaveText(JSON.stringify({ documentId: 'right', action: 'backup-library' }));
  await expect(page.getByTestId('writes')).toHaveText('0');
});

test('closing after an unconfirmed write requires the fixed current-document check before another save', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 360 });
  await page.goto('/test-fixtures/save-recovery.html?theme=ink&close=1');
  const dialog = page.locator('.unsaved-dialog');
  await expect(dialog.getByRole('button', { name: '继续保存并关闭', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '检查文件变更', exact: true }).click();
  await expect(page.getByTestId('receipt')).toHaveText(JSON.stringify({ documentId: 'right', action: 'check-file' }));
  await expect(page.getByTestId('writes')).toHaveText('0');
});
