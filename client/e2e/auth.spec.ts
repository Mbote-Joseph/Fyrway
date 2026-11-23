import { createHash } from 'node:crypto';
import { expect, Page, Route, test } from '@playwright/test';
import { openApp } from './helpers';

/**
 * Welcome / sign-in screen, Google sign-in and the Today greeting, against a mocked API
 * (page.route): no Django needed. Each test starts with no account and no "offline" choice.
 */
test.use({ storageState: { cookies: [], origins: [] } });

const API = 'http://api.fyrway.test';

async function mockApi(page: Page, opts: { google?: boolean } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const pending = { challenge: '', state: '' };
  const user = { id: 'u1', email: 'ada@example.com', username: 'ada', name: 'Ada Lovelace', firstName: 'Ada', lastName: 'Lovelace', phone: '+254712345678', hasPassword: true, googleLinked: false };
  await page.addInitScript((api) => ((window as unknown as { __FYRWAY_API__: string }).__FYRWAY_API__ = api), API);
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers: { 'access-control-allow-origin': '*' } });
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    const body = req.postData() ? (req.postDataJSON() as unknown) : null;
    calls.push({ method, path, body });
    if (path === '/api/auth/config') return json(route, { google: opts.google ?? true });
    if (path === '/api/auth/username-available') {
      const u = url.searchParams.get('username');
      return json(route, { available: u !== 'taken', message: u === 'taken' ? 'This username is taken.' : '' });
    }
    if (method === 'POST' && path === '/api/auth/register') {
      const b = body as Record<string, string>;
      return json(route, { token: 'tok-reg', user: { ...user, email: b['email'], username: b['username'], firstName: b['firstName'], lastName: b['lastName'], name: `${b['firstName']} ${b['lastName']}`, phone: b['phone'] }, created: true }, 201);
    }
    if (method === 'POST' && path === '/api/auth/login') {
      const b = body as Record<string, string>;
      if (b['password'] !== 'correct-horse-battery-9') return json(route, { error: { code: 'invalid_credentials', message: 'Invalid email, username or password.' } }, 401);
      return json(route, { token: 'tok-login', user, created: false });
    }
    if (method === 'GET' && path === '/api/auth/google/start') {
      // Real server: redirect to Google. Here: straight back to the app with a one-time code.
      pending.challenge = url.searchParams.get('challenge') ?? '';
      pending.state = url.searchParams.get('state') ?? '';
      const back = `${url.searchParams.get('returnTo')}?code=one-time-code&state=${pending.state}`;
      return route.fulfill({ status: 302, headers: { location: back } });
    }
    if (method === 'POST' && path === '/api/auth/google/exchange') {
      const b = body as { code: string; verifier: string };
      const challenge = createHash('sha256').update(b.verifier).digest('base64url');
      if (b.code !== 'one-time-code' || challenge !== pending.challenge) return json(route, { error: { code: 'invalid_code', message: 'Bad code.' } }, 400);
      return json(route, { token: 'tok-google', user: { ...user, firstName: 'Grace', name: 'Grace Hopper', googleLinked: true, hasPassword: false }, created: false });
    }
    if (method === 'GET' && path === '/api/workspaces') return json(route, []);
    if (method === 'POST' && path === '/api/workspaces') return json(route, { id: (body as { id: string }).id, name: 'ws', role: 'owner' }, 201);
    if (method === 'POST' && path === '/api/sync/push') {
      const ops = (body as { ops: { opId: string }[] }).ops;
      return json(route, { results: ops.map((o) => ({ opId: o.opId, status: 'applied', version: 1 })), cursor: 1 });
    }
    if (method === 'GET' && path === '/api/sync/pull') return json(route, { records: [], cursor: 1, more: false });
    if (path === '/api/auth/me') return json(route, user);
    if (path === '/api/auth/tokens') return json(route, []);
    return json(route, { error: { code: 'not_found', message: 'Not found.' } }, 404);
  });
  return { calls, pending };
}

test('new device shows the welcome screen; continuing offline shows a greeting and only non-empty task cards @mobile', async ({ page }) => {
  await mockApi(page);
  await openApp(page, '/today');
  await expect(page).toHaveURL(/#\/welcome$/);
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0); // no app chrome

  await page.getByRole('button', { name: 'Continue on this device without an account' }).click();
  await expect(page.getByTestId('greeting')).toHaveText(/^(Good (morning|afternoon|evening)|Hi there)$/);
  // No tasks yet: no empty task cards, one friendly starter card instead.
  await expect(page.getByRole('heading', { name: 'Your day starts here' })).toBeVisible();
  for (const name of ['Overdue', 'Due today', 'Upcoming', 'In progress', 'Blocked']) {
    await expect(page.getByRole('region', { name, exact: true })).toHaveCount(0);
  }

  await page.getByRole('button', { name: 'Add sample tasks' }).click();
  await expect(page.getByRole('region', { name: 'Upcoming', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Overdue', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your day starts here' })).toHaveCount(0);
  await expect(page.getByText(/^You have .*coming up in the next 7 days\.$/)).toBeVisible();

  // The choice is remembered.
  await page.reload();
  await expect(page.getByTestId('greeting')).toBeVisible();
});

test('create account: validation, username check, profile fields, then Today greets by first name', async ({ page }) => {
  const { calls } = await mockApi(page);
  await openApp(page, '/welcome');
  await page.getByRole('tab', { name: 'Create account' }).click();
  const form = page.getByRole('form', { name: 'Create account' });
  await form.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('Please fix the highlighted fields');
  await expect(form.getByText('First name is required.')).toBeVisible();
  await expect(form.getByText('Phone number is required.')).toBeVisible();

  await form.getByLabel('First name').fill('Ada');
  await form.getByLabel('Last name').fill('Lovelace');
  await form.getByLabel('Email').fill('ada.lovelace@example.com');
  await expect(form.getByLabel('Username')).toHaveValue('ada.lovelace'); // suggested from the email
  await form.getByLabel('Username').fill('taken');
  await expect(form.getByText('This username is taken. Try another.')).toBeVisible();
  await form.getByLabel('Username').fill('ada');
  await expect(form.getByText('@ada is available.')).toBeVisible();
  await form.getByLabel('Phone number').fill('12');
  await form.getByLabel('Password', { exact: true }).fill('short');
  await form.getByRole('button', { name: 'Create account' }).click();
  await expect(form.getByText(/Enter 7–15 digits/)).toBeVisible();
  await expect(form.getByText('Use at least 10 characters.')).toBeVisible();

  await form.getByLabel('Phone number').fill('+254 712 345 678');
  await form.getByLabel('Password', { exact: true }).fill('correct-horse-Battery-9');
  await expect(form.getByText('Strong')).toBeVisible();
  await form.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('greeting')).toHaveText(/^(Good (morning|afternoon|evening)|Hello), Ada$/);
  const reg = calls.find((c) => c.path === '/api/auth/register')!.body as Record<string, string>;
  expect(reg).toMatchObject({ firstName: 'Ada', lastName: 'Lovelace', username: 'ada', email: 'ada.lovelace@example.com', phone: '+254712345678' });
  // Sync started for this device's workspace (account had none).
  expect(calls.some((c) => c.method === 'POST' && c.path === '/api/workspaces')).toBe(true);
  await expect(page.getByRole('link', { name: /^Account: Ada Lovelace/ })).toBeVisible();
});

test('sign in with a username; wrong password shows an error', async ({ page }) => {
  await mockApi(page);
  await openApp(page, '/welcome');
  const form = page.getByRole('form', { name: 'Sign in' });
  await form.getByLabel('Email or username').fill('ada');
  await form.getByLabel('Password', { exact: true }).fill('wrong-password');
  await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Invalid email, username or password.');
  await form.getByLabel('Password', { exact: true }).fill('correct-horse-battery-9');
  await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('greeting')).toHaveText(/, Ada$/);
  // Signed in: /welcome goes straight to Today.
  await openApp(page, '/welcome');
  await expect(page).toHaveURL(/#\/today$/);
});

test('Google sign-in: redirect, one-time code + PKCE verifier exchange, then Today', async ({ page }) => {
  const { calls, pending } = await mockApi(page);
  await openApp(page, '/welcome');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByTestId('greeting')).toHaveText(/, Grace$/, { timeout: 20_000 });
  expect(pending.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const start = calls.find((c) => c.path === '/api/auth/google/start');
  expect(start).toBeTruthy();
  expect(calls.some((c) => c.path === '/api/auth/google/exchange')).toBe(true);
  await expect(page).not.toHaveURL(/code=/); // one-time code is not left in the address bar
});

test('Google sign-in reports a cancelled or tampered callback', async ({ page }) => {
  await mockApi(page);
  await openApp(page, '/auth/callback?error=cancelled&state=x');
  await expect(page.getByText('Google sign-in was cancelled.')).toBeVisible();
  await openApp(page, '/auth/callback?code=abc&state=not-mine');
  await expect(page.getByText(/not started on this device/)).toBeVisible();
  await page.getByRole('link', { name: 'Back to sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});

test('Google button explains when the server has no Google sign-in', async ({ page }) => {
  await mockApi(page, { google: false });
  await openApp(page, '/welcome');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByRole('alert')).toContainText('Google sign-in is not set up on this server yet');
});
