import { Injectable, inject, signal } from '@angular/core';
import { StoreService } from '../data/store.service';
import { checkPasscode, hashPasscode, lockoutSeconds, type PasscodeRecord } from '../domain/passcode';

const KEY = 'appLock';

interface LockConfig {
  pass: PasscodeRecord;
  /** Lock again after the app was in the background this many minutes (0 = right away). */
  afterMinutes: number;
}

/**
 * App lock: a passcode asked when Fyrway opens and when it comes back after being away.
 * Stored only on this device (never synced or exported). Forgetting it means removing
 * the app's data on this device and restoring a backup or syncing again.
 */
@Injectable({ providedIn: 'root' })
export class AppLockService {
  private readonly store = inject(StoreService);
  private config: LockConfig | null = null;
  private hiddenAt: number | null = null;
  private failures = 0;

  readonly enabled = signal(false);
  readonly locked = signal(false);
  readonly afterMinutes = signal(1);
  /** Epoch ms until which tries are refused. */
  readonly waitUntil = signal(0);

  async init(): Promise<void> {
    const raw = await this.store.kvGet(KEY).catch(() => null);
    if (raw) {
      try {
        this.config = JSON.parse(raw) as LockConfig;
      } catch {
        this.config = null;
      }
    }
    this.enabled.set(!!this.config);
    this.afterMinutes.set(this.config?.afterMinutes ?? 1);
    this.locked.set(!!this.config);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!this.config) return;
        if (document.visibilityState === 'hidden') this.hiddenAt = Date.now();
        else if (this.hiddenAt !== null) {
          if (Date.now() - this.hiddenAt >= this.config.afterMinutes * 60_000) this.locked.set(true);
          this.hiddenAt = null;
        }
      });
    }
  }

  /** True when unlocked. Wrong tries in a row make you wait (30 s, then doubling up to 15 min). */
  async unlock(passcode: string): Promise<boolean> {
    if (!this.config) return true;
    if (Date.now() < this.waitUntil()) return false;
    if (await checkPasscode(passcode, this.config.pass)) {
      this.failures = 0;
      this.locked.set(false);
      return true;
    }
    this.failures++;
    const wait = lockoutSeconds(this.failures);
    if (wait) this.waitUntil.set(Date.now() + wait * 1000);
    return false;
  }

  async setPasscode(passcode: string, afterMinutes = this.afterMinutes()): Promise<void> {
    this.config = { pass: await hashPasscode(passcode), afterMinutes };
    await this.store.kvSet(KEY, JSON.stringify(this.config));
    this.enabled.set(true);
    this.afterMinutes.set(afterMinutes);
  }

  async setAfter(minutes: number): Promise<void> {
    if (!this.config) return;
    this.config = { ...this.config, afterMinutes: minutes };
    await this.store.kvSet(KEY, JSON.stringify(this.config));
    this.afterMinutes.set(minutes);
  }

  /** Turning the lock off needs the current passcode. */
  async disable(current: string): Promise<boolean> {
    if (!this.config) return true;
    if (!(await checkPasscode(current, this.config.pass))) return false;
    this.config = null;
    await this.store.persist([{ sql: 'DELETE FROM kv WHERE key = ?', params: [KEY] }]);
    this.enabled.set(false);
    this.locked.set(false);
    return true;
  }

  lockNow(): void {
    if (this.config) this.locked.set(true);
  }
}
