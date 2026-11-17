import { expect, test, type Page } from '@playwright/test';
import { addItem, openApp, waitForPersisted } from './helpers';

const yesterday = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function savePaymentMethods(page: Page) {
  await openApp(page, '/settings/invoicing');
  const pm = page.getByRole('region', { name: 'Payment methods' });
  await pm.getByRole('button', { name: 'M-Pesa Paybill' }).click();
  await pm.getByLabel('Details on the invoice').fill('Paybill 247247\nAccount: your invoice number');
  await pm.getByRole('button', { name: 'Add payment method' }).click();
  await pm.getByRole('button', { name: 'Bank transfer' }).click();
  await pm.getByLabel('Details on the invoice').fill('Equity Bank, account 0123456789');
  await pm.getByLabel('Add to new invoices automatically').uncheck();
  await pm.getByRole('button', { name: 'Add payment method' }).click();
  const saved = pm.getByRole('list', { name: 'Saved payment methods' });
  await expect(saved.getByRole('listitem')).toHaveCount(2);
  await expect(saved.getByRole('listitem').first()).toContainText('On new invoices');
}

async function addClient(page: Page, name: string, phone: string, kind: 'individual' | 'group' = 'individual') {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill(name);
  await form.getByLabel('Client type').selectOption(kind);
  await form.getByLabel('Default currency').selectOption('KES');
  // Phone is required; email is optional.
  await expect(form.getByRole('button', { name: 'Add client' })).toBeDisabled();
  await form.getByLabel('Country code for client phone').selectOption('254');
  await form.getByLabel('Phone', { exact: true }).fill(phone);
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(name) })).toBeVisible();
}

test('client phone is required, shown internationally and opens WhatsApp; members have phones @mobile', async ({ page }) => {
  // Don't reach the real WhatsApp in tests: answer the chat link locally.
  await page.context().route('https://wa.me/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'WhatsApp' }));
  await addClient(page, 'Wanjiru Designs', '0712 345 678', 'group');
  await expect(page.getByRole('button', { name: 'WhatsApp Wanjiru Designs on +254 712 345 678' })).toBeVisible();
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Chat with Wanjiru Designs on WhatsApp' }).click(),
  ]);
  expect(popup.url()).toContain('wa.me/254712345678');
  await popup.close();

  // Member: name and phone required, role/email optional.
  const add = page.getByRole('form', { name: 'Add member' });
  await add.getByLabel('Member name').fill('Amina Yusuf');
  await expect(add.getByRole('button', { name: 'Add member' })).toBeDisabled();
  await add.getByLabel('Country code for member phone').selectOption('971');
  await add.getByLabel('Member phone', { exact: true }).fill('050 123 4567');
  await add.getByLabel('Role (optional)').fill('Finance');
  await add.getByRole('button', { name: 'Add member' }).click();
  const members = page.getByRole('list', { name: 'Group members' });
  await expect(members).toContainText('Amina Yusuf');
  await expect(members.getByRole('button', { name: 'WhatsApp Amina Yusuf on +971 50 123 4567' })).toBeVisible();

  // A bad number is rejected with a message.
  await page.getByLabel('Phone', { exact: true }).fill('12');
  await page.getByLabel('Phone', { exact: true }).blur();
  await expect(page.getByText('Enter a phone number, e.g. 0712 345 678')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save client' })).toBeDisabled();

  // The clients list shows the number with a WhatsApp shortcut.
  await openApp(page, '/clients');
  await expect(page.getByRole('table', { name: 'Clients' })).toContainText('+254 712 345 678');
  await expect(page.getByRole('button', { name: 'Chat with Wanjiru Designs on WhatsApp' })).toBeVisible();
});

test('payment methods and contact person on the invoice; mark as paid on a chosen date; paid and pending totals; search by amount and phone', async ({ page }) => {
  await savePaymentMethods(page);
  await addClient(page, 'Wanjiru Designs', '0712 345 678', 'group');
  const add = page.getByRole('form', { name: 'Add member' });
  await add.getByLabel('Member name').fill('Amina Yusuf');
  await add.getByLabel('Member phone', { exact: true }).fill('0722 000 111');
  await add.getByLabel('Role (optional)').fill('Finance');
  await add.getByRole('button', { name: 'Add member' }).click();

  // Invoice 1: the default method is pre-selected; add the bank; address it to Amina.
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  const methods = page.getByRole('region', { name: 'Payment methods' });
  await expect(methods.getByRole('checkbox', { name: /M-Pesa Paybill/ })).toBeChecked();
  await expect(methods.getByRole('checkbox', { name: /Bank transfer/ })).not.toBeChecked();
  await methods.getByRole('checkbox', { name: /Bank transfer/ }).check();
  await page.getByLabel('Contact person (optional)').selectOption({ label: 'Amina Yusuf (Finance) · +254 722 000 111' });
  await addItem(page, 'Brand identity', '1500');
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.frameLocator('iframe[title="Invoice preview"]');
  await expect(preview.locator('body')).toContainText('How to pay');
  await expect(preview.locator('body')).toContainText('Paybill 247247');
  await expect(preview.locator('body')).toContainText('Equity Bank');
  await expect(preview.locator('body')).toContainText('Attn: Amina Yusuf (Finance)');
  await expect(preview.locator('body')).toContainText('+254 712 345 678');

  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  // Locked once issued.
  await expect(page.getByRole('region', { name: 'Payment methods' })).toContainText('Equity Bank');
  await expect(page.getByRole('region', { name: 'Payment methods' }).getByRole('checkbox')).toHaveCount(0);

  // Mark as paid, paid yesterday by M-Pesa.
  await page.getByRole('button', { name: 'Mark as paid' }).click();
  const dlg = page.getByRole('dialog', { name: /Mark FYR-0001 as paid/ });
  await expect(dlg).toContainText('KES 1,500.00');
  await dlg.getByLabel('Payment date').fill('2999-01-01');
  await dlg.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(dlg.getByRole('alert')).toContainText('can’t be in the future');
  await dlg.getByLabel('Payment date').fill(yesterday());
  await dlg.getByLabel('Paid by').selectOption('M-Pesa Paybill');
  await dlg.getByLabel('Reference (optional)').fill('QJK3XY12AB');
  await dlg.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  const payments = page.getByRole('list', { name: 'Payments' });
  await expect(payments).toContainText('M-Pesa Paybill · QJK3XY12AB');
  await expect(page.getByRole('button', { name: 'Mark as paid' })).toHaveCount(0);

  // Invoice 2 stays pending.
  await openApp(page, '/invoices/new');
  await page.getByLabel('Client', { exact: true }).selectOption({ label: 'Wanjiru Designs' });
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addItem(page, 'Website', '23450.50');
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  await waitForPersisted(page, 'FYR-0002');

  // Invoices list: amounts, paid and pending, per currency and per invoice.
  await openApp(page, '/invoices');
  await expect(page.getByTestId('sum-total-KES')).toHaveText('KES 24,950.50');
  await expect(page.getByTestId('sum-paid-KES')).toHaveText('KES 1,500.00');
  await expect(page.getByTestId('sum-pending-KES')).toHaveText('KES 23,450.50');
  const table = page.getByRole('table', { name: 'Invoices' });
  await expect(table.getByRole('row', { name: /FYR-0001/ })).toContainText('KES 1,500.00');
  await expect(table.getByRole('row', { name: /FYR-0002/ }).getByRole('button', { name: 'Mark paid: FYR-0002' })).toBeVisible();
  await page.getByLabel('Status').selectOption('pending');
  await expect(table.getByRole('row')).toHaveCount(2); // header + FYR-0002
  await page.getByLabel('Status').selectOption('');
  await page.getByLabel('Find invoice').fill('1,500');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table).toContainText('FYR-0001');
  await page.getByLabel('Find invoice').fill('0712 345 678');
  await expect(table.getByRole('row')).toHaveCount(3);

  // Mark paid from the list with a chosen date.
  await page.getByLabel('Find invoice').fill('');
  await table.getByRole('button', { name: 'Mark paid: FYR-0002' }).click();
  await page.getByRole('dialog').getByLabel('Payment date').fill(yesterday());
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByTestId('sum-pending-KES')).toHaveText('KES 0.00');

  // Global search: by amount → the invoice (with its amounts); by phone → the client.
  await openApp(page, '/search?q=23,450.50');
  await expect(page.getByRole('link', { name: /FYR-0002/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /FYR-0002/ })).toContainText('KES 23,450.50');
  await openApp(page, '/search?q=' + encodeURIComponent('0712 345 678'));
  await expect(page.getByRole('link', { name: /^Wanjiru Designs/ })).toBeVisible();
  await openApp(page, '/search?q=0722000111');
  await expect(page.getByRole('link', { name: /^Wanjiru Designs/ })).toBeVisible();
});

test('accepts a UAE number written as +971 54 710 0848 for a client, on its page and for a member @mobile', async ({ page }) => {
  await page.context().route('https://wa.me/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'WhatsApp' }));
  // Country picker left on another country: the "+971" typed wins.
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Gulf Traders');
  await form.getByLabel('Country code for client phone').selectOption('254');
  await form.getByLabel('Phone', { exact: true }).fill('+971 54 710 0848');
  await form.getByLabel('Phone', { exact: true }).blur();
  await expect(form.getByLabel('Country code for client phone')).toHaveValue('971');
  await expect(form.getByLabel('Phone', { exact: true })).toHaveValue('54 710 0848');
  await expect(form.getByText('Enter a phone number')).toHaveCount(0);
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Gulf Traders/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'WhatsApp Gulf Traders on +971 54 710 0848' })).toBeVisible();
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Chat with Gulf Traders on WhatsApp' }).click()]);
  expect(popup.url()).toContain('wa.me/971547100848');
  await popup.close();

  // Editing on the client page keeps it, and saving works.
  await expect(page.getByLabel('Phone', { exact: true })).toHaveValue('54 710 0848');
  await page.getByLabel('Phone', { exact: true }).fill('+971 54 710 0849');
  await page.getByRole('button', { name: 'Save client' }).click();
  await expect(page.getByRole('button', { name: 'WhatsApp Gulf Traders on +971 54 710 0849' })).toBeVisible();

  // Same for a member of a group client.
  await page.getByLabel('Client type').selectOption('group');
  await page.getByRole('button', { name: 'Save client' }).click();
  const add = page.getByRole('form', { name: 'Add member' });
  await add.getByLabel('Member name').fill('Omar');
  await add.getByLabel('Member phone', { exact: true }).fill('+971 54 710 0848');
  await add.getByRole('button', { name: 'Add member' }).click();
  await expect(page.getByRole('list', { name: 'Group members' }).getByRole('button', { name: 'WhatsApp Omar on +971 54 710 0848' })).toBeVisible();

  // Found by search however it is typed.
  for (const q of ['+971 54 710 0848', '054 710 0848', '971547100849']) {
    await openApp(page, '/search?q=' + encodeURIComponent(q));
    await expect(page.getByRole('link', { name: /^Gulf Traders/ })).toBeVisible();
  }
});

test('a number copied from WhatsApp (hidden direction marks) or typed in Arabic digits is accepted', async ({ page }) => {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Copied Number LLC');
  await form.getByLabel('Phone', { exact: true }).fill('\u202A+971 54 710 0848\u202C');
  await form.getByLabel('Phone', { exact: true }).blur();
  await expect(form.getByText('Enter a phone number')).toHaveCount(0);
  await expect(form.getByLabel('Phone', { exact: true })).toHaveValue('54 710 0848');
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('button', { name: 'WhatsApp Copied Number LLC on +971 54 710 0848' })).toBeVisible();

  await openApp(page, '/clients');
  await form.getByLabel('Client name').fill('Arabic Digits Co');
  await form.getByLabel('Phone', { exact: true }).fill('+٩٧١ ٥٠ ٨٢٨ ٩٢٠٠');
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('button', { name: 'WhatsApp Arabic Digits Co on +971 50 828 9200' })).toBeVisible();
});

test('clients table: search by name or phone, filter, sort by outstanding, owing only @mobile', async ({ page }) => {
  await addClient(page, 'Zed Partners', '0712 000 001');
  await addClient(page, 'Alpha Group', '0722 000 002', 'group');
  await openApp(page, '/invoices/new');
  await page.getByLabel('Client', { exact: true }).selectOption({ label: 'Zed Partners' });
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addItem(page, 'Work', '900');
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');

  await openApp(page, '/clients');
  const table = page.getByRole('table', { name: 'Clients' });
  const names = () => table.locator('td.name a .n').allInnerTexts();
  // "Me (personal)" first, then A–Z.
  await expect.poll(names).toEqual(['Me (personal)', 'Alpha Group', 'Zed Partners']);
  await expect(table.getByRole('row').filter({ hasText: 'Zed Partners' })).toContainText('KES 900.00');
  await page.getByLabel('Sort by').selectOption('outstanding');
  await expect.poll(names).toEqual(['Me (personal)', 'Zed Partners', 'Alpha Group']);
  await page.getByLabel('Owing money').check();
  await expect.poll(names).toEqual(['Zed Partners']);
  await expect(page.getByText(/1 of 3 clients · KES 900.00 outstanding/)).toBeVisible();
  await page.getByLabel('Owing money').uncheck();
  await page.getByLabel('Type', { exact: true }).selectOption('group');
  await expect.poll(names).toEqual(['Alpha Group']);
  await page.getByLabel('Type', { exact: true }).selectOption('');
  await page.getByLabel('Search clients').fill('0722 000 002');
  await expect.poll(names).toEqual(['Alpha Group']);
  await page.getByLabel('Search clients').fill('zed');
  await expect.poll(names).toEqual(['Zed Partners']);
  await page.getByLabel('Search clients').fill('nobody here');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(names).toEqual(['Me (personal)', 'Zed Partners', 'Alpha Group']);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
