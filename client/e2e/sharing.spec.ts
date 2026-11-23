import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { openApp, registerOnWelcome } from './helpers';

/**
 * Two people, one workspace, against a real Django server (same setup as sync.spec.ts; skipped without it).
 * With FYRWAY_E2E_MAIL set to the folder of a test SMTP server, the backup email is checked too.
 */
const API = process.env['FYRWAY_E2E_API'] ?? 'http://localhost:8001';
const PASSWORD = 'correct-horse-battery-9';
test.use({ storageState: { cookies: [], origins: [] } });

test.beforeAll(async ({ request }) => {
  const ok = await request.get(`${API}/healthz`).then((r) => r.ok()).catch(() => false);
  test.skip(!ok, `Sync server not reachable at ${API}`);
});

async function person(browser: Browser, name: string): Promise<{ page: Page; email: string }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  await ctx.addInitScript((api) => {
    (window as unknown as { __FYRWAY_API__: string }).__FYRWAY_API__ = api;
  }, API);
  const page = await ctx.newPage();
  const id = `${name.toLowerCase()}${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const email = `${id}@example.test`;
  await registerOnWelcome(page, { email, password: PASSWORD, username: id.slice(0, 30), firstName: name });
  await expect(page.getByTestId('greeting')).toContainText(name);
  return { page, email };
}

async function syncUp(page: Page) {
  await openApp(page, '/settings/sync');
  await expect(async () => {
    await page.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByTestId('sync-state')).toHaveText('Up to date', { timeout: 3000 });
  }).toPass({ timeout: 30_000 });
}

test('a file one person uploads opens for another person in the workspace', async ({ browser }) => {
  const ada = await person(browser, 'Ada');
  const grace = await person(browser, 'Grace');

  await openApp(ada.page, '/files');
  const shared = ada.page.getByRole('region', { name: 'Shared files' });
  const [fc] = await Promise.all([ada.page.waitForEvent('filechooser'), shared.getByRole('button', { name: 'Upload files' }).click()]);
  // A design file: no known type, uploaded as plain bytes.
  await fc.setFiles([
    { name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('shared plan') },
    { name: 'logo.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from([0x38, 0x42, 0x50, 0x53, 0, 1, 2, 3]) },
  ]);
  await expect(shared.getByText('Shared', { exact: true })).toHaveCount(2, { timeout: 20_000 });
  await syncUp(ada.page);

  await openApp(ada.page, '/settings/people');
  await expect(ada.page.getByRole('list', { name: 'Members' })).toContainText('(you)');
  const form = ada.page.getByRole('form', { name: 'Add someone' });
  await form.getByLabel('Their Fyrway email').fill('nobody@example.test');
  await form.getByRole('button', { name: 'Add' }).click();
  await expect(ada.page.getByText('No Fyrway account uses that email yet.', { exact: false })).toBeVisible();
  await form.getByLabel('Their Fyrway email').fill(grace.email);
  await form.getByRole('button', { name: 'Add' }).click();
  await expect(ada.page.getByRole('list', { name: 'Members' })).toContainText(grace.email);

  await openApp(grace.page, '/settings/sync');
  await grace.page.getByText('Open a workspace from your account on this device').click();
  await grace.page.getByRole('listitem').filter({ hasText: '(editor)' }).getByRole('button').click();
  await expect(grace.page.getByText(/^Opened /)).toBeVisible();
  await openApp(grace.page, '/files');
  const [dl] = await Promise.all([grace.page.waitForEvent('download'), grace.page.getByRole('button', { name: 'Download plan.txt' }).click()]);
  expect(await readFile((await dl.path())!, 'utf8')).toBe('shared plan');
  const [dl2] = await Promise.all([grace.page.waitForEvent('download'), grace.page.getByRole('button', { name: 'Download logo.psd' }).click()]);
  expect([...(await readFile((await dl2.path())!))]).toEqual([0x38, 0x42, 0x50, 0x53, 0, 1, 2, 3]);
  // An editor can't manage people or receive the owner's backups.
  await openApp(grace.page, '/settings/people');
  await expect(grace.page.getByRole('list', { name: 'Members' })).toContainText(ada.email);
  await expect(grace.page.getByRole('form', { name: 'Add someone' })).toHaveCount(0);
});

test('the server emails a backup that restores', async ({ browser }) => {
  const mail = process.env['FYRWAY_E2E_MAIL'];
  test.skip(!mail, 'No test mail server.');
  const { page, email } = await person(browser, 'Ada');
  await openApp(page, '/clients');
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('Client name').fill('Emailed Client');
  await form.getByLabel('Phone', { exact: true }).fill('+254712345678');
  await form.getByRole('button', { name: 'Add client' }).click();
  await syncUp(page);
  await openApp(page, '/settings/data');
  await page.getByRole('button', { name: 'Email it to me' }).click();
  await expect(page.getByText('Backup emailed.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('last-backup')).toContainText('Last backup:');
  const json = await readFile(`${mail}/${email}.json`, 'utf8');

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [{ origin: new URL(page.url()).origin, localStorage: [{ name: 'fyrway.auth.offline', value: '1' }] }] } });
  const p2 = await ctx.newPage();
  await openApp(p2, '/settings/data');
  const [fc] = await Promise.all([p2.waitForEvent('filechooser'), p2.getByRole('button', { name: 'Choose backup file…' }).click()]);
  await fc.setFiles([{ name: 'fyrway-backup.json', mimeType: 'application/json', buffer: Buffer.from(json) }]);
  await p2.getByRole('button', { name: 'Restore backup' }).click();
  await expect(p2.getByText(/Backup restored/)).toBeVisible();
  await openApp(p2, '/clients');
  await expect(p2.getByRole('link', { name: /Emailed Client/ }).first()).toBeVisible();
});
