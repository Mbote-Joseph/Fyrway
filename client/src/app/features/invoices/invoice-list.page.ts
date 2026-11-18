import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { PLATFORM } from '../../core/platform/platform';
import { INVOICE_STATUS_LABEL, invoicesCsv } from '../../core/domain/invoice';
import { CURRENCIES, type Invoice, type InvoiceStatus } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { invoiceLabel, invoiceRows, money, statusChipClass, subtotalsByCurrency } from './billing-util';
import { MarkPaidDialogComponent } from './mark-paid-dialog.component';
import { WhatsAppDialogComponent } from './whatsapp-dialog.component';
import { ReceiptDialogComponent } from './receipt-dialog.component';
import { InvoiceMessagesService } from './invoice-messages.service';
import { amountMatches } from '../../core/domain/search';
import { canPerform } from '../../core/domain/invoice';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { clientComboOptions } from '../../shared/ui/client-options';

const STATUSES: InvoiceStatus[] = ['draft', 'issued', 'partially_paid', 'paid', 'overdue', 'void'];

@Component({
  selector: 'fy-invoice-list',
  imports: [FormsModule, RouterLink, EmptyStateComponent, IconComponent, MarkPaidDialogComponent, ComboboxComponent, WhatsAppDialogComponent, ReceiptDialogComponent],
  styles: [`
    .sums { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
    .sum { border: 1px solid var(--fyr-border); border-radius: 12px; padding: 12px 16px; }
    .sum-head { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
    .figs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .fig { display: flex; flex-direction: column; min-width: 0; }
    .fig .v { font-weight: 700; font-size: 1.0625rem; overflow-wrap: anywhere; }
    .fig.paid .v { color: var(--fyr-complete); }
    .fig.pending .v { color: var(--fyr-due-soon); }
    .overdue-note { color: var(--fyr-blocked); }
    .paid-cell { color: var(--fyr-complete); }
    .acts { display: flex; gap: 4px; align-items: center; flex-wrap: nowrap; }
    .wa { color: var(--fyr-complete); }
    .pending-cell { font-weight: 700; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow">Billing</p>
          <h1>Invoices</h1>
        </div>
        <div class="row">
          <button class="btn" (click)="exportCsv()" [disabled]="rows().length === 0"><fy-icon name="download" /> Export CSV</button>
          <a class="btn primary" routerLink="/invoices/new"><fy-icon name="plus" /> New invoice</a>
        </div>
      </header>

      <nav class="tabs" aria-label="Billing documents" style="margin-bottom: 16px">
        <a routerLink="/invoices" class="active" aria-current="page">Invoices</a>
        <a routerLink="/invoices/quotes">Quotes</a>
      </nav>

      <section class="card" aria-labelledby="subtotals-h" style="margin-bottom: 16px">
        <h2 id="subtotals-h" class="sr-only">Totals by currency</h2>
        @if (subtotals().length === 0) {
          <p class="muted">No invoices match these filters.</p>
        } @else {
          <div class="sums" role="list" aria-label="Totals by currency">
            @for (s of subtotals(); track s.currency) {
              <div class="sum" role="listitem" [attr.data-currency]="s.currency">
                <div class="sum-head"><strong class="mono">{{ s.currency }}</strong><span class="muted small">{{ s.count }} {{ s.count === 1 ? 'invoice' : 'invoices' }}</span></div>
                <div class="figs">
                  <div class="fig"><span class="muted small">Invoiced</span><span class="v mono" [attr.data-testid]="'sum-total-' + s.currency">{{ m(s.total, s.currency) }}</span></div>
                  <div class="fig paid"><span class="muted small">Paid</span><span class="v mono" [attr.data-testid]="'sum-paid-' + s.currency">{{ m(s.paid, s.currency) }}</span></div>
                  <div class="fig pending"><span class="muted small">Pending</span><span class="v mono" [attr.data-testid]="'sum-pending-' + s.currency">{{ m(s.balance, s.currency) }}</span></div>
                </div>
                @if (s.overdue !== '0.00') { <p class="small overdue-note" style="margin:8px 0 0">Overdue: <span class="mono">{{ m(s.overdue, s.currency) }}</span></p> }
              </div>
            }
          </div>
          <p class="muted small" style="margin: 8px 0 0">Amounts are subtotaled per currency. Fyrway never adds different currencies together.</p>
        }
      </section>

      <div class="row" style="margin-bottom: 12px" role="group" aria-label="Filters">
        <div class="field" style="flex: 1; min-width: 200px">
          <label for="f-q">Find invoice</label>
          <input id="f-q" class="input" type="search" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Number, client, phone or amount" />
        </div>
        <div class="field">
          <label for="f-status">Status</label>
          <select id="f-status" class="select" [ngModel]="status()" (ngModelChange)="status.set($event)">
            <option value="">All statuses</option>
            <option value="pending">Pending payment</option>
            @for (s of statuses; track s) { <option [value]="s">{{ statusLabel[s] }}</option> }
          </select>
        </div>
        <div class="field">
          <label for="f-client">Client</label>
          <fy-combobox inputId="f-client" [options]="clientOpts()" emptyLabel="All clients" [value]="client()" (valueChange)="client.set($event)" placeholder="All clients" />
        </div>
        <div class="field">
          <label for="f-currency">Currency</label>
          <select id="f-currency" class="select" [ngModel]="currency()" (ngModelChange)="currency.set($event)">
            <option value="">All currencies</option>
            @for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }
          </select>
        </div>
        <div class="field">
          <label for="f-project">Project</label>
          <select id="f-project" class="select" [ngModel]="project()" (ngModelChange)="project.set($event)">
            <option value="">All projects</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select>
        </div>
      </div>

      @if (allRows().length === 0) {
        <fy-empty icon="invoices" title="No invoices yet" message="Create an invoice from a client, a billing-enabled project, or here.">
          <a class="btn primary" routerLink="/invoices/new">New invoice</a>
        </fy-empty>
      } @else {
        <div class="table-wrap">
          <table class="table" aria-label="Invoices">
            <thead>
              <tr><th>Number</th><th>Client</th><th>Project</th><th>Status</th><th>Due</th><th class="num">Amount</th><th class="num">Paid</th><th class="num">Pending</th><th><span class="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              @for (r of rows(); track r.invoice.id) {
                <tr>
                  <td><a class="mono" [routerLink]="['/invoices', r.invoice.id]">{{ label(r.invoice) }}</a></td>
                  <td>{{ clientName(r.invoice.clientId) }}</td>
                  <td>{{ projectName(r.invoice.projectId) }}</td>
                  <td><span class="chip" [class]="'chip ' + chip(r.status)">{{ statusLabel[r.status] }}</span></td>
                  <td class="mono">{{ date(r.invoice.dueDate) }}</td>
                  <td class="num mono">{{ m(r.totals.total, r.invoice.currency) }}</td>
                  <td class="num mono paid-cell">{{ r.totals.paid !== '0.00' ? m(r.totals.paid, r.invoice.currency) : '—' }}</td>
                  <td class="num mono" [class.pending-cell]="r.status !== 'draft' && r.status !== 'void' && r.totals.balance !== '0.00'">{{ r.status === 'void' ? '—' : m(r.totals.balance, r.invoice.currency) }}</td>
                  <td><div class="acts">@if (canPay(r)) {
                    <button type="button" class="btn sm" (click)="markPaid.show(r.invoice)" [attr.aria-label]="'Mark paid: ' + label(r.invoice)"><fy-icon name="check" [size]="14" /> Mark paid</button>
                    @if (waEnabled()) { <button type="button" class="btn icon sm ghost wa" (click)="remind(r.invoice)" [attr.aria-label]="'Remind on WhatsApp: ' + label(r.invoice)" title="Remind on WhatsApp"><fy-icon name="whatsapp" [size]="16" /></button> }
                  }</div></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
    <fy-mark-paid-dialog #markPaid (paid)="afterPaid($event)" />
    <fy-receipt-dialog (sendWhatsApp)="waDialog().show($event)" />
    <fy-whatsapp-dialog />
  `,
})
export class InvoiceListPage {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);

  protected readonly statuses = STATUSES;
  protected readonly currencies = CURRENCIES;
  protected readonly statusLabel = INVOICE_STATUS_LABEL;
  protected readonly status = signal('');
  protected readonly client = signal('');
  protected readonly currency = signal('');
  protected readonly project = signal('');
  protected readonly q = signal('');

  protected readonly clients = computed(() => [...this.store.list('client')()].sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly clientOpts = computed(() => clientComboOptions(this.clients(), { currentId: this.client() }));
  protected readonly projects = computed(() => {
    this.store.list('project')();
    const ids = new Set(this.store.list('invoice')().map((i) => i.projectId).filter(Boolean));
    return this.store.snapshot('project').filter((p) => ids.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  });
  private readonly clientById = computed(() => {
    this.store.list('client')();
    return new Map(this.store.snapshot('client').map((c) => [c.id, c.name]));
  });
  private readonly projectById = computed(() => {
    this.store.list('project')();
    return new Map(this.store.snapshot('project').map((p) => [p.id, p.name]));
  });

  protected readonly allRows = computed(() =>
    invoiceRows(this.store.list('invoice')(), this.store.list('invoice_line')(), this.store.list('payment')(), localToday()).sort(
      (a, b) => (b.invoice.issueDate ?? b.invoice.createdAt).localeCompare(a.invoice.issueDate ?? a.invoice.createdAt),
    ),
  );
  protected readonly rows = computed(() => {
    const st = this.status();
    const cl = this.client();
    const cu = this.currency();
    const pr = this.project();
    const q = this.q().trim().toLowerCase();
    const pending = (s: string) => s === 'issued' || s === 'partially_paid' || s === 'overdue';
    return this.allRows().filter(
      (r) =>
        (!st || (st === 'pending' ? pending(r.status) : r.status === st)) &&
        (!cl || r.invoice.clientId === cl) &&
        (!cu || r.invoice.currency === cu) &&
        (!pr || r.invoice.projectId === pr) &&
        (!q || this.matches(r, q)),
    );
  });
  protected readonly subtotals = computed(() => subtotalsByCurrency(this.rows()));

  private matches(r: ReturnType<typeof invoiceRows>[number], q: string): boolean {
    const client = this.store.get('client', r.invoice.clientId);
    const text = [invoiceLabel(r.invoice), client?.name ?? r.invoice.clientSnapshot?.name ?? '', r.invoice.currency].join(' ').toLowerCase();
    if (text.includes(q)) return true;
    const phones = [client?.phone, ...(client?.members ?? []).map((m) => m.phone)].filter(Boolean).map((p) => p!.replace(/\D/g, ''));
    const qd = q.replace(/\D/g, '');
    if (qd.length >= 6 && phones.some((p) => p.includes(qd.replace(/^0/, '')))) return true;
    return amountMatches(q, [r.totals.total, r.totals.balance, r.totals.paid]);
  }
  private readonly messages = inject(InvoiceMessagesService);
  protected readonly waDialog = viewChild.required(WhatsAppDialogComponent);
  private readonly receiptDialog = viewChild.required(ReceiptDialogComponent);
  protected afterPaid(inv: Invoice) {
    const latest = this.store.list('payment')().filter((p) => p.invoiceId === inv.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (latest) this.receiptDialog().show(inv, latest);
  }
  protected readonly waEnabled = computed(() => {
    this.store.workspace();
    return this.messages.enabled();
  });
  protected remind(inv: Invoice) {
    this.waDialog().show(this.messages.request(inv, 'reminder'));
  }
  protected canPay(r: ReturnType<typeof invoiceRows>[number]) {
    return canPerform(r.invoice, r.totals, 'record_payment').ok;
  }

  protected m = money;
  protected chip = statusChipClass;
  protected label = invoiceLabel;
  protected date = formatDate;
  protected clientName(id: string) {
    return this.clientById().get(id) ?? 'Unknown client';
  }
  protected projectName(id: string | null | undefined) {
    return id ? (this.projectById().get(id) ?? '—') : '—';
  }

  protected async exportCsv() {
    const csv = invoicesCsv(
      this.rows().map((r) => ({
        invoice: r.invoice,
        clientName: this.clientName(r.invoice.clientId),
        projectName: r.invoice.projectId ? this.projectName(r.invoice.projectId) : '',
        status: r.status,
        totals: r.totals,
      })),
    );
    await this.platform.files.save(`invoices-${localToday()}.csv`, 'text/csv', csv);
    this.toast.success('Invoices exported as CSV.');
  }
}
