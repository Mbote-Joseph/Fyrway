import { Injectable } from '@angular/core';

/**
 * Starts long-lived services after the store is ready (reminder reconciliation,
 * sync loop, recurring task generation, deep-link handling).
 * Owned by the billing/settings/sync feature team; extend `start()`.
 */
@Injectable({ providedIn: 'root' })
export class BackgroundService {
  async start(): Promise<void> {
    /* filled in by sync/reminder services */
  }
}
