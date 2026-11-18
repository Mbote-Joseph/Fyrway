import { expect, test } from '@playwright/test';
import { openApp, openSection, waitForPersisted } from './helpers';

test('new project creates only the simple tasks you add (name, due date, urgency) @mobile', async ({ page }) => {
  await openApp(page, '/projects/new');
  await page.getByRole('radio', { name: /^Freelance client project/ }).check();
  await page.getByLabel('Project name').fill('Client website');
  // Template example tasks are suggestions only.
  await expect(page.getByRole('button', { name: /Add suggested task:/ }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  const row1 = page.getByRole('group', { name: 'Task 1' });
  await row1.getByLabel('Task name').fill('Send proposal draft');
  await row1.getByLabel('Due date').fill('2030-01-15');
  await row1.getByLabel('Urgency').selectOption('urgent');

  const suggestion = page.getByRole('button', { name: /Add suggested task:/ }).first();
  const suggested = ((await suggestion.textContent()) ?? '').replace(/^\+\s*/, '').trim();
  await suggestion.click();
  await expect(page.getByRole('group', { name: 'Task 2' }).getByLabel('Task name')).toHaveValue(suggested);

  // Every task needs a client: without a default client the project can't be created yet.
  await expect(page.getByText('Choose a client for each task, or set a default client in Details.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create project' })).toBeDisabled();
  await page.getByLabel('Or add a new client').fill('Acme Ltd');
  await expect(row1.getByRole('combobox', { name: 'Client' })).toHaveAttribute('placeholder', 'Default: Acme Ltd');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByText('Client website created with 2 tasks.')).toBeVisible();

  await page.getByRole('link', { name: 'Tasks', exact: true }).first().click();
  const table = page.getByRole('table', { name: 'Tasks' });
  await expect(table.getByRole('row')).toHaveCount(3); // header + 2 tasks
  await expect(table.getByText('Send proposal draft')).toBeVisible();
  await expect(table.getByText(suggested)).toBeVisible();
  await expect(table.getByText('Urgent')).toBeVisible();
  await expect(table.getByRole('link', { name: 'Acme Ltd' })).toHaveCount(2);

  // Adding a task inside the project asks for the same three things.
  await page.getByLabel('New task title').fill('Book review call');
  await page.getByLabel('Due date', { exact: true }).fill('2030-01-20');
  await page.getByLabel('Urgency', { exact: true }).selectOption('high');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(table.getByRole('row')).toHaveCount(4);
  await page.reload();
  await expect(page.getByRole('table', { name: 'Tasks' }).getByText('Book review call')).toBeVisible();
});

test('task and project pages ask only for the essentials; optional sections fold until used @mobile', async ({ page }) => {
  await openApp(page, '/projects/new');
  await page.getByLabel('Project name').fill('Essay');
  await page.getByLabel('Project type').selectOption('personal');
  // Essentials visible; optional project fields folded.
  await expect(page.getByLabel('Project due date')).toBeVisible();
  await expect(page.getByLabel('Objective')).toBeHidden();
  await expect(page.getByLabel('Planned start')).toBeHidden();
  await page.getByRole('button', { name: 'Add task', exact: true }).click();
  await page.getByRole('group', { name: 'Task 1' }).getByLabel('Task name').fill('Outline essay');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByText('Essay created with 1 task.')).toBeVisible();

  await page.getByRole('link', { name: 'Tasks', exact: true }).first().click();
  await page.getByRole('table', { name: 'Tasks' }).getByRole('link', { name: 'Outline essay' }).click();
  const main = page.locator('main');
  // The important details are right there.
  for (const label of ['Client', 'Status', 'Urgency', 'Due date']) await expect(main.getByLabel(label, { exact: true })).toBeVisible();
  await expect(main.getByRole('textbox', { name: 'Description' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Checklist', exact: true })).toBeVisible();
  await expect(main.getByRole('region', { name: 'Task reminders' })).toBeVisible();
  // Optional fields and sections are folded.
  await expect(main.getByLabel('Assignee')).toBeHidden();
  await expect(main.getByLabel('Work type')).toBeHidden();
  await expect(main.getByRole('region', { name: 'Custom fields' })).toBeHidden();
  await expect(main.getByRole('region', { name: 'Dependencies' })).toBeHidden();

  // Once a section holds something it opens by itself, so nothing filled in is hidden.
  await openSection(page, 'Subtasks');
  await main.getByLabel('Subtask title').fill('Find three sources');
  await main.getByRole('button', { name: 'Add subtask' }).click();
  await page.getByRole('link', { name: 'Essay' }).first().click();
  await page.goBack();
  await expect(main.getByRole('region', { name: 'Subtasks' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Subtasks', exact: true }).locator('xpath=..')).toContainText('1');
  await main.getByText('More details').click();
  await main.getByLabel('Assignee').fill('Jordan Ng');
  await main.getByLabel('Assignee').press('Tab');
  await waitForPersisted(page, 'Jordan Ng');
  await page.reload();
  await expect(main.getByLabel('Assignee')).toHaveValue('Jordan Ng');
});
