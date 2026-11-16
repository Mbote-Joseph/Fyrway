import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { CURRENCIES, type CurrencyCode } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { localToday } from '../../shared/util/format';
import { groupBy, invoiceRows, money, subtotalsByCurrency } from '../invoices/billing-util';

@Component({
  selector: 'fy-client-list',
  imports: [ReactiveFormsModule, RouterLink, EmptyStateComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow">Billing</p>
          <h1>Clients</h1>
        </div>
        <label class="checkbox"><input type="checkbox" [checked]="showArchived()" (change)="showArchived.set(!showArchived())" /> Show archived</label>
      </header>

      <form class="card row" style="align-items: flex-end; margin-bottom: 16px" [formGroup]="form" (ngSubmit)="add()" aria-label="Add client">
        <div class="field grow">
          <label for="c-name">Client name</label>
          <input id="c-name" class="input" formControlName="name" autocomplete="organization" />
        </div>
        <div class="field grow">
          <label for="c-email">Email</label>
          <input id="c-email" class="input" type="email" formControlName="email" />
        </div>
        <div class="field">
          <label for="c-cur">Default currency</label>
          <select id="c-cur" class="select" formControlName="defaultCurrency">
            @for (c of currencies; track c) { <option [value]="c">{{ c }}</option> }
          </select>
        </div>
        <button class="btn primary" type="submit" [disabled]="form.invalid"><fy-icon name="plus" /> Add client</button>
      </form>

      @if (rows().length === 0) {
        <fy-empty icon="clients" title="No clients yet" message="Add the people and organisations you invoice." />
      } @else {
        <ul class="list card" aria-label="Clients" style="padding: 0">
          @for (r of rows(); track r.client.id) {
            <li>
              <a class="list-item" [routerLink]="['/clients', r.client.id]">
                <div class="grow">
                  <div class="title">{{ r.client.name }} @if (r.client.archivedAt) { <span class="chip planned">Archived</span> }</div>
                  <div class="meta">{{ r.client.email || 'No email' }} · <span class="mono">{{ r.client.defaultCurrency }}</span> · {{ r.projects }} {{ r.projects === 1 ? 'project' : 'projects' }}</div>
                </div>
                <div class="meta mono" style="text-align: right">
                  @for (s of r.balances; track s.currency) { <div>{{ m(s.balance, s.currency) }} due</div> }
                </div>
              </a>
            </li>
          }
        </ul>
      }
    </div>
  `,
})
export class ClientListPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  protected readonly currencies = CURRENCIES;
  protected readonly showArchived = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    email: ['', [Validators.email]],
    defaultCurrency: [(this.store.workspace()?.issuer.defaultCurrency ?? 'USD') as CurrencyCode],
  });

  protected readonly rows = computed(() => {
    const today = localToday();
    const invRows = groupBy(
      invoiceRows(this.store.list('invoice')(), this.store.list('invoice_line')(), this.store.list('payment')(), today),
      (r) => r.invoice.clientId,
    );
    const projCount = groupBy(this.store.list('project')(), (p) => p.clientId ?? null);
    return this.store
      .list('client')()
      .filter((c) => this.showArchived() || !c.archivedAt)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((client) => ({
        client,
        projects: projCount.get(client.id)?.length ?? 0,
        balances: subtotalsByCurrency(invRows.get(client.id) ?? []).filter((s) => s.balance !== '0.00'),
      }));
  });

  protected m = money;

  protected add() {
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    const c = this.store.create('client', {
      name: v.name.trim(),
      email: v.email.trim() || undefined,
      defaultCurrency: v.defaultCurrency,
      archivedAt: null,
    });
    this.form.reset({ name: '', email: '', defaultCurrency: v.defaultCurrency });
    this.toast.success(`Client ${c.name} added.`);
    void this.router.navigate(['/clients', c.id]);
  }
}
