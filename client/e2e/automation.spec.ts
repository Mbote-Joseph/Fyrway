import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { openApp, waitForPersisted } from './helpers';

/** Greetings by time of day, work not invoiced, tidy-up, files, contacts, WhatsApp names and backups. */

const iso = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function addClient(page: Page, name: string, phone: string, kind: 'individual' | 'group' = 'individual') {
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill(name);
  await form.getByLabel('Client type').selectOption(kind);
  await form.getByLabel('Phone', { exact: true }).fill(phone);
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(name) })).toBeVisible();
}

async function addProject(page: Page, name: string) {
  const form = page.getByRole('form', { name: 'Add project' });
  await form.getByLabel('Project name').fill(name);
  await form.getByLabel('Hourly rate').fill('80');
  await form.getByRole('button', { name: 'Add project' }).click();
  await expect(page.getByRole('list', { name: 'Client projects' })).toContainText(name);
}

async function addTask(page: Page, title: string, project: string, due?: string) {
  const dlg = page.getByRole('dialog', { name: 'New task' });
  await expect(async () => {
    if (!(await dlg.isVisible())) await page.keyboard.press('ControlOrMeta+n');
    await expect(dlg).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await dlg.getByLabel('Task title').fill(title);
  await dlg.getByLabel('Project', { exact: true }).selectOption({ label: project });
  if (due) await dlg.getByLabel('Due date').fill(due);
  await dlg.getByRole('button', { name: 'Add task' }).click();
  await expect(dlg).toBeHidden();
}

async function openTask(page: Page, title: string) {
  await openApp(page, '/tasks');
  await page.locator('main').getByRole('link', { name: title }).first().click();
  await expect(page).toHaveURL(/#\/tasks\//);
}

async function text(page: Page, click: () => Promise<void>): Promise<{ name: string; body: string }> {
  const [dl] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: dl.suggestedFilename(), body: await readFile((await dl.path())!, 'utf8') };
}

const WINDOWS: [string, string, string][] = [
  ['04:59:30', 'Hi there', 'night'],
  ['05:00:00', 'Good morning', 'morning'],
  ['11:59:00', 'Good morning', 'morning'],
  ['12:00:00', 'Good afternoon', 'afternoon'],
  ['16:59:00', 'Good afternoon', 'afternoon'],
  ['17:00:00', 'Good evening', 'evening'],
  ['21:59:00', 'Good evening', 'evening'],
  ['22:00:00', 'Hi there', 'night'],
];
for (const [time, greeting, period] of WINDOWS) {
  test(`greets with “${greeting}” at ${time}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(`2026-11-23T${time}`));
    await openApp(page, '/today');
    await expect(page.getByTestId('greeting')).toHaveText(greeting);
    await expect(page.locator('.hero')).toHaveAttribute('data-period', period);
  });
}

test('the greeting changes by itself when the hour turns', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-23T11:59:50') });
  await openApp(page, '/today');
  await expect(page.getByTestId('greeting')).toHaveText('Good morning');
  await page.clock.fastForward(15_000);
  await expect(page.getByTestId('greeting')).toHaveText('Good afternoon');
});

test('finished work waits in a small card and its own page until it is invoiced @mobile', async ({ page }) => {
  await addClient(page, 'Acme Studio', '+254712345678');
  await addProject(page, 'Rebrand');
  await openApp(page, '/today');
  for (const t of ['Logo design', 'Style guide', 'Gift poster', 'Still open']) await addTask(page, t, 'Rebrand', iso(0));
  await openApp(page, '/today');
  const due = page.getByRole('region', { name: 'Due today' });
  const card = page.getByTestId('uninvoiced-card');
  await expect(card).toHaveCount(0);
  for (const t of ['Logo design', 'Style guide', 'Gift poster']) await due.getByRole('button', { name: `Mark ${t} done` }).click();
  await expect(card).toContainText('Done, not invoiced');
  await expect(card).toContainText('3 tasks · 1 client · about');
  // Below the current tasks and last in the side column.
  const last = await page.locator('aside.col > :last-child').getAttribute('data-testid');
  expect(last).toBe('uninvoiced-card');
  await card.click();
  await expect(page).toHaveURL(/#\/invoices\/not-invoiced$/);
  const list = page.getByRole('list', { name: 'Tasks for Acme Studio' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await list.getByRole('button', { name: 'Don’t bill Gift poster' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Create invoice for Acme Studio' }).click();
  await expect(page).toHaveURL(/#\/invoices\/[0-9a-f-]{36}/);
  await openApp(page, '/invoices');
  await page.getByRole('link', { name: 'Not invoiced' }).click();
  await expect(page.getByText('Everything is invoiced')).toBeVisible();
  await openApp(page, '/today');
  await expect(card).toHaveCount(0);
});

test('work in a project with billing off is pointed out', async ({ page }) => {
  await addClient(page, 'Acme Studio', '+254712345678');
  const form = page.getByRole('form', { name: 'Add project' });
  await form.getByLabel('Project name').fill('Favour');
  await form.getByLabel('Billing enabled').uncheck();
  await form.getByRole('button', { name: 'Add project' }).click();
  await addTask(page, 'Banner', 'Favour', iso(0));
  await openApp(page, '/today');
  await page.getByRole('region', { name: 'Due today' }).getByRole('button', { name: 'Mark Banner done' }).click();
  await page.getByTestId('uninvoiced-card').click();
  await expect(page.getByRole('note')).toContainText('Billing is turned off in: Favour (1 finished).');
});

test('overdue tasks move to today in one step, with undo', async ({ page }) => {
  await addClient(page, 'Acme Studio', '+254712345678');
  await addProject(page, 'Rebrand');
  await addTask(page, 'Late one', 'Rebrand', iso(-3));
  await addTask(page, 'Late two', 'Rebrand', iso(-1));
  await openApp(page, '/today');
  const overdue = page.getByRole('region', { name: 'Overdue' });
  await overdue.getByRole('button', { name: 'Move all to today' }).click();
  await expect(overdue).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Due today' })).toContainText('Late two');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(overdue).toContainText('3 days overdue');
});

test('started tasks without an update ask for one', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-16T09:00:00'));
  await addClient(page, 'Acme Studio', '+254712345678');
  await addProject(page, 'Rebrand');
  await addTask(page, 'Slow burner', 'Rebrand', '2026-11-16');
  await openApp(page, '/today');
  await page.getByRole('region', { name: 'Due today' }).getByRole('button', { name: 'Start Slow burner' }).click();
  await expect(page.getByRole('region', { name: 'In progress' })).toContainText('Slow burner');
  await waitForPersisted(page, 'Slow burner');
  await page.clock.setFixedTime(new Date('2026-11-21T09:00:00'));
  await page.reload();
  const tidy = page.getByRole('region', { name: 'Update these tasks' });
  await expect(tidy).toContainText('Slow burner');
  await tidy.getByRole('button', { name: 'Still working on Slow burner' }).click();
  await expect(tidy).toHaveCount(0);
});

test('WhatsApp uses the saved name of whoever is chosen, and can save them as a contact', async ({ page }) => {
  await page.context().route('https://wa.me/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'WhatsApp' }));
  await page.clock.setFixedTime(new Date('2026-11-23T08:30:00Z')); // 11:30 in Nairobi, 12:30 in Dubai
  await addClient(page, 'Acme Group', '+254712345678', 'group');
  const m = page.getByRole('form', { name: 'Add member' });
  await m.getByLabel('Member name').fill('Amina Yusuf');
  await m.getByLabel('Member phone', { exact: true }).fill('+971550001234');
  await m.getByLabel('Member phone', { exact: true }).press('Tab');
  await m.getByRole('button', { name: 'Add member' }).click();
  await expect(page.getByRole('list', { name: 'Group members' })).toContainText('Amina Yusuf');

  // The chat itself opens with the greeting and the name.
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Chat with Amina Yusuf on WhatsApp' }).click()]);
  expect(new URL(popup.url()).searchParams.get('text')).toBe('Good afternoon Amina, ');
  await popup.close();

  // Contact cards for the whole group.
  const card = await text(page, () => page.getByRole('button', { name: 'Save to contacts', exact: true }).click());
  expect(card.name).toBe('Acme-Group.vcf');
  expect(card.body).toContain('FN:Amina Yusuf');
  expect(card.body).toContain('waid=971550001234:+971550001234');

  await addProject(page, 'Rebrand');
  await addTask(page, 'Approve logo', 'Rebrand', '2026-11-24');
  await openTask(page, 'Approve logo');
  await page.getByRole('button', { name: 'Remind on WhatsApp' }).click();
  const dlg = page.getByRole('dialog', { name: 'Remind on WhatsApp' });
  const msg = dlg.getByLabel('Message');
  await expect(msg).toHaveValue(/^Good morning Acme, a reminder about “Approve logo”, due tomorrow\.$/);
  await dlg.getByRole('radio', { name: /Amina/ }).check();
  await expect(msg).toHaveValue(/^Good afternoon Amina, a reminder/);
  // Your own wording is kept when you pick someone else.
  await msg.fill('My own words');
  await dlg.getByRole('radio', { name: /Acme/ }).check();
  await expect(msg).toHaveValue('My own words');
});

test('files: several at once on a client and shared, listed together, downloadable @mobile', async ({ page }) => {
  await addClient(page, 'Acme Studio', '+254712345678');
  const files = page.getByRole('region', { name: 'Files' });
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), files.getByRole('button', { name: 'Attach file' }).click()]);
  await fc.setFiles([
    { name: 'brief.txt', mimeType: 'text/plain', buffer: Buffer.from('the brief') },
    { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  ]);
  await expect(page.getByText('Attached 2 files.')).toBeVisible();
  await openApp(page, '/files');
  const shared = page.getByRole('region', { name: 'Shared files' });
  const [fc2] = await Promise.all([page.waitForEvent('filechooser'), shared.getByRole('button', { name: 'Upload files' }).click()]);
  await fc2.setFiles([{ name: 'price-list.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') }]);
  await expect(shared).toContainText('price-list.csv');
  const list = page.getByRole('list', { name: 'Files on work' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('Acme Studio');
  await page.getByLabel('Search files').fill('brief');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  expect((await text(page, () => list.getByRole('button', { name: 'Download brief.txt' }).click())).body).toBe('the brief');
});

test('a backup with files brings everything back on a new device', async ({ page, browser }) => {
  await addClient(page, 'Acme Studio', '+254712345678');
  const files = page.getByRole('region', { name: 'Files' });
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), files.getByRole('button', { name: 'Attach file' }).click()]);
  await fc.setFiles([{ name: 'contract.txt', mimeType: 'text/plain', buffer: Buffer.from('signed') }]);
  await expect(files).toContainText('contract.txt');
  await openApp(page, '/settings/data');
  await expect(page.getByTestId('last-backup')).toHaveText('No backup yet.');
  await page.getByLabel('Include attached files in the exported backup').check();
  const bk = await text(page, () => page.getByRole('button', { name: 'Export JSON backup' }).click());
  expect(bk.name).toMatch(/^fyrway-backup-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(page.getByTestId('last-backup')).toContainText('Last backup:');

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [{ origin: new URL(page.url()).origin, localStorage: [{ name: 'fyrway.auth.offline', value: '1' }] }] } });
  const p2 = await ctx.newPage();
  await openApp(p2, '/settings/data');
  const [fc2] = await Promise.all([p2.waitForEvent('filechooser'), p2.getByRole('button', { name: 'Choose backup file…' }).click()]);
  // As it arrives from WhatsApp: a text file.
  await fc2.setFiles([{ name: 'fyrway-backup.txt', mimeType: 'text/plain', buffer: Buffer.from(bk.body) }]);
  await p2.getByRole('button', { name: 'Restore backup' }).click();
  await expect(p2.getByText(/Backup restored: .*1 file/)).toBeVisible();
  await openApp(p2, '/files');
  expect((await text(p2, () => p2.getByRole('button', { name: 'Download contract.txt' }).click())).body).toBe('signed');
  await ctx.close();
});

test('automatic reminders and my number are saved', async ({ page }) => {
  await page.context().route('https://wa.me/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'WhatsApp' }));
  await openApp(page, '/settings/reminders');
  const rule = page.getByRole('group', { name: 'Work not invoiced' });
  await expect(rule.getByRole('checkbox')).toBeChecked();
  await rule.getByLabel('How often').selectOption('weekly');
  await rule.getByLabel('Time').fill('09:15');
  await page.getByRole('group', { name: 'Plan your day' }).getByRole('checkbox').uncheck();
  await page.getByLabel('Your WhatsApp number', { exact: true }).fill('+254712345678');
  await page.getByLabel('Your WhatsApp number', { exact: true }).press('Tab');
  await expect(page.getByText('Your WhatsApp number is saved.')).toBeVisible();
  await waitForPersisted(page, '09:15');
  await page.reload();
  await expect(rule.getByLabel('How often')).toHaveValue('weekly');
  await expect(rule.getByLabel('Time')).toHaveValue('09:15');
  await expect(page.getByRole('group', { name: 'Plan your day' }).getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByLabel('Your WhatsApp number', { exact: true })).toHaveValue('712 345 678');

  await addClient(page, 'Acme Studio', '+254700000001');
  await addProject(page, 'Rebrand');
  await addTask(page, 'Logo design', 'Rebrand', iso(0));
  await openApp(page, '/today');
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Plan to my WhatsApp' }).click()]);
  const url = new URL(popup.url());
  expect(url.pathname).toBe('/254712345678');
  expect(url.searchParams.get('text')).toContain('*Due today (1)*\n• Logo design (Acme Studio)');
});

test('counts tasks from a chosen day, shows a week of completed work and last week’s average', async ({ page }) => {
  // Finish one task last week, one this week, then look on Tuesday 24 Nov 2026.
  await page.clock.setFixedTime(new Date('2026-11-16T10:00:00'));
  await addClient(page, 'Acme', '+254712345678');
  await addProject(page, 'Site');
  await addTask(page, 'Old logo', 'Site');
  await addTask(page, 'New copy', 'Site');
  await addTask(page, 'Still open', 'Site');
  const tick = async (title: string, day: string) => {
    await openApp(page, '/tasks');
    await page.reload();
    await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
    await page.getByRole('checkbox', { name: `Mark done ${title}` }).click();
    await expect(page.getByRole('checkbox', { name: `Reopen ${title}` })).toBeChecked();
    await waitForPersisted(page, `"completedAt":"${day}`);
  };
  await waitForPersisted(page, 'Still open');
  await tick('Old logo', '2026-11-16');
  await page.clock.setFixedTime(new Date('2026-11-24T10:00:00'));
  await tick('New copy', '2026-11-24');

  // The list: open work and the last 7 days of completed work.
  const table = page.getByRole('table', { name: 'Tasks' });
  await expect(table.getByRole('link', { name: 'Still open' })).toBeVisible();
  await expect(table.getByRole('link', { name: 'New copy' })).toBeVisible();
  await expect(table.getByRole('link', { name: 'Old logo' })).toHaveCount(0);
  await expect(page.getByText('1 earlier completed task is hidden.')).toBeVisible();
  // Searching still finds it, and it is one tap away.
  await page.getByLabel('Filter tasks').fill('Old logo');
  await expect(table.getByRole('link', { name: 'Old logo' })).toBeVisible();
  await page.getByLabel('Filter tasks').fill('');
  await page.getByRole('button', { name: 'Show all completed' }).click();
  await expect(table.getByRole('link', { name: 'Old logo' })).toBeVisible();

  // The count starts where you say and stays that way.
  const counts = page.getByTestId('task-counts');
  await expect(counts).toContainText(/Completed\s*1/);
  await page.getByLabel('Count from').selectOption('All time');
  await expect(counts).toContainText(/Completed\s*2/);
  await page.getByLabel('Count from').selectOption('A date…');
  await page.getByLabel('Start date').fill('2026-11-17');
  await page.getByLabel('Start date').blur();
  await expect(counts).toContainText(/Completed\s*1\s*Added\s*0|1\s*Completed\s*0\s*Added/);
  await waitForPersisted(page, '"taskCountFrom":"2026-11-17"');
  await openApp(page, '/today');
  await expect(page.getByLabel('Start date')).toHaveValue('2026-11-17');

  // Today reports last week's average (1 task over 5 working days) and what beats it.
  const week = page.getByTestId('week-card');
  await expect(week).toContainText('0.2');
  await expect(week).toContainText('1 finished last week');
  await expect(week).toContainText('You’ve matched last week’s total. One more beats it.');
  await week.getByText('Completed in the last 7 days (1)').click();
  await expect(week.getByRole('link', { name: 'New copy' })).toBeVisible();
  if (process.env['WEEK_SHOT']) {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => (document.documentElement.dataset['theme'] = t), theme);
      await page.screenshot({ path: `${process.env['WEEK_SHOT']}/today-${theme}-${page.viewportSize()!.width}.png`, fullPage: true });
    }
    await openApp(page, '/tasks');
    await page.screenshot({ path: `${process.env['WEEK_SHOT']}/tasks-${page.viewportSize()!.width}.png` });
  }
});
