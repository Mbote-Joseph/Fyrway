import { Browser, BrowserContext, expect, Page, test } from '@playwright/test';
import { addItem, openApp, registerOnWelcome, signInOnWelcome } from './helpers';

/**
 * Two browser contexts = two devices against a real Django server.
 * Start it first (see server/README.md); default http://localhost:8001 with CORS for :4300.
 * Skipped automatically when the server is not reachable.
 */
const API = process.env['FYRWAY_E2E_API'] ?? 'http://localhost:8001';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  const ok = await request
    .get(`${API}/healthz`)
    .then((r) => r.ok())
    .catch(() => false);
  if (!ok && process.env['FYRWAY_E2E_REQUIRED']) throw new Error(`Sync server not reachable at ${API} (FYRWAY_E2E_REQUIRED is set).`);
  test.skip(!ok, `Sync server not reachable at ${API}`);
});

async function device(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  await ctx.addInitScript((api) => {
    (window as unknown as { __FYRWAY_API__: string }).__FYRWAY_API__ = api;
  }, API);
  const page = await ctx.newPage();
  return { ctx, page };
}

const uniqueEmail = () => `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.test`;
const PASSWORD = 'correct-horse-battery-9';

const usernameFor = (email: string) => email.split('@')[0].replace(/[^a-z0-9]/g, '').slice(0, 30);

/** Create an account on the welcome screen; sync turns on for this device's workspace by itself. */
async function register(page: Page, email: string) {
  await registerOnWelcome(page, { email, password: PASSWORD, username: usernameFor(email), firstName: 'Ada' });
  await expect(page.getByTestId('greeting')).toHaveText(/^(Good (morning|afternoon|evening)|Hello), Ada$/);
  await page.goto('/#/settings/sync');
  await expect(page.getByText(`Signed in as ${email}.`)).toBeVisible();
  await expect(page.getByText(/Sync is on for/)).toBeVisible();
}

/** Sign in with the username; the account's workspace opens on this device by itself. */
async function signIn(page: Page, email: string) {
  await signInOnWelcome(page, usernameFor(email), PASSWORD);
  await page.goto('/#/settings/sync');
  await expect(page.getByText(`Signed in as ${email}.`)).toBeVisible();
}

/** Sync now and wait until the outbox is empty. */
async function syncUp(page: Page) {
  if (!page.url().includes('/settings/sync')) await page.goto('/#/settings/sync');
  await expect(async () => {
    await page.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByTestId('sync-state')).toHaveText('Up to date', { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
}

async function addClient(page: Page, name: string) {
  await page.goto('/#/clients');
  await page.getByLabel('Client name').fill(name);
  await page.getByLabel('Phone', { exact: true }).fill('0712 345 678');
  await page.getByLabel('Default currency').selectOption('USD');
  await page.getByRole('button', { name: 'Add client' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

async function setBusinessName(page: Page) {
  await page.goto('/#/settings/invoicing');
  await page.getByLabel('Business name').fill('Fyrway Test Studio');
  await page.getByRole('button', { name: 'Save invoicing settings' }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();
}

async function draftInvoice(page: Page, client: string, amount: string) {
  await page.goto('/#/clients');
  await page.getByRole('link', { name: client }).first().click();
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Draft');
  await addItem(page, 'Work', amount);
  return page.url();
}

async function issueNow(page: Page) {
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByTestId('invoice-status')).toHaveText('Issued', { timeout: 20_000 });
  return (await page.getByRole('heading', { level: 1 }).innerText()).match(/FYR-\d{4}/)?.[0] ?? '';
}

test('two devices: sign-up, auto sync, pull, offline edits, duplicates, conflicts and server invoice numbers', async ({ browser }) => {
  test.setTimeout(180_000);
  const email = uniqueEmail();
  const A = await device(browser);
  const B = await device(browser);

  // Device A: work locally first, then create an account → existing records upload by themselves.
  await openApp(A.page, '/clients');
  await addClient(A.page, 'Harbor Co');
  await setBusinessName(A.page);
  await register(A.page, email);
  await syncUp(A.page);

  // Device B: just sign in → the account's workspace opens with A's data.
  await signIn(B.page, email);
  await expect(B.page.getByText(/Sync is on for/)).toBeVisible();
  await B.page.goto('/#/clients');
  await expect(B.page.getByRole('link', { name: 'Harbor Co' })).toBeVisible();

  // Duplicate retry: B's next push is delivered twice; the server answers "duplicate" and nothing doubles.
  let replays = 0;
  await B.page.route('**/api/sync/push', async (route) => {
    const first = await route.fetch();
    const second = await route.fetch();
    replays++;
    const body = (await second.json()) as { results: { status: string }[] };
    expect(body.results.every((r) => r.status === 'duplicate')).toBe(true);
    void first;
    await route.fulfill({ response: second });
  });
  await addClient(B.page, 'Delta Labs');
  await syncUp(B.page);
  expect(replays).toBeGreaterThan(0);
  await B.page.unroute('**/api/sync/push');
  await syncUp(A.page);
  await A.page.goto('/#/clients');
  await expect(A.page.getByRole('link', { name: 'Delta Labs' })).toHaveCount(1);

  // Offline edits on both devices (different records), then reconnect → both converge.
  await A.ctx.setOffline(true);
  await B.ctx.setOffline(true);
  await addClient(A.page, 'Offline from A');
  await addClient(B.page, 'Offline from B');
  await A.ctx.setOffline(false);
  await B.ctx.setOffline(false);
  await syncUp(A.page);
  await syncUp(B.page);
  await syncUp(A.page);
  for (const p of [A.page, B.page]) {
    await p.goto('/#/clients');
    await expect(p.getByRole('link', { name: 'Offline from A' })).toHaveCount(1);
    await expect(p.getByRole('link', { name: 'Offline from B' })).toHaveCount(1);
  }

  // A real conflict: the same client edited on both devices while offline.
  await A.ctx.setOffline(true);
  await B.ctx.setOffline(true);
  for (const [p, notes] of [[A.page, 'Edited on A'], [B.page, 'Edited on B']] as const) {
    await p.goto('/#/clients');
    await p.getByRole('link', { name: 'Harbor Co' }).click();
    await p.getByLabel('Notes').fill(notes);
    await p.getByRole('button', { name: 'Save client' }).click();
  }
  await A.ctx.setOffline(false);
  await syncUp(A.page);
  await B.ctx.setOffline(false);
  await B.page.goto('/#/settings/sync');
  await B.page.getByRole('button', { name: 'Sync now' }).click();
  const conflict = B.page.getByRole('article', { name: /Conflict: Harbor Co/ });
  await expect(conflict).toBeVisible({ timeout: 20_000 });
  await expect(conflict.getByRole('cell', { name: 'Edited on B' })).toBeVisible();
  await expect(conflict.getByRole('cell', { name: 'Edited on A' })).toBeVisible();
  await conflict.getByRole('button', { name: 'Keep mine' }).click();
  await expect(B.page.getByText('No conflicts.')).toBeVisible();
  await syncUp(B.page);
  await syncUp(A.page);
  await A.page.goto('/#/clients');
  await A.page.getByRole('link', { name: 'Harbor Co' }).click();
  await expect(A.page.getByLabel('Notes')).toHaveValue('Edited on B');

  // Synced invoice issue: the server assigns the number.
  await draftInvoice(A.page, 'Harbor Co', '100');
  const n1 = await issueNow(A.page);
  expect(n1).toBe('FYR-0001');

  // Concurrent issue attempts from both devices → distinct numbers from one series.
  const urlA = await draftInvoice(A.page, 'Harbor Co', '200');
  const urlB = await draftInvoice(B.page, 'Delta Labs', '300');
  await syncUp(A.page);
  await syncUp(B.page);
  await A.page.goto(urlA);
  await B.page.goto(urlB);
  const [nA, nB] = await Promise.all([issueNow(A.page), issueNow(B.page)]);
  expect(new Set([n1, nA, nB]).size).toBe(3);
  expect([nA, nB].sort()).toEqual(['FYR-0002', 'FYR-0003']);

  // B sees A's server-issued invoices after a pull.
  await syncUp(B.page);
  await B.page.goto('/#/invoices');
  await expect(B.page.getByText(n1).first()).toBeVisible();

  // Signing out returns to the welcome screen and keeps local data.
  await B.page.goto('/#/settings/sync');
  await B.page.getByRole('button', { name: 'Sign out' }).click();
  await expect(B.page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await B.page.getByRole('button', { name: 'Continue on this device without an account' }).click();
  await B.page.goto('/#/clients');
  await expect(B.page.getByRole('link', { name: 'Harbor Co' })).toBeVisible();

  await A.ctx.close();
  await B.ctx.close();
});

test('two devices: deleting the account removes it on the server and keeps local data', async ({ browser }) => {
  const email = uniqueEmail();
  const A = await device(browser);
  await register(A.page, email);
  await syncUp(A.page);
  await addClient(A.page, 'Kept Locally Ltd');

  await openApp(A.page, '/settings/sync');
  await A.page.getByText('Delete account', { exact: true }).click();
  const form = A.page.getByRole('form', { name: 'Delete account' });
  const del = form.getByRole('button', { name: 'Delete account permanently' });
  await form.getByLabel('Password').fill(PASSWORD);
  await expect(del).toBeDisabled();
  await form.getByLabel('Type DELETE to confirm').fill('DELETE');
  await del.click();
  await expect(A.page.getByText('Account deleted. Your data stays on this device.')).toBeVisible();
  await expect(A.page.getByRole('link', { name: /Local only/ })).toBeVisible();
  await expect(A.page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();

  // Local data stays; the account no longer exists on the server.
  await A.page.goto('/#/clients');
  await expect(A.page.getByRole('link', { name: 'Kept Locally Ltd' }).first()).toBeVisible();
  const B = await device(browser);
  await openApp(B.page, '/welcome');
  const signInForm = B.page.getByRole('form', { name: 'Sign in' });
  await signInForm.getByLabel('Email or username').fill(email);
  await signInForm.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await signInForm.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(B.page.getByRole('alert')).toContainText('Invalid email, username or password');
  await A.ctx.close();
  await B.ctx.close();
});
