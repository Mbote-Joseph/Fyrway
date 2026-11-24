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

test('cycle time names every item in full, with its value, longest first @mobile', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-20T06:00:00Z'));
  await openApp(page, '/projects/new');
  await page.getByRole('radio', { name: /^Side project/ }).check();
  await page.getByLabel('Project name').fill('Coursework');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: 'Tasks', exact: true }).click();
  const long = 'Quarterly website refresh and content migration - Phase 3 (Autumn 2026)';
  const titles = [long, 'Phase 3 - Implementation of the booking system', 'Presentation slides and summary report', 'Mobile app prototype', 'Workshops (1-5)'];
  for (let i = 1; i <= 7; i++) titles.push(`Hosting fixes and recordings, part ${i}`);
  for (const title of titles) {
    await page.getByLabel('New task title').fill(title);
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible();
  }
  await page.getByRole('tablist', { name: 'Task view' }).getByRole('tab', { name: 'Board' }).click();
  // One at a time (within the WIP limit), each taking a different time; the last is done at once.
  const hours = [41, 7, 5, 3, 2, 2, 2, 2, 2, 2, 2, 0];
  for (const [i, title] of titles.entries()) {
    const status = page.getByLabel(`Status for ${title}`, { exact: true });
    const start = Date.parse('2026-11-20T06:00:00Z');
    await page.clock.setFixedTime(new Date(start));
    await status.selectOption('in_progress');
    await expect(status).toHaveValue('in_progress');
    await page.clock.setFixedTime(new Date(start + hours[i] * 3_600_000));
    await status.selectOption('done');
    await expect(status).toHaveValue('done');
  }
  await page.clock.setFixedTime(new Date('2026-11-23T09:00:00Z'));
  await openApp(page, '/reports/flow');

  const chart = page.getByRole('list', { name: 'Cycle time per completed item' });
  const rows = chart.getByRole('listitem');
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText(long);
  await expect(rows.first()).toContainText('1.7 days');
  await expect(rows.nth(1)).toContainText('0.3 days');
  await page.getByRole('button', { name: 'Show all 12' }).click();
  await expect(rows).toHaveCount(12);
  await expect(rows.last()).toContainText('<0.1 days');

  // No name is cut off or drawn over another row.
  for (const value of await chart.locator('.value').all()) {
    const [v, c] = [await value.boundingBox(), await chart.boundingBox()];
    expect(v!.x + v!.width).toBeLessThanOrEqual(c!.x + c!.width + 1);
  }
  const boxes = await chart.locator('.name').evaluateAll((els) =>
    els.map((e) => ({ top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom, cut: e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' })),
  );
  boxes.forEach((b, i) => {
    expect(b.cut).toBe(false);
    if (i) expect(b.top).toBeGreaterThanOrEqual(boxes[i - 1].bottom);
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env['SHOTS']) {
    const card = page.locator('section.card').filter({ has: chart });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await card.screenshot({ path: `${process.env['SHOTS']}/cycle-${scheme}-${page.viewportSize()!.width}.png` });
    }
    await page.getByLabel('Time window').selectOption('90');
    await page.screenshot({ path: `${process.env['SHOTS']}/flow-90-${page.viewportSize()!.width}.png`, fullPage: true });
    await page.getByLabel('Time window').selectOption('14');
  }
  await chart.getByRole('link', { name: long }).click();
  await expect(page).toHaveURL(/#\/tasks\?ids=[0-9a-f-]{36}$/);
});
