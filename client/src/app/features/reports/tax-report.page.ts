import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { todayISO } from '../../core/domain/dates';
import { expenseTotals } from '../../core/domain/expense';
import { tablePdf } from '../../core/domain/export';
import { taxSummary } from '../../core/domain/finance';
import { formatMoney, toDecimalString } from '../../core/domain/money';
import type { CurrencyCode } from '../../core/model/types';
import { PLATFORM } from '../../core/platform/platform';
import { ToastService } from '../../shared/ui/toast.service';
import { ReportCsvService } from './report-csv.service';
import { invoiceViews } from './report-utils';

/** Tax summary for the accountant: tax charged on invoices issued in a year or quarter, sales, and expenses. */
@Component({
  selector: 'fy-tax-report',
  imports: [FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './reports.scss',
  template: `
    <section class="stack-lg" aria-labelledby="tx-h">
      <div class="row between">
        <h2 id="tx-h" style="margin:0">Tax summary</h2>
        <div class="row">
          <button type="button" class="btn sm" (click)="exportCsv()" [disabled]="!rows().length">CSV</button>
          <button type="button" class="btn sm" (click)="exportPdf()" [disabled]="!rows().length">PDF</button>
        </div>
      </div>
      <p class="muted" style="margin:0">Tax charged on invoices issued in the period (drafts and voided invoices are left out), with the part already paid. Hand this to your accountant for VAT or income tax returns. Fyrway does not file anything or apply tax rules for you.</p>
      <div class="row" role="group" aria-label="Period">
        <div class="field"><label for="tx-year">Year</label>
          <select id="tx-year" class="select" [ngModel]="year()" (ngModelChange)="year.set(+$event)">@for (y of years(); track y) { <option [value]="y">{{ y }}</option> }</select></div>
        <div class="field"><label for="tx-q">Part of the year</label>
          <select id="tx-q" class="select" [ngModel]="quarter()" (ngModelChange)="quarter.set(+$event)">
            <option [value]="0">Whole year</option><option [value]="1">Jan–Mar</option><option [value]="2">Apr–Jun</option><option [value]="3">Jul–Sep</option><option [value]="4">Oct–Dec</option>
          </select></div>
      </div>
      @if (!rows().length) {
        <div class="card"><p class="muted">No issued invoices in this period. <a routerLink="/invoices">Go to Invoices</a></p></div>
      } @else {
        <section class="card">
          <div class="table-wrap">
            <table class="table" aria-label="Tax by currency and rate">
              <thead><tr><th scope="col">Currency</th><th scope="col">Tax</th><th scope="col" class="num">Invoices</th><th scope="col" class="num">Sales before tax</th><th scope="col" class="num">Tax charged</th><th scope="col" class="num">Tax on payments received</th><th scope="col" class="num">Total invoiced</th></tr></thead>
              <tbody>
                @for (r of rows(); track r.currency + r.label + r.rate) {
                  <tr><td class="mono">{{ r.currency }}</td><td>{{ r.label }} {{ r.rate }}%</td><td class="num mono">{{ r.invoices }}</td>
                    <td class="num mono">{{ m(r.taxable, r.currency) }}</td><td class="num mono"><strong>{{ m(r.tax, r.currency) }}</strong></td>
                    <td class="num mono">{{ m(r.taxReceived, r.currency) }}</td><td class="num mono">{{ m(r.total, r.currency) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }
      @if (spent().length) {
        <section class="card">
          <h3>Expenses in the period</h3>
          <p>@for (s of spent(); track s[0]) { <span class="mono" style="margin-right:16px">{{ m(s[1], s[0]) }}</span> }</p>
          <p class="muted small" style="margin:0">Details and receipts: <a routerLink="/invoices/expenses">Billing → Expenses</a> (CSV export there).</p>
        </section>
      }
    </section>
  `,
})
export class TaxReportPage {
  private readonly store = inject(StoreService);
  private readonly csv = inject(ReportCsvService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  private readonly today = computed(() => todayISO(this.store.workspace()?.settings.timezone));
  protected readonly year = signal(+todayISO().slice(0, 4));
  protected readonly quarter = signal(0);
  protected readonly years = computed(() => {
    const now = +this.today().slice(0, 4);
    const first = Math.min(now, ...this.store.list('invoice')().map((i) => +(i.issueDate ?? `${now}`).slice(0, 4)).filter((y) => y > 1990));
    return Array.from({ length: now - first + 1 }, (_, i) => now - i);
  });
  private readonly range = computed(() => {
    const y = this.year();
    const q = this.quarter();
    if (!q) return { from: `${y}-01-01`, to: `${y}-12-31` };
    const m1 = (q - 1) * 3 + 1;
    const end = ['03-31', '06-30', '09-30', '12-31'][q - 1];
    return { from: `${y}-${String(m1).padStart(2, '0')}-01`, to: `${y}-${end}` };
  });
  protected readonly rows = computed(() => {
    const views = invoiceViews(this.store.list('invoice')(), this.store.list('invoice_line')(), this.store.list('payment')(), this.today());
    const { from, to } = this.range();
    return taxSummary(views, from, to);
  });
  protected readonly spent = computed(() => [...expenseTotals(this.store.list('expense')(), this.range().from, this.range().to)].sort((a, b) => a[0].localeCompare(b[0])));

  protected m(v: bigint, c: CurrencyCode) {
    return formatMoney(v, c);
  }
  private label() {
    const q = this.quarter();
    return q ? `${this.year()} Q${q}` : `${this.year()}`;
  }
  protected exportCsv() {
    void this.csv.save(`tax-summary-${this.label()}.csv`, ['Currency', 'Tax', 'Rate %', 'Invoices', 'Sales before tax', 'Tax charged', 'Tax on payments received', 'Total invoiced'],
      this.rows().map((r) => [r.currency, r.label, r.rate, r.invoices, toDecimalString(r.taxable), toDecimalString(r.tax), toDecimalString(r.taxReceived), toDecimalString(r.total)]));
  }
  protected async exportPdf() {
    const business = this.store.workspace()?.issuer.businessName || 'Fyrway';
    const bytes = tablePdf({
      title: `Tax summary · ${business}`,
      subtitle: `${this.range().from} to ${this.range().to} · invoices issued in the period · currencies are never added together`,
      columns: [{ header: 'Currency', width: 0.8 }, { header: 'Tax', width: 1.2 }, { header: 'Invoices', width: 0.8, align: 'right' }, { header: 'Sales before tax', width: 1.5, align: 'right' }, { header: 'Tax charged', width: 1.4, align: 'right' }, { header: 'Tax on payments', width: 1.4, align: 'right' }, { header: 'Total invoiced', width: 1.5, align: 'right' }],
      rows: this.rows().map((r) => [r.currency, `${r.label} ${r.rate}%`, String(r.invoices), this.m(r.taxable, r.currency), this.m(r.tax, r.currency), this.m(r.taxReceived, r.currency), this.m(r.total, r.currency)]),
      landscape: true,
    });
    try {
      await this.platform.files.save(`tax-summary-${this.label()}.pdf`, 'application/pdf', bytes);
      this.toast.success('Tax summary exported as PDF.');
    } catch (e) {
      this.toast.error(`Could not export: ${(e as Error).message}`);
    }
  }
}
