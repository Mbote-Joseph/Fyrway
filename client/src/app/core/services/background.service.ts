import { Injectable, inject } from '@angular/core';
import { AuthService } from './auth.service';
import { RecurringService } from './recurring.service';
import { RecurringInvoiceService } from './recurring-invoice.service';
import { ReminderSchedulerService } from './reminder-scheduler.service';
import { SyncService } from './sync.service';

/**
 * Starts long-lived services after the store is ready (reminder reconciliation,
 * sync loop, recurring task generation, deep-link handling).
 */
@Injectable({ providedIn: 'root' })
export class BackgroundService {
  private readonly auth = inject(AuthService);
  private readonly sync = inject(SyncService);
  private readonly reminders = inject(ReminderSchedulerService);
  private readonly recurring = inject(RecurringService);
  private readonly recurringInvoices = inject(RecurringInvoiceService);

  async start(): Promise<void> {
    const run = (name: string, fn: () => void) => {
      try {
        fn();
      } catch (e) {
        console.error(`[background] ${name} failed to start`, e);
      }
    };
    run('recurring', () => this.recurring.start());
    run('recurring-invoices', () => this.recurringInvoices.start());
    run('reminders', () => this.reminders.start());
    await this.auth.init().catch(() => undefined);
    run('sync', () => this.sync.start());
  }
}
