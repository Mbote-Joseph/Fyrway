import { app, BrowserWindow, ipcMain, Menu, nativeImage, protocol, session, shell, Tray, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Db } from './ipc/db';
import { htmlToPdf, pickFile, printHtml, saveFile, saveHtmlAsPdf } from './ipc/files';
import {
  acceptList,
  APP_URL_PREFIX,
  assertAppSender,
  fileName,
  isAppUrl,
  isSafeExternalUrl,
  mimeType,
  osNotification,
  parseDeepLink,
  secureKey,
  secureValue,
  v,
  validateBatch,
  validateParams,
  validateSql,
  type Validator,
} from './ipc/guard';
import { ReminderEngine } from './ipc/notifications';
import { SecureStore } from './ipc/secure';
import { registerHelperWithLaunchServices } from './helper';
import { buildMenu, type MenuCommand } from './menu';
import { serveAppRequest } from './protocol';
import { ALLOWED_PERMISSIONS, secureWebPreferences } from './webprefs';

const DEV = !app.isPackaged;
const WIN = process.platform === 'win32';
/** Started by Windows at sign-in: stay in the notification area. */
const START_HIDDEN = WIN && process.argv.includes('--hidden');
const APP_START_URL = `${APP_URL_PREFIX}`;
const MAX_HTML = 20 * 1024 * 1024;
const MAX_FILE = 100 * 1024 * 1024;

// ------------------------------------------------------------------ early setup (before ready)

app.setName('Fyrway');
// Same id as the installer's shortcut, so Windows shows notifications as Fyrway's.
if (WIN) app.setAppUserModelId('app.fyrway.desktop');
if (process.env['FYRWAY_USER_DATA']) app.setPath('userData', path.resolve(process.env['FYRWAY_USER_DATA']));

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true, corsEnabled: false },
  },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

function clientRoot(): string {
  if (process.env['FYRWAY_CLIENT_DIR']) return path.resolve(process.env['FYRWAY_CLIENT_DIR']);
  if (app.isPackaged) return path.join(process.resourcesPath, 'client');
  return path.resolve(app.getAppPath(), '..', 'client', 'dist', 'client', 'browser');
}

interface AppConfig {
  apiBaseUrl: string;
}
function loadConfig(): AppConfig {
  const file = app.isPackaged
    ? path.join(process.resourcesPath, 'app-config.json')
    : path.join(app.getAppPath(), 'config', 'app-config.json');
  let cfg: AppConfig = { apiBaseUrl: '' };
  try {
    cfg = { ...cfg, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<AppConfig>) };
  } catch {
    /* defaults */
  }
  if (process.env['FYRWAY_API_BASE_URL']) cfg.apiBaseUrl = process.env['FYRWAY_API_BASE_URL'];
  if (!cfg.apiBaseUrl && DEV) cfg.apiBaseUrl = 'http://localhost:8000';
  return cfg;
}
const config = loadConfig();

function originOf(u: string): string | null {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' && !(DEV && url.protocol === 'http:')) return null;
    return url.origin;
  } catch {
    return null;
  }
}
const connectOrigins = [
  originOf(config.apiBaseUrl),
  ...(DEV ? ['http://localhost:8000', 'http://127.0.0.1:8000'] : []),
].filter((o): o is string => !!o);

// ------------------------------------------------------------------ state

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let db: Db;
let secure: SecureStore;
let engine: ReminderEngine;
const pendingDeepLinks: string[] = [];
let deepLinkReady = false;

function send(channel: string, payload: unknown): boolean {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!win || win.webContents.isLoading() || !isAppUrl(win.webContents.getURL())) return false;
  win.webContents.send(channel, payload);
  return true;
}

function focusApp(): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  app.focus({ steal: true });
  return mainWindow;
}

function handleDeepLink(raw: string) {
  const link = parseDeepLink(raw);
  if (!link) return;
  if (app.isReady()) focusApp();
  if (link.reminderId && engine) {
    engine.openedFromHelper(link.reminderId, link.key, link.path);
    return;
  }
  pendingDeepLinks.push(link.path);
  flushDeepLinks();
}

function flushDeepLinks() {
  if (!deepLinkReady) return;
  while (pendingDeepLinks.length) {
    if (!send('deeplink', pendingDeepLinks[0])) return;
    pendingDeepLinks.shift();
  }
}

// macOS delivers fyrway:// URLs here (also on cold launch, before ready).
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleDeepLink(url);
});
app.on('second-instance', (_e, argv) => {
  const url = argv.find((a) => a.startsWith('fyrway://'));
  if (url) handleDeepLink(url);
  else if (app.isReady()) focusApp();
});

// ------------------------------------------------------------------ windows & web contents hardening

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: 'Fyrway',
    width: 1360,
    height: 880,
    minWidth: 760,
    minHeight: 560,
    show: false,
    backgroundColor: '#211725',
    titleBarStyle: 'default',
    webPreferences: secureWebPreferences(path.join(__dirname, 'preload.js'), DEV || !!process.env['FYRWAY_DEVTOOLS']),
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.once('ready-to-show', () => {
    if (!process.env['FYRWAY_HIDDEN'] && !START_HIDDEN) win.show();
  });
  // Windows: closing hides to the notification area, so reminders keep firing.
  win.on('close', (e) => {
    if (!WIN || quitting || !tray) return;
    e.preventDefault();
    win.hide();
  });
  win.webContents.on('did-finish-load', () => {
    engine?.setRendererReady();
    flushDeepLinks();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    deepLinkReady = false;
  });
  void win.loadURL(APP_START_URL);
  return win;
}

function hardenWebContents(contents: WebContents) {
  contents.on('will-attach-webview', (e) => e.preventDefault());
  const guardNav = (e: { preventDefault(): void }, url: string) => {
    if (isAppUrl(url)) return;
    e.preventDefault();
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  };
  contents.on('will-navigate', guardNav);
  contents.on('will-redirect', guardNav);
  contents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return; // covered by will-navigate
    const url = e.url;
    if (isAppUrl(url) || url === 'about:blank' || url.startsWith('about:srcdoc') || url.startsWith('blob:app://fyrway/')) return;
    e.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.on('web-contents-created', (_e, contents) => hardenWebContents(contents));

function hardenSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const url = details.requestingUrl ?? wc.getURL();
    cb(ALLOWED_PERMISSIONS.has(permission) && isAppUrl(url));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return ALLOWED_PERMISSIONS.has(permission) && requestingOrigin.startsWith('app://fyrway');
  });
  ses.setDevicePermissionHandler(() => false);
  // Defence in depth on top of CSP: only the bundle, inline data and the configured sync API.
  ses.webRequest.onBeforeRequest((details, cb) => {
    const u = details.url;
    if (
      u.startsWith('app://fyrway/') ||
      u.startsWith('data:') ||
      u.startsWith('blob:') ||
      u.startsWith('devtools://') ||
      connectOrigins.some((o) => u === o || u.startsWith(o + '/'))
    )
      return cb({});
    cb({ cancel: true });
  });
  protocol.handle('app', (req) => serveAppRequest(clientRoot(), req.url, connectOrigins));
}

// ------------------------------------------------------------------ IPC (all guarded)

function guarded<A, R>(channel: string, validate: Validator<A>, fn: (arg: A, e: IpcMainInvokeEvent) => R | Promise<R>) {
  ipcMain.handle(channel, async (event, arg: unknown) => {
    assertAppSender(event);
    return fn(validate(arg, channel), event);
  });
}

const none: Validator<undefined> = (x, p) => {
  if (x !== undefined && x !== null) throw new Error(`IPC rejected: ${p} takes no arguments`);
  return undefined;
};

function registerIpc() {
  // storage
  guarded(
    'db:query',
    v.object({ sql: validateSql, params: validateParams }),
    ({ sql, params }) => db.query(sql, params),
  );
  guarded('db:batch', (x, p) => validateBatch(x, p), (statements) => db.batch(statements));
  guarded('db:info', none, () => ({ file: path.join(app.getPath('userData'), 'fyrway.sqlite'), journalMode: db.journalMode() }));

  // secure storage
  guarded('secure:get', secureKey, (k) => secure.get(k));
  guarded('secure:set', v.object({ key: secureKey, value: secureValue }), ({ key, value }) => secure.set(key, value));
  guarded('secure:remove', secureKey, (k) => secure.remove(k));
  guarded('secure:available', none, () => secure.available());

  // files
  guarded(
    'files:save',
    v.object({ name: fileName, mime: mimeType, data: v.bytesOrString(MAX_FILE) }),
    ({ name, mime, data }) => saveFile(name, mime, data),
  );
  guarded('files:pick', acceptList, (accept) => pickFile(accept));
  guarded('files:print', v.object({ html: v.string(MAX_HTML), title: v.string(200) }), ({ html, title }) => printHtml(html, title));
  guarded('files:savePdf', v.object({ html: v.string(MAX_HTML), name: fileName }), ({ html, name }) => saveHtmlAsPdf(html, name));
  guarded('files:htmlToPdf', v.object({ html: v.string(MAX_HTML), title: v.string(200) }), ({ html, title }) => htmlToPdf(html, title));

  // notifications
  guarded('notifications:permission', none, () => engine.permission());
  guarded('notifications:request', none, () => engine.requestPermission());
  guarded('notifications:capabilities', none, () => engine.capabilities());
  guarded('notifications:schedule', v.array(osNotification, 1000), (items) => engine.schedule(items));
  guarded('notifications:cancel', v.array(v.int(1, 2 ** 31 - 1), 5000), (ids) => engine.cancel(ids));
  guarded('notifications:pending', none, () => engine.pending());
  guarded('notifications:ready', none, () => engine.setRendererReady());

  // deep links
  guarded('deeplink:ready', none, () => {
    deepLinkReady = true;
    flushDeepLinks();
  });

  // shell + app info
  guarded('shell:openExternal', v.string(2048), async (url) => {
    if (!isSafeExternalUrl(url)) throw new Error('IPC rejected: only https:// and mailto: links can be opened');
    await shell.openExternal(url);
  });
  guarded('app:info', none, () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
  }));

  // synchronous config read for the preload (sender still checked)
  ipcMain.on('app:config', (event) => {
    try {
      assertAppSender(event);
      event.returnValue = { apiBaseUrl: config.apiBaseUrl, version: app.getVersion() };
    } catch {
      event.returnValue = null;
    }
  });
}

// ------------------------------------------------------------------ boot

app.setAboutPanelOptions({
  applicationName: 'Fyrway',
  applicationVersion: app.getVersion(),
  version: '1',
  credits: 'Keep work moving.',
  copyright: '© Fyrway',
});

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  if (!existsSync(userData)) mkdirSync(userData, { recursive: true });
  db = new Db(path.join(userData, 'fyrway.sqlite'));
  db.open();
  secure = new SecureStore(path.join(userData, 'secure-store.json'));
  engine = new ReminderEngine(
    userData,
    (a) => send('notifications:action', a),
    () => void focusApp(),
  );

  if (app.isPackaged || process.env['FYRWAY_REGISTER_PROTOCOL']) app.setAsDefaultProtocolClient('fyrway');
  if (DEV && process.platform === 'darwin') {
    const icon = path.resolve(app.getAppPath(), '..', 'brand', 'App_Icons', 'Fyrway_macOS_Master.png');
    if (existsSync(icon)) app.dock?.setIcon(nativeImage.createFromPath(icon));
  }
  registerHelperWithLaunchServices();

  hardenSession();
  registerIpc();
  buildMenuNow();
  engine.start();
  if (WIN) setUpWindows(userData);
  mainWindow = createWindow();
  // Windows passes a fyrway:// link as an argument on a cold start.
  const link = process.argv.find((a) => a.startsWith('fyrway://'));
  if (WIN && link) handleDeepLink(link);

  app.on('activate', () => {
    engine.ingestHelperActions();
    focusApp();
  });
  app.on('browser-window-focus', () => engine.ingestHelperActions());
});

/** Notification-area icon and start with Windows (both needed for reminders while the window is closed). */
function setUpWindows(userData: string) {
  const login = (on: boolean) => app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  const startsWithWindows = () => app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
  if (app.isPackaged) {
    const asked = path.join(userData, 'start-with-windows.json');
    if (!existsSync(asked)) {
      login(true);
      writeFileSync(asked, JSON.stringify({ setUp: true }));
    }
  }
  const icon = path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build'), 'tray.png');
  if (!existsSync(icon)) return;
  tray = new Tray(nativeImage.createFromPath(icon));
  tray.setToolTip('Fyrway');
  const menu = () =>
    Menu.buildFromTemplate([
      { label: 'Open Fyrway', click: () => void focusApp() },
      { label: 'Start with Windows', type: 'checkbox', checked: startsWithWindows(), click: (i) => login(i.checked) },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]);
  tray.setContextMenu(menu());
  tray.on('click', () => void focusApp());
}

function buildMenuNow() {
  Menu.setApplicationMenu(
    buildMenu((cmd: MenuCommand) => {
      const win = focusApp();
      if (!win.webContents.isLoading()) win.webContents.send('menu:command', cmd);
    }, {
      dev: DEV,
      newWindow: () => focusApp(),
    }),
  );
}

// Window closed ≠ quit on macOS: the app stays in the Dock and reminders keep firing.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (quitting) return;
  quitting = true;
  try {
    engine?.syncFullBlocking();
    engine?.stop();
  } finally {
    db?.close();
  }
});
