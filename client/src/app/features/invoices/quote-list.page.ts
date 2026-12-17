import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { WorkFactsService } from '../../core/services/work-facts.service';
import { StoreService } from '../../core/data/store.service';
import { QUOTE_STATUS, depositGross, quoteDisplayStatus, quoteTotals, type QuoteDisplayStatus } from '../../core/domain/quote';
import { clientComboOptions } from '../../shared/ui/client-options';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { money } from './billing-util';
import { QuoteActionsService } from './quote-actions.service';

type Filter = '' | QuoteDisplayStatus | 'open';

@Component({
  selector: 'fy-quote-list',
  imports: [FormsModule, RouterLink, ComboboxComponent, EmptyStateComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .tabs-nav { display: flex; gap: 4px; margin-bottom: 16px; }
    .new { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; margin-bottom: 16px; }
    .new .field { flex: 1; min-width: 240px; margin: 0; }
    .sums { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0 0 12px; color: var(--fyr-text-muted); }
  `],
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow">Billing</p>
          <h1>Quotes</h1>
        </div>
      </header>
      <nav class="tabs" aria-label="Billing documents" style="margin-bottom: 16px">
        <a routerLink="/invoices">Invoices</a>
        <a routerLink="/invoices/quotes" class="active" aria-current="page">Quotes</a>
        <a routerLink="/invoices/not-invoiced">Not invoiced@if (uninvoiced() > 0) { <span class="chip no-dot due-soon" style="margin-left:6px">{{ uninvoiced() }}</span> }</a>
        <a routerLink="/invoices/expenses">Expenses</a>
      </nav>

      <form class="card new" (submit)="$event.preventDefault(); create()" aria-label="New quote">
        <div class="field">
          <label for="nq-client">New quote for</label>
          <fy-combobox inputId="nq-client" [options]="clientOpts()" [value]="newClient()" (valueChange)="newClient.set($event)" placeholder="Type a client name or phone number" />
        </div>
        <button class="btn primary" type="submit" [disabled]="!newClient()"><fy-icon name="plus" /> New quote</button>
      </form>

      @if (rows().length === 0 && allRows().length === 0) {
        <fy-empty icon="invoices" title="No quotes yet" message="Send a quote before the work starts. When the client accepts, ask for a deposit and turn it into an invoice in one tap." />
      } @else {
        <div class="row" style="margin-bottom: 12px">
          <div class="field"><label for="qf-status">Show</label>
            <select id="qf-status" class="select" [ngModel]="filter()" (ngModelChange)="filter.set($event)">
              <option value="">All quotes</option>
              <option value="open">Open (draft or sent)</option>
              @for (s of statusKeys; track s) { <option [value]="s">{{ statusUi[s].label }}</option> }
            </select></div>
        </div>
        <p class="sums small">
          <span>{{ counts().open }} open</span><span>{{ counts().accepted }} accepted</span><span>{{ counts().invoiced }} invoiced</span>
          @if (counts().expired) { <span>{{ counts().expired }} expired</span> }
        </p>
        <div class="table-wrap">
          <table class="table" aria-label="Quotes">
            <thead><tr><th>Quote</th><th>Client</th><th>Status</th><th>Valid until</th><th class="num">Total</th><th class="num">Deposit</th></tr></thead>
            <tbody>
              @for (r of rows(); track r.q.id) {
                <tr>
                  <td><a class="mono" [routerLink]="['/invoices/quotes', r.q.id]">{{ r.q.number }}</a></td>
                  <td>{{ r.client }}</td>
                  <td><span class="chip" [class]="'chip ' + statusUi[r.status].cls">{{ statusUi[r.status].label }}</span></td>
                  <td class="mono">{{ date(r.q.validUntil) }}</td>
                  <td class="num mono">{{ m(r.total, r.q.currency) }}</td>
                  <td class="num mono">{{ r.deposit ? m(r.deposit, r.q.currency) : '—' }}</td>
                </tr>
              } @empty { <tr><td colspan="6" class="muted">No quotes match.</td></tr> }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class QuoteListPage {
  private readonly store = inject(StoreService);
  protected readonly uninvoiced = inject(WorkFactsService).uninvoicedCount;
  private readonly actions = inject(QuoteActionsService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  protected readonly statusUi = QUOTE_STATUS;
  protected readonly statusKeys = Object.keys(QUOTE_STATUS) as QuoteDisplayStatus[];
  protected readonly filter = signal<Filter>('');
  protected readonly newClient = signal<string>(inject(ActivatedRoute).snapshot.queryParamMap.get('client') ?? '');
  protected readonly clientOpts = computed(() => clientComboOptions(this.store.list('client')(), { includeSelf: false }));

  protected readonly allRows = computed(() => {
    const today = localToday();
    return this.actions
      .quotes()
      .map((q) => ({
        q,
        status: quoteDisplayStatus(q, today),
        client: this.store.get('client', q.clientId)?.name ?? 'Unknown client',
        total: quoteTotals(q).total,
        deposit: Number(q.depositPercent) > 0 ? depositGross(q) : null,
      }))
      .sort((a, b) => b.q.issueDate.localeCompare(a.q.issueDate) || b.q.createdAt.localeCompare(a.q.createdAt));
  });
  protected readonly rows = computed(() => {
    const f = this.filter();
    return this.allRows().filter((r) => !f || (f === 'open' ? r.status === 'draft' || r.status === 'sent' : r.status === f));
  });
  protected readonly counts = computed(() => {
    const c = { open: 0, accepted: 0, invoiced: 0, expired: 0 };
    for (const r of this.allRows()) {
      if (r.status === 'draft' || r.status === 'sent') c.open++;
      else if (r.status === 'accepted') c.accepted++;
      else if (r.status === 'invoiced') c.invoiced++;
      else if (r.status === 'expired') c.expired++;
    }
    return c;
  });

  protected m = money;
  protected date = (d: string | null | undefined) => formatDate(d ?? null);

  protected create() {
    try {
      const q = this.actions.create({ clientId: this.newClient() });
      void this.router.navigate(['/invoices/quotes', q.id]);
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }
}
