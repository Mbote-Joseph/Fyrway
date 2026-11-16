import { expect, Page } from '@playwright/test';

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
