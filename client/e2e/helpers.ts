import { expect, Page } from '@playwright/test';

/** Open the app on a route and wait until the local database is ready. */
export async function openApp(page: Page, route = '/today') {
  await page.goto(`/#${route}`);
  await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.getByText('Opening your workspace…')).toHaveCount(0);
}
