import { expect, Page, test } from '@playwright/test';
import { addItem, openApp } from './helpers';

/** ISO date offset from today (local). */
function isoDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function createClient(page: Page, name: string, currency: 'USD' | 'AED' | 'KES') {
  await openApp(page, '/clients');
  await page.getByLabel('Client name').fill(name);
  await page.getByLabel('Phone', { exact: true }).fill('0712 345 678');
  await page.getByLabel('Default currency').selectOption(currency);
  await page.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

async function addProject(page: Page, name: string, opts: { type?: string; currency?: string; rate?: string } = {}) {
  const form = page.getByRole('form', { name: 'Add project' });
  await form.getByLabel('Project name').fill(name);
  if (opts.type) await form.getByLabel('Type', { exact: true }).selectOption(opts.type);
  if (opts.currency) await form.getByLabel('Project currency').selectOption(opts.currency);
  if (opts.rate) await form.getByLabel('Hourly rate').fill(opts.rate);
  await form.getByRole('button', { name: 'Add project' }).click();
  await expect(page.getByRole('list', { name: 'Client projects' }).getByText(name, { exact: true })).toBeVisible();
}

/** From a client detail page: New invoice → pick project → draft editor. */
async function newInvoice(page: Page, project?: string) {
  await page.getByRole('link', { name: 'New invoice' }).click();
  await expect(page.getByRole('heading', { name: 'New invoice' })).toBeVisible();
  if (project) {
    const select = page.getByLabel('Project', { exact: true });
    const value = await select.locator('option', { hasText: project }).getAttribute('value');
    await select.selectOption(value ?? '');
  }
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
}

async function addLine(page: Page, n: number, desc: string, price: string) {
  await addItem(page, desc, price);
  await expect(page.getByLabel(`Line ${n} title`)).toHaveValue(desc);
}

async function addFromTime(page: Page) {
  const more = page.locator('details.more-sources');
  if (!(await more.evaluate((d) => (d as HTMLDetailsElement).open))) await more.locator('summary').click();
  await page.getByRole('button', { name: 'Add from billable time' }).click();
}

async function issue(page: Page) {
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).not.toHaveText('Draft');
}

test('local-only USD, AED and KES invoices: exact rounding, numbering, per-currency subtotals, PDF', async ({ page }) => {
  // USD: price 100.005 → 100.01; 16% tax on 100.01 = 16.0016 → 16.00; total 116.01.
  await createClient(page, 'Acme Studio', 'USD');
  await addProject(page, 'Acme website', { currency: 'USD', rate: '85.00' });
  await newInvoice(page, 'Acme website');
  await addLine(page, 1, 'Design sprint', '100.005');
  await page.getByLabel('Tax rate %').fill('16');
  await page.getByLabel('Tax label').fill('VAT');
  await expect(page.getByTestId('line-amount-0')).toHaveText('USD 100.01');
  await expect(page.getByTestId('subtotal')).toHaveText('USD 100.01');
  await expect(page.getByTestId('tax')).toHaveText('USD 16.00');
  await expect(page.getByTestId('total')).toHaveText('USD 116.01');
  await issue(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('FYR-0001');
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  // Issued invoices are read-only.
  await expect(page.getByLabel('Line 1 title')).toHaveCount(0);
  await expect(page.getByLabel('Tax rate %')).toBeDisabled();

  // PDF download starts with %PDF.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF' }).click()]);
  expect(download.suggestedFilename()).toBe('FYR-0001.pdf');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  expect(Buffer.concat(chunks).subarray(0, 4).toString()).toBe('%PDF');

  // Preview renders in a sandboxed iframe.
  await page.getByRole('button', { name: 'Preview' }).click();
  const frame = page.frameLocator('iframe[title="Invoice preview"]');
  await expect(frame.getByText('FYR-0001').first()).toBeVisible();
  await expect(page.locator('iframe[title="Invoice preview"]')).toHaveAttribute('sandbox', '');

  // AED
  await createClient(page, 'Dune Labs', 'AED');
  await addProject(page, 'Dune app', { currency: 'AED' });
  await newInvoice(page, 'Dune app');
  await addLine(page, 1, 'Build', '2500');
  await expect(page.getByTestId('total')).toHaveText('AED 2,500.00');
  await issue(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('FYR-0002');

  // KES
  await createClient(page, 'Safari Co', 'KES');
  await addProject(page, 'Safari booking', { currency: 'KES' });
  await newInvoice(page, 'Safari booking');
  await addLine(page, 1, 'Retainer', '162500');
  await expect(page.getByTestId('total')).toHaveText('KES 162,500.00');
  await issue(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('FYR-0003');

  // List: one subtotal per currency, never a cross-currency total.
  await page.goto('/#/invoices');
  const totals = page.getByRole('list', { name: 'Totals by currency' });
  await expect(totals.getByRole('listitem')).toHaveCount(3);
  await expect(totals.locator('[data-currency="USD"]')).toContainText('USD 116.01');
  await expect(totals.locator('[data-currency="AED"]')).toContainText('AED 2,500.00');
  await expect(totals.locator('[data-currency="KES"]')).toContainText('KES 162,500.00');
  await expect(page.getByText('never adds different currencies')).toBeVisible();
  await page.getByRole('group', { name: 'Filters' }).getByLabel('Currency').selectOption('AED');
  await expect(totals.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('table', { name: 'Invoices' }).getByRole('row')).toHaveCount(2);

  // CSV export downloads.
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(csv.suggestedFilename()).toMatch(/^invoices-.*\.csv$/);

  // Persisted after reload.
  await page.reload();
  await expect(page.getByRole('table', { name: 'Invoices' }).getByText('FYR-0003')).toBeVisible();
});

test('manual item: title, price and discount show the amount before and after adding @mobile', async ({ page }) => {
  await createClient(page, 'Northwind', 'USD');
  await newInvoice(page);
  await expect(page.getByRole('button', { name: 'Add completed tasks' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Quantity' })).toHaveCount(0);
  const form = page.getByRole('form', { name: 'Add item' });
  await expect(form.getByRole('button', { name: 'Add item' })).toBeDisabled();
  await form.getByLabel('Item title').fill('Logo design');
  await form.getByLabel(/^Price/).fill('250');
  await form.getByLabel('Discount %').fill('10');
  await expect(page.getByTestId('item-amount')).toHaveText('USD 225.00');
  await form.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByLabel('Line 1 title')).toHaveValue('Logo design');
  await expect(page.getByLabel('Line 1 price')).toHaveValue('250');
  await expect(page.getByLabel('Line 1 discount percent')).toHaveValue('10');
  await expect(page.getByLabel('Line 1 hours')).toHaveCount(0);
  await expect(page.getByTestId('line-amount-0')).toHaveText('USD 225.00');
  await expect(page.getByTestId('total')).toHaveText('USD 225.00');
  // Editing the price recalculates the amount.
  await page.getByLabel('Line 1 price').fill('300');
  await expect(page.getByTestId('line-amount-0')).toHaveText('USD 270.00');
});

test('partial then full payment, overpayment rejected, past due shows Overdue', async ({ page }) => {
  await createClient(page, 'Northwind', 'USD');
  await newInvoice(page);
  await addLine(page, 1, 'Consulting', '200');
  await page.getByLabel('Issue date').fill(isoDays(-30));
  await page.getByLabel('Due date').fill(isoDays(-10));
  await issue(page);
  await expect(page.getByTestId('invoice-status')).toHaveText('Overdue');

  await page.getByLabel('Amount (USD)').fill('50');
  await page.getByLabel('Reference').fill('Bank transfer 1');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('balance')).toHaveText('USD 150.00');
  // Still past due with a balance → overdue is derived; stored state is partially paid.
  await expect(page.getByTestId('invoice-status')).toHaveText('Overdue');

  await page.getByLabel('Amount (USD)').fill('1000');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('alert')).toContainText('Payment exceeds the balance due.');

  await page.getByLabel('Amount (USD)').fill('150');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  await expect(page.getByTestId('balance')).toHaveText('USD 0.00');
  await expect(page.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  // Audit history
  await expect(page.getByRole('list', { name: 'Activity' })).toContainText('Payment recorded');
  await expect(page.getByRole('list', { name: 'Activity' })).toContainText('Invoice issued');
});

test('partial payment on a current invoice shows Partially paid, then Paid', async ({ page }) => {
  await createClient(page, 'Contoso', 'USD');
  await newInvoice(page);
  await addLine(page, 1, 'Workshop', '200');
  await issue(page);
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  await page.getByLabel('Amount (USD)').fill('80');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Partially paid');
  await page.getByLabel('Amount (USD)').fill('120');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  await page.reload();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
});

test('billable time added once cannot be added again', async ({ page }) => {
  await createClient(page, 'Fabrikam', 'USD');
  await addProject(page, 'Fabrikam API', { currency: 'USD', rate: '100' });
  await page.getByRole('link', { name: 'Billing for Fabrikam API' }).click();
  await page.getByLabel('Minutes').fill('90');
  await page.getByLabel('Note').fill('API review');
  await page.getByRole('button', { name: 'Log billable time' }).click();
  await expect(page.getByRole('list', { name: 'Unbilled time entries' }).getByRole('listitem')).toHaveCount(1);
  await page.getByRole('link', { name: 'Create invoice' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addFromTime(page);
  await expect(page.getByLabel('Line 1 hours')).toHaveValue('1.500');
  await expect(page.getByTestId('total')).toHaveText('USD 150.00');
  await addFromTime(page);
  await expect(page.getByText('No unbilled billable time to add.').first()).toBeVisible();
  await expect(page.getByLabel('Line 2 hours')).toHaveCount(0);

  // A second draft cannot bill the same time either.
  const firstUrl = page.url();
  await page.goBack();
  await page.goBack();
  await expect(page.getByRole('list', { name: 'Unbilled time entries' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Create invoice' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addFromTime(page);
  await expect(page.getByText('No unbilled billable time to add.').first()).toBeVisible();

  // Removing the line on the first draft releases the time again.
  await page.goto(firstUrl);
  await page.getByRole('button', { name: 'Remove line 1' }).click();
  await page.goBack();
  await addFromTime(page);
  await expect(page.getByLabel('Line 1 hours')).toHaveValue('1.500');
});

test('a personal project cannot be invoiced @mobile', async ({ page }) => {
  await createClient(page, 'Me', 'USD');
  await addProject(page, 'Home renovation', { type: 'personal' });
  await expect(page.getByRole('list', { name: 'Client projects' })).toContainText('Not billed');
  const link = page.getByRole('link', { name: 'Billing for Home renovation' });
  const href = (await link.getAttribute('href')) ?? '';
  const projectId = href.split('/').pop() ?? '';
  await link.click();
  await expect(page.getByText('Personal projects cannot be billed.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create invoice' })).toHaveCount(0);
  await expect(page.getByLabel('Billing enabled')).toBeDisabled();

  // Not offered in the new-invoice project list.
  await page.goBack();
  await page.getByRole('link', { name: 'New invoice' }).click();
  const options = page.getByLabel('Project', { exact: true }).locator('option');
  await expect(options).toHaveCount(1);
  await expect(options).toHaveText(['No project (manual lines only)']);

  // Direct link is rejected with a clear message.
  await openApp(page, `/invoices/new?project=${projectId}`);
  await expect(page.getByRole('alert')).toContainText('Home renovation: Personal projects cannot be billed.');
});
