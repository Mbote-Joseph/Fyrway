import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { formatMoney, parseDecimal } from '../../core/domain/money';
import { todayISO } from '../../core/domain/dates';
import type { CurrencyCode } from '../../core/model/types';
import { BarChartComponent, VIZ, type ChartSeries } from './bar-chart.component';
import { ReportCsvService } from './report-csv.service';
import { AGING_BUCKETS, agingByCurrency, billingByCurrency, invoiceViews } from './report-utils';

/** Billing totals subtotalled per currency. Amounts in different currencies are never added together. */
@Component({
  selector: 'fy-billing-report',
  imports: [RouterLink, BarChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack-lg" aria-labelledby="br-h">
      <div class="row between">
        <h2 id="br-h" style="margin:0">Billing</h2>
        <div class="row">
          <button type="button" class="btn sm" (click)="exportTotals()" [disabled]="!rows().length">Export totals CSV</button>
          <button type="button" class="btn sm" (click)="exportAging()" [disabled]="!aging().length">Export aging CSV</button>
        </div>
      </div>
      <p class="muted" style="margin:0">Each currency is subtotalled on its own. Fyrway never converts or adds amounts across currencies. Drafts and void invoices are excluded.</p>

      @if (rows().length === 0) {
        <div class="card"><p class="muted">No issued invoices yet. <a routerLink="/invoices">Go to Invoices</a></p></div>
      } @else {
        <section class="card" aria-labelledby="br-totals-h">
          <h3 id="br-totals-h">Invoiced, paid and outstanding per currency</h3>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th scope="col">Currency</th><th scope="col" class="num">Invoices</th><th scope="col" class="num">Invoiced</th><th scope="col" class="num">Paid</th><th scope="col" class="num">Outstanding</th><th scope="col" class="num">Overdue</th></tr></thead>
              <tbody>
                @for (r of rows(); track r.currency) {
                  <tr [attr.data-currency]="r.currency">
                    <th scope="row"><a routerLink="/invoices" [queryParams]="{ currency: r.currency }" class="mono">{{ r.currency }}</a></th>
                    <td class="num mono">{{ r.invoiceCount }}</td>
                    <td class="num mono">{{ money(r.invoiced, r.currency) }}</td>
                    <td class="num mono">{{ money(r.paid, r.currency) }}</td>
                    <td class="num mono">{{ money(r.outstanding, r.currency) }}</td>
                    <td class="num mono">{{ money(r.overdue, r.currency) }} ({{ r.overdueCount }})</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section class="card" aria-labelledby="br-aging-h">
          <h3 id="br-aging-h">Outstanding by days past due</h3>
          @if (aging().length) {
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th scope="col">Currency</th>@for (b of buckets; track b) { <th scope="col" class="num">{{ b }}</th> }<th scope="col" class="num">Total</th></tr></thead>
                <tbody>
                  @for (a of aging(); track a.currency) {
                    <tr>
                      <th scope="row" class="mono">{{ a.currency }}</th>
                      @for (b of a.buckets; track b.bucket) { <td class="num mono">{{ money(b.amount, a.currency) }}<span class="muted small"> ({{ b.count }})</span></td> }
                      <td class="num mono">{{ money(a.total, a.currency) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="grid-2" style="margin-top: 16px">
              @for (c of agingCharts(); track c.currency) {
                <fy-bar-chart [title]="'Outstanding ' + c.currency + ' by age'" [unit]="c.currency" categoryLabel="Age" [categories]="c.categories" [series]="c.series" />
              }
            </div>
          } @else { <p class="muted">Nothing outstanding. Every issued invoice is paid.</p> }
        </section>
      }
    </section>
  `,
  styleUrl: './reports.scss',
})
export class BillingReportPage {
  private readonly store = inject(StoreService);
  private readonly csv = inject(ReportCsvService);
  protected readonly buckets = AGING_BUCKETS;

  private readonly today = computed(() => todayISO(this.store.workspace()?.settings.timezone));
  private readonly views = computed(() =>
    invoiceViews(this.store.list('invoice')(), this.store.list('invoice_line')(), this.store.list('payment')(), this.today()),
  );
  protected readonly rows = computed(() => billingByCurrency(this.views()));
  protected readonly aging = computed(() => agingByCurrency(this.views(), this.today()));
  protected readonly agingCharts = computed(() =>
    this.aging().map((a) => ({
      currency: a.currency,
      categories: a.buckets.map((b) => b.bucket),
      series: [{ name: `Outstanding (${a.currency})`, color: VIZ.brick, values: a.buckets.map((b) => Number(parseDecimal(b.amount)) / 100) }] as ChartSeries[],
    })),
  );

  protected money(v: string, c: CurrencyCode) {
    return formatMoney(v, c);
  }

  protected exportTotals() {
    void this.csv.save('billing-by-currency.csv', ['Currency', 'Invoices', 'Invoiced', 'Paid', 'Outstanding', 'Overdue', 'Overdue invoices'],
      this.rows().map((r) => [r.currency, r.invoiceCount, r.invoiced, r.paid, r.outstanding, r.overdue, r.overdueCount]));
  }

  protected exportAging() {
    void this.csv.save('billing-aging.csv', ['Currency', ...AGING_BUCKETS, 'Total'],
      this.aging().map((a) => [a.currency, ...a.buckets.map((b) => b.amount), a.total]));
  }
}
