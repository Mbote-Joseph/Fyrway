import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env['E2E_PORT'] ?? 4300);

/**
 * UI end-to-end tests run against the browser build (sql.js SQLite in IndexedDB).
 * Each test gets a fresh browser context = a fresh, empty local database.
 * Projects cover Mac-size desktop and the iPhone 14 Pro Max / large Android viewport.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  retries: process.env['CI'] ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // Tests start in the app as "Continue on this device" (no account). Specs that test the welcome /
    // sign-in screen reset this with test.use({ storageState: { cookies: [], origins: [] } }).
    storageState: {
      cookies: [],
      origins: [{ origin: `http://localhost:${PORT}`, localStorage: [{ name: 'fyrway.auth.offline', value: '1' }] }],
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } },
    {
      name: 'iphone-14-pro-max',
      use: { ...devices['Desktop Chrome'], viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
      grep: /@mobile/,
    },
  ],
  webServer: {
    command: `npx ng serve --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
