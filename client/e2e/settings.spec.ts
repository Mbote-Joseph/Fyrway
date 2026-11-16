import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openApp } from './helpers';

async function storageCount(page: Page, type: string) {
  const row = page.getByRole('table', { name: 'Records on this device' }).getByRole('row', { name: new RegExp(`^${type} \\d`) });
  return row;
}

test('settings shell lists every section @mobile', async ({ page }) => {
  await openApp(page, '/settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  for (const s of ['General', 'Workspace', 'Invoicing', 'Reminders', 'Sync & account', 'Data', 'Trash', 'About']) {
    await expect(nav.getByRole('link', { name: s })).toBeVisible();
  }
  await expect(page).toHaveURL(/#\/settings\/general$/);
  await nav.getByRole('link', { name: 'About' }).click();
  await expect(page.getByText('SIL Open Font License 1.1', { exact: false })).toBeVisible();
});

test('WIP limits and working days persist after reload', async ({ page }) => {
  await openApp(page, '/settings/workspace');
  await page.getByLabel('Workspace WIP limit').fill('4');
  await page.getByLabel('WIP limit: In review').fill('2');
  await page.getByLabel('Saturday').check();
  await page.getByLabel('Friday').uncheck();
  await page.getByLabel('Aging threshold (days)').fill('10');
  await page.getByLabel('Holiday date').fill('2026-12-25');
  await page.getByRole('button', { name: 'Add holiday' }).click();
  await page.getByRole('button', { name: 'Save workspace settings' }).click();
  await expect(page.getByText('Workspace settings saved.')).toBeVisible();

  await page.reload();
  await openApp(page, '/settings/workspace');
  await expect(page.getByLabel('Workspace WIP limit')).toHaveValue('4');
  await expect(page.getByLabel('WIP limit: In review')).toHaveValue('2');
  await expect(page.getByLabel('Saturday')).toBeChecked();
  await expect(page.getByLabel('Friday')).not.toBeChecked();
  await expect(page.getByLabel('Monday')).toBeChecked();
  await expect(page.getByLabel('Aging threshold (days)')).toHaveValue('10');
  await expect(page.getByRole('button', { name: /Remove holiday/ })).toHaveCount(1);
});

test('invoicing settings explain local numbering and persist the prefix', async ({ page }) => {
  await openApp(page, '/settings/invoicing');
  await page.getByLabel('Business name').fill('Ember Studio');
  await page.getByLabel('Invoice number prefix').fill('EMB');
  await expect(page.getByText(/Local workspace: numbers come from this device's series EMB-0001/)).toBeVisible();
  await page.getByRole('button', { name: 'Save invoicing settings' }).click();
  await expect(page.getByText('Invoicing settings saved.')).toBeVisible();
  await page.reload();
  await openApp(page, '/settings/invoicing');
  await expect(page.getByLabel('Invoice number prefix')).toHaveValue('EMB');
  await expect(page.getByLabel('Business name')).toHaveValue('Ember Studio');
});

test('demo data can be loaded and removed', async ({ page }) => {
  await openApp(page, '/settings/data');
  await page.getByRole('button', { name: 'Load demo data' }).click();
  await expect(page.getByText(/Demo data loaded \(\d+ records\)/)).toBeVisible();
  await expect(page.getByText(/\d+ demo records in this workspace/)).toBeVisible();
  await expect(await storageCount(page, 'Project')).toContainText('7');
  await expect(await storageCount(page, 'Invoice')).toBeVisible();

  // Survives reload, then removal is complete.
  await page.reload();
  await openApp(page, '/settings/data');
  await expect(page.getByText(/\d+ demo records in this workspace/)).toBeVisible();
  await page.getByRole('button', { name: 'Remove demo data' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove demo data' }).click();
  await expect(page.getByText(/Demo data removed/)).toBeVisible();
  const records = page.getByRole('table', { name: 'Records on this device' });
  await expect(records.getByRole('row', { name: /^(Project|Task|Invoice) \d/ })).toHaveCount(0);
  // Only the built-in "Me (personal)" client remains.
  await expect(records.getByRole('row', { name: /^Client 1\b/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Remove demo data' })).toBeDisabled();
});

test('JSON backup export downloads and import restores deleted data', async ({ page }) => {
  await openApp(page, '/settings/data');
  await page.getByRole('button', { name: 'Load demo data' }).click();
  await expect(page.getByText(/Demo data loaded/)).toBeVisible();

  const downloadP = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON backup' }).click();
  const download = await downloadP;
  expect(download.suggestedFilename()).toMatch(/^fyrway-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const file = await download.path();
  const json = JSON.parse(await readFile(file, 'utf8'));
  expect(json.format).toBe('fyrway-backup');
  expect(json.records.project).toHaveLength(7);
  expect(json.records.invoice.map((i: { currency: string }) => i.currency).sort()).toEqual(['AED', 'KES', 'USD']);

  // Delete everything (typed confirmation).
  await page.getByRole('button', { name: 'Delete workspace data…' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel(/Type the workspace name/).fill('wrong');
  await dlg.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByText('The name did not match. Nothing was deleted.')).toBeVisible();
  await page.getByRole('button', { name: 'Delete workspace data…' }).click();
  await dlg.getByLabel(/Type the workspace name/).fill('My work');
  await dlg.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByText(/Deleted \d+ records from this device/)).toBeVisible();
  await expect(page.getByRole('table', { name: 'Records on this device' }).getByRole('row', { name: /^Project \d/ })).toHaveCount(0);

  // Restore: preview counts first, then apply.
  const chooserP = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose backup file…' }).click();
  await (await chooserP).setFiles(file);
  await expect(page.getByText(/Restore preview: \d+ new, 0 updated/)).toBeVisible();
  await expect(page.getByRole('table', { name: 'Restore preview by record type' }).getByRole('row', { name: /^Project 7 / })).toBeVisible();
  await page.getByRole('button', { name: 'Restore backup' }).click();
  await expect(page.getByText(/Backup restored: \d+ new/)).toBeVisible();
  await page.reload();
  await openApp(page, '/settings/data');
  await expect(await storageCount(page, 'Project')).toContainText('7');

  // Importing the same file again changes nothing.
  const chooser2 = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose backup file…' }).click();
  await (await chooser2).setFiles(file);
  await expect(page.getByText(/Restore preview: 0 new, 0 updated, 0 restored/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restore backup' })).toBeDisabled();
});

test('trash restore and permanent delete', async ({ page }) => {
  await openApp(page, '/settings/trash');
  await expect(page.getByText('Trash is empty')).toBeVisible();

  // Delete a recorded decision through the Learning log, then restore it from Trash.
  await openApp(page, '/learning');
  await page.getByRole('tab', { name: /Decision/ }).or(page.getByRole('link', { name: /Decision/ })).first().click().catch(() => undefined);
  await page.getByLabel('Decision title').fill('Use weekly reviews');
  await page.getByLabel('Decision', { exact: true }).fill('Review flow every Friday.');
  await page.getByRole('button', { name: 'Add decision' }).click();
  await page.getByRole('button', { name: 'Delete decision Use weekly reviews' }).click();
  await expect(page.getByText('Moved to Trash.')).toBeVisible();
  await page.getByLabel('Decision title').fill('Drop daily standups');
  await page.getByLabel('Decision', { exact: true }).fill('Async updates instead.');
  await page.getByRole('button', { name: 'Add decision' }).click();
  await page.getByRole('button', { name: 'Delete decision Drop daily standups' }).click();

  await openApp(page, '/settings/trash');
  const list = page.getByRole('list', { name: 'Deleted items' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Restore Use weekly reviews' }).click();
  await expect(page.getByText('Restored “Use weekly reviews”.')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Delete permanently Drop daily standups' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByText('Trash is empty')).toBeVisible();

  await page.reload();
  await openApp(page, '/learning');
  await page.getByRole('tab', { name: /Decision/ }).or(page.getByRole('link', { name: /Decision/ })).first().click().catch(() => undefined);
  await expect(page.getByRole('list', { name: 'Decision log' })).toContainText('Use weekly reviews');
  await expect(page.getByRole('list', { name: 'Decision log' })).not.toContainText('Drop daily standups');
});
