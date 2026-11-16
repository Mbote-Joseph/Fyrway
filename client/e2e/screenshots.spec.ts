import { Page, expect, test } from '@playwright/test';
import { openApp } from './helpers';

/**
 * README screenshots of working screens (synthetic demo data).
 * Opt-in: SCREENSHOTS=1 npx playwright test e2e/screenshots.spec.ts --project=desktop
 */
test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to capture README screenshots');

const OUT = '../docs/screenshots';

async function loadDemo(page: Page) {
  await openApp(page, '/settings/data');
  await page.getByRole('button', { name: 'Load demo data' }).click();
  await expect(page.getByText(/\d+ demo records in this workspace/)).toBeVisible();
  for (const b of await page.getByRole('button', { name: 'Dismiss' }).all()) await b.click();
}

async function shot(page: Page, route: string, name: string) {
  await page.goto(`/#${route}`);
  await page.waitForTimeout(900);
  for (const b of await page.getByRole('button', { name: 'Dismiss' }).all()) await b.click().catch(() => undefined);
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

test('desktop screens (light + dark)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loadDemo(page);
  await shot(page, '/today', 'app-today');
  await shot(page, '/projects', 'app-projects');
  const first = page.getByRole('link').filter({ hasText: /thesis/i }).first();
  await page.goto('/#/projects');
  await page.waitForTimeout(500);
  await first.click();
  await page.waitForTimeout(600);
  const projectUrl = page.url().split('#')[1].split('/').slice(0, 3).join('/');
  await shot(page, `${projectUrl}/gantt`, 'app-gantt');
  await shot(page, `${projectUrl}/wbs`, 'app-wbs');
  await shot(page, `${projectUrl}/requirements`, 'app-requirements');
  await shot(page, '/invoices', 'app-invoices');
  await shot(page, '/reports/flow', 'app-reports-flow');
  await shot(page, '/notes', 'app-notes');
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await shot(page, '/today', 'app-today-dark');
  await shot(page, `${projectUrl}/gantt`, 'app-gantt-dark');
});

test('iPhone 14 Pro Max viewport screens', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await loadDemo(page);
  await shot(page, '/today', 'app-mobile-today');
  await shot(page, '/inbox', 'app-mobile-inbox');
  await shot(page, '/tasks?view=board', 'app-mobile-board');
  await ctx.close();
});
