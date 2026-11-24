import initSqlJs from 'sql.js';
import { environment } from '../../../environments/environment';
import { IndexedDbImageStore, SqlJsAdapter } from '../data/sqljs-adapter';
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
} from './platform';

/**
 * Browser platform (development server, Playwright e2e, optional PWA use).
 * Reminders only fire while the page is open — the UI states this plainly.
 */
class WebNotifications implements NotificationBridge {
  readonly maxPending = 200;
  private timers = new Map<number, { item: OsNotification; handle: ReturnType<typeof setTimeout> }>();
  private listeners: ((a: NotificationAction) => void)[] = [];

  async permission(): Promise<PermissionState> {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission === 'default' ? 'prompt' : (Notification.permission as PermissionState);
  }

  async requestPermission(): Promise<PermissionState> {
    if (typeof Notification === 'undefined') return 'unsupported';
    const r = await Notification.requestPermission();
    return r === 'default' ? 'prompt' : (r as PermissionState);
  }

  async capabilities(): Promise<NotificationCapabilities> {
    return {
      closedApp: 'none',
      alarm: 'fallback',
      exact: 'not_applicable',
      notes: [
        'Browser preview: reminders fire only while this tab is open.',
        'Install the Mac, iPhone or Android app for OS-scheduled reminders.',
      ],
    };
  }

  async schedule(items: OsNotification[]): Promise<void> {
    for (const item of items) {
      this.clear(item.osId);
      const delay = Math.max(0, new Date(item.at).getTime() - Date.now());
      // setTimeout max is ~24.8 days; longer ones are re-scheduled by reconciliation.
      if (delay > 2_000_000_000) continue;
      const handle = setTimeout(() => this.fire(item), delay);
      this.timers.set(item.osId, { item, handle });
    }
  }

  private fire(item: OsNotification) {
    this.timers.delete(item.osId);
    this.emit({ reminderId: item.reminderId, key: item.key, action: 'delivered', deepLink: item.deepLink, playSound: item.sound });
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(item.title, { body: item.body, tag: item.key, silent: true });
      n.onclick = () => {
        window.focus();
        this.emit({ reminderId: item.reminderId, key: item.key, action: 'open', deepLink: item.deepLink });
      };
    }
  }

  private clear(osId: number) {
    const t = this.timers.get(osId);
    if (t) clearTimeout(t.handle);
    this.timers.delete(osId);
  }

  async cancel(osIds: number[]): Promise<void> {
    osIds.forEach((id) => this.clear(id));
  }

  async pending() {
    return [...this.timers.values()].map(({ item }) => ({ osId: item.osId, at: item.at, key: item.key }));
  }

  onAction(cb: (a: NotificationAction) => void): void {
    this.listeners.push(cb);
  }

  private emit(a: NotificationAction) {
    this.listeners.forEach((l) => l(a));
  }
}

function toBlobPart(data: Uint8Array | string): BlobPart {
  return typeof data === 'string' ? data : (data.slice().buffer as ArrayBuffer);
}

class WebFiles implements FileBridge {
  async save(name: string, mime: string, data: Uint8Array | string): Promise<void> {
    const url = URL.createObjectURL(new Blob([toBlobPart(data)], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  pick(accept: string[]): Promise<PickedFile | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept.join(',');
      input.style.display = 'none';
      input.addEventListener('change', async () => {
        const f = input.files?.[0];
        input.remove();
        if (!f) return resolve(null);
        resolve({ name: f.name, mime: f.type || 'application/octet-stream', data: new Uint8Array(await f.arrayBuffer()) });
      });
      input.addEventListener('cancel', () => {
        input.remove();
        resolve(null);
      });
      document.body.appendChild(input);
      input.click();
    });
  }

  async print(html: string): Promise<void> {
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    frame.setAttribute('sandbox', 'allow-modals allow-same-origin');
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(html);
    doc.close();
    await new Promise((r) => setTimeout(r, 150));
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  }
}

class WebSecureStorage implements SecureStorage {
  readonly description = 'Browser storage (development preview only — not OS-protected)';
  async get(key: string) {
    try {
      return localStorage.getItem(`fyrway.secure.${key}`);
    } catch {
      return null;
    }
  }
  async set(key: string, value: string) {
    localStorage.setItem(`fyrway.secure.${key}`, value);
  }
  async remove(key: string) {
    localStorage.removeItem(`fyrway.secure.${key}`);
  }
}

export function createWebPlatform(): PlatformBridge {
  const notifications = new WebNotifications();
  return {
    kind: 'web',
    createStorage: () =>
      new SqlJsAdapter(
        () => initSqlJs({ locateFile: (f: string) => `assets/sqljs/${f}` }),
        new IndexedDbImageStore(),
      ),
    notifications,
    files: new WebFiles(),
    secure: new WebSecureStorage(),
    onDeepLink: () => undefined,
    apiBaseUrl: () => {
      const override = (globalThis as { __FYRWAY_API__?: string }).__FYRWAY_API__;
      return override ?? environment.apiBaseUrl;
    },
    openExternal: async (url) => {
      window.location.assign(url);
    },
    appVersion: () => environment.appVersion,
  };
}
