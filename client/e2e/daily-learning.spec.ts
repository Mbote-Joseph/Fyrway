import { expect, Page, test } from '@playwright/test';
import { openApp } from './helpers';

/** Create a project (project wizard) and a task (shell quick add ⌘N) through the UI. */
async function seedTask(page: Page, text: string, projectName: string) {
  await openApp(page, '/projects/new');
  await page.getByLabel('Project name').fill(projectName);
  await page.getByLabel('Project type').selectOption('personal');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/#\/projects\/[0-9a-f-]{36}/);
  await page.keyboard.press('ControlOrMeta+n');
  const dlg = page.getByRole('dialog', { name: 'New task' });
  await dlg.getByLabel('Task title').fill(text);
  await dlg.getByLabel('Project').selectOption({ label: projectName });
  await dlg.getByRole('button', { name: 'Add task' }).click();
  await expect(dlg).toBeHidden();
}

test('retrospective action item becomes a task @mobile', async ({ page }) => {
  await seedTask(page, 'Draft methodology chapter', 'Thesis');

  await openApp(page, '/learning?tab=retros');
  await expect(page.getByRole('heading', { name: 'Learning', level: 1 })).toBeVisible();
  await page.getByLabel('Retrospective title').fill('Proposal phase retro');
  await page.getByLabel('Template').selectOption('four_ls');
  await page.getByRole('form', { name: 'New retrospective' }).getByLabel('Project', { exact: true }).selectOption({ label: 'Thesis' });
  await page.getByRole('button', { name: 'Start retrospective' }).click();

  const retro = page.getByRole('article', { name: 'Proposal phase retro' });
  await expect(retro.getByRole('heading', { name: 'What should you repeat on the next project?' })).toBeVisible();
  await retro.getByLabel('Add to Learned').fill('Supervisor feedback takes a week');
  await retro.getByLabel('Add to Learned').press('Enter');
  await expect(retro.getByText('Supervisor feedback takes a week')).toBeVisible();

  await retro.getByLabel('New action item').fill('Book supervisor feedback slots two weeks ahead');
  await retro.getByRole('button', { name: 'Add action' }).click();
  await retro.getByRole('button', { name: /Create task/ }).click();
  await expect(retro.getByRole('link', { name: 'Open task' })).toBeVisible();

  // Persisted and linked: reload, then open the task.
  await page.reload();
  await openApp(page, '/learning?tab=retros');
  await page.getByRole('article', { name: 'Proposal phase retro' }).getByRole('link', { name: 'Open task' }).click();
  await expect(page).toHaveURL(/#\/tasks\/[0-9a-f-]{36}/);

  // The new task is a real task record: it is found by search under Tasks.
  await openApp(page, '/search?q=supervisor%20feedback%20slots');
  await expect(page.getByRole('region', { name: /Tasks/ }).getByRole('link', { name: /Book supervisor feedback slots two weeks ahead/ })).toBeVisible();
});

test('decision, lesson promoted to template, and experiment follow-up', async ({ page }) => {
  await seedTask(page, 'Set up analysis notebook', 'Senior project');
  await openApp(page, '/learning?tab=decisions');
  await page.getByLabel('Decision title').fill('Use survey data instead of interviews');
  await page.getByLabel('Context', { exact: true }).fill('Interview approvals take too long.');
  await page.getByRole('button', { name: 'Add decision' }).click();
  await expect(page.getByRole('list', { name: 'Decision log' }).getByText('Use survey data instead of interviews')).toBeVisible();

  await page.getByRole('tab', { name: 'Lessons learned' }).click();
  await page.getByLabel('Lesson learned').fill('Request dataset access in week one');
  await page.getByRole('button', { name: 'Add lesson' }).click();
  await page.getByRole('button', { name: /Promote to template/ }).click();
  await expect(page.getByText(/In template: My practices/)).toBeVisible();

  await page.getByRole('tab', { name: 'Experiments' }).click();
  await page.getByLabel('Experiment title').fill('Two focus blocks per day');
  await page.getByRole('form', { name: 'Start a time-boxed experiment' }).getByLabel('Project', { exact: true }).selectOption({ label: 'Senior project' });
  await page.getByLabel('Hypothesis').fill('If I block two focus sessions, cycle time drops.');
  await page.getByRole('button', { name: 'Start experiment' }).click();
  const exp = page.getByRole('article', { name: 'Two focus blocks per day' });
  await exp.getByLabel('Outcome').selectOption('validated');
  await exp.getByLabel('Follow-up').fill('Add focus blocks to the weekly plan');
  await exp.getByLabel('Follow-up').press('Tab');
  await exp.getByRole('button', { name: 'Create follow-up task' }).click();
  await expect(exp.getByRole('link', { name: 'Open follow-up task' })).toBeVisible();
  await expect(exp.locator('span.chip')).toHaveText('Validated');
});
