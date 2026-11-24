import { expect, test, type Page } from '@playwright/test';
import { addItem, openApp, pick } from './helpers';

async function issued(page: Page, day: string, amount: string) {
  await page.clock.setFixedTime(new Date(`${day}T12:00:00`));
  await openApp(page, '/invoices/new');
  await pick(page, 'Client', 'Gulf Traders');
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addItem(page, 'Work', amount);
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
}

test('invoice totals show this month, or the period chosen, and never hide money still owed @mobile', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2025-12-10T12:00:00'));
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Gulf Traders');
  await form.getByLabel('Phone', { exact: true }).fill('+971 50 123 4567');
  await form.getByLabel('Default currency').selectOption('USD');
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Gulf Traders/ })).toBeVisible();
  await issued(page, '2025-12-10', '1000');
  await issued(page, '2026-08-15', '500');
  await issued(page, '2026-10-20', '200');
  await issued(page, '2026-11-17', '70');
  await issued(page, '2026-11-23', '30');
  await issued(page, '2026-11-24', '5');

  await openApp(page, '/invoices');
  const period = page.getByLabel('Period', { exact: true });
  const total = page.getByTestId('sum-total-USD');
  await expect(period).toHaveValue('this_month');
  await expect(total).toHaveText('USD 105.00');
  await expect(page.getByTestId('sum-other-USD')).toHaveText('USD 1,700.00');
  // The list follows the period, says what it leaves out, and shows everything on request.
  const rows = page.getByRole('table', { name: 'Invoices' }).getByRole('row');
  await expect(rows).toHaveCount(4);
  await expect(page.getByTestId('period-hidden')).toContainText('3 invoices outside this period not listed, 3 unpaid.');
  await page.getByRole('button', { name: 'Show all invoices' }).click();
  await expect(rows).toHaveCount(7);
  await page.getByRole('button', { name: 'Only this period' }).click();
  await expect(rows).toHaveCount(4);

  for (const [label, sum] of [
    ['Today', '5.00'], ['Yesterday', '30.00'], ['This week', '35.00'], ['Last week', '70.00'], ['Last month', '200.00'],
    ['This quarter', '305.00'], ['Last quarter', '500.00'], ['This half-year', '805.00'], ['Last half-year', '0.00'],
    ['This year', '805.00'], ['Last year', '1,000.00'], ['All time', '1,805.00'],
  ]) {
    await period.selectOption({ label });
    await expect(total, label).toHaveText(`USD ${sum}`);
  }
  await expect(page.getByTestId('sum-other-USD')).toHaveCount(0);
  await expect(page.getByTestId('period-dates')).toHaveText('All dates');

  // Custom dates start from the period on screen.
  await period.selectOption({ label: 'Last month' });
  await period.selectOption({ label: 'Custom dates' });
  await expect(page.getByLabel('From', { exact: true })).toHaveValue('2026-10-01');
  await page.getByLabel('To', { exact: true }).fill('2026-11-17');
  await expect(total).toHaveText('USD 270.00');
  // Amounts are whole and never run into each other, however narrow the phone.
  for (const width of [page.viewportSize()!.width, 375, 320]) {
    await page.setViewportSize({ width, height: 860 });
    const boxes = await page.locator('.fig .v').evaluateAll((els) => els.map((e) => { const r = document.createRange(); r.selectNodeContents(e); return { n: r.getClientRects().length, l: r.getBoundingClientRect().left, r: r.getBoundingClientRect().right, t: r.getBoundingClientRect().top, b: r.getBoundingClientRect().bottom }; }));
    boxes.forEach((a, i) => {
      expect(a.n).toBe(1);
      boxes.slice(i + 1).forEach((b) => expect(a.r + 4 < b.l || b.r + 4 < a.l || a.b <= b.t || b.b <= a.t).toBe(true));
    });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Kept while moving around the app; other filters still apply.
  const shot = async (name: string) => {
    if (!process.env['SHOTS']) return;
    await page.screenshot({ path: `${process.env['SHOTS']}/period-${name}-${page.viewportSize()!.width}.png` });
  };
  await page.setViewportSize({ width: test.info().project.use.viewport!.width, height: 860 });
  await shot('custom');
  await page.getByRole('navigation', { name: 'Billing documents' }).getByRole('link', { name: 'Quotes' }).click();
  await page.getByRole('navigation', { name: 'Billing documents' }).getByRole('link', { name: 'Invoices', exact: true }).click();
  await expect(total).toHaveText('USD 270.00');
  await period.selectOption({ label: 'This month' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot('month');
  await page.getByRole('button', { name: 'Show all invoices' }).click();
  await expect(rows).toHaveCount(7);
  // Paying an old invoice this month counts as money received this month.
  await page.getByRole('button', { name: /^Mark paid: / }).last().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByTestId('sum-received-USD')).toHaveText('USD 1,000.00');
  await expect(page.getByTestId('sum-other-USD')).toHaveText('USD 700.00');
  await page.getByRole('group', { name: 'Filters' }).getByLabel('Currency').selectOption('KES');
  await expect(page.getByText('No invoices match these filters.')).toBeVisible();
});
