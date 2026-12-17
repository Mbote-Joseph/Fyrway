import { Injectable, inject } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import {
  BillingError,
  addDays,
  buildLinesFromMilestones,
  buildLinesFromTime,
  canBillProject,
  canPerform,
  issueLocally,
  recordPayment,
  releasedSources,
  voidInvoice,
} from '../../core/domain/invoice';
import type { Invoice, InvoiceLine, InvoiceRepeat, Payment, Project, Task } from '../../core/model/types';
import { buildLinesFromExpenses } from '../../core/domain/expense';
import {
  TaskBillingContext,
  buildBillingIndex,
  buildLinesFromTasks,
  invoiceableTasksForClient,
  taskLineRate,
} from '../../core/domain/task-billing';
import { SyncService } from '../../core/services/sync.service';
import { localToday } from '../../shared/util/format';
import { safeTotals } from './billing-util';

/** User-facing billing failure (message is shown as-is). */
export class BillingActionError extends Error {}

/**
 * All invoice mutations go through here so the anti-duplication and
 * numbering rules are applied atomically (one store.transaction each).
 * Local-only workspaces: this device is the numbering authority.
 * Synced workspaces: issue/payment/void are server commands (SyncService).
 */
@Injectable({ providedIn: 'root' })
export class InvoiceActionsService {
  private readonly store = inject(StoreService);
  private readonly sync = inject(SyncService);

  isSynced(): boolean {
    return this.store.workspace()?.mode === 'synced';
  }

  linesOf(invoiceId: string): InvoiceLine[] {
    return this.store
      .list('invoice_line')()
      .filter((l) => l.invoiceId === invoiceId)
      .sort((a, b) => a.order - b.order);
  }

  /** Payment methods offered on a draft (copies of the saved methods, in saved order). */
  setPaymentMethods(inv: Invoice, ids: readonly string[]) {
    this.assertEditable(inv);
    const saved = this.store.workspace()?.issuer.paymentMethods ?? [];
    const chosen = saved.filter((m) => ids.includes(m.id)).map(({ id, label, details }) => ({ id, label, details }));
    // Keep copies of methods that were deleted from settings but are still selected.
    const orphans = (inv.paymentMethods ?? []).filter((m) => ids.includes(m.id) && !saved.some((s) => s.id === m.id));
    this.store.update('invoice', inv.id, { paymentMethods: [...chosen, ...orphans] });
  }

  paymentsOf(invoiceId: string): Payment[] {
    return this.store.list('payment')().filter((p) => p.invoiceId === invoiceId);
  }

  /** Projects that may be invoiced: billing-enabled, never personal. */
  billableProjects(): Project[] {
    return this.store
      .list('project')()
      .filter((p) => canBillProject(p).ok)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  createDraft(opts: { clientId: string; projectId?: string | null }): Invoice {
    const ws = this.store.workspace();
    if (!ws) throw new BillingActionError('Workspace is not ready.');
    const client = this.store.get('client', opts.clientId);
    if (!client || client.deletedAt) throw new BillingActionError('Choose a client for this invoice.');
    if (client.kind === 'self') throw new BillingActionError('Your own work ("Me (personal)") is never invoiced. Choose a client.');
    const project = opts.projectId ? this.store.get('project', opts.projectId) : null;
    if (opts.projectId && (!project || project.deletedAt)) throw new BillingActionError('That project no longer exists.');
    const verdict = canBillProject(project);
    if (!verdict.ok) throw new BillingActionError(verdict.reason ?? 'This project cannot be billed.');
    const today = localToday();
    return this.store.create('invoice', {
      clientId: client.id,
      projectId: project?.id ?? null,
      number: null,
      // Invoices are per client: currency defaults to the client's currency.
      currency: client.defaultCurrency ?? project?.currency ?? ws.issuer.defaultCurrency,
      status: 'draft',
      issueDate: today,
      dueDate: addDays(today, ws.issuer.defaultPaymentTermsDays ?? 14),
      discountPercent: '0',
      taxRate: ws.issuer.defaultTaxRate || '0',
      taxLabel: ws.issuer.defaultTaxLabel || 'Tax',
      notes: '',
      paymentInstructions: ws.issuer.paymentInstructions ?? '',
      paymentMethods: (ws.issuer.paymentMethods ?? []).filter((m) => m.isDefault).map(({ id, label, details }) => ({ id, label, details })),
      attention: null,
      issueKey: null,
      issuePending: false,
    });
  }

  private assertEditable(inv: Invoice) {
    const v = canPerform(inv, safeTotals(inv, [], []), 'edit');
    if (!v.ok) throw new BillingActionError(v.reason ?? 'Invoice is locked.');
    if (inv.issuePending) throw new BillingActionError('Issue is pending sync; this draft is locked until the server responds.');
  }

  updateInvoice(inv: Invoice, patch: Partial<Invoice>) {
    this.assertEditable(inv);
    this.store.update('invoice', inv.id, patch);
  }

  /** A manual item: title, price and discount (quantity is always 1). */
  addManualLine(inv: Invoice, item: { description?: string; unitRate?: string; discountPercent?: string } = {}): InvoiceLine {
    this.assertEditable(inv);
    const lines = this.linesOf(inv.id);
    return this.store.create('invoice_line', {
      invoiceId: inv.id,
      description: item.description?.trim() ?? '',
      quantity: '1',
      unitRate: item.unitRate?.trim() || '0',
      discountPercent: item.discountPercent?.trim() || '0',
      order: lines.reduce((m, l) => Math.max(m, l.order), -1) + 1,
      sourceType: 'manual',
      sourceIds: [],
    });
  }

  updateLine(inv: Invoice, line: InvoiceLine, patch: Partial<InvoiceLine>) {
    this.assertEditable(inv);
    this.store.update('invoice_line', line.id, patch);
  }

  moveLine(inv: Invoice, line: InvoiceLine, dir: -1 | 1) {
    this.assertEditable(inv);
    const lines = this.linesOf(inv.id);
    const i = lines.findIndex((l) => l.id === line.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= lines.length) return;
    const other = lines[j];
    this.store.transaction(() => {
      // Normalize to positions first so equal orders still swap.
      this.store.update('invoice_line', line.id, { order: j });
      this.store.update('invoice_line', other.id, { order: i });
      lines.forEach((l, k) => {
        if (k !== i && k !== j && l.order !== k) this.store.update('invoice_line', l.id, { order: k });
      });
    });
  }

  /** Remove a draft line and release its billed sources in the same transaction. */
  removeLine(inv: Invoice, line: InvoiceLine) {
    this.assertEditable(inv);
    this.store.transaction(() => {
      this.releaseSources(line);
      this.store.remove('invoice_line', line.id);
    });
  }

  private releaseSources(line: InvoiceLine) {
    const rel = releasedSources(line);
    if (!rel) return;
    if (rel.type === 'task') {
      for (const id of rel.ids) {
        const t = this.store.get('task', id);
        if (t && t.invoiceLineId === line.id) this.store.update('task', id, { invoiceLineId: null });
      }
      for (const e of this.store.list('time_entry')()) if (e.invoiceLineId === line.id) this.store.update('time_entry', e.id, { invoiceLineId: null });
      return;
    }
    if (rel.type === 'expense') {
      for (const id of rel.ids) {
        const x = this.store.get('expense', id);
        if (x && x.invoiceLineId === line.id) this.store.update('expense', id, { invoiceLineId: null });
      }
      return;
    }
    for (const id of rel.ids) {
      if (rel.type === 'time') {
        const e = this.store.get('time_entry', id);
        if (e && e.invoiceLineId === line.id) this.store.update('time_entry', id, { invoiceLineId: null });
      } else {
        const n = this.store.get('wbs_node', id);
        if (n && n.invoiceLineId === line.id) this.store.update('wbs_node', id, { invoiceLineId: null });
      }
    }
  }

  private projectFor(inv: Invoice): Project {
    const project = inv.projectId ? this.store.get('project', inv.projectId) : null;
    if (!project) throw new BillingActionError('Link this invoice to a project to add its time or milestones.');
    const v = canBillProject(project);
    if (!v.ok) throw new BillingActionError(v.reason ?? 'This project cannot be billed.');
    if (project.currency !== inv.currency)
      throw new BillingActionError(`Project currency is ${project.currency}; change the invoice currency to ${project.currency} first.`);
    return project;
  }

  /** Unbilled, billable, finished time → lines; entries marked billed atomically. Returns lines added. */
  addFromTime(inv: Invoice): number {
    this.assertEditable(inv);
    const project = this.projectFor(inv);
    if (!project.hourlyRate) throw new BillingActionError('Set an hourly rate on the project before adding time.');
    const entries = this.store.list('time_entry')().filter((e) => e.projectId === project.id);
    const taskTitles: Record<string, string> = {};
    for (const t of this.store.list('task')()) if (t.projectId === project.id) taskTitles[t.id] = t.title;
    return this.store.transaction(() => {
      const now = nowIso();
      const built = buildLinesFromTime({
        entries,
        taskTitles,
        rate: project.hourlyRate!,
        invoiceId: inv.id,
        workspaceId: inv.workspaceId,
        existingLines: this.store.list('invoice_line')(),
        now,
        newId,
      });
      for (const l of built.lines) this.store.create('invoice_line', l);
      for (const p of built.patches) this.store.update('time_entry', p.id, p.patch);
      return built.lines.length;
    });
  }

  /** Billable expenses not invoiced yet for this invoice's client (and project), in its currency. */
  addFromExpenses(inv: Invoice): number {
    this.assertEditable(inv);
    const expenses = this.store
      .list('expense')()
      .filter((x) => x.clientId === inv.clientId || (!x.clientId && !!inv.projectId && x.projectId === inv.projectId))
      .filter((x) => !inv.projectId || !x.projectId || x.projectId === inv.projectId);
    return this.store.transaction(() => {
      const lines = this.linesOf(inv.id);
      const built = buildLinesFromExpenses({
        expenses,
        invoiceId: inv.id,
        workspaceId: inv.workspaceId,
        currency: inv.currency,
        existingLines: this.store.list('invoice_line')(),
        startOrder: lines.reduce((m, l) => Math.max(m, l.order), -1) + 1,
        now: nowIso(),
        newId,
      });
      for (const l of built.lines) this.store.create('invoice_line', l);
      for (const p of built.patches) this.store.update('expense', p.id, p.patch);
      return built.lines.length;
    });
  }

  /** Repeat schedule: allowed on drafts and issued invoices (not void); it never changes the amounts. */
  setRepeat(inv: Invoice, repeat: InvoiceRepeat | null) {
    if (inv.status === 'void') throw new BillingActionError('A voided invoice cannot repeat.');
    this.store.update('invoice', inv.id, { repeat });
  }

  billingIndex() {
    return buildBillingIndex(this.store.list('invoice_line')(), this.store.list('invoice')());
  }

  /** Client + project lookups used by the task billing rules. */
  billingContext(): TaskBillingContext {
    return {
      clientOf: (t) => this.store.get('client', t.clientId),
      projectOf: (t) => this.store.get('project', t.projectId),
    };
  }

  /**
   * Completed, billable, not-yet-invoiced tasks of a client across all projects
   * (`projectId` → only that project). Self-client tasks are never returned.
   */
  invoiceableTasks(clientId: string | null | undefined, projectId?: string | null): Task[] {
    if (!clientId) return [];
    return invoiceableTasksForClient({
      tasks: this.store.list('task')(),
      clientId,
      projectId: projectId ?? null,
      index: this.billingIndex(),
      context: this.billingContext(),
    });
  }

  /**
   * Completed tasks of the invoice's client → lines (hours from logged time, else estimate, else 1).
   * Rate: client rate, else the project rate when currencies match, else 0. Task + its time marked billed atomically.
   */
  addFromTasks(inv: Invoice, taskIds: string[]): number {
    this.assertEditable(inv);
    const client = this.store.get('client', inv.clientId);
    if (!client || client.deletedAt) throw new BillingActionError('The invoice client no longer exists.');
    if (client.kind === 'self') throw new BillingActionError('Your own work ("Me (personal)") is never invoiced.');
    const wanted = new Set(taskIds);
    const tasks = this.store.list('task')().filter((t) => wanted.has(t.id) && t.clientId === client.id);
    const projectIds = new Set(tasks.map((t) => t.projectId));
    return this.store.transaction(() => {
      const built = buildLinesFromTasks({
        tasks,
        entries: this.store.list('time_entry')().filter((e) => projectIds.has(e.projectId)),
        rateFor: (t) => taskLineRate(client, this.store.get('project', t.projectId), inv.currency),
        context: this.billingContext(),
        invoiceId: inv.id,
        workspaceId: inv.workspaceId,
        existingLines: this.linesOf(inv.id),
        index: this.billingIndex(),
        now: nowIso(),
        newId,
      });
      for (const l of built.lines) this.store.create('invoice_line', l);
      for (const p of built.taskPatches) this.store.update('task', p.id, p.patch);
      for (const p of built.entryPatches) this.store.update('time_entry', p.id, p.patch);
      return built.lines.length;
    });
  }

  /**
   * From a client's task list: ONE draft invoice for that client, across projects.
   * `projectId` is set only when every task shares one project.
   */
  createFromTasks(clientId: string, taskIds: string[]): Invoice {
    const eligible = new Set(this.invoiceableTasks(clientId).map((t) => t.id));
    const ids = taskIds.filter((id) => eligible.has(id));
    if (!ids.length) throw new BillingActionError('None of the selected tasks can be invoiced (they must be completed, billable and not already invoiced).');
    const projects = new Set(ids.map((id) => this.store.get('task', id)!.projectId));
    const projectId = projects.size === 1 ? [...projects][0] : null;
    const created = this.store.transaction(() => {
      const inv = this.createDraft({ clientId, projectId });
      if (this.addFromTasks(inv, ids) > 0) return inv;
      this.store.remove('invoice', inv.id);
      return null;
    });
    if (!created) throw new BillingActionError('None of the selected tasks can be invoiced.');
    return created;
  }

  addFromMilestones(inv: Invoice): number {
    this.assertEditable(inv);
    const project = this.projectFor(inv);
    const nodes = this.store.list('wbs_node')().filter((n) => n.projectId === project.id);
    return this.store.transaction(() => {
      const built = buildLinesFromMilestones({
        nodes,
        invoiceId: inv.id,
        workspaceId: inv.workspaceId,
        existingLines: this.store.list('invoice_line')(),
        now: nowIso(),
        newId,
      });
      for (const l of built.lines) this.store.create('invoice_line', l);
      for (const p of built.patches) this.store.update('wbs_node', p.id, p.patch);
      return built.lines.length;
    });
  }

  /** Issue: local → this device's series; synced → server command (idempotent key persisted first). */
  async issue(invId: string): Promise<{ status: 'issued' | 'pending'; number?: string }> {
    const inv = this.store.get('invoice', invId);
    if (!inv) throw new BillingActionError('Invoice not found.');
    const project = inv.projectId ? this.store.get('project', inv.projectId) : null;
    const lines = this.linesOf(inv.id);
    const pre = canPerform(inv, safeTotals(inv, lines, []), 'issue', {
      project,
      lineCount: lines.length,
      client: this.store.get('client', inv.clientId),
    });
    if (!pre.ok) throw new BillingActionError(pre.reason ?? 'Cannot issue this invoice.');
    const issueKey = inv.issueKey ?? newId();
    if (this.isSynced()) {
      if (!inv.issueKey) this.store.update('invoice', inv.id, { issueKey });
      await this.store.flush();
      return this.sync.issueInvoice(inv.id);
    }
    const client = this.store.get('client', inv.clientId);
    if (!client) throw new BillingActionError('The invoice client no longer exists.');
    try {
      return this.store.transaction(() => {
        // Read the counter inside the transaction (serialized: JS is single-threaded here).
        const ws = this.store.workspace()!;
        const res = issueLocally({
          invoice: this.store.get('invoice', inv.id)!,
          lines,
          client,
          workspace: ws,
          project,
          today: localToday(),
          now: nowIso(),
          idempotencyKey: issueKey,
        });
        if (!res.noop) {
          this.store.update('invoice', inv.id, res.invoicePatch);
          this.store.update('workspace', ws.id, res.workspacePatch);
          this.store.logEvent('invoice', inv.id, 'invoice_issued', {
            message: res.number,
            projectId: inv.projectId ?? null,
            to: 'issued',
            meta: { total: res.invoicePatch.totalsSnapshot?.total, currency: inv.currency },
          });
        }
        return { status: 'issued' as const, number: res.number };
      });
    } catch (e) {
      if (e instanceof BillingError) throw new BillingActionError(e.message);
      throw e;
    }
  }

  async recordPayment(invId: string, p: { amount: string; date: string; reference: string; paymentKey: string }): Promise<void> {
    const inv = this.store.get('invoice', invId);
    if (!inv) throw new BillingActionError('Invoice not found.');
    const payments = this.paymentsOf(inv.id);
    const totals = safeTotals(inv, this.linesOf(inv.id), payments);
    const amount = p.amount.trim();
    const v = canPerform(inv, totals, 'record_payment', { amount });
    if (!v.ok) {
      // A retry of an already-recorded payment is not an error.
      if (payments.some((x) => x.paymentKey === p.paymentKey)) return;
      throw new BillingActionError(v.reason ?? 'Payment not allowed.');
    }
    if (this.isSynced()) {
      await this.sync.recordPayment(inv.id, { id: newId(), amount, date: p.date, reference: p.reference, paymentKey: p.paymentKey });
      return;
    }
    try {
      this.store.transaction(() => {
        const res = recordPayment({
          invoice: inv,
          totals,
          existingPayments: payments,
          amount,
          date: p.date,
          reference: p.reference,
          paymentKey: p.paymentKey,
          now: nowIso(),
          newId,
        });
        if (res.noop) return;
        this.store.create('payment', res.payment);
        this.store.update('invoice', inv.id, res.statusPatch);
        this.store.logEvent('invoice', inv.id, 'payment_recorded', {
          message: `${inv.currency} ${res.payment.amount}${p.reference ? ' · ' + p.reference : ''}`,
          projectId: inv.projectId ?? null,
          from: inv.status,
          to: res.statusPatch.status ?? inv.status,
          meta: { amount: res.payment.amount, balance: res.totals.balance },
        });
      });
    } catch (e) {
      if (e instanceof BillingError) throw new BillingActionError(e.message);
      throw e;
    }
  }

  async void(invId: string, reason: string): Promise<void> {
    const inv = this.store.get('invoice', invId);
    if (!inv) throw new BillingActionError('Invoice not found.');
    const totals = safeTotals(inv, this.linesOf(inv.id), this.paymentsOf(inv.id));
    const v = canPerform(inv, totals, 'void');
    if (!v.ok) throw new BillingActionError(v.reason ?? 'Cannot void.');
    if (this.isSynced()) {
      await this.sync.voidInvoice(inv.id, reason);
      return;
    }
    this.store.transaction(() => {
      this.store.update('invoice', inv.id, voidInvoice(inv, totals, reason, nowIso()));
      this.store.logEvent('invoice', inv.id, 'status_changed', {
        from: inv.status,
        to: 'void',
        message: `${inv.number ?? 'Invoice'} voided${reason ? ': ' + reason : ''}`,
        projectId: inv.projectId ?? null,
      });
    });
  }

  /** Delete a draft: release all billed sources, trash lines and the invoice atomically. */
  deleteDraft(invId: string) {
    const inv = this.store.get('invoice', invId);
    if (!inv) return;
    const v = canPerform(inv, safeTotals(inv, [], []), 'delete');
    if (!v.ok) throw new BillingActionError(v.reason ?? 'Cannot delete.');
    this.store.transaction(() => {
      for (const l of this.linesOf(inv.id)) {
        this.releaseSources(l);
        this.store.remove('invoice_line', l.id);
      }
      this.store.remove('invoice', inv.id);
    });
  }
}
