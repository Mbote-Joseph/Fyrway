import { expect, Locator, Page } from '@playwright/test';

/** Open the app on a route and wait until the local database is ready. */
export async function openApp(page: Page, route = '/today') {
  await page.goto(`/#${route}`);
  await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.getByText('Opening your workspace…')).toHaveCount(0);
}

/**
 * Wait until the on-device database image (IndexedDB) contains `text` (case-insensitive).
 * Use before `page.reload()` right after an edit: writes are durable a few ms after the
 * UI updates, and a reload in that window would test the race, not the feature.
 */
export async function waitForPersisted(page: Page, text: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          (needle) =>
            new Promise<boolean>((resolve) => {
              const req = indexedDB.open('fyrway', 1);
              req.onerror = () => resolve(false);
              req.onsuccess = () => {
                const db = req.result;
                const get = db.transaction('images', 'readonly').objectStore('images').get('sqlite-image');
                get.onerror = () => resolve(false);
                get.onsuccess = () => {
                  const buf = get.result as ArrayBuffer | undefined;
                  db.close();
                  if (!buf) return resolve(false);
                  const text = new TextDecoder('latin1').decode(new Uint8Array(buf)).toLowerCase();
                  resolve(text.includes(needle.toLowerCase()));
                };
              };
            }),
          text,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
}

/** Invoice editor "Add item" form: title, price, optional discount %. */
export async function addItem(page: Page, title: string, price: string, discount?: string) {
  const form = page.getByRole('form', { name: 'Add item' });
  await form.getByLabel('Item title').fill(title);
  await form.getByLabel(/^Price/).fill(price);
  if (discount) await form.getByLabel('Discount %').fill(discount);
  await form.getByRole('button', { name: 'Add item' }).click();
  await expect(form.getByLabel('Item title')).toHaveValue('');
}

/** Task page: open an optional section ("Blocker", "Time", "Notes", …) if it is folded. */
export async function openSection(page: Page, name: string) {
  const details = page.locator('details.opt').filter({ has: page.getByRole('heading', { name, exact: true }) });
  if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) await details.locator(':scope > summary').click();
  await expect(details).toHaveAttribute('open', '');
}

/** Welcome screen → "Sign in" with an email or username. Lands on Today. */
export async function signInOnWelcome(page: Page, identifier: string, password: string) {
  await openApp(page, '/welcome');
  const form = page.getByRole('form', { name: 'Sign in' });
  await form.getByLabel('Email or username').fill(identifier);
  await form.getByLabel('Password', { exact: true }).fill(password);
  await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
}

/** Welcome screen → "Create account". Lands on Today. */
export async function registerOnWelcome(
  page: Page,
  a: { email: string; password: string; username: string; firstName?: string; lastName?: string; phone?: string },
) {
  await openApp(page, '/welcome');
  await page.getByRole('tab', { name: 'Create account' }).click();
  const form = page.getByRole('form', { name: 'Create account' });
  await form.getByLabel('First name').fill(a.firstName ?? 'Test');
  await form.getByLabel('Last name').fill(a.lastName ?? 'Person');
  await form.getByLabel('Email').fill(a.email);
  await form.getByLabel('Username').fill(a.username);
  await form.getByLabel('Phone number').fill(a.phone ?? '+254 712 345 678');
  await form.getByLabel('Password', { exact: true }).fill(a.password);
  await form.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('greeting')).toBeVisible({ timeout: 20_000 });
}

/**
 * Choose an option in a searchable picker (fy-combobox): type to filter, then click the option.
 * `name` is the option's label (the visible name, e.g. a client name).
 */
export async function pick(scope: Page | Locator, label: string | RegExp, name: string, opts: { exact?: boolean } = {}) {
  const page = 'page' in scope ? scope.page() : scope;
  const box = scope.getByRole('combobox', { name: label, exact: opts.exact ?? typeof label === 'string' });
  await box.click();
  await box.fill(name);
  const list = page.getByRole('listbox');
  await list.getByRole('option', { name: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)') }).first().click();
  await expect(box).toHaveValue(name);
}
