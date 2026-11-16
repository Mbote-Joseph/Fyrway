import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { PLATFORM } from '../../core/platform/platform';
import { INVOICE_STATUS_LABEL, invoicesCsv } from '../../core/domain/invoice';
import { CURRENCIES, type InvoiceStatus } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { invoiceLabel, invoiceRows, money, statusChipClass, subtotalsByCurrency } from './billing-util';

const STATUSES: InvoiceStatus[] = ['draft', 'issued', 'partially_paid', 'paid', 'overdue', 'void'];

@Component({
  selector: 'fy-invoice-list',
  imports: [FormsModule, RouterLink, EmptyStateComponent, IconComponent],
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

      <section class="card" aria-labelledby="subtotals-h" style="margin-bottom: 16px">
        <h2 id="subtotals-h" class="sr-only">Totals by currency</h2>
        @if (subtotals().length === 0) {
          <p class="muted">No invoices match these filters.</p>
        } @else {
          <div class="grid-auto" role="list" aria-label="Totals by currency">
            @for (s of subtotals(); track s.currency) {
              <div class="kpi" role="listitem" [attr.data-currency]="s.currency">
                <span class="label"><span class="mono">{{ s.currency }}</span> · {{ s.count }} {{ s.count === 1 ? 'invoice' : 'invoices' }}</span>
                <span class="value mono">{{ m(s.balance, s.currency) }}</span>
                <span class="label">Outstanding · invoiced <span class="mono">{{ m(s.total, s.currency) }}</span> · paid <span class="mono">{{ m(s.paid, s.currency) }}</span>@if (s.overdue !== '0.00') { · overdue <span class="mono">{{ m(s.overdue, s.currency) }}</span> }</span>
              </div>
            }
          </div>
          <p class="muted small" style="margin: 8px 0 0">Amounts are subtotaled per currency. Fyrway never adds different currencies together.</p>
        }
      </section>

      <div class="row" style="margin-bottom: 12px" role="group" aria-label="Filters">
        <div class="field">
          <label for="f-status">Status</label>
          <select id="f-status" class="select" [ngModel]="status()" (ngModelChange)="status.set($event)">
            <option value="">All statuses</option>
            @for (s of statuses; track s) { <option [value]="s">{{ statusLabel[s] }}</option> }
          </select>
        </div>
        <div class="field">
          <label for="f-client">Client</label>
          <select id="f-client" class="select" [ngModel]="client()" (ngModelChange)="client.set($event)">
            <option value="">All clients</option>
            @for (c of clients(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
          </select>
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
              <tr><th>Number</th><th>Client</th><th>Project</th><th>Status</th><th>Due</th><th class="num">Total</th><th class="num">Balance</th></tr>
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
                  <td class="num mono">{{ m(r.totals.balance, r.invoice.currency) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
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

  protected readonly clients = computed(() => [...this.store.list('client')()].sort((a, b) => a.name.localeCompare(b.name)));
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
    return this.allRows().filter(
      (r) => (!st || r.status === st) && (!cl || r.invoice.clientId === cl) && (!cu || r.invoice.currency === cu) && (!pr || r.invoice.projectId === pr),
    );
  });
  protected readonly subtotals = computed(() => subtotalsByCurrency(this.rows()));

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
