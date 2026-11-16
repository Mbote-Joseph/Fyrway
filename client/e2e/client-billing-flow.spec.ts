import { expect, Page, test } from '@playwright/test';
import { openApp } from './helpers';

/** "Start from scratch" project for a new client, with two simple tasks and a second phase. */
async function createScratchProject(page: Page) {
  await openApp(page, '/projects/new');
  await expect(page.getByRole('radio', { name: /^Start from scratch/ })).toBeChecked();
  await page.getByLabel('Project name').fill('UAE tasks');
  await page.getByLabel('Project type').selectOption('freelance');
  await page.getByLabel('Or add a new client').fill('Khaled');
  await page.getByLabel('Hourly rate').fill('50');
  for (const [i, title] of ['Design brochure', 'Print run'].entries()) {
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    await page.getByRole('group', { name: `Task ${i + 1}` }).getByLabel('Task name').fill(title);
  }
  // One phase to start; more can be added.
  await expect(page.locator('fy-phase-editor input[id^="ph-title-"]')).toHaveCount(1);
  await page.getByLabel('New phase title').fill('Delivery');
  await page.getByRole('button', { name: 'Add phase' }).click();
  await expect(page.locator('fy-phase-editor input[id^="ph-title-"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByText('UAE tasks created with 2 tasks.')).toBeVisible();
}

async function markDone(page: Page, title: string) {
  await page.getByRole('link', { name: 'Tasks', exact: true }).first().click();
  await page.getByRole('checkbox', { name: `Mark done ${title}` }).check();
  await expect(page.getByRole('checkbox', { name: `Reopen ${title}` })).toBeChecked();
}

async function openClient(page: Page, name: string) {
  await page.goto('/#/clients');
  await expect(page.getByRole('heading', { level: 1, name: 'Clients' })).toBeVisible();
  await page.locator('main').getByRole('link', { name: new RegExp('^' + name + ' ') }).first().click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

test('client tasks: filter unpaid, invoice completed tasks, logo on invoice, paid tasks drop out of the default view', async ({ page }) => {
  await createScratchProject(page);
  await markDone(page, 'Design brochure');

  await openClient(page, 'Khaled');
  const table = page.getByRole('table', { name: 'Client tasks' });
  // Default: not paid → both tasks (one completed and invoiceable, one still open).
  await expect(table.getByRole('row')).toHaveCount(3);
  await expect(table.getByRole('checkbox', { name: 'Select Print run for invoicing' })).toHaveCount(0);
  // Other filters still work.
  await page.getByLabel('Task status').selectOption('done');
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByLabel('Task status').selectOption('all');
  await page.getByLabel('Search tasks').fill('print');
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Reset filters' }).click();

  await table.getByRole('checkbox', { name: 'Select Design brochure for invoicing' }).check();
  if (process.env['SCREENSHOTS']) await page.screenshot({ path: '../docs/screenshots/app-client-tasks.png', fullPage: true });
  await page.getByRole('button', { name: 'Create invoice from 1 task' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  await expect(page.getByLabel('Line 1 description')).toHaveValue('Design brochure');
  await expect(page.getByLabel('Line 1 unit rate')).toHaveValue('50.00');

  // Empty business details are flagged so "From" is never silently blank.
  await expect(page.getByTestId('issuer-missing')).toBeVisible();
  // The PDF embeds the logo image.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF' }).click()]);
  const pdf = (await import('node:fs')).readFileSync((await dl.path())!).toString('latin1');
  expect(pdf.startsWith('%PDF')).toBe(true);
  expect(pdf).toContain('/Subtype /Image');

  // Logo: the Fyrway logo is used until a business logo is uploaded.
  await page.getByRole('button', { name: /preview/i }).first().click();
  const preview = page.frameLocator('iframe').first();
  await expect(preview.locator('img.logo')).toBeVisible();
  if (process.env['SCREENSHOTS']) await page.screenshot({ path: '../docs/screenshots/app-invoice-preview.png', fullPage: true });

  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).not.toHaveText('Draft');

  await openClient(page, 'Khaled');
  await expect(table.getByRole('row', { name: /Design brochure/ })).toContainText('Invoiced, unpaid');

  // Pay in full → the task leaves the default "Not paid" view, and shows under "Paid".
  await table.getByRole('row', { name: /Design brochure/ }).getByRole('link').last().click();
  await page.getByLabel('Amount (USD)').fill('50');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  await openClient(page, 'Khaled');
  await expect(table.getByRole('row', { name: /Design brochure/ })).toHaveCount(0);
  await page.getByLabel('Payment').selectOption('paid');
  await expect(table.getByRole('row', { name: /Design brochure/ })).toContainText('Paid');
});

test('invoice editor: add completed tasks picker bills each task once', async ({ page }) => {
  await createScratchProject(page);
  await markDone(page, 'Design brochure');
  await markDone(page, 'Print run');
  await openClient(page, 'Khaled');
  await page.getByRole('link', { name: 'New invoice' }).click();
  // The client's only billable project is pre-selected.
  await expect(page.getByLabel('Project', { exact: true }).locator('option:checked')).toHaveText(/UAE tasks/);
  await page.getByRole('button', { name: 'Create draft' }).click();

  await page.getByRole('button', { name: 'Add completed tasks' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add completed tasks' });
  await expect(dlg.getByRole('list', { name: 'Completed tasks' }).getByRole('listitem')).toHaveCount(2);
  await dlg.getByRole('button', { name: 'Add 2 tasks' }).click();
  await expect(page.getByText('Added 2 completed tasks.')).toBeVisible();

  await page.getByRole('button', { name: 'Add completed tasks' }).click();
  await expect(page.getByText('No completed tasks for this client are waiting to be invoiced.')).toBeVisible();
});
