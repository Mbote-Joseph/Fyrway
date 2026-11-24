import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openApp } from './helpers';

/** Every main screen, with realistic content (demo data), in both themes. */
const ROUTES = [
  '/today', '/inbox', '/projects', '/projects/new', '/tasks', '/calendar', '/notes', '/clients', '/invoices', '/invoices/new',
  '/reports', '/reports/income', '/invoices/quotes', '/invoices/not-invoiced', '/files', '/learning?tab=objectives', '/learning?tab=skills', '/learning?tab=retros', '/search?q=thesis',
  '/settings/general', '/settings/invoicing', '/settings/data', '/settings/account',
];

async function loadDemo(page: Page) {
  await openApp(page, '/settings/data');
  await page.getByRole('button', { name: 'Load demo data' }).click();
  await expect(page.getByRole('button', { name: 'Remove demo data' })).toBeEnabled();
}

async function scan(page: Page, where: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const problems = results.violations.map((v) => `${where}: ${v.id} (${v.impact}) ${v.help}\n    ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join('\n    ')}`);
  return problems;
}

/** A project, a task and a note with content, reached through the UI. */
async function detailPages(page: Page): Promise<string[]> {
  await openApp(page, '/projects');
  const project = page.getByRole('main').getByRole('link').filter({ hasText: /\w/ }).first();
  await project.click();
  const projectUrl = page.url().split('#')[1];
  await openApp(page, '/tasks');
  await page.getByRole('table', { name: 'Tasks' }).getByRole('link').first().click();
  const taskUrl = page.url().split('#')[1];
  await openApp(page, '/notes');
  await page.getByRole('button', { name: 'New note', exact: true }).click();
  const noteUrl = page.url().split('#')[1];
  return [projectUrl, taskUrl, noteUrl];
}

for (const theme of ['light', 'dark'] as const) {
  test(`no WCAG 2.2 AA violations on any main screen (${theme} theme)`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: theme });
    await loadDemo(page);
    const routes = [...ROUTES, ...(await detailPages(page))];
    const problems: string[] = [];
    for (const r of routes) {
      await openApp(page, r);
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      problems.push(...(await scan(page, r)));
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
}

test('larger text (200%) keeps every main screen usable at phone width @mobile', async ({ page }) => {
  test.setTimeout(120_000);
  await loadDemo(page);
  const overflowing: string[] = [];
  for (const r of ROUTES) {
    await openApp(page, r);
    // Equivalent of the largest accessibility text size: double the root font size.
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 1) overflowing.push(`${r}: ${over}px wider than the screen`);
  }
  expect(overflowing, overflowing.join('\n')).toEqual([]);
});

test.describe('first run (signed out)', () => {
  // A fresh profile sees the welcome screen.
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const theme of ['light', 'dark'] as const) {
    test(`welcome screen has no WCAG 2.2 AA violations (${theme} theme)`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/#/welcome');
      await expect(page.locator('main, body').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      const problems = await scan(page, '/welcome');
      expect(problems, problems.join('\n')).toEqual([]);
    });
  }
});
