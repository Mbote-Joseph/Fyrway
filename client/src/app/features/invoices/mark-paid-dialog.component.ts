import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { newId } from '../../core/data/ids';
import type { Invoice } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { invoiceLabel, money, safeTotals } from './billing-util';
import { InvoiceActionsService } from './invoice-actions.service';

/**
 * "Mark as paid": records the remaining balance as one payment on the date the client
 * actually paid (clients pay on different days), with how they paid and a reference.
 */
@Component({
  selector: 'fy-mark-paid-dialog',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <dialog #dlg class="fy-dialog" aria-labelledby="mp-title" (close)="open.set(null)">
    @if (open(); as inv) {
      <form class="dialog-body stack" (submit)="$event.preventDefault(); confirm()">
        <h2 id="mp-title" style="margin:0">Mark {{ label(inv) }} as paid</h2>
        <p class="muted" style="margin:0">Records the balance of <strong class="mono">{{ m(balance(), inv.currency) }}</strong> from {{ clientName() }} as paid.</p>
        <div class="field"><label for="mp-date">Payment date</label>
          <input id="mp-date" name="date" class="input mono" type="date" [max]="today" [(ngModel)]="date" required />
          <span class="hint">The day the money arrived. @if (inv.issueDate) { Issued {{ fmt(inv.issueDate) }}. }</span></div>
        <div class="field"><label for="mp-method">Paid by</label>
          <select id="mp-method" name="method" class="select" [(ngModel)]="method">
            <option value="">Not specified</option>
            @for (pm of methods(); track pm) { <option [value]="pm">{{ pm }}</option> }
          </select></div>
        <div class="field"><label for="mp-ref">Reference (optional)</label>
          <input id="mp-ref" name="ref" class="input" [(ngModel)]="reference" placeholder="e.g. M-Pesa code QJK3XY12AB" maxlength="160" /></div>
        @if (error()) { <p class="banner danger" role="alert">{{ error() }}</p> }
        <div class="dialog-actions">
          <button type="button" class="btn" (click)="close()">Cancel</button>
          <button type="submit" class="btn primary" [disabled]="busy() || !date">Mark as paid</button>
        </div>
      </form>
    }
  </dialog>
  `,
})
export class MarkPaidDialogComponent {
  private readonly store = inject(StoreService);
  private readonly actions = inject(InvoiceActionsService);
  private readonly toast = inject(ToastService);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');
  readonly paid = output<Invoice>();

  protected readonly open = signal<Invoice | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly today = localToday();
  protected date = localToday();
  protected method = '';
  protected reference = '';
  private key = newId();

  protected readonly balance = computed(() => {
    const inv = this.open();
    if (!inv) return '0.00';
    return safeTotals(inv, this.actions.linesOf(inv.id), this.actions.paymentsOf(inv.id)).balance;
  });
  protected readonly clientName = computed(() => {
    const inv = this.open();
    return inv ? (inv.clientSnapshot?.name ?? this.store.get('client', inv.clientId)?.name ?? 'the client') : '';
  });
  /** Ways to have been paid: the invoice's own methods, then the saved ones, then common ones. */
  protected readonly methods = computed(() => {
    const inv = this.open();
    const names = [
      ...(inv?.paymentMethods ?? []).map((m) => m.label),
      ...(this.store.workspace()?.issuer.paymentMethods ?? []).map((m) => m.label),
      'M-Pesa', 'Bank transfer', 'Cash', 'Card', 'PayPal', 'Cheque',
    ];
    return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  });

  protected m = money;
  protected label = invoiceLabel;
  protected fmt = (d: string) => formatDate(d);

  show(inv: Invoice) {
    this.date = localToday();
    this.method = inv.paymentMethods?.length === 1 ? inv.paymentMethods[0].label : '';
    this.reference = '';
    this.error.set(null);
    this.key = newId();
    this.open.set(inv);
    this.dlg().nativeElement.showModal();
  }

  protected close() {
    this.dlg().nativeElement.close();
    this.open.set(null);
  }

  protected async confirm() {
    const inv = this.open();
    if (!inv || this.busy()) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(this.date)) return this.error.set('Choose the payment date.');
    if (this.date > localToday()) return this.error.set('The payment date can’t be in the future.');
    const amount = this.balance();
    const reference = [this.method, this.reference.trim()].filter(Boolean).join(' · ');
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.actions.recordPayment(inv.id, { amount, date: this.date, reference, paymentKey: this.key });
      this.toast.success(`${invoiceLabel(inv)} marked as paid on ${formatDate(this.date)}.`);
      this.close();
      this.paid.emit(inv);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
