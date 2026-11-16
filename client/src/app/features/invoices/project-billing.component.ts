import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { INVOICE_STATUS_LABEL, canBillProject, minutesToHours } from '../../core/domain/invoice';
import { isValidDecimal, lineAmount } from '../../core/domain/money';
import { CURRENCIES, type CurrencyCode } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, formatMinutes, localToday } from '../../shared/util/format';
import { taskInvoiceBlocker } from '../../core/domain/task-billing';
import { InvoiceActionsService } from './invoice-actions.service';
import { invoiceLabel, invoiceRows, money, statusChipClass, subtotalsByCurrency } from './billing-util';

/** Billing panel for a project (embedded in project detail). */
@Component({
  selector: 'fy-project-billing',
  imports: [FormsModule, RouterLink, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (project(); as p) {
      <div class="stack-lg">
        @if (!verdict().ok) {
          <div class="banner" role="status"><fy-icon name="info" /> {{ verdict().reason }}</div>
        }
        <section class="card" aria-labelledby="pb-rate-h">
          <div class="card-header">
            <h3 id="pb-rate-h">Billing settings</h3>
            @if (verdict().ok) {
              <a class="btn primary sm" [routerLink]="['/invoices/new']" [queryParams]="{ project: p.id, client: p.clientId ?? undefined }"><fy-icon name="plus" /> Create invoice</a>
            }
          </div>
          <div class="grid-3">
            <label class="checkbox">
              <input type="checkbox" [checked]="p.billingEnabled" [disabled]="p.type === 'personal'" (change)="setBilling($any($event.target).checked)" />
              Billing enabled
            </label>
            <div class="field">
              <label for="pb-rate">Hourly rate ({{ p.currency }})</label>
              <input id="pb-rate" class="input mono" inputmode="decimal" [disabled]="p.type === 'personal'" [ngModel]="p.hourlyRate ?? ''" (change)="setRate($any($event.target).value)" />
            </div>
            <div class="field">
              <label for="pb-cur">Currency</label>
              <select id="pb-cur" class="select" [disabled]="p.type === 'personal'" [ngModel]="p.currency" (ngModelChange)="setCurrency($event)">
                @for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }
              </select>
            </div>
          </div>
        </section>

        @if (p.type !== 'personal') {
          <section class="card" aria-labelledby="pb-tasks-h">
            <h3 id="pb-tasks-h">Unbilled completed tasks by client</h3>
            @if (tasksByClient().length === 0) {
              <p class="muted">No completed, billable tasks are waiting to be invoiced.</p>
            } @else {
              <ul class="list" aria-label="Unbilled completed tasks by client">
                @for (g of tasksByClient(); track g.clientId) {
                  <li class="list-item">
                    <span class="grow"><span class="title">{{ g.clientName }}</span>
                      <span class="meta" style="display:block">{{ g.count }} {{ g.count === 1 ? 'task' : 'tasks' }}: {{ g.titles }}</span></span>
                    <a class="btn sm" [routerLink]="['/clients', g.clientId]" [attr.aria-label]="'Invoice tasks for ' + g.clientName">Invoice</a>
                  </li>
                }
              </ul>
            }
          </section>

          <section class="card" aria-labelledby="pb-time-h">
            <h3 id="pb-time-h">Unbilled billable time</h3>
            <p><span class="mono">{{ unbilledHours() }} h</span> in {{ unbilled().length }} {{ unbilled().length === 1 ? 'entry' : 'entries' }}@if (p.hourlyRate) { · about <span class="mono">{{ unbilledValue() }}</span> at <span class="mono">{{ m(p.hourlyRate, p.currency) }}</span>/h }</p>
            @if (unbilled().length) {
              <ul class="list" aria-label="Unbilled time entries">
                @for (e of unbilled(); track e.id) {
                  <li class="list-item"><span class="mono">{{ date(e.startedAt.slice(0, 10)) }}</span><span class="grow truncate">{{ taskTitle(e.taskId) }}{{ e.note ? ' · ' + e.note : '' }}</span><span class="mono">{{ mins(e.minutes) }}</span></li>
                }
              </ul>
            }
            <form class="row" style="align-items: flex-end; margin-top: 12px" aria-label="Log billable time" (submit)="$event.preventDefault(); logTime(minsInput.value, noteInput.value); minsInput.value = ''; noteInput.value = ''">
              <div class="field">
                <label for="pb-min">Minutes</label>
                <input #minsInput id="pb-min" class="input mono" type="number" min="1" step="1" required />
              </div>
              <div class="field grow">
                <label for="pb-note">Note</label>
                <input #noteInput id="pb-note" class="input" />
              </div>
              <button class="btn" type="submit">Log billable time</button>
            </form>
          </section>

          <section class="card" aria-labelledby="pb-ms-h">
            <h3 id="pb-ms-h">Approved milestones not yet billed</h3>
            @if (milestones().length === 0) {
              <p class="muted">No approved, unbilled milestones with a billing amount.</p>
            } @else {
              <ul class="list">
                @for (n of milestones(); track n.id) {
                  <li class="list-item"><span class="grow">{{ n.title }}</span><span class="mono">{{ m(n.billingAmount, p.currency) }}</span></li>
                }
              </ul>
            }
          </section>
        }

        <section class="card" aria-labelledby="pb-inv-h">
          <h3 id="pb-inv-h">Invoices</h3>
          @if (rows().length === 0) {
            <p class="muted">No invoices for this project.</p>
          } @else {
            <div class="table-wrap">
              <table class="table" aria-label="Project invoices">
                <thead><tr><th>Number</th><th>Status</th><th>Due</th><th class="num">Total</th><th class="num">Balance</th></tr></thead>
                <tbody>
                  @for (r of rows(); track r.invoice.id) {
                    <tr>
                      <td><a class="mono" [routerLink]="['/invoices', r.invoice.id]">{{ label(r.invoice) }}</a></td>
                      <td><span class="chip" [class]="'chip ' + chip(r.status)">{{ statusLabel[r.status] }}</span></td>
                      <td class="mono">{{ date(r.invoice.dueDate) }}</td>
                      <td class="num mono">{{ m(r.totals.total, r.invoice.currency) }}</td>
                      <td class="num mono">{{ m(r.totals.balance, r.invoice.currency) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <p class="muted small">
              Outstanding:
              @for (s of subtotals(); track s.currency; let last = $last) { <span class="mono">{{ m(s.balance, s.currency) }}</span>{{ last ? '' : ' · ' }} }
            </p>
          }
        </section>
      </div>
    } @else {
      <p class="muted">Project not found.</p>
    }
  `,
})
export class ProjectBillingComponent {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly actions = inject(InvoiceActionsService);
  readonly projectId = input.required<string>();

  protected readonly currencies = CURRENCIES;
  protected readonly statusLabel = INVOICE_STATUS_LABEL;
  protected readonly project = computed(() => this.store.get('project', this.projectId()));
  protected readonly verdict = computed(() => canBillProject(this.project()));
  protected readonly unbilled = computed(() =>
    this.store
      .list('time_entry')()
      .filter((e) => e.projectId === this.projectId() && e.billable && !!e.endedAt && !e.invoiceLineId && e.minutes > 0)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
  );
  /** Completed, billable, not-yet-invoiced tasks of this project, grouped by client (invoices are per client). */
  protected readonly tasksByClient = computed(() => {
    const pid = this.projectId();
    const idx = this.actions.billingIndex();
    const ctx = this.actions.billingContext();
    const groups = new Map<string, string[]>();
    for (const t of this.store.list('task')()) {
      if (t.projectId !== pid || !t.clientId || taskInvoiceBlocker(t, idx, ctx)) continue;
      const g = groups.get(t.clientId) ?? [];
      g.push(t.title);
      groups.set(t.clientId, g);
    }
    return [...groups].map(([clientId, titles]) => ({
      clientId,
      clientName: this.store.get('client', clientId)?.name ?? 'Unknown client',
      count: titles.length,
      titles: titles.slice(0, 3).join(', ') + (titles.length > 3 ? ` and ${titles.length - 3} more` : ''),
    })).sort((a, b) => a.clientName.localeCompare(b.clientName));
  });
  protected readonly unbilledHours = computed(() => minutesToHours(this.unbilled().reduce((s, e) => s + e.minutes, 0)));
  protected readonly unbilledValue = computed(() => {
    const p = this.project();
    if (!p?.hourlyRate) return '';
    // Estimate only; the invoice groups per task and rounds each line.
    try {
      return money(lineAmount({ quantity: this.unbilledHours(), unitRate: p.hourlyRate, discountPercent: '0' }), p.currency);
    } catch {
      return '';
    }
  });
  protected readonly milestones = computed(() =>
    this.store
      .list('wbs_node')()
      .filter((n) => n.projectId === this.projectId() && n.milestone && n.approved && !n.invoiceLineId && !!n.billingAmount),
  );
  protected readonly rows = computed(() =>
    invoiceRows(
      this.store.list('invoice')().filter((i) => i.projectId === this.projectId()),
      this.store.list('invoice_line')(),
      this.store.list('payment')(),
      localToday(),
    ),
  );
  protected readonly subtotals = computed(() => subtotalsByCurrency(this.rows()));

  protected m = money;
  protected chip = statusChipClass;
  protected label = invoiceLabel;
  protected date = formatDate;
  protected mins = formatMinutes;
  protected taskTitle(id: string | null | undefined) {
    return id ? (this.store.get('task', id)?.title ?? 'Task') : 'General time';
  }

  protected setBilling(on: boolean) {
    const p = this.project();
    if (!p) return;
    if (p.type === 'personal' && on) {
      this.toast.error('Personal projects cannot be billed.');
      return;
    }
    this.store.update('project', p.id, { billingEnabled: on });
  }
  protected setRate(v: string) {
    const p = this.project();
    if (!p) return;
    const s = v.trim();
    if (s && !isValidDecimal(s)) {
      this.toast.error('Enter the hourly rate as a number, for example 85.00.');
      return;
    }
    this.store.update('project', p.id, { hourlyRate: s || null });
  }
  protected setCurrency(c: CurrencyCode) {
    const p = this.project();
    if (p) this.store.update('project', p.id, { currency: c });
  }

  protected logTime(minutesStr: string, note: string) {
    const p = this.project();
    const minutes = Math.round(Number(minutesStr));
    if (!p || !(minutes > 0)) {
      this.toast.error('Enter the minutes worked.');
      return;
    }
    const end = new Date();
    const start = new Date(end.getTime() - minutes * 60_000);
    this.store.create('time_entry', {
      projectId: p.id,
      taskId: null,
      startedAt: start.toISOString(),
      endedAt: end.toISOString(),
      minutes,
      note: note.trim(),
      billable: true,
      source: 'manual',
      invoiceLineId: null,
    });
    this.toast.success(`Logged ${formatMinutes(minutes)} of billable time.`);
  }
}
