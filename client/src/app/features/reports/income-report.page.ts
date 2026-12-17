import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { todayISO } from '../../core/domain/dates';
import { tablePdf } from '../../core/domain/export';
import { incomeByClient, incomeByMonth, monthsBetween, periodRange, totalsByCurrency, type IncomeInvoice } from '../../core/domain/income';
import { expenseTotals, profitByCurrency } from '../../core/domain/expense';
import { combinedTotal } from '../../core/domain/finance';
import { formatMoney, toDecimalString } from '../../core/domain/money';
import { CURRENCIES, type CurrencyCode } from '../../core/model/types';
import { PLATFORM } from '../../core/platform/platform';
import { ToastService } from '../../shared/ui/toast.service';
import { BarChartComponent, VIZ, type ChartSeries } from './bar-chart.component';
import { ReportCsvService } from './report-csv.service';
import { invoiceViews } from './report-utils';

type Period = 'this_month' | 'last_month' | 'this_year' | 'last_year' | 'last_12' | 'custom';
const PERIODS: { key: Period; label: string }[] = [
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'last_12', label: 'Last 12 months' },
  { key: 'this_year', label: 'This year' },
  { key: 'last_year', label: 'Last year' },
  { key: 'custom', label: 'Custom dates' },
];

/** Income: invoiced, received, pending and overdue per month and per client, each currency on its own. */
@Component({
  selector: 'fy-income-report',
  imports: [FormsModule, RouterLink, BarChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './reports.scss',
  template: `
    <section class="stack-lg" aria-labelledby="ir-h">
      <div class="row between">
        <h2 id="ir-h" style="margin:0">Income</h2>
        <div class="row">
          <button type="button" class="btn sm" (click)="exportMonthsCsv()" [disabled]="!monthRows().length">Monthly CSV</button>
          <button type="button" class="btn sm" (click)="exportClientsCsv()" [disabled]="!clientRows().length">By client CSV</button>
          <button type="button" class="btn sm" (click)="exportPdf()" [disabled]="!monthRows().length && !clientRows().length">PDF</button>
        </div>
      </div>
      <p class="muted" style="margin:0">Invoiced counts issued invoices by their date. Received counts payments by the day they arrived. Pending and overdue are what is still unpaid today on invoices from this period. Each currency stays separate.</p>

      <div class="row" role="group" aria-label="Report filters">
        <div class="field"><label for="ir-period">Period</label>
          <select id="ir-period" class="select" [ngModel]="period()" (ngModelChange)="period.set($event)">
            @for (p of periods; track p.key) { <option [value]="p.key">{{ p.label }}</option> }
          </select></div>
        @if (period() === 'custom') {
          <div class="field"><label for="ir-from">From</label><input id="ir-from" class="input mono" type="date" [ngModel]="from()" (ngModelChange)="from.set($event)" /></div>
          <div class="field"><label for="ir-to">To</label><input id="ir-to" class="input mono" type="date" [ngModel]="to()" (ngModelChange)="to.set($event)" /></div>
        }
        <div class="field"><label for="ir-cur">Currency</label>
          <select id="ir-cur" class="select" [ngModel]="currency()" (ngModelChange)="currency.set($event)">
            <option value="">All currencies</option>
            @for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }
          </select></div>
      </div>

      @if (totals().length === 0 && profit().length === 0) {
        <div class="card"><p class="muted">No invoices or payments in this period. <a routerLink="/invoices">Go to Invoices</a></p></div>
      } @else {
        <div class="grid-auto" role="list" aria-label="Totals by currency">
          @for (t of cards(); track t.currency) {
            <div class="card stack" role="listitem" [attr.data-currency]="t.currency" style="gap:6px">
              <strong class="mono">{{ t.currency }}</strong>
              <div class="row between"><span class="muted">Invoiced</span><span class="mono" [attr.data-testid]="'inc-invoiced-' + t.currency">{{ m(t.invoiced, t.currency) }}</span></div>
              <div class="row between"><span class="muted">Received</span><span class="mono" style="color: var(--fyr-complete)" [attr.data-testid]="'inc-received-' + t.currency">{{ m(t.received, t.currency) }}</span></div>
              <div class="row between"><span class="muted">Pending</span><span class="mono" [attr.data-testid]="'inc-pending-' + t.currency">{{ m(t.pending, t.currency) }}</span></div>
              <div class="row between"><span class="muted">Overdue</span><span class="mono" style="color: var(--fyr-blocked)">{{ m(t.overdue, t.currency) }}</span></div>
              @if (profitOf(t.currency); as p) {
                <div class="row between" style="border-top: 1px solid var(--fyr-border); padding-top: 6px"><span class="muted">Expenses</span><span class="mono" [attr.data-testid]="'inc-spent-' + t.currency">{{ m(p.spent, t.currency) }}</span></div>
                <div class="row between"><strong>Profit</strong><strong class="mono" [style.color]="neg(p.profit) ? 'var(--fyr-blocked)' : null" [attr.data-testid]="'inc-profit-' + t.currency">{{ m(p.profit, t.currency) }}@if (p.margin !== null) { <span class="muted small"> ({{ p.margin }}%)</span> }</strong></div>
              }
            </div>
          }
          @if (combined(); as c) {
            <div class="card stack" role="listitem" style="gap:6px" data-testid="inc-combined">
              <strong>All currencies, about</strong>
              <div class="row between"><span class="muted">Received</span><span class="mono">≈ {{ m(c.received, c.base) }}</span></div>
              <div class="row between"><span class="muted">Expenses</span><span class="mono">≈ {{ m(c.spent, c.base) }}</span></div>
              <div class="row between"><strong>Profit</strong><strong class="mono">≈ {{ m(c.received - c.spent, c.base) }}</strong></div>
              <div class="row between"><span class="muted">Pending</span><span class="mono">≈ {{ m(c.pending, c.base) }}</span></div>
              @if (c.missing.length) { <span class="small" style="color: var(--fyr-blocked)">No rate for {{ c.missing.join(', ') }}; left out. <a routerLink="/settings/invoicing">Set rates</a></span> }
              @else { <span class="muted small">At your rates in <a routerLink="/settings/invoicing">Settings → Invoicing</a>.</span> }
            </div>
          }
        </div>

        @for (c of charts(); track c.currency) {
          <section class="card">
            <fy-bar-chart [title]="'Invoiced and received per month (' + c.currency + ')'" [unit]="c.currency" categoryLabel="Month" [categories]="c.categories" [series]="c.series" />
          </section>
        }

        <section class="card" aria-labelledby="ir-m-h">
          <h3 id="ir-m-h">By month</h3>
          <div class="table-wrap">
            <table class="table" aria-label="Income by month">
              <thead><tr><th scope="col">Month</th><th scope="col">Currency</th><th scope="col" class="num">Invoices</th><th scope="col" class="num">Invoiced</th><th scope="col" class="num">Received</th><th scope="col" class="num">Pending</th><th scope="col" class="num">Overdue</th></tr></thead>
              <tbody>
                @for (r of monthRows(); track r.month + r.currency) {
                  <tr><th scope="row">{{ monthLabel(r.month) }}</th><td class="mono">{{ r.currency }}</td><td class="num mono">{{ r.invoices }}</td>
                    <td class="num mono">{{ m(r.invoiced, r.currency) }}</td><td class="num mono">{{ m(r.received, r.currency) }}</td>
                    <td class="num mono">{{ m(r.pending, r.currency) }}</td><td class="num mono">{{ m(r.overdue, r.currency) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section class="card" aria-labelledby="ir-c-h">
          <h3 id="ir-c-h">By client</h3>
          <div class="table-wrap">
            <table class="table" aria-label="Income by client">
              <thead><tr><th scope="col">Client</th><th scope="col">Currency</th><th scope="col" class="num">Invoices</th><th scope="col" class="num">Invoiced</th><th scope="col" class="num">Received</th><th scope="col" class="num">Pending</th><th scope="col" class="num">Overdue</th></tr></thead>
              <tbody>
                @for (r of clientRows(); track r.clientId + r.currency) {
                  <tr><th scope="row"><a [routerLink]="['/clients', r.clientId]">{{ clientName(r.clientId) }}</a></th><td class="mono">{{ r.currency }}</td><td class="num mono">{{ r.invoices }}</td>
                    <td class="num mono">{{ m(r.invoiced, r.currency) }}</td><td class="num mono">{{ m(r.received, r.currency) }}</td>
                    <td class="num mono">{{ m(r.pending, r.currency) }}</td><td class="num mono">{{ m(r.overdue, r.currency) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }
    </section>
  `,
})
export class IncomeReportPage {
  private readonly store = inject(StoreService);
  private readonly csv = inject(ReportCsvService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  protected readonly periods = PERIODS;
  protected readonly currencies = CURRENCIES;
  protected readonly period = signal<Period>('last_12');
  private readonly today = computed(() => todayISO(this.store.workspace()?.settings.timezone));
  protected readonly from = signal(periodRange('this_year', todayISO()).from);
  protected readonly to = signal(todayISO());
  protected readonly currency = signal<'' | CurrencyCode>('');

  private readonly range = computed(() => {
    const p = this.period();
    if (p === 'custom') {
      const a = this.from() || '1970-01-01';
      const b = this.to() || this.today();
      return a <= b ? { from: a, to: b } : { from: b, to: a };
    }
    return periodRange(p, this.today());
  });
  private readonly data = computed(() => {
    const views = invoiceViews(this.store.list('invoice')(), this.store.list('invoice_line')(), this.store.list('payment')(), this.today());
    const invoices: IncomeInvoice[] = views.map((v) => ({ invoice: v.invoice, total: v.total, balance: v.balance, overdue: v.status === 'overdue' }));
    return { invoices, payments: this.store.list('payment')() };
  });
  private readonly cur = (r: { currency: CurrencyCode }) => !this.currency() || r.currency === this.currency();
  protected readonly monthRows = computed(() => {
    const { invoices, payments } = this.data();
    const { from, to } = this.range();
    return incomeByMonth(invoices, payments, from, to).filter(this.cur);
  });
  protected readonly clientRows = computed(() => {
    const { invoices, payments } = this.data();
    const { from, to } = this.range();
    return incomeByClient(invoices, payments, from, to).filter(this.cur);
  });
  protected readonly totals = computed(() => totalsByCurrency(this.monthRows()));
  /** Expenses in the period, and profit = received - expenses, per currency. */
  protected readonly profit = computed(() => {
    const { from, to } = this.range();
    const spent = expenseTotals(this.store.list('expense')().filter((x) => !this.currency() || x.currency === this.currency()), from, to);
    const received = new Map(this.totals().map((t) => [t.currency, t.received] as const));
    return profitByCurrency(received, spent);
  });
  /** Totals per currency, plus currencies that only have expenses in the period. */
  protected readonly cards = computed(() => {
    const t = this.totals();
    const extra = this.profit()
      .filter((p) => !t.some((x) => x.currency === p.currency))
      .map((p) => ({ currency: p.currency, invoiced: 0n, received: 0n, pending: 0n, overdue: 0n, invoices: 0 }));
    return [...t, ...extra].sort((a, b) => a.currency.localeCompare(b.currency));
  });
  protected neg(v: bigint) {
    return v < 0n;
  }
  protected profitOf(c: CurrencyCode) {
    return this.profit().find((p) => p.currency === c) ?? null;
  }
  /** One approximate figure in the main currency when more than one currency is involved. */
  protected readonly combined = computed(() => {
    const ws = this.store.workspace();
    const cur = new Set([...this.totals().map((t) => t.currency), ...this.profit().map((p) => p.currency)]);
    if (!ws || cur.size < 2) return null;
    const base = ws.settings.baseCurrency ?? ws.issuer.defaultCurrency;
    const rates = ws.settings.exchangeRates;
    const r = combinedTotal(this.totals().map((t) => ({ currency: t.currency, amount: t.received })), base, rates);
    const p = combinedTotal(this.totals().map((t) => ({ currency: t.currency, amount: t.pending })), base, rates);
    const s = combinedTotal(this.profit().map((x) => ({ currency: x.currency, amount: x.spent })), base, rates);
    return { base, received: r.total, pending: p.total, spent: s.total, missing: [...new Set([...r.missing, ...p.missing, ...s.missing])] };
  });
  protected readonly charts = computed(() => {
    const { from, to } = this.range();
    const months = monthsBetween(from, to);
    return this.totals().map((t) => {
      const rows = this.monthRows().filter((r) => r.currency === t.currency);
      const val = (m: string, k: 'invoiced' | 'received') => Number(rows.find((r) => r.month === m)?.[k] ?? 0n) / 100;
      return {
        currency: t.currency,
        categories: months.map((m) => this.monthLabel(m, true)),
        series: [
          { name: 'Invoiced', color: VIZ.glow, values: months.map((m) => val(m, 'invoiced')) },
          { name: 'Received', color: VIZ.ember, values: months.map((m) => val(m, 'received')) },
        ] as ChartSeries[],
      };
    });
  });

  protected m(v: bigint, c: CurrencyCode) {
    return formatMoney(v, c);
  }
  protected monthLabel(month: string, short = false) {
    const d = new Date(`${month}-01T00:00:00Z`);
    return d.toLocaleDateString('en-GB', { month: short ? 'short' : 'long', year: short ? '2-digit' : 'numeric', timeZone: 'UTC' });
  }
  protected clientName(id: string) {
    return this.store.get('client', id)?.name ?? 'Unknown client';
  }
  private dec(v: bigint) {
    return toDecimalString(v);
  }
  private periodText() {
    const { from, to } = this.range();
    return `${from} to ${to}`;
  }

  protected exportMonthsCsv() {
    void this.csv.save(`income-by-month-${this.range().from}-${this.range().to}.csv`, ['Month', 'Currency', 'Invoices', 'Invoiced', 'Received', 'Pending', 'Overdue'],
      this.monthRows().map((r) => [r.month, r.currency, r.invoices, this.dec(r.invoiced), this.dec(r.received), this.dec(r.pending), this.dec(r.overdue)]));
  }
  protected exportClientsCsv() {
    void this.csv.save(`income-by-client-${this.range().from}-${this.range().to}.csv`, ['Client', 'Currency', 'Invoices', 'Invoiced', 'Received', 'Pending', 'Overdue'],
      this.clientRows().map((r) => [this.clientName(r.clientId), r.currency, r.invoices, this.dec(r.invoiced), this.dec(r.received), this.dec(r.pending), this.dec(r.overdue)]));
  }
  protected async exportPdf() {
    const business = this.store.workspace()?.issuer.businessName || 'Fyrway';
    const rows = [
      ...this.totals().map((t) => ['Total', t.currency, String(t.invoices), this.m(t.invoiced, t.currency), this.m(t.received, t.currency), this.m(t.pending, t.currency), this.m(t.overdue, t.currency)]),
      ...this.monthRows().map((r) => [this.monthLabel(r.month), r.currency, String(r.invoices), this.m(r.invoiced, r.currency), this.m(r.received, r.currency), this.m(r.pending, r.currency), this.m(r.overdue, r.currency)]),
      ...this.clientRows().map((r) => [this.clientName(r.clientId), r.currency, String(r.invoices), this.m(r.invoiced, r.currency), this.m(r.received, r.currency), this.m(r.pending, r.currency), this.m(r.overdue, r.currency)]),
    ];
    const bytes = tablePdf({
      title: `Income · ${business}`,
      subtitle: `${this.periodText()} · totals, then by month, then by client · currencies are never added together`,
      columns: [{ header: 'Month / client', width: 2.2 }, { header: 'Currency', width: 0.8 }, { header: 'Invoices', width: 0.8, align: 'right' }, { header: 'Invoiced', width: 1.4, align: 'right' }, { header: 'Received', width: 1.4, align: 'right' }, { header: 'Pending', width: 1.4, align: 'right' }, { header: 'Overdue', width: 1.4, align: 'right' }],
      rows,
      landscape: true,
    });
    try {
      await this.platform.files.save(`income-${this.range().from}-${this.range().to}.pdf`, 'application/pdf', bytes);
      this.toast.success('Income report exported as PDF.');
    } catch (e) {
      this.toast.error(`Could not export: ${(e as Error).message}`);
    }
  }
}
