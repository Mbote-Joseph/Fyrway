import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

test('reports sections render with empty data and accessible chart tables @mobile', async ({ page }) => {
  await openApp(page, '/reports');
  await expect(page).toHaveURL(/#\/reports\/flow/);
  await expect(page.getByRole('heading', { name: 'Flow', level: 2 })).toBeVisible();
  await expect(page.getByTestId('metric-wip')).toHaveText('0');
  await expect(page.getByTestId('metric-throughput')).toHaveText('0');
  // Chart → data table alternative.
  await page.getByRole('button', { name: 'Show as table' }).first().click();
  await expect(page.getByRole('table').first()).toBeVisible();
  await page.getByText('How these are measured').click();
  await expect(page.getByText('From the first move to in progress to the last move to done', { exact: false })).toBeVisible();

  const nav = page.getByRole('navigation', { name: 'Report sections' });
  await nav.getByRole('link', { name: 'Workload & capacity' }).click();
  await expect(page.getByRole('heading', { name: 'Workload & capacity', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Weeks' })).toBeVisible();
  await nav.getByRole('link', { name: 'Estimate vs actual' }).click();
  await expect(page.getByRole('heading', { name: 'Estimate vs actual', level: 2 })).toBeVisible();
  await nav.getByRole('link', { name: 'Billing' }).click();
  await expect(page.getByText('No issued invoices yet.')).toBeVisible();
});

test('flow report reflects status moves and links to the filtered work', async ({ page }) => {
  await openApp(page, '/projects/new');
  await page.getByRole('radio', { name: /^Side project/ }).check();
  await page.getByLabel('Project name').fill('Flow demo');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Flow demo' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: 'Tasks', exact: true }).click();
  for (const title of ['Outline chapter', 'Draft intro', 'Collect sources']) {
    await page.getByLabel('New task title').fill(title);
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(page.getByRole('link', { name: title })).toBeVisible();
  }
  await page.getByRole('tablist', { name: 'Task view' }).getByRole('tab', { name: 'Board' }).click();
  // Non-drag status selects on the board.
  for (const title of ['Outline chapter', 'Draft intro', 'Collect sources']) {
    await page.getByLabel(`Status for ${title}`).selectOption('in_progress');
  }
  await page.getByLabel('Status for Collect sources').selectOption('done');
  await expect(page.getByLabel('Status for Collect sources')).toHaveValue('done');

  await openApp(page, '/reports/flow');
  await expect(page.getByTestId('metric-wip')).toHaveText('2');
  await expect(page.getByTestId('metric-throughput')).toHaveText('1');
  await expect(page.getByText('In progress 2 · In review 0')).toBeVisible();

  // Filters: no personal projects → nothing in WIP.
  await page.getByLabel('Project type').selectOption('personal');
  await expect(page.getByTestId('metric-wip')).toHaveText('0');
  await page.getByLabel('Project type').selectOption('');
  await page.getByLabel('Time window').selectOption('30');
  await expect(page.getByTestId('metric-throughput')).toHaveText('1');

  await page.getByRole('link', { name: 'View 2 WIP items' }).click();
  await expect(page).toHaveURL(/#\/tasks\?ids=[0-9a-f-]{36}(%2C|,)[0-9a-f-]{36}$/);
});
