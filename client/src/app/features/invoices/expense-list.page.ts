import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { todayISO } from '../../core/domain/dates';
import { EXPENSE_CATEGORIES, expenseTotals, expensesByCategory } from '../../core/domain/expense';
import { periodRange } from '../../core/domain/income';
import { formatMoney, isValidDecimal, parseDecimal, toDecimalString } from '../../core/domain/money';
import { CURRENCIES, type CurrencyCode, type Expense } from '../../core/model/types';
import { AttachmentService as FileAccess } from '../../core/services/attachment.service';
import { WorkFactsService } from '../../core/services/work-facts.service';
import { clientComboOptions } from '../../shared/ui/client-options';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate } from '../../shared/util/format';
import { ReportCsvService } from '../reports/report-csv.service';
import { AttachmentService } from '../tasks/attachment.service';

type Period = 'this_month' | 'last_month' | 'this_year' | 'last_year' | 'last_12' | 'all';

/** Expenses: what work cost you, per project and client; billable ones go on the client's invoice. */
@Component({
  selector: 'fy-expense-list',
  imports: [FormsModule, RouterLink, ComboboxComponent, EmptyStateComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .add { display: grid; grid-template-columns: 150px 1fr 110px 1.3fr 1.3fr; gap: 12px; align-items: end; }
    .add .field { margin: 0; }
    .add .wide { grid-column: span 2; }
    .add .actions { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; grid-column: 1 / -1; }
    @media (max-width: 820px) { .add { grid-template-columns: 1fr 1fr; } .add .wide { grid-column: 1 / -1; } }
    .sums { display: flex; flex-wrap: wrap; gap: 12px; margin: 0 0 12px; }
    .sums .card { padding: 12px 16px; min-width: 180px; }
    .cats { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 0 0 12px; }
    td .sub { display: block; color: var(--fyr-text-muted); font-size: .85rem; }
  `],
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow">Billing</p>
          <h1>Expenses</h1>
          <p class="muted">What the work cost you. Billable expenses can go on the client's next invoice, and Reports → Income shows your profit.</p>
        </div>
      </header>
      <nav class="tabs" aria-label="Billing documents" style="margin-bottom: 16px">
        <a routerLink="/invoices">Invoices</a>
        <a routerLink="/invoices/quotes">Quotes</a>
        <a routerLink="/invoices/not-invoiced">Not invoiced@if (uninvoiced() > 0) { <span class="chip no-dot due-soon" style="margin-left:6px">{{ uninvoiced() }}</span> }</a>
        <a routerLink="/invoices/expenses" class="active" aria-current="page">Expenses</a>
      </nav>

      <form class="card add" (submit)="$event.preventDefault(); add()" aria-label="New expense">
        <div class="field"><label for="ex-date">Date</label><input id="ex-date" class="input mono" type="date" name="date" [(ngModel)]="date" required /></div>
        <div class="field"><label for="ex-amount">Amount</label><input id="ex-amount" class="input mono" inputmode="decimal" name="amount" [(ngModel)]="amount" placeholder="0.00" required /></div>
        <div class="field"><label for="ex-cur">Currency</label>
          <select id="ex-cur" class="select" name="cur" [(ngModel)]="currency">@for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }</select></div>
        <div class="field"><label for="ex-cat">Category</label>
          <input id="ex-cat" class="input" name="cat" [(ngModel)]="category" list="ex-cats" placeholder="Transport, Software…" />
          <datalist id="ex-cats">@for (c of categories(); track c) { <option [value]="c"></option> }</datalist></div>
        <div class="field"><label for="ex-vendor">Paid to</label><input id="ex-vendor" class="input" name="vendor" [(ngModel)]="vendor" placeholder="e.g. Uber, Safaricom" /></div>
        <div class="field wide"><label for="ex-project">Project <span class="muted">(optional)</span></label>
          <select id="ex-project" class="select" name="project" [ngModel]="projectId()" (ngModelChange)="pickProject($event)">
            <option value="">No project</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select></div>
        <div class="field wide"><label for="ex-client">Client <span class="muted">(optional)</span></label>
          <fy-combobox inputId="ex-client" [options]="clientOpts()" [value]="clientId()" (valueChange)="clientId.set($event)" placeholder="Type a client name or phone number" /></div>
        <div class="field"><label for="ex-note">Note</label><input id="ex-note" class="input" name="note" [(ngModel)]="note" /></div>
        <div class="actions">
          <label class="row" style="gap:8px"><input type="checkbox" name="billable" [(ngModel)]="billable" /> The client pays this back (billable)</label>
          <button class="btn primary" type="submit" [disabled]="!validAmount()"><fy-icon name="plus" /> Add expense</button>
        </div>
      </form>

      <div class="row" role="group" aria-label="Filters" style="margin: 16px 0 12px">
        <div class="field"><label for="exf-period">Period</label>
          <select id="exf-period" class="select" [ngModel]="period()" (ngModelChange)="period.set($event)">
            <option value="this_month">This month</option><option value="last_month">Last month</option><option value="last_12">Last 12 months</option>
            <option value="this_year">This year</option><option value="last_year">Last year</option><option value="all">All time</option>
          </select></div>
        <div class="field"><label for="exf-project">Project</label>
          <select id="exf-project" class="select" [ngModel]="filterProject()" (ngModelChange)="filterProject.set($event)">
            <option value="">All projects</option><option value="-">No project</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select></div>
        <button type="button" class="btn sm" style="align-self:flex-end" (click)="exportCsv()" [disabled]="!rows().length"><fy-icon name="download" /> CSV</button>
      </div>

      @if (all().length === 0) {
        <fy-empty icon="wallet" title="No expenses yet" message="Log what you spend on work (transport, software, a subcontractor) to see your real profit, and bill clients back for what they owe you." />
      } @else {
        <div class="sums" role="list" aria-label="Spent per currency">
          @for (t of totals(); track t[0]) {
            <div class="card" role="listitem"><span class="muted small">Spent ({{ t[0] }})</span><br /><strong class="mono">{{ m(t[1], t[0]) }}</strong></div>
          }
          @if (unbilledCount() > 0) {
            <div class="card" role="listitem"><span class="muted small">Billable, not invoiced yet</span><br /><strong>{{ unbilledCount() }}</strong> <span class="muted small">add them from the invoice editor</span></div>
          }
        </div>
        @if (cats().length) {
          <p class="cats small muted">@for (c of cats(); track c.category + c.currency) { <span>{{ c.category }}: <span class="mono">{{ m(c.amount, c.currency) }}</span></span> }</p>
        }
        <div class="table-wrap">
          <table class="table" aria-label="Expenses">
            <thead><tr><th>Date</th><th>What</th><th>Project / client</th><th class="num">Amount</th><th>Billable</th><th>Receipt</th><th><span class="sr-only">Actions</span></th></tr></thead>
            <tbody>
              @for (x of rows(); track x.id) {
                <tr>
                  <td class="mono">{{ d(x.date) }}</td>
                  <td>{{ x.category || 'Other' }}@if (x.vendor) { · {{ x.vendor }} }@if (x.note) { <span class="sub">{{ x.note }}</span> }</td>
                  <td>@if (x.projectId) { <a [routerLink]="['/projects', x.projectId]">{{ projectName(x.projectId) }}</a> }@if (x.clientId) { <span class="sub">{{ clientName(x.clientId) }}</span> }</td>
                  <td class="num mono">{{ money(x.amount, x.currency) }}</td>
                  <td>
                    @if (x.invoiceLineId) { <span class="chip done">Invoiced</span> }
                    @else { <label class="row" style="gap:6px"><input type="checkbox" [checked]="x.billable" (change)="toggleBillable(x)" [attr.aria-label]="'Billable: ' + (x.vendor || x.category)" /> {{ x.billable ? 'Yes' : 'No' }}</label> }
                  </td>
                  <td>
                    @for (a of receipts(x.id); track a.id) { <button type="button" class="btn sm ghost" (click)="openReceipt(a.id)"><fy-icon name="attach" /> {{ a.filename }}</button> }
                    <button type="button" class="btn sm ghost" (click)="attach(x)" [attr.aria-label]="'Attach receipt for ' + (x.vendor || x.category || 'expense')"><fy-icon name="upload" /></button>
                  </td>
                  <td><button type="button" class="btn sm ghost danger" (click)="remove(x)" [disabled]="!!x.invoiceLineId" [attr.aria-label]="'Delete expense ' + (x.vendor || x.category)"><fy-icon name="trash" /></button></td>
                </tr>
              } @empty { <tr><td colspan="7" class="muted">No expenses match.</td></tr> }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class ExpenseListPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly csv = inject(ReportCsvService);
  private readonly attachments = inject(AttachmentService);
  private readonly fileAccess = inject(FileAccess);
  protected readonly uninvoiced = inject(WorkFactsService).uninvoicedCount;
  protected readonly currencies = CURRENCIES;

  private readonly today = computed(() => todayISO(this.store.workspace()?.settings.timezone));
  protected date = todayISO();
  protected amount = '';
  protected currency: CurrencyCode = this.store.workspace()?.issuer.defaultCurrency ?? 'KES';
  protected category = '';
  protected vendor = '';
  protected note = '';
  protected billable = false;
  protected readonly projectId = signal('');
  protected readonly clientId = signal('');

  protected readonly period = signal<Period>('this_month');
  protected readonly filterProject = signal('');

  protected readonly projects = computed(() =>
    this.store.list('project')().filter((p) => !p.archivedAt).sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly clientOpts = computed(() => clientComboOptions(this.store.list('client')(), { includeSelf: false }));
  protected readonly all = computed(() => this.store.list('expense')());
  protected readonly categories = computed(() => {
    const used = new Set(this.all().map((x) => x.category.trim()).filter(Boolean));
    return [...new Set([...used, ...EXPENSE_CATEGORIES])];
  });
  private readonly range = computed(() => (this.period() === 'all' ? { from: null, to: null } : periodRange(this.period() as Exclude<Period, 'all'>, this.today())));
  protected readonly rows = computed(() => {
    const { from, to } = this.range();
    const fp = this.filterProject();
    return this.all()
      .filter((x) => (!from || x.date >= from) && (!to || x.date <= to))
      .filter((x) => !fp || (fp === '-' ? !x.projectId : x.projectId === fp))
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  });
  protected readonly totals = computed(() => [...expenseTotals(this.rows())].sort((a, b) => a[0].localeCompare(b[0])));
  protected readonly cats = computed(() => expensesByCategory(this.rows()).slice(0, 8));
  protected readonly unbilledCount = computed(() => this.all().filter((x) => x.billable && !x.invoiceLineId).length);
  private readonly receiptIndex = computed(() => {
    const m = new Map<string, { id: string; filename: string }[]>();
    for (const a of this.store.list('attachment')()) {
      if (a.ownerType !== 'expense') continue;
      const l = m.get(a.ownerId) ?? [];
      l.push({ id: a.id, filename: a.filename });
      m.set(a.ownerId, l);
    }
    return m;
  });

  protected validAmount(): boolean {
    const a = this.amount.trim().replace(/,/g, '');
    return isValidDecimal(a) && parseDecimal(a) > 0n;
  }

  protected pickProject(id: string) {
    this.projectId.set(id);
    const p = id ? this.store.get('project', id) : null;
    if (p) {
      this.currency = p.currency;
      if (!this.clientId() && p.clientId && this.store.get('client', p.clientId)?.kind !== 'self') this.clientId.set(p.clientId);
    }
  }

  protected add() {
    if (!this.validAmount()) {
      this.toast.error('Enter an amount above zero, like 1500 or 12.50.');
      return;
    }
    const amount = toDecimalString(parseDecimal(this.amount.trim().replace(/,/g, '')));
    this.store.create('expense', {
      date: this.date || this.today(),
      amount,
      currency: this.currency,
      category: this.category.trim(),
      vendor: this.vendor.trim(),
      note: this.note.trim(),
      projectId: this.projectId() || null,
      clientId: this.clientId() || null,
      billable: this.billable,
      invoiceLineId: null,
    });
    this.toast.success(`Expense of ${formatMoney(amount, this.currency)} added.`);
    this.amount = '';
    this.vendor = '';
    this.note = '';
  }

  protected toggleBillable(x: Expense) {
    if (x.invoiceLineId) return;
    this.store.update('expense', x.id, { billable: !x.billable });
  }

  protected async remove(x: Expense) {
    if (x.invoiceLineId) return;
    if (!(await this.confirm.confirm('Delete this expense?', 'It moves to Trash (Settings → Trash) where you can restore it.', { confirmLabel: 'Delete', danger: true }))) return;
    this.store.remove('expense', x.id);
  }

  protected receipts(id: string) {
    return this.receiptIndex().get(id) ?? [];
  }
  protected async attach(x: Expense) {
    await this.attachments.pickAndAttach('expense', x.id, ['image/*', 'application/pdf']);
  }
  protected async openReceipt(id: string) {
    const a = this.store.get('attachment', id);
    if (a) await this.fileAccess.openForUser(a, (msg) => this.toast.show(msg));
  }

  protected m(v: bigint, c: CurrencyCode) {
    return formatMoney(v, c);
  }
  protected money(v: string, c: CurrencyCode) {
    return formatMoney(v, c);
  }
  protected d(v: string) {
    return formatDate(v);
  }
  protected projectName(id: string) {
    return this.store.get('project', id)?.name ?? 'Unknown project';
  }
  protected clientName(id: string) {
    return this.store.get('client', id)?.name ?? 'Unknown client';
  }

  protected exportCsv() {
    void this.csv.save(
      `expenses-${this.period()}.csv`,
      ['Date', 'Category', 'Paid to', 'Note', 'Project', 'Client', 'Currency', 'Amount', 'Billable', 'Invoiced'],
      this.rows().map((x) => [x.date, x.category, x.vendor, x.note, x.projectId ? this.projectName(x.projectId) : '', x.clientId ? this.clientName(x.clientId) : '', x.currency, x.amount, x.billable ? 'yes' : 'no', x.invoiceLineId ? 'yes' : 'no']),
    );
  }
}
