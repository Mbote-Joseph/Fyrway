import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Launches Fyrway with Playwright's Electron driver.
 * - default: the unpackaged app (desktop/dist + ../client/dist/client/browser)
 * - FYRWAY_APP_EXECUTABLE=/path/Fyrway.app/Contents/MacOS/Fyrway: the packaged build
 */
const ROOT = path.resolve(__dirname, '..', '..');
let app: ElectronApplication;
let page: Page;
let userData: string;

test.beforeAll(async () => {
  userData = mkdtempSync(path.join(tmpdir(), 'fyrway-e2e-'));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  env['FYRWAY_USER_DATA'] = userData;
  const exe = process.env['FYRWAY_APP_EXECUTABLE'];
  app = await electron.launch(exe ? { executablePath: exe, args: [], env } : { args: [ROOT], cwd: ROOT, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
});

test('window title is Fyrway and the bundle is served from app://fyrway', async () => {
  const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle());
  expect(title).toBe('Fyrway');
  expect(page.url()).toMatch(/^app:\/\/fyrway\//);
});

test('Angular shell boots on the electron platform without CSP violations', async () => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.reload();
  await page.waitForFunction(() => (document.querySelector('fy-root')?.children.length ?? 0) > 0, null, { timeout: 20_000 });
  const bootError = await page.evaluate(() => {
    const el = document.getElementById('boot-error');
    return el && !el.hidden ? el.textContent : null;
  });
  expect(bootError).toBeNull();
  await page.waitForTimeout(1000);
  expect(errors.filter((e) => /Content Security Policy|Refused to/i.test(e))).toEqual([]);
  await page.screenshot({ path: 'test-results/desktop-shell.png' });
});

test('renderer has window.fyrway but no Node globals', async () => {
  const r = await page.evaluate(() => {
    const w = globalThis as unknown as Record<string, unknown>;
    const f = w['fyrway'] as Record<string, unknown> | undefined;
    return {
      fyrway: typeof f,
      frozen: f ? Object.isFrozen(f) : false,
      keys: f ? Object.keys(f).sort() : [],
      require: typeof w['require'],
      process: typeof w['process'],
      module: typeof w['module'],
      buffer: typeof w['Buffer'],
    };
  });
  expect(r.fyrway).toBe('object');
  expect(r.frozen).toBe(true);
  expect(r.require).toBe('undefined');
  expect(r.process).toBe('undefined');
  expect(r.module).toBe('undefined');
  expect(r.buffer).toBe('undefined');
  expect(r.keys).toEqual(
    ['appInfo', 'config', 'db', 'files', 'isElectron', 'notifications', 'onDeepLink', 'onMenuCommand', 'openExternal', 'platform', 'secure'].sort(),
  );
});

test('webPreferences follow the Electron security checklist', async () => {
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const p = BrowserWindow.getAllWindows()[0]!.webContents.getLastWebPreferences() as Record<string, unknown>;
    return {
      sandbox: p['sandbox'],
      contextIsolation: p['contextIsolation'],
      nodeIntegration: p['nodeIntegration'],
      nodeIntegrationInSubFrames: p['nodeIntegrationInSubFrames'],
      webSecurity: p['webSecurity'],
      allowRunningInsecureContent: p['allowRunningInsecureContent'],
      webviewTag: p['webviewTag'],
    };
  });
  expect(prefs).toEqual({
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
  });
});

test('SQLite over IPC: WAL mode, parameterised query and atomic batch', async () => {
  const r = await page.evaluate(async () => {
    const f = (globalThis as unknown as { fyrway: { db: { query: Function; batch: Function; info: Function } } }).fyrway;
    const info = await f.db.info();
    await f.db.batch([{ sql: 'CREATE TABLE IF NOT EXISTS e2e_probe (k TEXT PRIMARY KEY, v BLOB)' }]);
    await f.db.batch([
      { sql: 'INSERT OR REPLACE INTO e2e_probe (k, v) VALUES (?, ?)', params: ['a', new Uint8Array([1, 2, 3])] },
    ]);
    let rolledBack = false;
    try {
      await f.db.batch([
        { sql: 'INSERT INTO e2e_probe (k, v) VALUES (?, ?)', params: ['b', null] },
        { sql: 'INSERT INTO e2e_probe (k, v) VALUES (?, ?)', params: ['a', null] }, // PK violation
      ]);
    } catch {
      rolledBack = true;
    }
    const rows = await f.db.query('SELECT k, v FROM e2e_probe ORDER BY k');
    let attachRejected = false;
    try {
      await f.db.query("ATTACH DATABASE '/tmp/x.db' AS x");
    } catch (e) {
      attachRejected = String(e).includes('IPC rejected');
    }
    return { journal: info.journalMode, rows: rows.map((x: { k: string; v: Uint8Array }) => [x.k, Array.from(x.v)]), rolledBack, attachRejected };
  });
  expect(r.journal).toBe('wal');
  expect(r.rows).toEqual([['a', [1, 2, 3]]]);
  expect(r.rolledBack).toBe(true);
  expect(r.attachRejected).toBe(true);
});

test('secure storage round-trips through safeStorage', async () => {
  const r = await page.evaluate(async () => {
    const f = (globalThis as unknown as { fyrway: { secure: Record<string, Function> } }).fyrway;
    const available = await f.secure.available();
    if (!available) return { available };
    await f.secure.set('e2e.token', 's3cret');
    const got = await f.secure.get('e2e.token');
    await f.secure.remove('e2e.token');
    const gone = await f.secure.get('e2e.token');
    return { available, got, gone };
  });
  expect(r.available).toBe(true);
  expect(r.got).toBe('s3cret');
  expect(r.gone).toBeNull();
});

test('IPC guard rejects calls from a non-app origin', async () => {
  const result = await app.evaluate(async ({ app: electronApp, BrowserWindow }) => {
    // Same preload, but a foreign origin: the preload still runs, the main-process guard must refuse.
    const preload = `${electronApp.getAppPath()}/dist/preload.js`;
    const w = new BrowserWindow({
      show: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await w.loadURL('data:text/html,<title>evil</title><p>untrusted</p>');
    const out = await w.webContents.executeJavaScript(`
      (async () => {
        const f = window.fyrway;
        if (!f) return 'no-api';
        try { await f.db.query('SELECT 1'); return 'allowed'; } catch (e) { return String(e && e.message || e); }
      })()
    `);
    w.destroy();
    return out as string;
  });
  expect(result).toContain('IPC rejected: untrusted sender');
});

test('navigation and window.open to foreign origins are blocked', async () => {
  const before = page.url();
  await page.evaluate(() => {
    window.open('https://example.com/', '_blank');
    // Same-window navigation attempt
    location.href = 'file:///etc/hosts';
  });
  await page.waitForTimeout(500);
  expect(page.url()).toBe(before);
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  expect(windows).toBe(1);
});

test('app:// serves wasm/mjs with correct MIME, SPA fallback, and refuses traversal', async () => {
  const r = await page.evaluate(async () => {
    const res = async (u: string) => {
      const x = await fetch(u);
      return [x.status, x.headers.get('content-type'), x.headers.get('content-security-policy') ? 'csp' : 'nocsp'];
    };
    return {
      wasm: await res('/assets/sqljs/sql-wasm.wasm'),
      mjs: await res('/assets/pdfjs/pdf.worker.min.mjs'),
      route: await res('/projects/123'),
      missing: await res('/nope.js'),
      traversal: await res('/..%2f..%2f..%2fpackage.json'),
    };
  });
  expect(r.wasm).toEqual([200, 'application/wasm', 'csp']);
  expect(r.mjs[0]).toBe(200);
  expect(r.mjs[1]).toContain('text/javascript');
  expect(r.route).toEqual([200, 'text/html; charset=utf-8', 'csp']);
  expect(r.missing[0]).toBe(404);
  expect([403, 404]).toContain(r.traversal[0]);
});

test('menu shortcuts are registered and reach the renderer', async () => {
  const labels = await app.evaluate(({ Menu }) => {
    const out: Record<string, string> = {};
    const walk = (items: Electron.MenuItem[]) => {
      for (const i of items) {
        if (i.accelerator) out[i.label] = String(i.accelerator);
        if (i.submenu) walk(i.submenu.items);
      }
    };
    walk(Menu.getApplicationMenu()!.items);
    return out;
  });
  expect(labels['New Task']).toBe('CmdOrCtrl+N');
  expect(labels['New Project']).toBe('Shift+CmdOrCtrl+N');
  expect(labels['Search…']).toBe('CmdOrCtrl+K');
  expect(labels['Quick Capture to Inbox']).toBe('CmdOrCtrl+I');
  expect(labels['Today']).toBe('CmdOrCtrl+1');
  expect(labels['Settings']).toBe('CmdOrCtrl+9');
  expect(labels['Settings…']).toBe('CmdOrCtrl+,');

  await page.evaluate(() => {
    const f = (globalThis as unknown as { fyrway: { onMenuCommand: Function } }).fyrway;
    (globalThis as unknown as { __cmds: string[] }).__cmds = [];
    f.onMenuCommand((c: string) => (globalThis as unknown as { __cmds: string[] }).__cmds.push(c));
  });
  await app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[], label: string): Electron.MenuItem | undefined => {
      for (const i of items) {
        if (i.label === label) return i;
        const s = i.submenu && find(i.submenu.items, label);
        if (s) return s;
      }
      return undefined;
    };
    const m = Menu.getApplicationMenu()!;
    find(m.items, 'New Task')!.click();
    find(m.items, 'Invoices')!.click();
  });
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __cmds: string[] }).__cmds)).toEqual(['task.new', 'nav.invoices']);
});

test('closing the window keeps Fyrway running (reminder engine stays alive)', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
  const alive = await app.evaluate(({ app: a }) => a.isReady());
  expect(alive).toBe(true);
  // Dock click (activate) re-opens the window.
  await app.evaluate(({ app: a }) => a.emit('activate'));
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});
