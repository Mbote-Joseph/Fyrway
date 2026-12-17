import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { formatMoney } from '../../core/domain/money';
import { uninvoicedTotals, type UninvoicedGroup } from '../../core/domain/uninvoiced';
import type { Task } from '../../core/model/types';
import { ClockService } from '../../core/services/clock.service';
import { ReminderSchedulerService } from '../../core/services/reminder-scheduler.service';
import { WorkFactsService } from '../../core/services/work-facts.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { daysBetween, formatDate } from '../../shared/util/format';
import { InvoiceActionsService } from './invoice-actions.service';

/** Invoices → Not invoiced: finished, billable client work that isn't on an invoice yet. */
@Component({
  selector: 'fy-uninvoiced',
  imports: [RouterLink, IconComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="page">
    <header class="page-header"><div><p class="eyebrow">Billing</p><h1>Not invoiced</h1></div></header>
    <nav class="tabs" aria-label="Billing documents" style="margin-bottom: 16px">
      <a routerLink="/invoices">Invoices</a>
      <a routerLink="/invoices/quotes">Quotes</a>
      <a routerLink="/invoices/not-invoiced" class="active" aria-current="page">Not invoiced</a>
      <a routerLink="/invoices/expenses">Expenses</a>
    </nav>
    <div class="stack-lg">
      @if (facts.uninvoicedCount(); as n) {
        <section class="card summary" aria-label="Total not invoiced">
          <div class="kpi"><span class="value">{{ n }}</span><span class="label">{{ n === 1 ? 'finished task' : 'finished tasks' }}</span></div>
          <div class="kpi"><span class="value">{{ facts.uninvoiced().length }}</span><span class="label">{{ facts.uninvoiced().length === 1 ? 'client' : 'clients' }}</span></div>
          @for (t of totals(); track t) { <div class="kpi"><span class="value">{{ t }}</span><span class="label">estimated at your rates</span></div> }
          @if (scheduler.permission() === 'prompt') {
            <button type="button" class="btn sm" (click)="allowReminders()"><fy-icon name="bell" [size]="16" /> Remind me until it’s invoiced</button>
          }
        </section>
        @for (g of facts.uninvoiced(); track g.client.id) {
          <section class="card" [attr.aria-label]="'Not invoiced: ' + label(g)">
            <div class="row head">
              <div class="grow"><h2><a [routerLink]="['/clients', g.client.id]">{{ label(g) }}</a></h2>
                <div class="small muted">{{ g.tasks.length }} {{ g.tasks.length === 1 ? 'task' : 'tasks' }} · {{ waiting(g) }}@if (g.estimate) { · <span class="mono">{{ g.partial ? 'from' : 'about' }} {{ money(g) }}</span> }</div></div>
              <button type="button" class="btn primary" (click)="invoice(g)" [attr.aria-label]="'Create invoice for ' + label(g)"><fy-icon name="plus" /> Create invoice</button>
            </div>
            <ul class="list" [attr.aria-label]="'Tasks for ' + label(g)">
              @for (t of g.tasks; track t.id) {
                <li class="list-item">
                  <fy-icon name="check" [size]="16" />
                  <div class="grow"><a class="title" [routerLink]="['/tasks', t.id]">{{ t.title }}</a>
                    <div class="meta">{{ project(t) }}@if (t.completedAt) { · finished {{ date(t.completedAt) }} }</div></div>
                  <button type="button" class="btn sm ghost" (click)="notBillable(t)" [attr.aria-label]="'Don’t bill ' + t.title">Don’t bill</button>
                </li>
              }
            </ul>
          </section>
        }
      } @else {
        <fy-empty icon="invoices" title="Everything is invoiced" message="Finished, billable client tasks show up here until they are on an invoice." />
      }
      @if (facts.billingOff().length) {
        <p class="banner" role="note"><fy-icon name="info" /> <span>Billing is turned off in:
          @for (b of facts.billingOff(); track b.project.id; let last = $last) { <a [routerLink]="['/projects', b.project.id]">{{ b.project.name }}</a> ({{ b.count }} finished){{ last ? '.' : ', ' }} }
          Turn it on in the project to invoice that work.</span></p>
      }
    </div>
  </div>`,
  styles: [`
    .summary { display: flex; flex-wrap: wrap; gap: 12px 32px; align-items: center; }
    .summary .btn { margin-left: auto; }
    .head { align-items: flex-start; margin-bottom: 8px; } .head .grow { flex: 1 1 220px; min-width: 0; }
    h2 { margin: 0; font-size: 1.0625rem; } h2 a { color: var(--fyr-text); }
    .list-item > fy-icon { color: var(--fyr-complete); }
    .btn { white-space: normal; max-width: 100%; }
  `],
})
export class UninvoicedPage {
  protected readonly facts = inject(WorkFactsService);
  protected readonly scheduler = inject(ReminderSchedulerService);
  private readonly store = inject(StoreService);
  private readonly clock = inject(ClockService);
  private readonly actions = inject(InvoiceActionsService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  protected readonly totals = computed(() => uninvoicedTotals(this.facts.uninvoiced()));

  protected label(g: UninvoicedGroup) {
    return g.client.name.replace(/^[~\s]+/, '');
  }
  protected money(g: UninvoicedGroup) {
    return g.estimate ? formatMoney(g.estimate, g.currency) : '';
  }
  protected waiting(g: UninvoicedGroup) {
    const d = g.oldest ? daysBetween(g.oldest, this.clock.today()) : 0;
    return d <= 0 ? 'finished today' : `waiting ${d} ${d === 1 ? 'day' : 'days'}`;
  }
  protected project(t: Task) {
    return this.store.get('project', t.projectId)?.name ?? '';
  }
  protected date(iso: string) {
    return formatDate(iso.slice(0, 10));
  }
  protected invoice(g: UninvoicedGroup) {
    try {
      const inv = this.actions.createFromTasks(g.client.id, g.tasks.map((t) => t.id));
      this.toast.success('Draft invoice created.');
      void this.router.navigate(['/invoices', inv.id]);
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }
  protected notBillable(t: Task) {
    this.store.update('task', t.id, { billable: false });
    this.toast.success(`“${t.title}” won’t be invoiced.`, { label: 'Undo', run: () => this.store.update('task', t.id, { billable: true }) });
  }
  protected async allowReminders() {
    const p = await this.scheduler.requestPermission();
    if (p === 'granted') this.toast.success('Reminders are on. Change the time in Settings → Reminders.');
    else this.toast.error('Notifications are blocked for Fyrway. Allow them in your system settings.');
  }
}
