import { expect, test, type Page } from '@playwright/test';
import { addItem, openApp } from './helpers';

/** Every visible form control must sit inside the screen and inside its card/form. */
async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vw = document.documentElement.clientWidth;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main input:not([type=checkbox]):not([type=radio]):not([type=file]), main select, main textarea'))) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
      const box = el.closest('.card, form, dialog, fieldset') as HTMLElement | null;
      const b = box?.getBoundingClientRect();
      const name = el.id || el.getAttribute('aria-label') || el.getAttribute('name') || el.tagName;
      if (r.left < -0.5 || r.right > vw + 0.5) out.push(`${name}: off screen (${Math.round(r.left)}–${Math.round(r.right)} of ${vw})`);
      else if (b && (r.right > b.right + 0.5 || r.left < b.left - 0.5)) out.push(`${name}: outside its ${box!.tagName.toLowerCase()} (${Math.round(r.right)} > ${Math.round(b.right)})`);
    }
    return out;
  });
}

test.describe('forms fit on a phone @mobile', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 1366) > 500, 'phone layout only');

  test('invoice, quote, expense, settings and task forms stay inside the screen', async ({ page }) => {
    const problems: string[] = [];
    const check = async (label: string) => {
      for (const p of await overflowing(page)) problems.push(`${label} › ${p}`);
    };
    await openApp(page, '/clients');
    const form = page.getByRole('form', { name: 'Add client' });
    await check('clients');
    await form.getByLabel('Client name').fill('Sample Holdings With A Rather Long Company Name Ltd');
    await form.getByLabel('Phone', { exact: true }).fill('+971 54 000 0848');
    await form.getByRole('button', { name: 'Add client' }).click();
    await check('client page');
    await page.getByRole('link', { name: 'New invoice' }).click();
    await check('new invoice');
    await page.getByRole('button', { name: 'Create draft' }).click();
    await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
    await addItem(page, 'Design', '1000');
    await check('invoice editor');
    for (const route of ['/invoices/expenses', '/invoices/quotes', '/reports/timesheet', '/reports/tax', '/reports/income', '/settings/general', '/settings/invoicing', '/settings/data', '/today', '/inbox', '/projects']) {
      await openApp(page, route);
      await check(route);
    }
    expect(problems).toEqual([]);
  });
});
