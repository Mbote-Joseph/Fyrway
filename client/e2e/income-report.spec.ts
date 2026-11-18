import { expect, test, type Page } from '@playwright/test';
import { addItem, openApp, pick } from './helpers';

async function client(page: Page, name: string, currency: string) {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill(name);
  await form.getByLabel('Phone', { exact: true }).fill('+971 50 123 4567');
  await form.getByLabel('Default currency').selectOption(currency);
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(name) })).toBeVisible();
}

async function issued(page: Page, name: string, amount: string) {
  await openApp(page, '/invoices/new');
  await pick(page, 'Client', name);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addItem(page, 'Work', amount);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
}

test('income report: invoiced, received and pending per currency, by month and by client, with CSV and PDF export', async ({ page }) => {
  await client(page, 'Gulf Traders', 'AED');
  await client(page, 'Beta Ltd', 'USD');
  await issued(page, 'Gulf Traders', '1000');
  await page.getByRole('button', { name: 'Mark as paid' }).click();
  await page.getByRole('dialog', { name: /as paid/ }).getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  await issued(page, 'Gulf Traders', '400');
  await issued(page, 'Beta Ltd', '95');

  await openApp(page, '/reports/income');
  await expect(page.getByRole('heading', { name: 'Income', level: 2 })).toBeVisible();
  await expect(page.getByTestId('inc-invoiced-AED')).toHaveText('AED 1,400.00');
  await expect(page.getByTestId('inc-received-AED')).toHaveText('AED 1,000.00');
  await expect(page.getByTestId('inc-pending-AED')).toHaveText('AED 400.00');
  await expect(page.getByTestId('inc-invoiced-USD')).toHaveText('USD 95.00');
  await expect(page.getByTestId('inc-received-USD')).toHaveText('USD 0.00');
  const byClient = page.getByRole('table', { name: 'Income by client' });
  await expect(byClient.getByRole('row').nth(1)).toContainText('Gulf Traders'); // most received first
  await expect(byClient).toContainText('Beta Ltd');

  // Filter one currency.
  await page.getByLabel('Currency', { exact: true }).selectOption('USD');
  await expect(page.getByTestId('inc-invoiced-AED')).toHaveCount(0);
  await expect(byClient.getByRole('row')).toHaveCount(2);
  await page.getByLabel('Currency', { exact: true }).selectOption('');

  // A period with nothing in it.
  await page.getByLabel('Period').selectOption('last_year');
  await expect(page.getByText('No invoices or payments in this period.')).toBeVisible();
  await page.getByLabel('Period').selectOption('this_month');

  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'By client CSV' }).click()]);
  const text = await (await csv.createReadStream()).toArray().then((c) => Buffer.concat(c as Buffer[]).toString('utf8'));
  expect(text).toContain('Client,Currency,Invoices,Invoiced,Received,Pending,Overdue');
  expect(text).toContain('Gulf Traders,AED,2,1400.00,1000.00,400.00,0.00');
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF', exact: true }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/^income-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.pdf$/);
});
