import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { CURRENCIES, type ClientKind, type CurrencyCode } from '../../core/model/types';
import { CLIENT_KIND_LABELS } from '../../core/data/defaults';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { PhoneInputComponent } from '../../shared/ui/phone-input.component';
import { formatPhone, whatsappUrl } from '../../core/domain/phone';
import { PLATFORM } from '../../core/platform/platform';
import { openOutside } from '../../shared/util/open-chat';
import { ToastService } from '../../shared/ui/toast.service';
import { localToday } from '../../shared/util/format';
import { groupBy, invoiceRows, money, subtotalsByCurrency } from '../invoices/billing-util';

@Component({
  selector: 'fy-client-list',
  styles: [`
    .client-row { display: flex; align-items: center; gap: 4px; padding-right: 8px; }
    .client-row .grow { flex: 1; min-width: 0; }
    .wa { color: var(--fyr-complete); }
    .warn-text { color: var(--fyr-due-soon); }
    .phone-field { min-width: 260px; }
  `],
  imports: [ReactiveFormsModule, RouterLink, EmptyStateComponent, IconComponent, PhoneInputComponent],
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
        <div class="field grow phone-field">
          <label for="c-phone">Phone</label>
          <fy-phone-input inputId="c-phone" label="client phone" formControlName="phone" [required]="true" />
        </div>
        <div class="field grow">
          <label for="c-email">Email (optional)</label>
          <input id="c-email" class="input" type="email" formControlName="email" />
        </div>
        <div class="field">
          <label for="c-kind">Client type</label>
          <select id="c-kind" class="select" formControlName="kind">
            <option value="individual">Individual</option>
            <option value="group">Group (organisation or team)</option>
          </select>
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
        <fy-empty icon="clients" title="No clients yet" message="Add the people and organisations you work for." />
      } @else {
        <ul class="list card" aria-label="Clients" style="padding: 0">
          @for (r of rows(); track r.client.id) {
            <li class="client-row">
              <a class="list-item grow" [routerLink]="['/clients', r.client.id]">
                <div class="grow">
                  <div class="title">{{ r.client.name }} <span class="chip planned">{{ kindLabels[r.client.kind ?? 'individual'] }}</span> @if (r.client.archivedAt) { <span class="chip planned">Archived</span> }</div>
                  <div class="meta">@if (r.client.kind === 'self') { Your own work · never billed } @else { @if (r.client.phone) { <span class="mono">{{ fmtPhone(r.client.phone) }}</span> } @else { <span class="warn-text">No phone</span> }@if (r.client.email) { · {{ r.client.email }} } · <span class="mono">{{ r.client.defaultCurrency }}</span> }@if (r.client.kind === 'group') { · {{ r.members }} {{ r.members === 1 ? 'member' : 'members' }} } · {{ r.tasks }} {{ r.tasks === 1 ? 'task' : 'tasks' }} · {{ r.projects }} {{ r.projects === 1 ? 'project' : 'projects' }}</div>
                </div>
                <div class="meta mono" style="text-align: right">
                  @for (s of r.balances; track s.currency) { <div>{{ m(s.balance, s.currency) }} due</div> }
                </div>
              </a>
              @if (r.client.phone) {
                <button type="button" class="btn sm ghost wa" (click)="whatsapp(r.client.phone)" [attr.aria-label]="'Chat with ' + r.client.name + ' on WhatsApp'" title="WhatsApp"><fy-icon name="whatsapp" [size]="18" /></button>
              }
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
  protected readonly kindLabels = CLIENT_KIND_LABELS;

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    phone: ['', [Validators.required]],
    email: ['', [Validators.email]],
    kind: ['individual' as Exclude<ClientKind, 'self'>],
    defaultCurrency: [(this.store.workspace()?.issuer.defaultCurrency ?? 'USD') as CurrencyCode],
  });

  protected readonly rows = computed(() => {
    const today = localToday();
    const invRows = groupBy(
      invoiceRows(this.store.list('invoice')(), this.store.list('invoice_line')(), this.store.list('payment')(), today),
      (r) => r.invoice.clientId,
    );
    // Projects per client = projects holding its tasks, plus projects where it is the default client.
    const projectsOf = new Map<string, Set<string>>();
    const taskCount = new Map<string, number>();
    const add = (cid: string | null | undefined, pid: string) => {
      if (!cid) return;
      const set = projectsOf.get(cid) ?? new Set<string>();
      set.add(pid);
      projectsOf.set(cid, set);
    };
    for (const p of this.store.list('project')()) add(p.clientId, p.id);
    for (const t of this.store.list('task')()) {
      add(t.clientId, t.projectId);
      if (t.clientId) taskCount.set(t.clientId, (taskCount.get(t.clientId) ?? 0) + 1);
    }
    return this.store
      .list('client')()
      .filter((c) => this.showArchived() || !c.archivedAt)
      // "Me (personal)" is pinned first.
      .sort((a, b) => Number(b.kind === 'self') - Number(a.kind === 'self') || a.name.localeCompare(b.name))
      .map((client) => ({
        client,
        projects: projectsOf.get(client.id)?.size ?? 0,
        tasks: taskCount.get(client.id) ?? 0,
        members: client.members?.length ?? 0,
        balances: subtotalsByCurrency(invRows.get(client.id) ?? []).filter((s) => s.balance !== '0.00'),
      }));
  });

  protected m = money;
  protected fmtPhone = formatPhone;
  private readonly platform = inject(PLATFORM);
  protected whatsapp(phone: string) {
    const url = whatsappUrl(phone);
    if (url) openOutside(this.platform, url);
  }

  protected add() {
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    const c = this.store.create('client', {
      name: v.name.trim(),
      email: v.email.trim() || undefined,
      phone: v.phone,
      kind: v.kind,
      members: [],
      hourlyRate: null,
      defaultCurrency: v.defaultCurrency,
      archivedAt: null,
    });
    this.form.reset({ name: '', phone: '', email: '', kind: 'individual', defaultCurrency: v.defaultCurrency });
    this.toast.success(`Client ${c.name} added.`);
    void this.router.navigate(['/clients', c.id]);
  }
}
