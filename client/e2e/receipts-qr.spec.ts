import { expect, test } from '@playwright/test';
import { addItem, openApp } from './helpers';

test('part payment: receipt says part payment with a QR code; paid in full: invoice cannot be sent again, receipt can', async ({ page }) => {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Sample Buyer');
  await form.getByLabel('Phone', { exact: true }).fill('+254 700 000 222');
  await form.getByLabel('Default currency').selectOption('KES');
  await form.getByRole('button', { name: 'Add client' }).click();
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addItem(page, 'Website', '50000');
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');

  // Part payment.
  const pay = page.getByRole('form', { name: 'Record payment' });
  await pay.getByLabel(/^Amount/).fill('20000');
  await pay.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Partially paid');
  // The invoice can still be shared (a balance is due), and the payment's receipt is one click away.
  await expect(page.getByRole('button', { name: /^(Share|Save to share)$/ })).toBeVisible();
  await page.getByRole('button', { name: /Receipt for the last payment/ }).click();
  const rc = page.getByRole('dialog', { name: /^Receipt FYR-\d+-R1/ });
  const preview = rc.frameLocator('iframe[title="Receipt preview"]');
  await expect(preview.locator('body')).toContainText('PART PAYMENT');
  await expect(preview.locator('body')).toContainText('KES 30,000.00');
  await expect(preview.getByRole('img', { name: /QR code with the details of receipt FYR-\d+-R1/ })).toBeVisible();
  await expect(preview.locator('body')).toContainText('Scan for the receipt details');
  await rc.getByRole('button', { name: 'Close' }).click();

  // Paid in full.
  await page.getByRole('button', { name: 'Mark as paid' }).click();
  await page.getByRole('dialog', { name: /as paid/ }).getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  const rc2 = page.getByRole('dialog', { name: /^Receipt FYR-\d+-R2/ });
  await expect(rc2.frameLocator('iframe[title="Receipt preview"]').locator('body')).toContainText('PAID IN FULL');
  await rc2.getByRole('button', { name: 'Close' }).click();

  await expect(page.getByRole('note')).toContainText("can't be sent again");
  await expect(page.getByRole('button', { name: /^(Share|Save to share)$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send on WhatsApp' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Send receipt/ }).click();
  await expect(page.getByRole('dialog', { name: /^Receipt FYR-\d+-R2/ })).toBeVisible();
});
