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

test('Cmd/Ctrl+K search finds a task and keyboard opens it', async ({ page }) => {
  await seedTask(page, 'Zephyr outline draft', 'Thesis');
  await openApp(page, '/today');

  await page.keyboard.press('ControlOrMeta+k');
  const box = page.locator('#global-search');
  await expect(box).toBeFocused();
  await box.fill('zephyr outl');
  await box.press('Enter');
  await expect(page).toHaveURL(/#\/search\?q=zephyr/);

  const tasks = page.getByRole('region', { name: /Tasks/ });
  await expect(tasks.getByRole('link', { name: /Zephyr outline draft/ })).toBeVisible();
  // Project result group also present (project created through triage).
  await page.getByLabel('Type', { exact: true }).selectOption('task');
  await expect(page.getByRole('region', { name: /Projects/ })).toHaveCount(0);

  await page.locator('#search-q').focus();
  await page.keyboard.press('ArrowDown');
  await expect(tasks.getByRole('link', { name: /Zephyr outline draft/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/tasks\/[0-9a-f-]{36}/);
});

test('search works offline and shows an empty state @mobile', async ({ page, context }) => {
  await seedTask(page, 'Prepare demo video', 'Side project');
  // Load the search screen once (the dev server has no offline cache for lazy chunks), then go offline.
  await openApp(page, '/search');
  await page.getByRole('link', { name: 'Today', exact: true }).first().click();
  await context.setOffline(true);
  // In-app navigation only (no network): use the shell search box.
  await page.locator('#global-search').fill('demo');
  await page.locator('#global-search').press('Enter');
  await expect(page.getByRole('region', { name: /Tasks/ }).getByRole('link', { name: /Prepare demo video/ })).toBeVisible();
  await page.locator('#search-q').fill('zzzz nothing');
  await expect(page.getByRole('heading', { name: /No results for/ })).toBeVisible();
  await context.setOffline(false);
});
