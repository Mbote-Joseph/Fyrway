import { Injectable, computed, signal } from '@angular/core';
import { dayPeriod, msUntilNextPeriod } from '../domain/salutation';

/**
 * Device-local time for the UI. Ticks every minute, exactly when the greeting changes
 * (5:00, 12:00, 17:00, 22:00) and at midnight, and catches up after sleep or a time zone change.
 */
@Injectable({ providedIn: 'root' })
export class ClockService {
  readonly now = signal(new Date());
  readonly period = computed(() => dayPeriod(this.now()));
  /** Local calendar date, YYYY-MM-DD. */
  readonly today = computed(() => {
    const d = this.now();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.refresh();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.refresh();
      });
      window.addEventListener('focus', () => this.refresh());
    }
  }

  /** Read the clock again (also when a page that depends on it opens). */
  refresh() {
    const now = new Date();
    this.now.set(now);
    if (this.timer) clearTimeout(this.timer);
    const toMinute = 60_000 - (now.getTime() % 60_000);
    this.timer = setTimeout(() => this.refresh(), Math.min(toMinute, msUntilNextPeriod(now)) + 5);
  }
}
