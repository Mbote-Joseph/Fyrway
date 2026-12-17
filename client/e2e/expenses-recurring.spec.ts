import { expect, test } from '@playwright/test';
import { addItem, openApp, pick } from './helpers';

test('expenses: add, totals per currency, billable expense goes onto an invoice', async ({ page }) => {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Sample Studio');
  await form.getByLabel('Phone', { exact: true }).fill('+254 700 000 111');
  await form.getByLabel('Default currency').selectOption('KES');
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Sample Studio/ })).toBeVisible();

  await openApp(page, '/invoices/expenses');
  const add = page.getByRole('form', { name: 'New expense' });
  await add.getByLabel('Amount').fill('1500');
  await add.getByLabel('Currency').selectOption('KES');
  await add.getByLabel('Category').fill('Transport');
  await add.getByLabel('Paid to').fill('Taxi');
  await pick(add, /^Client/, 'Sample Studio');
  await add.getByLabel(/client pays this back/).check();
  await add.getByRole('button', { name: 'Add expense' }).click();
  await expect(page.getByRole('table', { name: 'Expenses' })).toContainText('Taxi');
  await expect(page.getByRole('list', { name: 'Spent per currency' })).toContainText('1,500.00');

  // A new KES invoice for the client offers the billable expense.
  await openApp(page, '/clients');
  await page.getByRole('link', { name: /Sample Studio/ }).first().click();
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  await page.getByRole('button', { name: /Add 1 billable expense/ }).click();
  await expect(page.getByLabel('Line 1 title')).toHaveValue(/Transport: Taxi/);
  await expect(page.getByTestId('total')).toHaveText('KES 1,500.00');
  await addItem(page, 'Design', '1000');
  await expect(page.getByTestId('total')).toHaveText('KES 2,500.00');
});
