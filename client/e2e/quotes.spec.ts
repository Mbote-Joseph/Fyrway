import { expect, test } from '@playwright/test';
import { openApp, pick, waitForPersisted } from './helpers';

test('quote → accepted → deposit invoice (paid) → final invoice for the rest; totals add up @mobile', async ({ page }) => {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Gulf Traders');
  await form.getByLabel('Phone', { exact: true }).fill('+971 54 000 0848');
  await form.getByLabel('Default currency').selectOption('AED');
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Gulf Traders/ })).toBeVisible();

  // From the client page.
  await page.getByRole('link', { name: 'New quote' }).click();
  await expect(page.getByRole('combobox', { name: 'New quote for' })).toHaveValue('Gulf Traders');
  await page.getByRole('button', { name: 'New quote' }).click();
  await expect(page.getByTestId('quote-status')).toHaveText('Draft');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/Q-\d{6}-[0-9A-F]{3}/);

  const add = page.getByRole('form', { name: 'Add quote item' });
  await add.getByLabel('Item title').fill('Design');
  await add.getByLabel(/^Price/).fill('1200');
  await add.getByRole('button', { name: 'Add item' }).click();
  await add.getByLabel('Item title').fill('Build');
  await add.getByLabel('Qty').fill('2');
  await add.getByLabel(/^Price/).fill('800');
  await add.getByLabel('Discount %').fill('10');
  await expect(add).toContainText('AED 1,440.00');
  await add.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Deposit to start %').fill('30');
  await page.getByLabel('Deposit to start %').press('Tab');
  await page.getByLabel('Tax rate %').fill('5');
  await page.getByLabel('Tax rate %').press('Tab');
  await page.getByLabel('Scope and terms').fill('Two revisions included. Delivery in 3 weeks.');
  await page.getByLabel('Scope and terms').press('Tab');
  await expect(page.getByTestId('quote-total')).toHaveText('AED 2,772.00');
  await expect(page.getByTestId('quote-deposit')).toHaveText('AED 831.60');

  // Preview shows a quote, with "Valid until" and the deposit, not a balance.
  await page.getByRole('button', { name: 'Preview' }).click();
  const prev = page.frameLocator('iframe[title="Quote preview"]').locator('body');
  await expect(prev).toContainText('Quote');
  await expect(prev).toContainText('Valid until');
  await expect(prev).toContainText('Deposit to start (30%)');
  await expect(prev).toContainText('Two revisions included');
  await expect(prev).not.toContainText('Balance due');

  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page.getByTestId('quote-status')).toHaveText('Sent');
  await page.getByRole('button', { name: 'Client accepted' }).click();
  await expect(page.getByTestId('quote-status')).toHaveText('Accepted');
  // Accepted quotes are locked.
  await expect(page.getByLabel('Tax rate %')).toBeDisabled();

  // Deposit invoice: 30% of the amount before tax, with the quote's tax.
  await page.getByRole('button', { name: /Request deposit \(AED 831\.60\)/ }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  await expect(page.getByLabel('Line 1 title')).toHaveValue(/^Deposit \(30%\) for quote Q-/);
  await expect(page.getByTestId('total')).toHaveText('AED 831.60');
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  await page.getByRole('button', { name: 'Mark as paid' }).click();
  await page.getByRole('dialog', { name: /as paid/ }).getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  await page.getByRole('dialog', { name: /^Receipt/ }).getByRole('button', { name: 'Close' }).click();

  // Back to the quote: final invoice takes the deposit off.
  await openApp(page, '/invoices/quotes');
  await page.getByRole('table', { name: 'Quotes' }).getByRole('link').first().click();
  const linked = page.getByRole('list', { name: 'Invoices from this quote' });
  await expect(linked).toContainText('FYR-0001');
  await expect(linked).toContainText('Paid');
  await page.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  await expect(page.getByLabel('Line 3 title')).toHaveValue('Less deposit paid (invoice FYR-0001)');
  await expect(page.getByTestId('total')).toHaveText('AED 1,940.40'); // 2,772.00 − 831.60
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  await waitForPersisted(page, 'FYR-0002');

  await openApp(page, '/invoices/quotes');
  await expect(page.getByRole('table', { name: 'Quotes' })).toContainText('Invoiced');
  await expect(page.getByRole('table', { name: 'Quotes' })).toContainText('AED 2,772.00');
});

test('quotes list: new quote with the client picker, expired quotes, duplicate', async ({ page }) => {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Beta Ltd');
  await form.getByLabel('Phone', { exact: true }).fill('0712 345 678');
  await form.getByRole('button', { name: 'Add client' }).click();
  await openApp(page, '/invoices/quotes');
  await expect(page.getByText('No quotes yet')).toBeVisible();
  await pick(page, 'New quote for', 'Beta Ltd');
  await page.getByRole('button', { name: 'New quote' }).click();
  const add = page.getByRole('form', { name: 'Add quote item' });
  await add.getByLabel('Item title').fill('Audit');
  await add.getByLabel(/^Price/).fill('500');
  await add.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Valid until').fill('2020-01-31');
  await page.getByLabel('Valid until').press('Tab');
  await expect(page.getByTestId('quote-status')).toHaveText('Expired');
  await page.getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.getByTestId('quote-status')).toHaveText('Draft');
  await expect(page.getByLabel('Item 1 title')).toHaveValue('Audit');
  await openApp(page, '/invoices/quotes');
  await expect(page.getByRole('table', { name: 'Quotes' }).getByRole('row')).toHaveCount(3);
  await page.getByLabel('Show').selectOption('expired');
  await expect(page.getByRole('table', { name: 'Quotes' }).getByRole('row')).toHaveCount(2);
});
