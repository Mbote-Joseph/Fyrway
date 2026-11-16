import { _electron as electron, expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Real OS check (opt-in: FYRWAY_VERIFY_OS_REMINDERS=1, packaged app via FYRWAY_APP_EXECUTABLE).
 * Schedules reminders through window.fyrway, QUITS Fyrway, then asks the helper what macOS
 * still has pending, waits for the near one to be delivered by the OS while Fyrway is not running.
 * Requires notifications for "Fyrway Reminders" to be allowed (one-time human click).
 */
test.skip(!process.env['FYRWAY_VERIFY_OS_REMINDERS'] || !process.env['FYRWAY_APP_EXECUTABLE'], 'opt-in OS test');
test.setTimeout(5 * 60_000);

test('reminders survive quitting Fyrway and are delivered by macOS', async () => {
  const exe = process.env['FYRWAY_APP_EXECUTABLE']!;
  const helper = path.resolve(exe, '..', '..', 'Helpers', 'FyrwayReminders.app', 'Contents', 'MacOS', 'FyrwayReminders');
  const run = (...a: string[]) => JSON.parse(execFileSync(helper, a).toString().trim()) as Record<string, unknown>;
  expect(run('status')['authorization']).toBe('authorized');

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  env['FYRWAY_USER_DATA'] = mkdtempSync(path.join(tmpdir(), 'fyrway-rem-'));
  env['FYRWAY_HIDDEN'] = '1';
  const app = await electron.launch({ executablePath: exe, args: [], env });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');

  const soon = new Date(Date.now() + 100_000).toISOString(); // > 60 s handoff window
  const later = new Date(Date.now() + 2 * 3600_000).toISOString();
  const items = [
    { osId: 900001, reminderId: 'verify-soon', key: `verify-soon@${soon}`, title: 'Fyrway verification (soon)', body: 'Delivered by macOS while Fyrway was quit', at: soon, sound: false, mode: 'notification', deepLink: '/tasks/verify-soon' },
    { osId: 900002, reminderId: 'verify-later', key: `verify-later@${later}`, title: 'Fyrway verification (later)', body: 'Pending in macOS after quit', at: later, sound: false, mode: 'notification', deepLink: '/tasks/verify-later' },
  ];
  await page.evaluate(async (it) => {
    await (globalThis as unknown as { fyrway: { notifications: { schedule: (x: unknown) => Promise<void> } } }).fyrway.notifications.schedule(it);
  }, items);
  await page.waitForTimeout(1500);
  await app.close(); // before-quit hands the full schedule to the helper

  let running = 'no';
  try {
    running = execFileSync('pgrep', ['-f', exe]).toString().trim() ? 'yes' : 'no';
  } catch {
    /* pgrep exits 1 when nothing matches */
  }
  expect(running).toBe('no');
  console.log('Fyrway running after quit:', running);
  const pending = run('list')['pending'] as { osId: number; at: string }[];
  console.log('helper list after quit:', JSON.stringify(pending));
  expect(pending.map((p) => p.osId).sort()).toEqual(expect.arrayContaining([900001, 900002]));

  // Wait for macOS to deliver the near one with Fyrway not running.
  await expect
    .poll(() => (run('delivered')['delivered'] as { osId: number }[]).map((d) => d.osId), { timeout: 150_000, intervals: [5000] })
    .toContain(900001);
  console.log('helper delivered:', JSON.stringify(run('delivered')['delivered']));
  run('cancel', '900001,900002');
});
