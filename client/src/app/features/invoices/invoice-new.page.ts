import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { canBillProject } from '../../core/domain/invoice';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { BillingActionError, InvoiceActionsService } from './invoice-actions.service';

/** /invoices/new?project=&client= — choose client + billable project, then open the draft editor. */
@Component({
  selector: 'fy-invoice-new',
  imports: [FormsModule, RouterLink, EmptyStateComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow"><a routerLink="/invoices">Invoices</a></p>
          <h1>New invoice</h1>
        </div>
      </header>
      @if (rejection(); as r) {
        <div class="banner danger" role="alert" style="margin-bottom: 16px"><fy-icon name="warning" /> {{ r }}</div>
      }
      @if (clients().length === 0) {
        <fy-empty icon="clients" title="Add a client first" message="Invoices are addressed to a client.">
          <a class="btn primary" routerLink="/clients">Go to clients</a>
        </fy-empty>
      } @else {
        <form class="card stack" style="max-width: 560px" (submit)="$event.preventDefault(); create()">
          <div class="field">
            <label for="n-client">Client</label>
            <select id="n-client" class="select" name="client" [ngModel]="clientId()" (ngModelChange)="clientId.set($event)" required>
              <option value="">Choose a client</option>
              @for (c of clients(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
            </select>
          </div>
          <div class="field">
            <label for="n-project">Project</label>
            <select id="n-project" class="select" name="project" [ngModel]="projectId()" (ngModelChange)="projectId.set($event)">
              <option value="">No project (manual lines only)</option>
              @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }} · {{ p.currency }}</option> }
            </select>
            <span class="hint">Only billing-enabled projects are listed. Personal projects are never billed.</span>
          </div>
          <div class="row">
            <button class="btn primary" type="submit" [disabled]="!clientId()">Create draft</button>
            <a class="btn ghost" routerLink="/invoices">Cancel</a>
          </div>
        </form>
      }
    </div>
  `,
})
export class InvoiceNewPage {
  private readonly store = inject(StoreService);
  private readonly actions = inject(InvoiceActionsService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  readonly project = input<string | undefined>();
  readonly client = input<string | undefined>();

  protected readonly clientId = signal('');
  protected readonly projectId = signal('');
  protected readonly error = signal<string | null>(null);

  protected readonly clients = computed(() =>
    // The self ("Me (personal)") client is never an invoice recipient.
    this.store.list('client')().filter((c) => !c.archivedAt && c.kind !== 'self').sort((a, b) => a.name.localeCompare(b.name)),
  );
  /** A project can hold tasks of many clients, so every billable project is offered. */
  protected readonly projects = computed(() => this.actions.billableProjects().filter((p) => !p.archivedAt));

  /** Rejection for a project passed by link that cannot be billed (e.g. personal). */
  protected readonly rejection = computed(() => {
    if (this.error()) return this.error();
    const pid = this.project();
    if (!pid) return null;
    const p = this.store.get('project', pid);
    if (!p) return 'That project no longer exists.';
    const v = canBillProject(p);
    return v.ok ? null : `${p.name}: ${v.reason}`;
  });

  constructor() {
    effect(() => {
      const pid = this.project();
      const p = pid ? this.store.get('project', pid) : undefined;
      if (p && canBillProject(p).ok) {
        this.projectId.set(p.id);
        if (p.clientId && this.clients().some((c) => c.id === p.clientId)) this.clientId.set(p.clientId);
      }
      const cid = this.client();
      if (cid && !this.clientId() && this.clients().some((c) => c.id === cid)) this.clientId.set(cid);
    });
    // A client with exactly one billable project: pre-select it so completed tasks can be added straight away.
    effect(() => {
      const cid = this.clientId();
      if (!cid || this.projectId()) return;
      const own = this.projects().filter((p) => p.clientId === cid);
      if (own.length === 1) this.projectId.set(own[0].id);
    });
  }

  protected create() {
    try {
      const inv = this.actions.createDraft({ clientId: this.clientId(), projectId: this.projectId() || null });
      this.toast.success('Draft invoice created.');
      void this.router.navigate(['/invoices', inv.id]);
    } catch (e) {
      if (e instanceof BillingActionError) this.error.set(e.message);
      else throw e;
    }
  }
}
