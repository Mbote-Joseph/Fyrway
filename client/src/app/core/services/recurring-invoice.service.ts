import { Injectable, inject, signal } from '@angular/core';
import { StoreService } from '../data/store.service';
import { todayISO } from '../domain/dates';
import { buildRepeatDraft, dueRepeatDates, nextRepeatDate } from '../domain/recurring-invoice';
import type { Invoice, InvoiceLine } from '../model/types';

/**
 * Makes the drafts of repeating invoices when their date comes (on start, then every
 * 30 minutes while the app is open). Drafts have deterministic ids, so a draft that was
 * already made (here, on another device, or deleted by you) is never made again.
 */
@Injectable({ providedIn: 'root' })
export class RecurringInvoiceService {
  private readonly store = inject(StoreService);
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Drafts made since the app started (for a gentle notice on Today). */
  readonly made = signal(0);

  start(): void {
    if (this.timer) return;
    this.run();
    this.timer = setInterval(() => this.run(), 30 * 60_000);
  }

  /** Returns how many drafts were made. */
  run(today = todayISO(this.store.workspace()?.settings.timezone)): number {
    const ws = this.store.workspace();
    if (!ws) return 0;
    let made = 0;
    const invoices = this.store.list('invoice')().filter((i) => i.repeat);
    for (const src of invoices) {
      const dates = dueRepeatDates(src, today);
      if (!dates.length) continue;
      const lines = this.sourceLines(src);
      this.store.transaction(() => {
        for (const d of dates) {
          const draft = buildRepeatDraft(src, lines, d, ws.issuer.defaultPaymentTermsDays ?? 14);
          if (this.store.get('invoice', draft.invoice.id)) continue;
          this.store.create('invoice', draft.invoice);
          for (const l of draft.lines) this.store.create('invoice_line', l);
          made++;
        }
        const last = dates[dates.length - 1] as string;
        this.store.update('invoice', src.id, { repeat: { ...src.repeat!, nextDate: nextRepeatDate(last, src.repeat!.every) } });
      });
    }
    if (made) this.made.update((n) => n + made);
    return made;
  }

  /** Issued invoices repeat their locked lines; drafts their current lines. */
  private sourceLines(src: Invoice): InvoiceLine[] {
    if (src.status !== 'draft' && src.linesSnapshot?.length) return src.linesSnapshot;
    return this.store.list('invoice_line')().filter((l) => l.invoiceId === src.id);
  }
}
