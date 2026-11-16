import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import {
  TASK_BILLING_LABEL,
  TaskBillingStatus,
  activeInvoiceFor,
  buildBillingIndex,
  isUnpaid,
  taskBillingStatus,
  taskInvoiceBlocker,
} from '../../core/domain/task-billing';
import type { Invoice, Priority, Task, TimeEntry } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { StatusChipComponent } from '../../shared/ui/status-chip.component';
import { ToastService } from '../../shared/ui/toast.service';
import { PRIORITY_LABELS, PRIORITY_RANK, formatDue } from '../../shared/util/format';
import { InvoiceActionsService } from '../invoices/invoice-actions.service';

type BillingFilter = 'unpaid' | TaskBillingStatus | 'all';
type StatusFilter = 'all' | 'done' | 'open';

interface Row {
  task: Task;
  projectName: string;
  billing: TaskBillingStatus;
  invoice: Invoice | null;
  invoiceable: boolean;
}

const BILLING_CHIP: Record<TaskBillingStatus, string> = {
  not_billable: 'planned',
  not_invoiced: 'due-soon',
  draft: 'in-progress',
  unpaid: 'blocked',
  paid: 'done',
};

/**
 * All tasks of a client (`task.clientId`, across projects) with their billing status.
 * Default view: tasks not paid yet (not invoiced, on a draft, or invoiced and unpaid).
 * Completed, billable, not-yet-invoiced tasks can be selected and invoiced directly
 * (one draft for the client, across projects). The self ("Me") client shows its
 * tasks without any billing controls.
 */
@Component({
  selector: 'fy-client-tasks',
  imports: [FormsModule, RouterLink, IconComponent, EmptyStateComponent, StatusChipComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <section class="card stack" aria-labelledby="ct-h">
    <div class="card-header">
      <h2 id="ct-h">Tasks for this client</h2>
      <span class="muted small" aria-live="polite">{{ rows().length }} of {{ allRows().length }} shown</span>
    </div>

    <div class="filters" role="group" aria-label="Filter client tasks">
      @if (!isSelf()) {
      <div class="field"><label for="ct-bill">Payment</label>
        <select id="ct-bill" class="select" [ngModel]="billing()" (ngModelChange)="billing.set($event)">
          <option value="unpaid">Not paid (default)</option>
          <option value="not_invoiced">Not invoiced</option>
          <option value="draft">On a draft invoice</option>
          <option value="unpaid_only">Invoiced, unpaid</option>
          <option value="paid">Paid</option>
          <option value="all">All tasks</option>
        </select></div>
      }
      <div class="field"><label for="ct-status">Task status</label>
        <select id="ct-status" class="select" [ngModel]="status()" (ngModelChange)="status.set($event)">
          <option value="all">Any status</option><option value="done">Completed</option><option value="open">Not completed</option>
        </select></div>
      <div class="field"><label for="ct-proj">Project</label>
        <select id="ct-proj" class="select" [ngModel]="projectId()" (ngModelChange)="projectId.set($event)">
          <option value="">All projects</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select></div>
      <div class="field"><label for="ct-pri">Urgency</label>
        <select id="ct-pri" class="select" [ngModel]="priority()" (ngModelChange)="priority.set($event)">
          <option value="">Any</option>
          @for (p of priorities; track p) { <option [value]="p">{{ priorityLabels[p] }}</option> }
        </select></div>
      <div class="field"><label for="ct-from">Due from</label>
        <input id="ct-from" class="input" type="date" [ngModel]="dueFrom()" (ngModelChange)="dueFrom.set($event)" /></div>
      <div class="field"><label for="ct-to">Due to</label>
        <input id="ct-to" class="input" type="date" [ngModel]="dueTo()" (ngModelChange)="dueTo.set($event)" /></div>
      <div class="field grow"><label for="ct-q">Search tasks</label>
        <input id="ct-q" class="input" type="search" placeholder="Task name" [ngModel]="query()" (ngModelChange)="query.set($event)" /></div>
      @if (filtered()) { <button type="button" class="btn ghost sm reset" (click)="reset()">Reset filters</button> }
    </div>

    @if (rows().length === 0) {
      <fy-empty icon="listView" [title]="allRows().length ? 'No tasks match these filters' : 'No tasks for this client yet'"
                [message]="allRows().length ? 'Change a filter to see more tasks.' : 'Tasks assigned to this client appear here.'" />
    } @else {
      <div class="table-wrap">
        <table class="table" aria-label="Client tasks">
          <thead><tr>
            @if (!isSelf()) { <th scope="col"><input type="checkbox" aria-label="Select all tasks that can be invoiced" [checked]="allSelected()" [disabled]="!selectableIds().length" (change)="toggleAll()" /></th> }
            <th scope="col">Task</th><th scope="col">Project</th><th scope="col">Status</th><th scope="col">Due</th>
            <th scope="col">Urgency</th>@if (!isSelf()) { <th scope="col">Payment</th> }
          </tr></thead>
          <tbody>
            @for (r of rows(); track r.task.id) {
              <tr>
                @if (!isSelf()) {
                <td>
                  @if (r.invoiceable) {
                    <input type="checkbox" [attr.aria-label]="'Select ' + r.task.title + ' for invoicing'" [checked]="selected().has(r.task.id)" (change)="toggle(r.task.id)" />
                  }
                </td>
                }
                <td><a [routerLink]="['/tasks', r.task.id]">{{ r.task.title }}</a></td>
                <td class="muted">{{ r.projectName }}</td>
                <td><fy-status-chip [task]="r.task" /></td>
                <td class="mono">{{ r.task.dueDate ? due(r.task.dueDate) : '—' }}</td>
                <td>{{ priorityLabels[r.task.priority] }}</td>
                @if (!isSelf()) {
                <td>
                  <span class="chip" [class]="'chip ' + chip[r.billing]">{{ billingLabel[r.billing] }}</span>
                  @if (r.invoice) { <a class="small mono" style="margin-left:6px" [routerLink]="['/invoices', r.invoice.id]">{{ r.invoice.number || 'Draft' }}</a> }
                </td>
                }
              </tr>
            }
          </tbody>
        </table>
      </div>
    }

    @if (!isSelf()) {
    <div class="row">
      <span class="muted small">Only completed, billable tasks that are not invoiced yet can be selected.</span>
      <span class="spacer"></span>
      <button type="button" class="btn primary" [disabled]="selected().size === 0" (click)="invoiceSelected()">
        <fy-icon name="invoices" /> Create invoice from {{ selected().size }} {{ selected().size === 1 ? 'task' : 'tasks' }}
      </button>
    </div>
    } @else {
      <p class="muted small">Your own work is never billed.</p>
    }
  </section>`,
  styles: [`
    .filters { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: flex-end; }
    .filters .field { min-width: 140px; flex: 0 1 160px; }
    .filters .field.grow { flex: 1 1 180px; }
    .reset { margin-bottom: 4px; }
    @media (max-width: 700px) { .filters .field { flex: 1 1 45%; } }
  `],
})
export class ClientTasksComponent {
  private readonly store = inject(StoreService);
  private readonly actions = inject(InvoiceActionsService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  readonly clientId = input.required<string>();

  protected readonly priorities: Priority[] = ['urgent', 'high', 'medium', 'low'];
  protected readonly priorityLabels = PRIORITY_LABELS;
  protected readonly billingLabel = TASK_BILLING_LABEL;
  protected readonly chip = BILLING_CHIP;

  protected readonly client = computed(() => this.store.get('client', this.clientId()));
  protected readonly isSelf = computed(() => this.client()?.kind === 'self');
  protected readonly billing = signal<BillingFilter | 'unpaid_only'>('unpaid');
  /** The billing filter in effect (the self client has no billing: show every task). */
  private readonly billingFilter = computed(() => (this.isSelf() ? 'all' : this.billing()));
  protected readonly status = signal<StatusFilter>('all');
  protected readonly projectId = signal('');
  protected readonly priority = signal<Priority | ''>('');
  protected readonly dueFrom = signal('');
  protected readonly dueTo = signal('');
  protected readonly query = signal('');
  protected readonly selected = signal<Set<string>>(new Set());

  /** The client's tasks, from any project. */
  private readonly clientTasks = computed(() => this.store.list('task')().filter((t) => t.clientId === this.clientId() && t.status !== 'cancelled'));

  /** Projects that hold at least one task of this client (Project filter). */
  protected readonly projects = computed(() => {
    const ids = new Set(this.clientTasks().map((t) => t.projectId));
    return this.store.list('project')().filter((p) => ids.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  });

  protected readonly allRows = computed<Row[]>(() => {
    const projects = new Map(this.store.list('project')().map((p) => [p.id, p]));
    const client = this.client();
    const ctx = this.actions.billingContext();
    const idx = buildBillingIndex(this.store.list('invoice_line')(), this.store.list('invoice')());
    const entriesByTask = new Map<string, TimeEntry[]>();
    for (const e of this.store.list('time_entry')()) {
      if (!e.taskId) continue;
      const l = entriesByTask.get(e.taskId) ?? [];
      l.push(e);
      entriesByTask.set(e.taskId, l);
    }
    const rows: Row[] = [];
    for (const task of this.clientTasks()) {
      const project = projects.get(task.projectId);
      if (!project) continue;
      const entries = entriesByTask.get(task.id) ?? [];
      const billing = taskBillingStatus(task, project, entries, idx, client);
      const invoice = activeInvoiceFor(task.invoiceLineId, idx) ?? entries.map((e) => activeInvoiceFor(e.invoiceLineId, idx)).find((i) => !!i) ?? null;
      rows.push({
        task,
        projectName: project.name,
        billing,
        invoice,
        invoiceable: billing === 'not_invoiced' && !taskInvoiceBlocker(task, idx, ctx),
      });
    }
    return rows;
  });

  protected readonly rows = computed<Row[]>(() => {
    const b = this.billingFilter();
    const st = this.status();
    const pid = this.projectId();
    const pr = this.priority();
    const from = this.dueFrom();
    const to = this.dueTo();
    const q = this.query().trim().toLowerCase();
    return this.allRows()
      .filter((r) => {
        if (b === 'unpaid' && !isUnpaid(r.billing)) return false;
        if (b === 'unpaid_only' && r.billing !== 'unpaid') return false;
        if (b !== 'unpaid' && b !== 'unpaid_only' && b !== 'all' && r.billing !== b) return false;
        if (st === 'done' && r.task.status !== 'done') return false;
        if (st === 'open' && r.task.status === 'done') return false;
        if (pid && r.task.projectId !== pid) return false;
        if (pr && r.task.priority !== pr) return false;
        if (from && (!r.task.dueDate || r.task.dueDate < from)) return false;
        if (to && (!r.task.dueDate || r.task.dueDate > to)) return false;
        if (q && !r.task.title.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort(
        (a, c) =>
          Number(c.invoiceable) - Number(a.invoiceable) ||
          (a.task.dueDate ?? '9999').localeCompare(c.task.dueDate ?? '9999') ||
          PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[c.task.priority],
      );
  });

  protected readonly selectableIds = computed(() => this.rows().filter((r) => r.invoiceable).map((r) => r.task.id));
  protected readonly allSelected = computed(() => {
    const ids = this.selectableIds();
    return ids.length > 0 && ids.every((id) => this.selected().has(id));
  });
  protected readonly filtered = computed(
    () => this.billing() !== 'unpaid' || this.status() !== 'all' || !!this.projectId() || !!this.priority() || !!this.dueFrom() || !!this.dueTo() || !!this.query(),
  );

  protected due(d: string) {
    return formatDue(d);
  }

  protected toggle(id: string) {
    this.selected.update((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  protected toggleAll() {
    this.selected.set(this.allSelected() ? new Set() : new Set(this.selectableIds()));
  }

  protected reset() {
    this.billing.set('unpaid');
    this.status.set('all');
    this.projectId.set('');
    this.priority.set('');
    this.dueFrom.set('');
    this.dueTo.set('');
    this.query.set('');
  }

  protected invoiceSelected() {
    try {
      const created = this.actions.createFromTasks(this.clientId(), [...this.selected()]);
      this.selected.set(new Set());
      this.toast.success('Draft invoice created.');
      void this.router.navigate(['/invoices', created.id]);
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }
}
