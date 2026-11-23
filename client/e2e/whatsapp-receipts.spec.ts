import { expect, test, type Page } from '@playwright/test';
import { addItem, openApp, pick } from './helpers';

const daysFromToday = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function setup(page: Page) {
  // WhatsApp links are answered locally; tests never reach the real WhatsApp.
  await page.context().route('https://wa.me/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'WhatsApp' }));
  await openApp(page, '/settings/invoicing');
  await page.getByLabel('Business name').fill('Mbote Studio');
  await page.getByRole('button', { name: 'Save invoicing settings' }).click();
  const pm = page.getByRole('region', { name: 'Payment methods' });
  await pm.getByRole('button', { name: 'Bank transfer' }).click();
  await pm.getByLabel('Details on the invoice').fill('Emirates NBD, IBAN AE07 0331 2345');
  await pm.getByRole('button', { name: 'Add payment method' }).click();

  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('~Saeed Alkhanbouli');
  await form.getByLabel('Phone', { exact: true }).fill('+971 55 449 3363');
  await form.getByLabel('Default currency').selectOption('AED');
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Saeed Alkhanbouli/ })).toBeVisible();
}

async function issueInvoice(page: Page, amount: string, due: string) {
  await openApp(page, '/invoices/new');
  await pick(page, 'Client', '~Saeed Alkhanbouli');
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addItem(page, 'Villa design', amount);
  await page.getByLabel('Due date').fill(due);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).not.toHaveText('Draft');
}

test('send an invoice and a reminder on WhatsApp (optional, editable message, logged)', async ({ page }) => {
  await setup(page);
  await issueInvoice(page, '950', daysFromToday(10));

  await page.getByRole('button', { name: 'Send on WhatsApp' }).click();
  const dlg = page.getByRole('dialog', { name: /Send FYR-0001 on WhatsApp/ });
  await expect(dlg.getByRole('radio', { name: /Saeed Alkhanbouli.*Client.*\+971 55 449 3363/ })).toBeChecked();
  const msg = dlg.getByLabel('Message');
  await expect(msg).toHaveValue(/^(Good (morning|afternoon|evening)|Hello) Saeed, please find invoice FYR-0001 for AED 950\.00, due on /);
  await expect(msg).toHaveValue(/Bank transfer:\nEmirates NBD, IBAN AE07 0331 2345/);
  await expect(msg).toHaveValue(/Thank you,\nMbote Studio$/);
  await msg.fill('Hi Saeed, invoice FYR-0001 attached. Thanks!');
  // On a computer the PDF can be saved to drop into the chat.
  await expect(dlg.getByRole('button', { name: 'Save PDF' })).toBeVisible();
  const [popup] = await Promise.all([page.waitForEvent('popup'), dlg.getByRole('button', { name: 'Open WhatsApp' }).click()]);
  const url = new URL(popup.url());
  expect(url.pathname).toBe('/971554493363');
  expect(url.searchParams.get('text')).toBe('Hi Saeed, invoice FYR-0001 attached. Thanks!');
  await popup.close();
  await expect(page.getByRole('list', { name: 'Activity' })).toContainText('Invoice FYR-0001 sent on WhatsApp to ~Saeed Alkhanbouli');

  // A reminder for a pending invoice, with the balance and due date.
  await issueInvoice(page, '450', daysFromToday(10));
  await openApp(page, '/invoices');
  await page.getByRole('link', { name: 'FYR-0002' }).click();
  await page.getByRole('button', { name: 'Remind on WhatsApp' }).click();
  await expect(page.getByRole('dialog', { name: /Remind about FYR-0002/ }).getByLabel('Message')).toHaveValue(
    /a friendly reminder that invoice FYR-0002 for AED 450\.00 is due on /,
  );
  await page.getByRole('dialog', { name: /Remind about FYR-0002/ }).getByRole('button', { name: 'Cancel' }).click();

  // Today: who owes you, with a reminder button for overdue invoices (none yet).
  await openApp(page, '/today');
  await expect(page.getByTestId('clients-owe')).toContainText('1 client owes you AED 1,400.00');

  // The buttons are optional: turn them off in Settings.
  await openApp(page, '/settings/invoicing');
  await page.getByLabel(/Show “Send \/ Remind on WhatsApp” buttons/).uncheck();
  await openApp(page, '/invoices');
  await page.getByRole('link', { name: 'FYR-0002' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  await expect(page.getByRole('button', { name: /on WhatsApp/ })).toHaveCount(0);
});

test('mark as paid opens a receipt; name and project on the receipt can be changed and are remembered @mobile', async ({ page }) => {
  await setup(page);
  await issueInvoice(page, '1000', daysFromToday(14));
  await page.getByRole('button', { name: 'Mark as paid' }).click();
  const paid = page.getByRole('dialog', { name: /Mark FYR-0001 as paid/ });
  await paid.getByLabel('Paid by').selectOption('Bank transfer');
  await paid.getByLabel('Reference (optional)').fill('TT-7781');
  await paid.getByRole('button', { name: 'Mark as paid' }).click();

  const rc = page.getByRole('dialog', { name: 'Receipt FYR-0001-R1' });
  await expect(rc).toBeVisible();
  const preview = rc.frameLocator('iframe[title="Receipt preview"]');
  await expect(preview.locator('body')).toContainText('AED 1,000.00');
  await expect(preview.locator('body')).toContainText('~Saeed Alkhanbouli');
  await expect(preview.locator('body')).toContainText('Bank transfer · TT-7781');
  await rc.getByLabel('Received from').fill('Saeed Holdings LLC');
  await rc.getByLabel('Received from').press('Tab');
  await rc.getByLabel('Project shown').fill('Villa fit-out, phase 1');
  await rc.getByLabel('Project shown').press('Tab');
  await expect(preview.locator('body')).toContainText('Saeed Holdings LLC');
  await expect(preview.locator('body')).toContainText('Villa fit-out, phase 1');
  const [download] = await Promise.all([page.waitForEvent('download'), rc.getByRole('button', { name: 'PDF', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('Receipt-FYR-0001-R1.pdf');

  // Send it on WhatsApp with the receipt message.
  await rc.getByRole('button', { name: 'Send on WhatsApp' }).click();
  await expect(page.getByRole('dialog', { name: 'Send receipt FYR-0001-R1' }).getByLabel('Message')).toHaveValue(
    /^(?:Good (?:morning|afternoon|evening)|Hello) Saeed, thank you! We received AED 1,000\.00 on .+ for invoice FYR-0001\. Your receipt is attached\./,
  );
  await page.getByRole('dialog', { name: 'Send receipt FYR-0001-R1' }).getByRole('button', { name: 'Cancel' }).click();

  // Reopened later from the payments list: the edits are kept.
  await page.reload();
  await page.getByRole('list', { name: 'Payments' }).getByRole('button', { name: /^Receipt for payment/ }).click();
  await expect(page.getByRole('dialog', { name: 'Receipt FYR-0001-R1' }).getByLabel('Received from')).toHaveValue('Saeed Holdings LLC');
  await expect(page.getByRole('dialog', { name: 'Receipt FYR-0001-R1' }).getByLabel('Project shown')).toHaveValue('Villa fit-out, phase 1');
});
