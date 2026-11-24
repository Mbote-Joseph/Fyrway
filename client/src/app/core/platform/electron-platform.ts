import { environment } from '../../../environments/environment';
import type {
  FileBridge,
  NotificationAction,
  NotificationBridge,
  NotificationCapabilities,
  OsNotification,
  PermissionState,
  PickedFile,
  PlatformBridge,
  SecureStorage,
  SqlStatement,
  StorageAdapter,
} from './platform';

/**
 * Shape of `window.fyrway`, exposed by desktop/src/preload.ts via contextBridge.
 * Every call is an IPC invoke that the main process validates (sender must be
 * app://fyrway/, arguments schema-checked). See docs/desktop.md.
 */
export interface FyrwayDesktopApi {
  readonly isElectron: true;
  readonly platform: 'darwin' | 'win32';
  readonly config: { readonly apiBaseUrl: string; readonly version: string };
  readonly db: {
    query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
    batch(statements: SqlStatement[]): Promise<void>;
    info(): Promise<{ file: string; journalMode: string }>;
  };
  readonly secure: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
    available(): Promise<boolean>;
  };
  readonly files: {
    save(name: string, mime: string, data: Uint8Array | string): Promise<boolean>;
    pick(accept: string[]): Promise<PickedFile | null>;
    print(html: string, title: string): Promise<boolean>;
    savePdf(html: string, name: string): Promise<boolean>;
    htmlToPdf(html: string, title: string): Promise<Uint8Array>;
  };
  readonly notifications: {
    permission(): Promise<PermissionState>;
    requestPermission(): Promise<PermissionState>;
    capabilities(): Promise<NotificationCapabilities>;
    schedule(items: OsNotification[]): Promise<void>;
    cancel(osIds: number[]): Promise<void>;
    pending(): Promise<{ osId: number; at?: string; key?: string }[]>;
    onAction(cb: (a: NotificationAction) => void): () => void;
  };
  onDeepLink(cb: (path: string) => void): () => void;
  /** Menu / shortcut commands: see DESKTOP_MENU_COMMANDS. */
  onMenuCommand(cb: (cmd: DesktopMenuCommand) => void): () => void;
  openExternal(url: string): Promise<void>;
  appInfo(): Promise<{ version: string; electron: string; platform: string; arch: string; packaged: boolean }>;
}

/** Commands sent by the macOS menu (desktop/src/menu.ts). */
export const DESKTOP_MENU_COMMANDS = [
  'task.new', // ⌘N
  'project.new', // ⇧⌘N
  'search', // ⌘K
  'inbox.capture', // ⌘I
  'nav.today', // ⌘1
  'nav.inbox', // ⌘2
  'nav.projects', // ⌘3
  'nav.calendar', // ⌘4
  'nav.notes', // ⌘5
  'nav.clients', // ⌘6
  'nav.invoices', // ⌘7
  'nav.reports', // ⌘8
  'nav.settings', // ⌘9, ⌘,
] as const;
export type DesktopMenuCommand = (typeof DESKTOP_MENU_COMMANDS)[number];

export function desktopApi(): FyrwayDesktopApi | null {
  const w = globalThis as unknown as { fyrway?: FyrwayDesktopApi };
  return w.fyrway?.isElectron ? w.fyrway : null;
}

/** Subscribe to desktop menu commands; a no-op (returns noop) outside Electron. */
export function onDesktopMenuCommand(cb: (cmd: DesktopMenuCommand) => void): () => void {
  return desktopApi()?.onMenuCommand(cb) ?? (() => undefined);
}

class ElectronStorage implements StorageAdapter {
  readonly kind = 'electron' as const;
  constructor(private readonly api: FyrwayDesktopApi) {}
  async open(): Promise<void> {
    // The main process opens fyrway.sqlite (WAL) at startup; this verifies the channel.
    await this.api.db.info();
  }
  query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.api.db.query(sql, params) as Promise<T[]>;
  }
  batch(statements: SqlStatement[]): Promise<void> {
    return this.api.db.batch(statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })));
  }
  async close(): Promise<void> {
    /* owned by the main process; closed (with WAL checkpoint) on quit */
  }
}

class ElectronNotifications implements NotificationBridge {
  readonly maxPending = 200;
  constructor(private readonly api: FyrwayDesktopApi) {}
  permission() {
    return this.api.notifications.permission();
  }
  requestPermission() {
    return this.api.notifications.requestPermission();
  }
  capabilities() {
    return this.api.notifications.capabilities();
  }
  schedule(items: OsNotification[]) {
    // Send plain objects only (structured clone across contextBridge).
    return this.api.notifications.schedule(
      items.map((i) => ({
        osId: i.osId,
        reminderId: i.reminderId,
        key: i.key,
        title: i.title,
        body: i.body,
        at: i.at,
        sound: i.sound,
        mode: i.mode,
        deepLink: i.deepLink,
      })),
    );
  }
  cancel(osIds: number[]) {
    return this.api.notifications.cancel(osIds);
  }
  pending() {
    return this.api.notifications.pending();
  }
  onAction(cb: (a: NotificationAction) => void): void {
    this.api.notifications.onAction(cb);
  }
}

class ElectronFiles implements FileBridge {
  constructor(private readonly api: FyrwayDesktopApi) {}
  async save(name: string, mime: string, data: Uint8Array | string): Promise<void> {
    await this.api.files.save(name, mime, data);
  }
  pick(accept: string[]): Promise<PickedFile | null> {
    return this.api.files.pick(accept);
  }
  async print(html: string, title: string): Promise<void> {
    await this.api.files.print(html, title);
  }
}

class ElectronSecureStorage implements SecureStorage {
  readonly description = desktopApi()?.platform === 'win32' ? 'Windows data protection (Electron safeStorage)' : 'macOS Keychain (Electron safeStorage)';
  constructor(private readonly api: FyrwayDesktopApi) {}
  get(key: string) {
    return this.api.secure.get(key);
  }
  set(key: string, value: string) {
    return this.api.secure.set(key, value);
  }
  remove(key: string) {
    return this.api.secure.remove(key);
  }
}

export function createElectronPlatform(): PlatformBridge {
  const api = desktopApi();
  if (!api) throw new Error('window.fyrway is not available (not running inside the Fyrway desktop app)');
  return {
    kind: 'electron',
    createStorage: () => new ElectronStorage(api),
    notifications: new ElectronNotifications(api),
    files: new ElectronFiles(api),
    secure: new ElectronSecureStorage(api),
    onDeepLink: (cb) => {
      api.onDeepLink(cb);
    },
    apiBaseUrl: () => api.config.apiBaseUrl || environment.apiBaseUrl,
    openExternal: (url) => api.openExternal(url),
    appVersion: () => environment.appVersion,
  };
}
