import { expect, Page, test } from '@playwright/test';
import { openApp } from './helpers';

/** Every task belongs to a client (individual, group, or the built-in "Me (personal)"). */

async function addClient(page: Page, name: string, kind: 'individual' | 'group') {
  await openApp(page, '/clients');
  await page.getByLabel('Client name').fill(name);
  await page.getByLabel('Phone', { exact: true }).fill('0712 345 678');
  await page.getByLabel('Client type').selectOption(kind);
  await page.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp('^' + name) })).toBeVisible();
}

async function newProject(page: Page, name: string, defaultClient: string | null, rows: { title: string; client?: string }[] = []) {
  await openApp(page, '/projects/new');
  await page.getByLabel('Project name').fill(name);
  await page.getByLabel('Project type').selectOption('freelance');
  if (defaultClient) await page.getByLabel('Default client').selectOption({ label: defaultClient });
  await page.getByLabel('Hourly rate').fill('40');
  for (const [i, r] of rows.entries()) {
    await page.getByRole('button', { name: 'Add task', exact: true }).click();
    const row = page.getByRole('group', { name: `Task ${i + 1}` });
    await row.getByLabel('Task name').fill(r.title);
    if (r.client) await row.getByLabel('Client').selectOption({ label: r.client });
  }
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByText(`${name} created with ${rows.length} ${rows.length === 1 ? 'task' : 'tasks'}.`)).toBeVisible();
  // Wait for the new project page before starting the next one.
  await expect(page).toHaveURL(/#\/projects\/[0-9a-f-]{36}\/overview/);
}

async function markDone(page: Page, title: string) {
  await openApp(page, '/tasks');
  await page.getByRole('checkbox', { name: `Mark done ${title}` }).check();
  await expect(page.getByRole('checkbox', { name: `Reopen ${title}` })).toBeChecked();
}

async function openClient(page: Page, name: string) {
  await openApp(page, '/clients');
  await page.locator('main').getByRole('link', { name: new RegExp('^' + name.replace(/[()]/g, '\\$&') + ' ') }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp('^' + name.replace(/[()]/g, '\\$&')) })).toBeVisible();
}

test('group and individual clients, client-required tasks, per-client invoicing across projects', async ({ page }) => {
  await addClient(page, 'Studio Collective', 'group');
  // Group clients list member contacts.
  await page.getByLabel('Member name').fill('Dana Reyes');
  await page.getByLabel('Member phone', { exact: true }).fill('+971 50 123 4567');
  await page.getByLabel('Role').fill('Product owner');
  await page.getByRole('button', { name: 'Add member' }).click();
  await expect(page.getByRole('list', { name: 'Group members' })).toContainText('Dana Reyes');
  await addClient(page, 'Ana Silva', 'individual');

  // The clients list pins "Me (personal)" first and shows each kind.
  await openApp(page, '/clients');
  const clientLinks = page.getByRole('table', { name: 'Clients' }).getByRole('link');
  await expect(clientLinks.first()).toContainText('Me (personal)');
  await expect(page.getByRole('link', { name: /^Studio Collective Group/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Ana Silva Individual/ })).toBeVisible();

  // One project with tasks for two clients, and a second project for the group.
  await newProject(page, 'Shared site', 'Studio Collective', [{ title: 'Group homepage' }, { title: 'Ana logo', client: 'Ana Silva' }]);
  await newProject(page, 'Studio app', 'Studio Collective', [{ title: 'Group app screen' }]);
  await newProject(page, 'Open work', null);

  // The task form refuses to save without a client (project without a default client).
  await openApp(page, '/projects');
  await page.getByRole('link', { name: /Open work/ }).first().click();
  await page.getByRole('link', { name: 'Tasks', exact: true }).first().click();
  await page.getByLabel('New task title').fill('Unassigned idea');
  await expect(page.getByRole('button', { name: 'Add task' })).toBeDisabled();
  await page.getByLabel('Client for new task').selectOption({ label: 'Ana Silva' });
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByRole('table', { name: 'Tasks' }).getByRole('link', { name: 'Ana Silva' })).toBeVisible();

  // Quick add requires a client too; a "Me" task goes into a client project.
  await page.getByRole('button', { name: /New task/ }).first().click();
  const qa = page.getByRole('dialog', { name: 'New task' });
  await qa.getByLabel('Task title').fill('My own research');
  await qa.getByLabel('Project').selectOption({ label: 'Open work' });
  await expect(qa.getByLabel('Client')).toHaveValue('');
  await expect(qa.getByText('Choose who this task is for')).toBeVisible();
  await expect(qa.getByRole('button', { name: 'Add task' })).toBeDisabled();
  await qa.getByLabel('Project').selectOption({ label: 'Shared site' });
  await expect(qa.getByLabel('Client').locator('option:checked')).toHaveText('Studio Collective (Group)');
  await qa.getByLabel('Client').selectOption({ label: 'Me (personal)' });
  await qa.getByRole('button', { name: 'Add task' }).click();
  await expect(qa).toBeHidden();

  for (const t of ['Group homepage', 'Ana logo', 'Group app screen', 'My own research']) await markDone(page, t);

  // The task list filters by client (also from the URL).
  await page.getByLabel('Client', { exact: true }).selectOption({ label: 'Me (personal)' });
  await expect(page.getByRole('table', { name: 'Tasks' }).getByRole('row')).toHaveCount(2);

  // Client pages show only their own tasks.
  await openClient(page, 'Ana Silva');
  const anaTable = page.getByRole('table', { name: 'Client tasks' });
  await expect(anaTable.getByRole('row')).toHaveCount(3); // header + Ana logo + Unassigned idea
  await expect(anaTable).toContainText('Ana logo');
  await expect(anaTable).not.toContainText('Group homepage');

  // "Me (personal)": tasks listed, nothing billable, no billing sections, can't be deleted.
  await openClient(page, 'Me (personal)');
  const meTable = page.getByRole('table', { name: 'Client tasks' });
  await expect(meTable).toContainText('My own research');
  await expect(meTable.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByText('Your own work is never billed.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Archive/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Balances' })).toHaveCount(0);

  // "Create invoice" from the group's page bills only its tasks, across two projects, in ONE draft.
  await openClient(page, 'Studio Collective');
  const studioTable = page.getByRole('table', { name: 'Client tasks' });
  await expect(studioTable.getByRole('row')).toHaveCount(3);
  await expect(studioTable).not.toContainText('Ana logo');
  await expect(studioTable).not.toContainText('My own research');
  await studioTable.getByRole('checkbox', { name: 'Select all tasks that can be invoiced' }).check();
  await page.getByRole('button', { name: 'Create invoice from 2 tasks' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  const descriptions = [await page.getByLabel('Line 1 title').inputValue(), await page.getByLabel('Line 2 title').inputValue()];
  expect(descriptions.sort()).toEqual(['Group app screen', 'Group homepage']);
  await expect(page.getByLabel('Line 3 title')).toHaveCount(0);
  await expect(page.getByLabel('Line 1 price')).toHaveValue('40.00');
  // Nothing else of this client is waiting; "Me" is never an invoice recipient.
  await page.getByRole('button', { name: 'Add completed tasks' }).click();
  await expect(page.getByText('No completed tasks for this client are waiting to be invoiced.')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#i-client option', { hasText: 'Me (personal)' })).toHaveCount(0);
  await openApp(page, '/invoices/new');
  await expect(page.locator('#n-client option', { hasText: 'Me (personal)' })).toHaveCount(0);

  // Data persists.
  await page.reload();
  await openClient(page, 'Studio Collective');
  await expect(page.getByRole('list', { name: 'Group members' })).toContainText('Dana Reyes');
});

test('quick add requires a client @mobile', async ({ page }) => {
  await newProject(page, 'Client-less project', null);
  await page.getByRole('button', { name: /New task/ }).first().click();
  const qa = page.getByRole('dialog', { name: 'New task' });
  await qa.getByLabel('Task title').fill('Needs a client');
  await qa.getByLabel('Project').selectOption({ label: 'Client-less project' });
  await expect(qa.getByRole('button', { name: 'Add task' })).toBeDisabled();
  await qa.getByLabel('Client').selectOption({ label: 'Me (personal)' });
  await qa.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByText('Task added.')).toBeVisible();
  await openApp(page, '/tasks');
  await expect(page.getByRole('table', { name: 'Tasks' }).getByRole('row', { name: /Needs a client/ })).toContainText('Me (personal)');
});
