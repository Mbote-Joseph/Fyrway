import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

test('shell navigation reaches every main destination @mobile', async ({ page, isMobile }) => {
  await openApp(page);
  const dests = ['Today', 'Inbox', 'Projects', 'Calendar', 'Notes', 'Clients', 'Invoices', 'Reports', 'Learning', 'Settings'];
  for (const d of dests) {
    if (isMobile && !['Today', 'Inbox', 'Projects', 'Calendar'].includes(d)) {
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('dialog', { name: 'More destinations' }).getByRole('link', { name: d }).click();
    } else {
      const nav = page.getByRole('navigation', { name: isMobile ? 'Main (mobile)' : 'Main', exact: true });
      await nav.getByRole('link', { name: d }).click();
    }
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  }
});

test('keyboard shortcut opens quick add and captures to inbox', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('ControlOrMeta+i');
  await page.getByLabel('What needs attention?').fill('Call the printer about poster');
  await page.getByRole('button', { name: 'Add to Inbox' }).click();
  await expect(page.getByText('Captured to Inbox.')).toBeVisible();
});
