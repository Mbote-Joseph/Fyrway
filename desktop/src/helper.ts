import { app } from 'electron';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Thin wrapper around the FyrwayReminders.app helper (desktop/native/FyrwayReminders).
 * The helper owns OS-scheduled (UNUserNotificationCenter) copies of reminders so
 * they are delivered while Fyrway is quit or the Mac was asleep.
 */
export interface HelperItem {
  osId: number;
  title: string;
  body: string;
  at: string;
  sound: boolean;
  mode: 'notification' | 'alarm';
  reminderId: string;
  key: string;
  deepLink: string;
}

export interface HelperStatus {
  ok: boolean;
  authorization?: 'authorized' | 'denied' | 'notDetermined' | 'provisional' | 'ephemeral' | 'unknown';
  alert?: string;
  sound?: string;
  error?: string;
}

export function helperAppPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, '..', 'Helpers', 'FyrwayReminders.app');
  return path.join(app.getAppPath(), 'build-out', 'FyrwayReminders.app');
}

export function helperBinary(): string {
  return path.join(helperAppPath(), 'Contents', 'MacOS', 'FyrwayReminders');
}

export function helperAvailable(): boolean {
  return process.platform === 'darwin' && existsSync(helperBinary());
}

function parse(out: string): Record<string, unknown> {
  const line = out.trim().split('\n').pop() ?? '{}';
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return { ok: false, error: `unparseable helper output: ${line.slice(0, 200)}` };
  }
}

export function runHelper(args: string[], timeoutMs = 20_000): Promise<Record<string, unknown>> {
  if (!helperAvailable()) return Promise.resolve({ ok: false, error: 'helper not installed' });
  return new Promise((resolve) => {
    execFile(helperBinary(), args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      const r = parse(String(stdout ?? ''));
      if (err && r['ok'] === undefined) r['error'] = err.message;
      resolve(r);
    });
  });
}

function writeItems(items: HelperItem[]): { file: string; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'fyrway-rem-'));
  const file = path.join(dir, 'items.json');
  writeFileSync(file, JSON.stringify({ items }), { mode: 0o600 });
  return { file, dir };
}

/** Replace the helper's pending set with `items` (async). */
export async function helperSync(items: HelperItem[]): Promise<Record<string, unknown>> {
  if (!helperAvailable()) return { ok: false, error: 'helper not installed' };
  const { file, dir } = writeItems(items);
  try {
    return await runHelper(['schedule', file, '--replace']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Synchronous variant used from before-quit / suspend so the OS has the full set before we exit or sleep. */
export function helperSyncBlocking(items: HelperItem[]): Record<string, unknown> {
  if (!helperAvailable()) return { ok: false, error: 'helper not installed' };
  const { file, dir } = writeItems(items);
  try {
    return parse(execFileSync(helperBinary(), ['schedule', file, '--replace'], { timeout: 10_000 }).toString());
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function helperStatus(): Promise<HelperStatus> {
  return (await runHelper(['status'])) as unknown as HelperStatus;
}

/** Shows the macOS permission prompt for "Fyrway Reminders" the first time (needs a human click). */
export async function helperAuthorize(): Promise<HelperStatus> {
  return (await runHelper(['authorize'], 125_000)) as unknown as HelperStatus;
}

export async function helperCancel(osIds: number[]): Promise<void> {
  if (osIds.length) await runHelper(['cancel', osIds.join(',')]);
}

export async function helperDelivered(): Promise<{ osId?: number; key?: string; deliveredAt?: string }[]> {
  const r = await runHelper(['delivered']);
  return Array.isArray(r['delivered']) ? (r['delivered'] as { osId?: number; key?: string }[]) : [];
}

export async function helperPending(): Promise<{ osId?: number; key?: string; at?: string }[]> {
  const r = await runHelper(['list']);
  return Array.isArray(r['pending']) ? (r['pending'] as { osId?: number; key?: string; at?: string }[]) : [];
}

/** Make sure LaunchServices knows the helper so macOS can launch it on notification clicks. */
export function registerHelperWithLaunchServices(): void {
  if (!helperAvailable()) return;
  const lsregister =
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
  if (existsSync(lsregister)) execFile(lsregister, ['-f', helperAppPath()], () => undefined);
}
