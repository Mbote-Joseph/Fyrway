import { expect, test } from '@playwright/test';
import { openApp, waitForPersisted } from './helpers';

test('invoice accent colour can be changed and reset to the brand default', async ({ page }) => {
  await openApp(page, '/settings/invoicing');
  const color = page.getByLabel('Accent color');
  const reset = page.getByRole('button', { name: 'Reset to default' });
  await expect(color).toHaveValue('#ff755f');
  await expect(reset).toBeDisabled();

  await color.fill('#3d507e');
  await page.getByRole('button', { name: 'Save invoicing settings' }).click();
  await waitForPersisted(page, '"accentColor":"#3d507e"');
  await page.reload();
  await expect(page.getByLabel('Accent color')).toHaveValue('#3d507e');

  await page.getByRole('button', { name: 'Reset to default' }).click();
  await expect(page.getByLabel('Accent color')).toHaveValue('#ff755f');
  await page.getByRole('button', { name: 'Save invoicing settings' }).click();
  await waitForPersisted(page, '"accentColor":"#ff755f"');
  await page.reload();
  await expect(page.getByLabel('Accent color')).toHaveValue('#ff755f');
  await expect(page.getByRole('button', { name: 'Reset to default' })).toBeDisabled();
});
