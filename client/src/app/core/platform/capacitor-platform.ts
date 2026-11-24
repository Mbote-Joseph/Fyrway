import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { parseReminderKey } from '../domain/reminders';
import {
  LocalNotifications,
  type ActionPerformed,
  type LocalNotificationSchema,
} from '@capacitor/local-notifications';
import { Preferences } from '@capacitor/preferences';
import { Share } from '@capacitor/share';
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

// ----------------------------------------------------------------- native bridges (App target / app module)

/** iOS: FyrwayAlarmPlugin.swift (AlarmKit, iOS 26+). Android/older iOS report `fallback`. */
interface FyrwayAlarmPlugin {
  availability(): Promise<{ available: boolean; mode: 'alarmkit' | 'fallback'; authorization: string; reason?: string }>;
  requestAuthorization(): Promise<{ authorization: string; fallback?: boolean }>;
  schedule(o: { id: string; at: string; title: string }): Promise<{ scheduled: boolean; fallback: boolean; reason?: string }>;
  cancel(o: { id: string }): Promise<{ cancelled: boolean }>;
  list(): Promise<{ alarms: string[] }>;
}
/** iOS: Keychain (FyrwaySecureStoragePlugin.swift). Android: Keystore AES-GCM (FyrwaySecureStoragePlugin.java). */
interface FyrwaySecureStoragePlugin {
  get(o: { key: string }): Promise<{ value: string | null }>;
  set(o: { key: string; value: string }): Promise<void>;
  remove(o: { key: string }): Promise<void>;
}

const FyrwayAlarm = registerPlugin<FyrwayAlarmPlugin>('FyrwayAlarm');
interface FyrwayContactsPlugin {
  insert(o: { name: string; phone: string; email?: string; org?: string; role?: string }): Promise<void>;
}
const FyrwayContacts = registerPlugin<FyrwayContactsPlugin>('FyrwayContacts');
const FyrwaySecure = registerPlugin<FyrwaySecureStoragePlugin>('FyrwaySecureStorage');

const DB_NAME = 'fyrway';
const ACTION_TYPE = 'fyrway-reminder';
const SNOOZE_MS = 10 * 60_000;
const IOS_PENDING_LIMIT = 64;
/** ios/App/App and android res/raw (scripts/make-reminder-sound.py). */
const REMINDER_SOUND = 'fyrway_reminder.wav';
const CHANNEL_REMINDERS = 'reminders-chime';
const CHANNEL_ALARMS = 'alarms-chime';
const ALARMKIT_INDEX = 'fyrway.alarmkit.index';

// ----------------------------------------------------------------- storage

/** Native SQLite via @capacitor-community/sqlite. Calls are serialised; batch = executeSet in one transaction. */
class CapacitorStorage implements StorageAdapter {
  readonly kind = 'capacitor' as const;
  private readonly sqlite = new SQLiteConnection(CapacitorSQLite);
  private db: SQLiteDBConnection | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  open(): Promise<void> {
    return this.serial(async () => {
      if (this.db) return;
      const consistent = (await this.sqlite.checkConnectionsConsistency().catch(() => ({ result: false }))).result;
      const exists = (await this.sqlite.isConnection(DB_NAME, false)).result;
      const db =
        consistent && exists
          ? await this.sqlite.retrieveConnection(DB_NAME, false)
          : await this.sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);
      if (!(await db.isDBOpen()).result) await db.open();
      await db.query('PRAGMA foreign_keys = ON');
      await db.query('PRAGMA journal_mode = WAL').catch(() => undefined);
      this.db = db;
    });
  }

  private get handle(): SQLiteDBConnection {
    if (!this.db) throw new Error('Database is not open');
    return this.db;
  }

  query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.serial(async () => {
      const res = await this.handle.query(sql, toNativeParams(params));
      return (res.values ?? []).filter((r) => !isIosColumnsRow(r)).map(fromNativeRow) as T[];
    });
  }

  batch(statements: SqlStatement[]): Promise<void> {
    return this.serial(async () => {
      if (!statements.length) return;
      await this.handle.executeSet(
        statements.map((s) => ({ statement: s.sql, values: toNativeParams(s.params ?? []) })),
        true,
      );
    });
  }

  close(): Promise<void> {
    return this.serial(async () => {
      if (!this.db) return;
      await this.sqlite.closeConnection(DB_NAME, false).catch(() => undefined);
      this.db = null;
    });
  }
}

/** Blobs cross the bridge as number arrays; booleans as 0/1; undefined as null. */
function toNativeParams(params: unknown[]): unknown[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Uint8Array) return Array.from(p);
    return p;
  });
}

function fromNativeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = Array.isArray(v) ? Uint8Array.from(v as number[]) : v;
  return out;
}

function isIosColumnsRow(r: Record<string, unknown>): boolean {
  const keys = Object.keys(r);
  return keys.length === 1 && keys[0] === 'ios_columns';
}

// ----------------------------------------------------------------- notifications

class CapacitorNotifications implements NotificationBridge {
  private listeners: ((a: NotificationAction) => void)[] = [];
  private buffered: NotificationAction[] = [];
  private readonly android = Capacitor.getPlatform() === 'android';
  private readonly ios = Capacitor.getPlatform() === 'ios';
  /** iOS keeps 64; Android allows far more alarms. */
  readonly maxPending = this.ios ? 60 : 200;
  private alarmIndex = new Map<number, { at: string; key: string }>();

  async init(): Promise<void> {
    if (this.android) {
      // Channels are idempotent; created at every startup so settings changes by the user are preserved.
      // A channel's sound can't change once created, so the ones with the Fyrway sound have their own ids.
      for (const id of ['reminders', 'alarms']) await LocalNotifications.deleteChannel({ id }).catch(() => undefined);
      const loud = { sound: REMINDER_SOUND, importance: 5 as const, visibility: 0 as const, vibration: true, lights: true, lightColor: '#FF755F' };
      await LocalNotifications.createChannel({
        ...loud,
        id: CHANNEL_REMINDERS,
        name: 'Reminders',
        description: 'Task, milestone, project and invoice reminders',
      });
      await LocalNotifications.createChannel({
        ...loud,
        id: CHANNEL_ALARMS,
        name: 'Alarms',
        description: 'Reminders set to Alarm mode (maximum importance, with sound)',
      });
      await LocalNotifications.createChannel({
        id: 'quiet',
        name: 'Silent reminders',
        description: 'Reminders with sound turned off',
        importance: 2,
        visibility: 0,
        vibration: false,
      });
    }
    await LocalNotifications.registerActionTypes({
      types: [
        {
          id: ACTION_TYPE,
          actions: [
            { id: 'snooze', title: 'Snooze 10 min' },
            { id: 'dismiss', title: 'Stop', destructive: true },
          ],
        },
      ],
    });
    await LocalNotifications.addListener('localNotificationActionPerformed', (e) => void this.onPerformed(e));
    await LocalNotifications.addListener('localNotificationReceived', (n) => {
      const x = extraOf(n);
      if (x) this.emit({ reminderId: x.reminderId, key: x.key, action: 'delivered', deepLink: x.deepLink });
    });
    if (this.ios) await this.loadAlarmIndex();
  }

  private async onPerformed(e: ActionPerformed) {
    const x = extraOf(e.notification);
    if (!x) return;
    if (e.actionId === 'snooze') {
      // Default snooze: re-arm the same id in 10 minutes (the reminder service may replace it).
      await LocalNotifications.schedule({
        notifications: [
          {
            ...this.baseSchema(e.notification.id, e.notification.title ?? 'Fyrway', e.notification.body ?? '', x),
            schedule: { at: new Date(Date.now() + SNOOZE_MS), allowWhileIdle: true },
            ...(this.android ? { isExactNotification: await this.exactGranted() } : {}),
          },
        ],
      }).catch(() => undefined);
      this.emit({ reminderId: x.reminderId, key: x.key, action: 'snooze', deepLink: x.deepLink });
    } else if (e.actionId === 'dismiss') {
      this.emit({ reminderId: x.reminderId, key: x.key, action: 'dismiss', deepLink: x.deepLink });
    } else {
      this.emit({ reminderId: x.reminderId, key: x.key, action: 'open', deepLink: x.deepLink });
    }
  }

  private emit(a: NotificationAction) {
    if (!this.listeners.length) this.buffered.push(a);
    else this.listeners.forEach((l) => l(a));
  }

  onAction(cb: (a: NotificationAction) => void): void {
    this.listeners.push(cb);
    const pending = this.buffered.splice(0);
    pending.forEach((a) => cb(a));
  }

  async permission(): Promise<PermissionState> {
    return mapPermission((await LocalNotifications.checkPermissions()).display);
  }

  async requestPermission(): Promise<PermissionState> {
    const r = mapPermission((await LocalNotifications.requestPermissions()).display);
    if (r === 'granted' && this.ios) {
      const a = await FyrwayAlarm.availability().catch(() => null);
      if (a?.available && a.authorization === 'prompt') await FyrwayAlarm.requestAuthorization().catch(() => undefined);
    }
    return r;
  }

  async requestExactAlarm(): Promise<void> {
    if (this.android) await LocalNotifications.changeExactNotificationSetting();
  }

  private async exactGranted(): Promise<boolean> {
    if (!this.android) return false;
    try {
      return (await LocalNotifications.checkExactNotificationSetting()).exact_alarm === 'granted';
    } catch {
      return false;
    }
  }

  async capabilities(): Promise<NotificationCapabilities> {
    if (this.android) {
      const exact = await this.exactGranted();
      return {
        closedApp: 'os',
        alarm: exact ? 'native' : 'fallback',
        exact: exact ? 'granted' : 'denied',
        notes: [
          'Reminders are scheduled with Android AlarmManager and fire while Fyrway is closed.',
          exact
            ? 'Exact timing is on (“Alarms & reminders” allowed): reminders fire at the chosen minute, even in Doze.'
            : 'Exact alarms are off, so reminders use inexact timing and can arrive several minutes late. Allow “Alarms & reminders” for Fyrway to restore exact timing.',
          'Alarm mode posts to the “Alarms” channel (maximum importance, with sound). Do Not Disturb can still silence it unless Fyrway is allowed to interrupt.',
          'After a restart, scheduled reminders are restored automatically once the phone is unlocked.',
          'Force-stopping Fyrway (Settings → Apps → Force stop) or aggressive manufacturer battery savers cancel scheduled reminders until you open Fyrway again. Exempt Fyrway from battery optimisation on such devices.',
        ],
      };
    }
    const a = this.ios ? await FyrwayAlarm.availability().catch(() => null) : null;
    const alarmKit = !!a?.available && a.authorization === 'authorized';
    const notes = [
      'Reminders are scheduled with iOS local notifications and are delivered while Fyrway is closed.',
      `iOS keeps at most ${IOS_PENDING_LIMIT} pending notifications per app; Fyrway schedules the soonest ones and tops up the rest when you open the app.`,
      'Focus modes and silent mode can hide or silence notifications; delivery through Focus is not guaranteed.',
    ];
    if (a?.available) {
      notes.push(
        alarmKit
          ? 'Alarm mode uses the system alarm (AlarmKit): it rings with sound even when the phone is silenced.'
          : a.authorization === 'denied'
            ? 'Alarm mode: alarms are not allowed for Fyrway (Settings → Fyrway → Alarms). Alarm reminders use a time-sensitive notification instead.'
            : 'Alarm mode: allow alarms when asked so alarm reminders ring like the Clock app; until then they use a time-sensitive notification.',
      );
    } else {
      notes.push('Alarm mode on this iOS version uses a time-sensitive notification fallback (system alarms need iOS 26 or later).');
    }
    return { closedApp: 'os', alarm: alarmKit ? 'native' : 'fallback', exact: 'not_applicable', notes };
  }

  private baseSchema(id: number, title: string, body: string, x: Extra): LocalNotificationSchema {
    return {
      id,
      title,
      body,
      extra: x,
      actionTypeId: ACTION_TYPE,
      smallIcon: 'fyrway_notification',
      iconColor: '#FF755F',
      ...(this.android ? { channelId: x.mode === 'alarm' ? CHANNEL_ALARMS : x.sound === false ? 'quiet' : CHANNEL_REMINDERS } : {}),
      // iOS plays nothing unless a sound is named.
      ...(this.ios && x.sound !== false ? { sound: REMINDER_SOUND } : {}),
      ...(this.ios ? { interruptionLevel: x.mode === 'alarm' ? ('timeSensitive' as const) : ('active' as const) } : {}),
    };
  }

  async schedule(items: OsNotification[]): Promise<void> {
    const now = Date.now();
    let future = items.filter((i) => Date.parse(i.at) > now);
    if (!future.length) return;

    const viaNotification: OsNotification[] = [];
    if (this.ios) {
      const a = await FyrwayAlarm.availability().catch(() => null);
      for (const i of future) {
        if (i.mode === 'alarm' && a?.available && a.authorization === 'authorized') {
          // A system alarm already rings until it is stopped: no repeats.
          if (parseReminderKey(i.key)?.repeat) continue;
          const r = await FyrwayAlarm.schedule({ id: String(i.osId), at: i.at, title: i.title }).catch(() => null);
          if (r?.scheduled) {
            this.alarmIndex.set(i.osId, { at: i.at, key: i.key });
            continue;
          }
        }
        viaNotification.push(i);
      }
      await this.saveAlarmIndex();
      future = viaNotification.sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).slice(0, IOS_PENDING_LIMIT);
    }

    const exact = await this.exactGranted();
    await LocalNotifications.schedule({
      notifications: future.map((i) => ({
        ...this.baseSchema(i.osId, i.title, i.body, {
          reminderId: i.reminderId,
          key: i.key,
          deepLink: i.deepLink,
          mode: i.mode,
          sound: i.sound,
        }),
        schedule: { at: new Date(i.at), allowWhileIdle: true },
        // Never trigger the exact-alarm settings screen implicitly: exact only when already allowed.
        ...(this.android ? { isExactNotification: exact } : {}),
      })),
    });
  }

  async cancel(osIds: number[]): Promise<void> {
    if (!osIds.length) return;
    await LocalNotifications.cancel({ notifications: osIds.map((id) => ({ id })) });
    if (this.ios) {
      for (const id of osIds) {
        if (this.alarmIndex.delete(id)) await FyrwayAlarm.cancel({ id: String(id) }).catch(() => undefined);
      }
      await this.saveAlarmIndex();
    }
  }

  async clearShown(osIds: number[]): Promise<void> {
    const ids = new Set(osIds);
    const shown = (await LocalNotifications.getDeliveredNotifications()).notifications.filter((n) => ids.has(n.id));
    if (shown.length) await LocalNotifications.removeDeliveredNotifications({ notifications: shown });
  }

  async pending(): Promise<{ osId: number; at?: string; key?: string }[]> {
    const r = await LocalNotifications.getPending();
    const out = r.notifications.map((n) => {
      const at = (n.schedule?.at as unknown as string | Date | undefined) ?? undefined;
      const key = (n.extra as Extra | undefined)?.key;
      return {
        osId: n.id,
        ...(at ? { at: typeof at === 'string' ? at : at.toISOString() } : {}),
        ...(key ? { key } : {}),
      };
    });
    const now = Date.now();
    for (const [osId, v] of this.alarmIndex) if (Date.parse(v.at) > now) out.push({ osId, at: v.at, key: v.key });
    return out;
  }

  private async loadAlarmIndex() {
    try {
      const raw = (await Preferences.get({ key: ALARMKIT_INDEX })).value;
      const arr = raw ? (JSON.parse(raw) as [number, { at: string; key: string }][]) : [];
      const now = Date.now();
      this.alarmIndex = new Map(arr.filter(([, v]) => Date.parse(v.at) > now - 3600_000));
    } catch {
      this.alarmIndex = new Map();
    }
  }

  private async saveAlarmIndex() {
    await Preferences.set({ key: ALARMKIT_INDEX, value: JSON.stringify([...this.alarmIndex]) }).catch(() => undefined);
  }
}

interface Extra {
  reminderId: string;
  key: string;
  deepLink: string;
  mode?: 'notification' | 'alarm';
  sound?: boolean;
}

function extraOf(n: { extra?: unknown }): Extra | null {
  const x = n?.extra as Partial<Extra> | undefined;
  if (!x || typeof x.reminderId !== 'string') return null;
  return {
    reminderId: x.reminderId,
    key: typeof x.key === 'string' ? x.key : '',
    deepLink: typeof x.deepLink === 'string' && x.deepLink.startsWith('/') ? x.deepLink : '/today',
    ...(x.mode ? { mode: x.mode } : {}),
    ...(typeof x.sound === 'boolean' ? { sound: x.sound } : {}),
  };
}

function mapPermission(s: string): PermissionState {
  if (s === 'granted') return 'granted';
  if (s === 'denied') return 'denied';
  return 'prompt';
}

// ----------------------------------------------------------------- files

function safeFileName(name: string): string {
  return name.replace(/[/\\:\0]/g, '_').slice(0, 120) || 'fyrway-export';
}

function bytesToBase64(data: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < data.length; i += chunk) s += String.fromCharCode(...data.subarray(i, i + chunk));
  return btoa(s);
}

class CapacitorFiles implements FileBridge {
  /** Writes into the app cache and opens the native share sheet (Save to Files, AirDrop, Drive, email, Print…). */
  async share(name: string, mime: string, data: Uint8Array | string, opts: { text?: string } = {}): Promise<void> {
    const path = `exports/${Date.now()}-${safeFileName(name)}`;
    const written = await Filesystem.writeFile({
      path,
      directory: Directory.Cache,
      recursive: true,
      ...(typeof data === 'string' ? { data, encoding: Encoding.UTF8 } : { data: bytesToBase64(data) }),
    });
    try {
      await Share.share({ title: name, files: [written.uri], dialogTitle: `Share ${name}`, ...(opts.text ? { text: opts.text } : {}) });
    } catch (e) {
      if (!/cancel/i.test(String((e as Error)?.message ?? e))) throw e;
    }
    void mime;
  }

  save(name: string, mime: string, data: Uint8Array | string): Promise<void> {
    return this.share(name, mime, data);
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

  /**
   * Mobile WebViews have no print dialog: the HTML is shared as a file and the user prints
   * from the share sheet (iOS “Print”, Android “Print” / PDF apps). For invoices, prefer
   * sharing the generated PDF via `share()`.
   */
  print(html: string, title: string): Promise<void> {
    return this.share(`${safeFileName(title)}.html`, 'text/html', html);
  }
}

class CapacitorSecureStorage implements SecureStorage {
  readonly description =
    Capacitor.getPlatform() === 'ios' ? 'iOS Keychain (this device only)' : 'Android Keystore (AES-256-GCM, hardware-backed where available)';
  async get(key: string) {
    return (await FyrwaySecure.get({ key })).value ?? null;
  }
  async set(key: string, value: string) {
    await FyrwaySecure.set({ key, value });
  }
  async remove(key: string) {
    await FyrwaySecure.remove({ key });
  }
}

// ----------------------------------------------------------------- deep links

/**
 * fyrway://auth/callback?code=…&state=… (Google sign-in result) → "/auth/callback?code=…&state=…".
 * Only the known parameters are kept, each limited to URL-safe characters.
 */
export function authCallbackRoute(u: URL): string | null {
  if (u.host !== 'auth' || u.pathname.replace(/\/+$/, '') !== '/callback') return null;
  const q = new URLSearchParams();
  for (const k of ['code', 'state', 'error']) {
    const v = u.searchParams.get(k);
    if (v && /^[A-Za-z0-9_-]{1,128}$/.test(v)) q.set(k, v);
  }
  return `/auth/callback?${q.toString()}`;
}

/** fyrway://open?path=/tasks/123  or  fyrway://tasks/123 → "/tasks/123" (null if unsafe). */
export function deepLinkPath(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'fyrway:') return null;
  const auth = authCallbackRoute(u);
  if (auth) return auth;
  const path = u.host === 'open' ? (u.searchParams.get('path') ?? '/today') : `/${u.host}${u.pathname}`.replace(/\/+$/, '');
  if (!/^\/[A-Za-z0-9\-._~/%?=&]*$/.test(path) || path.includes('..') || path.startsWith('//') || path.length > 300) return null;
  return path;
}

// ----------------------------------------------------------------- factory

export async function createCapacitorPlatform(): Promise<PlatformBridge> {
  const platform = Capacitor.getPlatform() === 'ios' ? 'ios' : 'android';
  const notifications = new CapacitorNotifications();
  await notifications.init().catch((e) => console.warn('[fyrway] notification init failed', e));

  const linkListeners: ((p: string) => void)[] = [];
  const bufferedLinks: string[] = [];
  const pushLink = (raw: string | undefined) => {
    const p = raw ? deepLinkPath(raw) : null;
    if (!p) return;
    if (linkListeners.length) linkListeners.forEach((l) => l(p));
    else bufferedLinks.push(p);
  };
  await App.addListener('appUrlOpen', (e) => pushLink(e.url));
  const launch = await App.getLaunchUrl().catch(() => undefined);
  pushLink(launch?.url);

  // Android hardware back: navigate back in the SPA, or background the app at the root.
  if (platform === 'android') {
    await App.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) window.history.back();
      else void App.minimizeApp();
    });
  }

  return {
    kind: platform,
    createStorage: () => new CapacitorStorage(),
    notifications,
    files: new CapacitorFiles(),
    secure: new CapacitorSecureStorage(),
    onDeepLink: (cb) => {
      linkListeners.push(cb);
      bufferedLinks.splice(0).forEach((p) => cb(p));
    },
    apiBaseUrl: () => environment.apiBaseUrl,
    // Capacitor hands window.open targets to the system browser (Safari / Chrome), which
    // Google requires for sign-in; the result returns on the fyrway://auth/callback deep link.
    openExternal: async (url) => {
      window.open(url, '_blank');
    },
    appVersion: () => environment.appVersion,
    ...(platform === 'android'
      ? {
          saveContact: (c) =>
            FyrwayContacts.insert({ name: c.name, phone: c.phone, email: c.email ?? '', org: c.org ?? '', role: c.role ?? '' }),
        }
      : {}),
  };
}
