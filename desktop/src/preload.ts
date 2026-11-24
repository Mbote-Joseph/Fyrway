/**
 * Preload (sandboxed, context-isolated). Exposes a frozen `window.fyrway` with
 * narrowly scoped functions only — never ipcRenderer itself, never Node APIs.
 * Every channel is also validated in the main process (sender origin + args).
 *
 * NOTE: sandboxed preloads cannot require local modules, so this file is self-contained.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

type Unsubscribe = () => void;

function subscribe<T>(channel: string, check: (x: unknown) => x is T, cb: (value: T) => void): Unsubscribe {
  if (typeof cb !== 'function') throw new TypeError('callback must be a function');
  const listener = (_e: IpcRendererEvent, value: unknown) => {
    if (check(value)) cb(value);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const isString = (x: unknown): x is string => typeof x === 'string' && x.length <= 300;
const isAction = (x: unknown): x is { reminderId: string; action: string } =>
  !!x && typeof x === 'object' && typeof (x as { reminderId?: unknown }).reminderId === 'string';

const config = (() => {
  try {
    return (ipcRenderer.sendSync('app:config') as { apiBaseUrl: string; version: string } | null) ?? null;
  } catch {
    return null;
  }
})();

const invoke = (channel: string, arg?: unknown) => ipcRenderer.invoke(channel, arg);

const api = {
  isElectron: true as const,
  platform: process.platform === 'win32' ? ('win32' as const) : ('darwin' as const),
  config: Object.freeze({ apiBaseUrl: config?.apiBaseUrl ?? '', version: config?.version ?? '' }),

  db: Object.freeze({
    query: (sql: string, params?: unknown[]) => invoke('db:query', { sql, params: params ?? [] }),
    batch: (statements: { sql: string; params?: unknown[] }[]) => invoke('db:batch', statements),
    info: () => invoke('db:info'),
  }),

  secure: Object.freeze({
    get: (key: string) => invoke('secure:get', key),
    set: (key: string, value: string) => invoke('secure:set', { key, value }),
    remove: (key: string) => invoke('secure:remove', key),
    available: () => invoke('secure:available'),
  }),

  files: Object.freeze({
    save: (name: string, mime: string, data: Uint8Array | string) => invoke('files:save', { name, mime, data }),
    pick: (accept: string[]) => invoke('files:pick', accept),
    print: (html: string, title: string) => invoke('files:print', { html, title }),
    savePdf: (html: string, name: string) => invoke('files:savePdf', { html, name }),
    htmlToPdf: (html: string, title: string) => invoke('files:htmlToPdf', { html, title }),
  }),

  notifications: Object.freeze({
    permission: () => invoke('notifications:permission'),
    requestPermission: () => invoke('notifications:request'),
    capabilities: () => invoke('notifications:capabilities'),
    schedule: (items: unknown[]) => invoke('notifications:schedule', items),
    cancel: (osIds: number[]) => invoke('notifications:cancel', osIds),
    pending: () => invoke('notifications:pending'),
    onAction: (cb: (a: unknown) => void): Unsubscribe => {
      const off = subscribe('notifications:action', isAction, cb);
      void invoke('notifications:ready');
      return off;
    },
  }),

  /** fyrway:// deep links (route path, e.g. "/tasks/123"). */
  onDeepLink: (cb: (path: string) => void): Unsubscribe => {
    const off = subscribe('deeplink', isString, cb);
    void invoke('deeplink:ready');
    return off;
  },

  /** macOS menu / keyboard shortcut commands, e.g. "task.new", "nav.today". */
  onMenuCommand: (cb: (cmd: string) => void): Unsubscribe => subscribe('menu:command', isString, cb),

  openExternal: (url: string) => invoke('shell:openExternal', url),
  appInfo: () => invoke('app:info'),
};

contextBridge.exposeInMainWorld('fyrway', Object.freeze(api));
