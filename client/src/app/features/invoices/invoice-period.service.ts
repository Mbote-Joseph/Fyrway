import { Injectable, signal } from '@angular/core';
import type { PeriodKey } from '../../core/domain/period';

/** The period chosen on Invoices: kept while the app is open, back to this month when it starts again. */
@Injectable({ providedIn: 'root' })
export class InvoicePeriodService {
  readonly key = signal<PeriodKey>('this_month');
  readonly from = signal('');
  readonly to = signal('');
}
