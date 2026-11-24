import { expect, Page, test } from '@playwright/test';
import { addItem, openApp } from './helpers';

const pad = (x: number) => String(x).padStart(2, '0');
/** Local date + HH:mm `minutes` from now. */
function localAt(minutes: number) {
  const d = new Date(Date.now() + minutes * 60_000);
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/**
 * Records every `new Notification(title)` and pins the permission state. Headless
 * Chromium reports "denied" even after grantPermissions, so the state is set explicitly
 * (granted tests also call context.grantPermissions for headed runs).
 */
async function instrumentNotifications(page: Page, state: 'granted' | 'denied') {
  await page.addInitScript((forced) => {
    const shown: string[] = [];
    (window as unknown as { __shown: string[] }).__shown = shown;
    function Spy(this: { onclick: unknown; close: () => void }, title: string) {
      shown.push(title);
      this.onclick = null;
      this.close = () => undefined;
    }
    Object.defineProperty(Spy, 'permission', { get: () => forced });
    (Spy as unknown as { requestPermission: () => Promise<string> }).requestPermission = () => Promise.resolve(forced);
    (window as unknown as { Notification: unknown }).Notification = Spy;
  }, state);
}

/** Issue a one-line invoice and open its follow-up reminder editor. */
async function issuedInvoice(page: Page) {
  await openApp(page, '/clients');
  await page.getByLabel('Client name').fill('Harbor Co');
  await page.getByLabel('Phone', { exact: true }).fill('0712 345 678');
  await page.getByLabel('Default currency').selectOption('USD');
  await page.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Harbor Co' })).toBeVisible();
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await addItem(page, 'Consulting', '200');
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued');
  return page.url();
}

async function addReminder(page: Page, at: { date: string; time: string }) {
  const section = page.getByRole('region', { name: 'Follow-up reminders' });
  await section.getByRole('button', { name: 'Add reminder' }).click();
  const form = section.getByRole('form', { name: 'New reminder' });
  await form.getByLabel('Date').fill(at.date);
  await form.getByLabel('Time', { exact: true }).fill(at.time);
  await form.getByRole('button', { name: 'Add reminders' }).click();
  await expect(page.getByText(/reminders? added/)).toBeVisible();
}

const upcomingRows = (page: Page) => page.getByRole('table', { name: 'Upcoming alerts' }).locator('tbody tr');

test('scheduled reminder appears in Upcoming alerts; snooze, edit and payment keep the list exact', async ({ page, context }) => {
  await context.grantPermissions(['notifications']);
  await instrumentNotifications(page, 'granted');
  const invoiceUrl = await issuedInvoice(page);
  await addReminder(page, localAt(3));

  await page.goto('/#/settings/reminders');
  await expect(page.getByTestId('notif-permission')).toHaveText('Allowed');
  await expect(upcomingRows(page)).toHaveCount(1);
  await expect(upcomingRows(page).first()).toContainText('Invoice FYR-0001 follow-up');
  await expect(upcomingRows(page).first()).toContainText('Scheduled');

  // Snooze → still exactly one alert, now snoozed (10 minutes from now).
  await upcomingRows(page).first().getByRole('button', { name: /Snooze/ }).click();
  await expect(upcomingRows(page)).toHaveCount(1);
  await expect(upcomingRows(page).first()).toContainText('Snoozed');
  await expect(upcomingRows(page).first()).toContainText('Scheduled');

  // Edit the time → the old OS entry is replaced, no duplicate.
  await page.goto(invoiceUrl);
  const section = page.getByRole('region', { name: 'Follow-up reminders' });
  await section.getByRole('button', { name: /Edit reminder/ }).click();
  const later = localAt(20);
  await section.getByLabel('Date').fill(later.date);
  await section.getByLabel('Time', { exact: true }).fill(later.time);
  await section.getByRole('button', { name: 'Save reminder' }).click();
  await page.goto('/#/settings/reminders');
  await expect(upcomingRows(page)).toHaveCount(1);
  await expect(upcomingRows(page).first()).toContainText('Due now');
  await expect(upcomingRows(page).first()).not.toContainText('Snoozed');
  await expect(upcomingRows(page).first()).toContainText('Scheduled');

  // Paying the invoice in full makes the follow-up ineligible → cancelled.
  await page.goto(invoiceUrl);
  await page.getByLabel(/^Amount/).fill('200.00');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid');
  await page.goto('/#/settings/reminders');
  await expect(page.getByText('No upcoming alerts.')).toBeVisible();

  // Reload: state persisted, still nothing scheduled.
  await page.reload();
  await expect(page.getByText('No upcoming alerts.')).toBeVisible();
});

test('test notification fires through the OS notification API', async ({ page, context }) => {
  await context.grantPermissions(['notifications']);
  await instrumentNotifications(page, 'granted');
  await openApp(page, '/settings/reminders');
  await expect(page.getByTestId('notif-permission')).toHaveText('Allowed');
  await expect(page.getByText('Reminders with the app closed:')).toContainText('only while Fyrway is open');
  await page.getByRole('button', { name: 'Send a test notification' }).click();
  await expect(page.getByText('Test notification scheduled for')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __shown: string[] }).__shown), { timeout: 20_000 }).toContain('Fyrway test reminder');
});

test('permission denied shows fallback messaging and due reminders in-app @mobile', async ({ page }) => {
  await instrumentNotifications(page, 'denied');
  await issuedInvoice(page);
  await addReminder(page, localAt(-2)); // already due
  await expect(page.getByText(/Reminder: Invoice FYR-0001 follow-up/)).toBeVisible({ timeout: 15_000 });
  await page.goto('/#/settings/reminders');
  await expect(page.getByTestId('notif-permission')).toHaveText('Blocked');
  await expect(page.getByText(/Notifications are blocked for Fyrway/)).toBeVisible();
  const due = page.getByRole('region', { name: 'Due now' });
  await expect(due.getByText('Invoice FYR-0001 follow-up')).toBeVisible();
  await due.getByRole('button', { name: /Dismiss/ }).click();
  await expect(page.getByRole('region', { name: 'Due now' })).toHaveCount(0);
  const shown = await page.evaluate(() => (window as unknown as { __shown: string[] }).__shown);
  expect(shown).toEqual([]);
});

test('an unanswered reminder sounds, rings again every 10 minutes and stops when answered', async ({ page }) => {
  await page.addInitScript(() => {
    const played: number[] = [];
    (window as unknown as { __played: number[] }).__played = played;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.includes('fyrway_reminder.wav')) played.push(Date.now());
      return Promise.resolve();
    };
  });
  await instrumentNotifications(page, 'granted');
  await page.clock.install({ time: new Date('2026-11-24T09:00:00') });
  await issuedInvoice(page);
  await addReminder(page, { date: '2026-11-24', time: '10:00' });
  await openApp(page, '/settings/reminders');
  const shown = () => page.evaluate(() => (window as unknown as { __shown: string[] }).__shown.filter((t) => t.includes('follow-up')).length);
  const played = () => page.evaluate(() => (window as unknown as { __played: number[] }).__played.length);
  await page.clock.runFor(61 * 60_000);
  await expect.poll(shown).toBe(1);
  expect(await played()).toBeGreaterThan(0);
  await page.clock.runFor(10 * 60_000);
  await expect.poll(shown).toBe(2);

  // Snooze from the bar: quiet, then it comes back and rings again.
  const bar = page.getByRole('status', { name: 'Unanswered reminders' });
  await expect(bar).toContainText('Invoice FYR-0001 follow-up');
  await bar.getByRole('button', { name: /^Snooze Invoice/ }).click();
  await expect(bar.getByText('Invoice FYR-0001')).toHaveCount(0);
  await page.clock.runFor(9 * 60_000);
  expect(await shown()).toBe(2);
  await page.clock.runFor(2 * 60_000);
  await expect.poll(shown).toBe(3);

  // Stop: never again.
  await bar.getByRole('button', { name: /^Stop Invoice/ }).click();
  await expect(bar.getByText('Invoice FYR-0001')).toHaveCount(0);
  const quiet = await shown();
  await page.clock.runFor(60 * 60_000);
  expect(await shown()).toBe(quiet);

  // The sound can be heard and the repeat changed in Settings.
  const n = await played();
  await page.getByRole('button', { name: 'Play sound' }).click();
  await expect.poll(played).toBe(n + 1);
  await page.getByLabel('Ring again every').selectOption('Don’t repeat');
  await expect(page.getByLabel('Ring again every')).toHaveValue(/0$/);
});
