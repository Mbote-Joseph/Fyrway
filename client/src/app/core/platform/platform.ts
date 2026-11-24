import { InjectionToken } from '@angular/core';
import type { ISODateTime, UUID } from '../model/types';

/**
 * SQLite access behind a platform adapter.
 * - web (dev, tests): sql.js (WASM) persisted to IndexedDB
 * - electron: node:sqlite in the main process via validated IPC
 * - ios/android: @capacitor-community/sqlite (native SQLite)
 */
export interface SqlStatement {
  sql: string;
  params?: unknown[];
}

export interface StorageAdapter {
  readonly kind: 'web' | 'electron' | 'capacitor' | 'memory';
  open(): Promise<void>;
  /** Run a read query. Rows are plain objects keyed by column name. */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run statements atomically in one transaction (all or nothing). */
  batch(statements: SqlStatement[]): Promise<void>;
  close(): Promise<void>;
}

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export interface OsNotification {
  /** 31-bit positive int, deterministic per (reminder, fire instant). */
  osId: number;
  reminderId: UUID;
  /** Dedup key `${reminderId}@${at}` */
  key: string;
  title: string;
  /** Already redacted by caller when privacy mode is on. */
  body: string;
  at: ISODateTime;
  sound: boolean;
  mode: 'notification' | 'alarm';
  /** Route to open, e.g. /tasks/<id> */
  deepLink: string;
}

export interface NotificationAction {
  reminderId: UUID;
  key?: string;
  action: 'open' | 'snooze' | 'dismiss' | 'delivered';
  deepLink?: string;
  /** The system shows this alert silently: the app plays the reminder sound. */
  playSound?: boolean;
}

export interface NotificationCapabilities {
  /** Whether OS delivers scheduled reminders while the app is closed. */
  closedApp: 'os' | 'helper' | 'none';
  /** Native alarm API availability (e.g. iOS AlarmKit, Android exact alarms). */
  alarm: 'native' | 'fallback';
  /** Android: exact alarm permission state. */
  exact: 'granted' | 'denied' | 'not_applicable';
  /** Human readable explanation shown in Settings > Reminders. */
  notes: string[];
}

export interface NotificationBridge {
  permission(): Promise<PermissionState>;
  requestPermission(): Promise<PermissionState>;
  capabilities(): Promise<NotificationCapabilities>;
  /** Android: open the exact-alarm settings screen. */
  requestExactAlarm?(): Promise<void>;
  schedule(items: OsNotification[]): Promise<void>;
  cancel(osIds: number[]): Promise<void>;
  /** Currently pending OS-scheduled notifications. */
  pending(): Promise<{ osId: number; at?: string; key?: string }[]>;
  onAction(cb: (a: NotificationAction) => void): void;
  /** Most alerts the system keeps queued for the app (default 60). */
  readonly maxPending?: number;
  /** Remove alerts already on screen or in the notification list. */
  clearShown?(osIds: number[]): Promise<void>;
}

export interface PickedFile {
  name: string;
  mime: string;
  data: Uint8Array;
}

export interface FileBridge {
  /** Save/export a file (download on web, save dialog on Mac, share sheet on mobile). */
  save(name: string, mime: string, data: Uint8Array | string): Promise<void>;
  pick(accept: string[]): Promise<PickedFile | null>;
  /** Share sheet with the file (and an optional caption, e.g. a WhatsApp message). */
  share?(name: string, mime: string, data: Uint8Array | string, opts?: { text?: string }): Promise<void>;
  /** Print an HTML document (native print dialog where supported). */
  print(html: string, title: string): Promise<void>;
}

export interface SecureStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** e.g. "macOS Keychain (safeStorage)", "iOS Keychain", "Android Keystore", "browser storage (dev only)" */
  readonly description: string;
}

export interface PlatformBridge {
  readonly kind: 'web' | 'electron' | 'ios' | 'android';
  createStorage(): StorageAdapter;
  readonly notifications: NotificationBridge;
  readonly files: FileBridge;
  readonly secure: SecureStorage;
  /** Deep links from notifications or fyrway:// URLs. */
  onDeepLink(cb: (path: string) => void): void;
  /** Configured API base URL for sync (environment specific). */
  apiBaseUrl(): string;
  /**
   * Open an https URL outside the app (system browser on Mac/iOS/Android; same tab on web,
   * so OAuth providers never run inside an embedded web view).
   */
  openExternal(url: string): Promise<void>;
  appVersion(): string;
  /** Android: opens the phone's "New contact" screen, filled in (the person presses Save). */
  saveContact?(c: { name: string; phone: string; email?: string | null; org?: string | null; role?: string | null }): Promise<void>;
}

export const PLATFORM = new InjectionToken<PlatformBridge>('PLATFORM');

/** Deterministic positive 31-bit id for OS schedulers. */
export function osIdFor(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 1) || 1;
}
