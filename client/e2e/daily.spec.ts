import { expect, Page, test } from '@playwright/test';
import { openApp, openSection } from './helpers';

/** Daily work e2e: Today, Inbox triage, keyboard, board (non-drag), WIP override, timer. All data via the UI. */

function isoDay(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function createProject(page: Page, name: string): Promise<string> {
  await openApp(page, '/projects/new');
  await page.locator('main').getByLabel('Project name').fill(name);
  await page.locator('main').getByLabel('Project type').selectOption('side');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/#\/projects\/[0-9a-f-]{36}/);
  return /#\/projects\/([0-9a-f-]{36})/.exec(page.url())![1];
}

/** Quick add (⌘/Ctrl+N). Returns the new task id when `open` is true. */
async function quickTask(page: Page, title: string, project: string, due?: string, open = false): Promise<string | null> {
  const dlg = page.getByRole('dialog', { name: 'New task' });
  // The shell's dialog close event can race a fast re-open, so retry the shortcut.
  await expect(async () => {
    if (!(await dlg.isVisible())) await page.keyboard.press('ControlOrMeta+n');
    await expect(dlg).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await dlg.getByLabel('Task title').fill(title);
  await dlg.getByLabel('Project', { exact: true }).selectOption({ label: project });
  if (due) await dlg.getByLabel('Due date').fill(due);
  await dlg.getByRole('button', { name: 'Add task' }).click();
  await expect(dlg).toBeHidden();
  if (!open) return null;
  await page.getByRole('status').getByRole('button', { name: 'Open' }).last().click();
  await expect(page).toHaveURL(/#\/tasks\/[0-9a-f-]{36}/);
  return /#\/tasks\/([0-9a-f-]{36})/.exec(page.url())![1];
}

test.describe('Daily work', () => {
  test('Today shows overdue, due-today and blocked work with its reason @mobile', async ({ page }) => {
    await createProject(page, 'Thesis lab');
    await quickTask(page, 'Send ethics form', 'Thesis lab', isoDay(-2));
    await quickTask(page, 'Literature review draft', 'Thesis lab', isoDay(0));
    const id = await quickTask(page, 'Run survey analysis', 'Thesis lab', isoDay(5), true);
    await openSection(page, 'Blocker');
    await page.getByRole('checkbox', { name: 'Blocked', exact: true }).check();
    const reason = page.locator('main').getByLabel('Blocked reason');
    await reason.fill('Waiting for dataset access approval');
    await reason.press('Tab');
    await page.locator('main').getByLabel('Blocked by (who or what we wait on)').fill('Data office');
    await page.locator('main').getByLabel('Blocked by (who or what we wait on)').press('Tab');
    await expect(page.getByRole('status').filter({ hasText: 'waiting on Data office' })).toBeVisible();

    await openApp(page, '/today');
    const overdue = page.getByRole('region', { name: 'Overdue' });
    await expect(overdue.getByRole('link', { name: 'Send ethics form' })).toBeVisible();
    await expect(overdue).toContainText('2 days overdue');
    await expect(page.getByRole('region', { name: 'Due today' }).getByRole('link', { name: 'Literature review draft' })).toBeVisible();
    const blocked = page.getByRole('region', { name: 'Blocked', exact: true });
    await expect(blocked.getByRole('link', { name: 'Run survey analysis' })).toBeVisible();
    await expect(blocked).toContainText('Waiting for dataset access approval');
    await expect(blocked).toContainText('Data office');
    // Do next explains why.
    await expect(page.getByRole('list', { name: 'Why Send ethics form is next' })).toContainText('Overdue by 2 days');

    // Quick actions: unblock and mark done from Today, and the link opens the detail.
    await blocked.getByRole('button', { name: 'Unblock Run survey analysis' }).click();
    await expect(blocked.getByRole('link', { name: 'Run survey analysis' })).toHaveCount(0);
    await overdue.getByRole('button', { name: 'Mark Send ethics form done' }).click();
    await expect(overdue.getByRole('link', { name: 'Send ethics form' })).toHaveCount(0);
    await page.getByRole('region', { name: 'Due today' }).getByRole('link', { name: 'Literature review draft' }).click();
    await expect(page).toHaveURL(/#\/tasks\//);
    expect(id).toBeTruthy();
  });

  test('Inbox capture triages into a project task and keeps it unplanned', async ({ page }) => {
    await createProject(page, 'Client site');
    await openApp(page, '/inbox');
    await page.locator('main').getByLabel('Capture').fill('Client asked for a logo variant');
    await page.locator('main').getByLabel('Type', { exact: true }).selectOption('task');
    await page.locator('main').getByLabel('Work type', { exact: true }).selectOption('unplanned');
    await page.getByRole('button', { name: 'Capture', exact: true }).click();
    await expect(page.getByText('1 unplanned')).toBeVisible();

    await page.getByRole('button', { name: 'Triage “Client asked for a logo variant”' }).click();
    const dlg = page.getByRole('dialog', { name: 'Triage item' });
    await dlg.getByLabel('Triage into').selectOption('task');
    await dlg.getByLabel('Project', { exact: true }).selectOption({ label: 'Client site' });
    await expect(dlg.getByLabel('Work type')).toHaveValue('unplanned');
    await dlg.getByLabel('Priority').selectOption('high');
    await dlg.getByLabel('Due date').fill(isoDay(0));
    await dlg.getByRole('button', { name: 'Create task' }).click();
    await expect(page.getByText('Task created from Inbox.')).toBeVisible();
    await expect(page.getByText('Inbox zero')).toBeVisible();
    await page.getByRole('tab', { name: /Triaged and archived/ }).click();
    await expect(page.getByRole('list', { name: 'Inbox history' })).toContainText('Triaged');

    await openApp(page, '/today');
    const due = page.getByRole('region', { name: 'Due today' });
    await expect(due.getByRole('link', { name: 'Client asked for a logo variant' })).toBeVisible();
    await expect(due).toContainText('Unplanned');
    await due.getByRole('link', { name: 'Client asked for a logo variant' }).click();
    await expect(page.locator('main').getByLabel('Work type', { exact: true })).toHaveValue('unplanned');
    await expect(page.locator('main').getByLabel('Urgency', { exact: true })).toHaveValue('high');
  });

  test('keyboard: Ctrl/⌘+N adds a task and Ctrl/⌘+K search finds it', async ({ page }) => {
    await createProject(page, 'Side app');
    await openApp(page, '/today');
    await quickTask(page, 'Write release notes', 'Side app');
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.locator('#global-search')).toBeFocused();
    await page.keyboard.type('release notes');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/search/);
    await expect(page.getByRole('link', { name: /Write release notes/ }).first()).toBeVisible();
  });

  test('board moves cards with buttons and the WIP override is logged with its reason', async ({ page }) => {
    await createProject(page, 'Senior capstone');
    await openApp(page, '/today');
    for (const t of ['Task A', 'Task B', 'Task C', 'Task D']) await quickTask(page, t, 'Senior capstone');
    await openApp(page, '/tasks?view=board');
    const col = (name: string) => page.getByRole('listitem', { name: `${name} column` });
    await expect(col('Ready').getByRole('link')).toHaveCount(4);

    // Reorder within the column without dragging.
    const firstBefore = await col('Ready').getByRole('link').first().textContent();
    await col('Ready').getByRole('button', { name: `Move ${firstBefore?.trim()} down` }).click();
    await expect(col('Ready').getByRole('link').nth(1)).toHaveText(firstBefore!.trim());

    // Default policy: 3 in progress. Three moves are fine.
    for (const t of ['Task A', 'Task B', 'Task C']) {
      await page.getByRole('button', { name: `Move ${t} right` }).click();
      await expect(col('In progress').getByRole('link', { name: t })).toBeVisible();
    }
    // Fourth hits the limit: keep in Ready first.
    await page.getByRole('button', { name: 'Move Task D right' }).click();
    const wip = page.getByRole('dialog', { name: 'WIP limit reached' });
    await expect(wip).toBeVisible();
    await wip.getByRole('button', { name: 'Keep in Ready' }).click();
    await expect(col('Ready').getByRole('link', { name: 'Task D' })).toBeVisible();

    // Then override with a reason via the status select.
    await page.locator('main').getByLabel('Status for Task D').selectOption('in_progress');
    await expect(wip).toBeVisible();
    await wip.getByRole('button', { name: 'Override and start' }).click();
    await expect(wip.getByRole('alert')).toContainText('Give a reason');
    await wip.getByLabel('Reason for overriding').fill('Client demo moved to tomorrow');
    await wip.getByRole('button', { name: 'Override and start' }).click();
    await expect(col('In progress').getByRole('link', { name: 'Task D' })).toBeVisible();

    // Move back left with the button, then check the activity log on the detail page.
    await page.getByRole('button', { name: 'Move Task A left' }).click();
    await expect(col('Ready').getByRole('link', { name: 'Task A' })).toBeVisible();
    await col('In progress').getByRole('link', { name: 'Task D' }).click();
    await openSection(page, 'Comments and activity');
    await expect(page.getByRole('list', { name: 'Activity' })).toContainText('WIP limit overridden');
    await expect(page.getByRole('list', { name: 'Activity' })).toContainText('Client demo moved to tomorrow');
  });

  test('timer keeps running across reload and stopping creates a time entry @mobile', async ({ page }) => {
    await createProject(page, 'Freelance logo');
    await openApp(page, '/today');
    await quickTask(page, 'Sketch logo concepts', 'Freelance logo', undefined, true);
    await openSection(page, 'Time');
    await page.getByRole('button', { name: 'Start timer' }).click();
    await expect(page.getByText('Timer running')).toBeVisible();
    await page.waitForTimeout(1200);
    await page.reload();
    await expect(page.getByText('Timer running')).toBeVisible();
    await expect(page.getByTestId('timer-elapsed')).toHaveText(/0:0\d:\d\d/);
    await page.getByRole('button', { name: 'Stop timer' }).click();
    await expect(page.getByRole('button', { name: 'Start timer' })).toBeVisible();
    const entries = page.getByRole('table', { name: 'Time entries' });
    await expect(entries.getByRole('row')).toHaveCount(2);
    await expect(entries).toContainText('Timer');
    await page.reload();
    await expect(page.getByRole('table', { name: 'Time entries' })).toContainText('1m');
  });
});
