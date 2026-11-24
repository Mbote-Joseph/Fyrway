import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { CURRENCIES, type Client, type ClientKind, type CurrencyCode } from '../../core/model/types';
import { CLIENT_KIND_LABELS } from '../../core/data/defaults';
import { cleanPhoneText, formatPhone, isInternationalPhone, phoneSearchForms, whatsappUrl } from '../../core/domain/phone';
import { PLATFORM } from '../../core/platform/platform';
import { clientCards } from '../../core/domain/vcard';
import { chatOpening } from '../../core/domain/messages';
import { ContactsService } from '../../core/services/contacts.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { PhoneInputComponent } from '../../shared/ui/phone-input.component';
import { ToastService } from '../../shared/ui/toast.service';
import { openOutside } from '../../shared/util/open-chat';
import { localToday } from '../../shared/util/format';
import { groupBy, invoiceRows, money, subtotalsByCurrency, type CurrencySubtotal } from '../invoices/billing-util';

type SortKey = 'name' | 'outstanding' | 'tasks' | 'recent';
type KindFilter = '' | 'individual' | 'group';

interface ClientRow {
  client: Client;
  projects: number;
  tasks: number;
  openTasks: number;
  members: number;
  balances: CurrencySubtotal[];
  /** Outstanding across currencies, only for sorting (never shown summed). */
  owedSort: number;
  phoneOk: boolean;
}

@Component({
  selector: 'fy-client-list',
  imports: [ReactiveFormsModule, FormsModule, RouterLink, EmptyStateComponent, IconComponent, PhoneInputComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .add { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.7fr) minmax(0, 1fr); gap: 12px 16px; align-items: start; margin-bottom: 16px; }
    @media (min-width: 1500px) { .add { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 0.8fr) minmax(0, 0.55fr) auto; } }
    .add .field { margin: 0; }
    .add .submit { padding-top: 26px; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; margin-bottom: 12px; }
    .toolbar .search { flex: 1; min-width: 220px; }
    .summary { color: var(--fyr-text-muted); margin: 0 0 8px; }
    table.clients { width: 100%; border-collapse: collapse; }
    .clients th { text-align: left; font-size: 0.8125rem; color: var(--fyr-text-muted); font-weight: 600; padding: 10px 12px; border-bottom: 1px solid var(--fyr-border); white-space: nowrap; }
    .clients td { padding: 12px; border-bottom: 1px solid var(--fyr-border); vertical-align: middle; }
    .clients tbody tr:hover { background: color-mix(in srgb, var(--fyr-surface-2) 55%, transparent); }
    .clients tr.self td { background: color-mix(in srgb, var(--fyr-active-bg) 35%, transparent); }
    .clients .num { text-align: right; font-variant-numeric: tabular-nums; }
    .name a { color: var(--fyr-text); font-weight: 700; text-decoration: none; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .name a:hover .n { text-decoration: underline; }
    .sub { color: var(--fyr-text-muted); font-size: 0.8125rem; margin-top: 2px; }
    .phone { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
    .wa { color: var(--fyr-complete); }
    .warn { color: var(--fyr-due-soon); font-size: 0.8125rem; }
    .owed { font-weight: 700; white-space: nowrap; }
    .owed.none { font-weight: 400; color: var(--fyr-text-muted); }
    .email { display: inline-block; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
    @media (max-width: 1100px) { .add { grid-template-columns: 1fr 1fr; } }
    @media (max-width: 1000px) { .col-email { display: none; } }
    /* Phones: each client becomes a card. */
    @media (max-width: 720px) {
      .add { grid-template-columns: 1fr; }
      table.clients, .clients tbody, .clients tr, .clients td { display: block; }
      .clients thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
      .clients tr { border-bottom: 1px solid var(--fyr-border); padding: 10px 4px; display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; }
      .clients td { border: 0; padding: 0; }
      .clients td.name { grid-column: 1 / -1; }
      .clients td.cnt, .clients td.col-email { display: none; }
    }
  `],
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow">Billing</p>
          <h1>Clients</h1>
        </div>
        <div class="row">
          @if (contactCount()) { <button type="button" class="btn" (click)="saveContacts()" title="WhatsApp shows the name saved in your phone"><fy-icon name="contact" /> Save all to contacts</button> }
          <label class="checkbox"><input type="checkbox" [checked]="showArchived()" (change)="showArchived.set(!showArchived())" /> Show archived</label>
        </div>
      </header>

      <form class="card add" [formGroup]="form" (ngSubmit)="add()" aria-label="Add client">
        <div class="field">
          <label for="c-name">Client name</label>
          <input id="c-name" class="input" formControlName="name" autocomplete="organization" />
        </div>
        <div class="field">
          <label for="c-phone">Phone</label>
          <fy-phone-input inputId="c-phone" label="client phone" formControlName="phone" [required]="true" />
        </div>
        <div class="field">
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
        <div class="submit"><button class="btn primary" type="submit" [disabled]="form.invalid"><fy-icon name="plus" /> Add client</button></div>
      </form>

      @if (allRows().length <= 1) {
        <fy-empty icon="clients" title="No clients yet" message="Add the people and organisations you work for. A phone number lets you reach them on WhatsApp in one tap." />
      }
      @if (allRows().length > 0) {
        <section class="card" aria-labelledby="cl-h">
          <h2 id="cl-h" class="sr-only">All clients</h2>
          @if (allRows().length > 1) {
            <div class="toolbar" role="group" aria-label="Find and sort clients">
              <div class="field search">
                <label for="cl-q">Search clients</label>
                <input id="cl-q" class="input" type="search" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Name, phone, email or member" />
              </div>
              <div class="field">
                <label for="cl-kind">Type</label>
                <select id="cl-kind" class="select" [ngModel]="kind()" (ngModelChange)="kind.set($event)">
                  <option value="">All types</option><option value="individual">Individuals</option><option value="group">Groups</option>
                </select>
              </div>
              <div class="field">
                <label for="cl-sort">Sort by</label>
                <select id="cl-sort" class="select" [ngModel]="sort()" (ngModelChange)="sort.set($event)">
                  <option value="name">Name (A–Z)</option>
                  <option value="outstanding">Most outstanding</option>
                  <option value="tasks">Most open tasks</option>
                  <option value="recent">Recently added</option>
                </select>
              </div>
              <label class="checkbox"><input type="checkbox" [checked]="owingOnly()" (change)="owingOnly.set(!owingOnly())" /> Owing money</label>
            </div>
            <p class="summary small" aria-live="polite">
              {{ rows().length }} of {{ allRows().length }} clients@for (s of owed(); track s.currency) { · <span class="mono" style="white-space: nowrap">{{ m(s.balance, s.currency) }}</span> outstanding }
              @if (missingPhones() > 0) { · <span class="warn">{{ missingPhones() }} without a valid phone</span> }
            </p>
          }

          @if (rows().length === 0) {
            <p class="muted">No clients match. <button type="button" class="btn sm ghost" (click)="clearFilters()">Clear filters</button></p>
          } @else {
            <div class="table-wrap">
              <table class="clients" aria-label="Clients">
                <thead>
                  <tr>
                    <th scope="col">Client</th>
                    <th scope="col">Phone</th>
                    <th scope="col" class="col-email">Email</th>
                    <th scope="col" class="num cnt">Open tasks</th>
                    <th scope="col" class="num cnt">Projects</th>
                    <th scope="col" class="num">Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  @for (r of rows(); track r.client.id) {
                    <tr [class.self]="r.client.kind === 'self'">
                      <td class="name">
                        <a [routerLink]="['/clients', r.client.id]"><span class="n">{{ r.client.name }}</span>
                          <span class="chip planned">{{ kindLabels[r.client.kind ?? 'individual'] }}</span>
                          @if (r.client.archivedAt) { <span class="chip planned">Archived</span> }</a>
                        <div class="sub">
                          @if (r.client.kind === 'self') { Your own work · never billed }
                          @else { <span class="mono">{{ r.client.defaultCurrency }}</span>@if (r.client.kind === 'group') { · {{ r.members }} {{ r.members === 1 ? 'member' : 'members' }} } · {{ r.openTasks }} open {{ r.openTasks === 1 ? 'task' : 'tasks' }} }
                        </div>
                      </td>
                      <td>
                        @if (r.client.kind !== 'self') {
                          @if (r.client.phone) {
                            <span class="phone"><span class="mono">{{ fmtPhone(r.client.phone) }}</span>
                              @if (r.phoneOk) {
                                <button type="button" class="btn icon sm ghost wa" (click)="whatsapp(r.client)" [attr.aria-label]="'Chat with ' + r.client.name + ' on WhatsApp'" title="WhatsApp"><fy-icon name="whatsapp" [size]="18" /></button>
                              }
                            </span>
                            @if (!r.phoneOk) { <a class="warn" [routerLink]="['/clients', r.client.id]">Fix number</a> }
                          } @else { <a class="warn" [routerLink]="['/clients', r.client.id]">Add phone</a> }
                        }
                      </td>
                      <td class="col-email"><span class="email small">{{ r.client.email || '' }}</span></td>
                      <td class="num cnt">{{ r.openTasks }}</td>
                      <td class="num cnt">{{ r.projects }}</td>
                      <td class="num">
                        @for (s of r.balances; track s.currency) {
                          <div class="owed mono">{{ m(s.balance, s.currency) }}@if (s.overdue !== '0.00') { <span class="chip overdue no-dot">overdue</span> }</div>
                        } @empty { <span class="owed none">—</span> }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>
      }
    </div>
  `,
})
export class ClientListPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly platform = inject(PLATFORM);
  private readonly contacts = inject(ContactsService);
  protected readonly currencies = CURRENCIES;
  protected readonly showArchived = signal(false);
  protected readonly kindLabels = CLIENT_KIND_LABELS;
  protected readonly q = signal('');
  protected readonly kind = signal<KindFilter>('');
  protected readonly sort = signal<SortKey>('name');
  protected readonly owingOnly = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    phone: ['', [Validators.required]],
    email: ['', [Validators.email]],
    kind: ['individual' as Exclude<ClientKind, 'self'>],
    defaultCurrency: [(this.store.workspace()?.issuer.defaultCurrency ?? 'USD') as CurrencyCode],
  });

  protected readonly allRows = computed<ClientRow[]>(() => {
    const today = localToday();
    const invRows = groupBy(
      invoiceRows(this.store.list('invoice')(), this.store.list('invoice_line')(), this.store.list('payment')(), today),
      (r) => r.invoice.clientId,
    );
    // Projects per client = projects holding its tasks, plus projects where it is the default client.
    const projectsOf = new Map<string, Set<string>>();
    const taskCount = new Map<string, number>();
    const openCount = new Map<string, number>();
    const add = (cid: string | null | undefined, pid: string) => {
      if (!cid) return;
      const set = projectsOf.get(cid) ?? new Set<string>();
      set.add(pid);
      projectsOf.set(cid, set);
    };
    for (const p of this.store.list('project')()) add(p.clientId, p.id);
    for (const t of this.store.list('task')()) {
      add(t.clientId, t.projectId);
      if (!t.clientId) continue;
      taskCount.set(t.clientId, (taskCount.get(t.clientId) ?? 0) + 1);
      if (t.status !== 'done' && t.status !== 'cancelled') openCount.set(t.clientId, (openCount.get(t.clientId) ?? 0) + 1);
    }
    return this.store
      .list('client')()
      .filter((c) => this.showArchived() || !c.archivedAt)
      .map((client) => {
        const balances = subtotalsByCurrency(invRows.get(client.id) ?? []).filter((s) => s.balance !== '0.00');
        return {
          client,
          projects: projectsOf.get(client.id)?.size ?? 0,
          tasks: taskCount.get(client.id) ?? 0,
          openTasks: openCount.get(client.id) ?? 0,
          members: client.members?.length ?? 0,
          balances,
          owedSort: balances.reduce((s, b) => s + Number(b.balance), 0),
          phoneOk: isInternationalPhone(client.phone),
        };
      });
  });

  protected readonly rows = computed(() => {
    const raw = this.q().trim();
    const q = raw.toLowerCase();
    const digits = cleanPhoneText(raw).replace(/\D/g, '').replace(/^0+/, '');
    const k = this.kind();
    const list = this.allRows().filter((r) => {
      const c = r.client;
      if (k && (c.kind ?? 'individual') !== k) return false;
      if (this.owingOnly() && r.balances.length === 0) return false;
      if (!q) return true;
      const text = [c.name, c.email ?? '', ...(c.members ?? []).flatMap((m) => [m.name, m.email ?? '', m.role ?? ''])].join(' ').toLowerCase();
      if (text.includes(q)) return true;
      if (digits.length >= 4) {
        const phones = [c.phone, ...(c.members ?? []).map((m) => m.phone)].flatMap((p) => [...phoneSearchForms(p), (p ?? '').replace(/\D/g, '')]);
        return phones.some((p) => p.includes(digits));
      }
      return false;
    });
    const by = this.sort();
    const name = (a: ClientRow, b: ClientRow) => a.client.name.localeCompare(b.client.name, undefined, { sensitivity: 'base' });
    const sorted = [...list].sort((a, b) => {
      if (by === 'outstanding') return b.owedSort - a.owedSort || name(a, b);
      if (by === 'tasks') return b.openTasks - a.openTasks || name(a, b);
      if (by === 'recent') return b.client.createdAt.localeCompare(a.client.createdAt);
      return name(a, b);
    });
    // "Me (personal)" stays first.
    return [...sorted.filter((r) => r.client.kind === 'self'), ...sorted.filter((r) => r.client.kind !== 'self')];
  });

  /** Outstanding of the shown clients, per currency (never added across currencies). */
  protected readonly owed = computed(() => {
    const acc = new Map<CurrencyCode, number>();
    for (const r of this.rows()) for (const b of r.balances) acc.set(b.currency, (acc.get(b.currency) ?? 0) + Math.round(Number(b.balance) * 100));
    return [...acc].map(([currency, cents]) => ({ currency, balance: (cents / 100).toFixed(2) }));
  });
  protected readonly missingPhones = computed(() => this.allRows().filter((r) => r.client.kind !== 'self' && !r.phoneOk).length);

  protected m = money;
  protected fmtPhone = formatPhone;

  protected readonly contactCount = computed(() => this.contactCards().length);
  private readonly contactCards = computed(() => this.store.list('client')().filter((c) => !c.archivedAt).flatMap(clientCards));
  protected saveContacts() {
    void this.contacts.save(this.contactCards(), 'fyrway-clients');
  }

  protected whatsapp(c: Client) {
    const url = whatsappUrl(c.phone);
    if (url) openOutside(this.platform, `${url}?text=${encodeURIComponent(chatOpening(c.name, c.phone))}`);
  }

  protected clearFilters() {
    this.q.set('');
    this.kind.set('');
    this.owingOnly.set(false);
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
