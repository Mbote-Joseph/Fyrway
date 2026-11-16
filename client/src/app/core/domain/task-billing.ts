/**
 * Billing completed tasks, and each task's billing status (for the client view).
 *
 * Rules
 * - Every task belongs to a client. A task is billable iff `task.billable` AND its
 *   client is not the self ("Me (personal)") client AND its project is not personal
 *   AND the project has billing enabled.
 * - A task can be invoiced once it is billable, `done` and not already on an active
 *   invoice line. Invoices are per client and may span projects.
 * - Quantity (hours) = its unbilled, finished, billable time entries; if none,
 *   its estimate; if no estimate, 1 unit. Unit rate = the client's hourly rate; else
 *   the project's hourly rate when the project currency equals the invoice currency;
 *   else "0" (editable on the draft).
 * - The task AND those time entries get `invoiceLineId` in the same transaction,
 *   so neither "Add completed tasks" nor "Add billable time" can bill them again.
 * - A line is inactive (the task is billable again) when the line is deleted or
 *   its invoice is void/deleted.
 */
import type { Client, CurrencyCode, Invoice, InvoiceLine, Payment, Project, Task, TimeEntry, UUID, ISODateTime } from '../model/types';
import { minutesToHours } from './invoice';

export type TaskBillingStatus = 'not_billable' | 'not_invoiced' | 'draft' | 'unpaid' | 'paid';

export const TASK_BILLING_LABEL: Record<TaskBillingStatus, string> = {
  not_billable: 'Not billable',
  not_invoiced: 'Not invoiced',
  draft: 'On a draft invoice',
  unpaid: 'Invoiced, unpaid',
  paid: 'Paid',
};

export interface BillingIndex {
  lineById: ReadonlyMap<UUID, InvoiceLine>;
  invoiceById: ReadonlyMap<UUID, Invoice>;
}

export function buildBillingIndex(lines: readonly InvoiceLine[], invoices: readonly Invoice[]): BillingIndex {
  return {
    lineById: new Map(lines.filter((l) => !l.deletedAt).map((l) => [l.id, l])),
    invoiceById: new Map(invoices.filter((i) => !i.deletedAt).map((i) => [i.id, i])),
  };
}

/** The invoice behind a line, or null when the line no longer bills anything. */
export function activeInvoiceFor(lineId: UUID | null | undefined, idx: BillingIndex): Invoice | null {
  if (!lineId) return null;
  const line = idx.lineById.get(lineId);
  if (!line) return null;
  const inv = idx.invoiceById.get(line.invoiceId);
  if (!inv || inv.status === 'void') return null;
  return inv;
}

export function isProjectBillable(p: Pick<Project, 'type' | 'billingEnabled'> | null | undefined): boolean {
  return !!p && p.type !== 'personal' && p.billingEnabled;
}

/** Whether a client can receive invoices (the self client never does). */
export function isClientBillable(c: Pick<Client, 'kind' | 'deletedAt'> | null | undefined): boolean {
  return !!c && !c.deletedAt && c.kind !== 'self';
}

/** task.billable AND client not self AND project not personal AND project billing enabled. */
export function isTaskBillable(
  task: Pick<Task, 'billable'>,
  client: Pick<Client, 'kind' | 'deletedAt'> | null | undefined,
  project: Pick<Project, 'type' | 'billingEnabled'> | null | undefined,
): boolean {
  return task.billable && isClientBillable(client) && isProjectBillable(project);
}

/**
 * Unit rate for a task line on an invoice: the client's hourly rate if set, else the
 * project's hourly rate when the project currency equals the invoice currency, else "0".
 */
export function taskLineRate(
  client: Pick<Client, 'hourlyRate'> | null | undefined,
  project: Pick<Project, 'hourlyRate' | 'currency'> | null | undefined,
  invoiceCurrency: CurrencyCode,
): string {
  if (client?.hourlyRate) return client.hourlyRate;
  if (project?.hourlyRate && project.currency === invoiceCurrency) return project.hourlyRate;
  return '0';
}

/**
 * Billing status of a task: considers the task's own line and any of its
 * time entries billed by time. Least-advanced state wins (draft < unpaid < paid).
 */
export function taskBillingStatus(
  task: Pick<Task, 'id' | 'billable' | 'invoiceLineId'>,
  project: Pick<Project, 'type' | 'billingEnabled'> | null | undefined,
  entries: readonly Pick<TimeEntry, 'taskId' | 'invoiceLineId' | 'deletedAt'>[],
  idx: BillingIndex,
  client: Pick<Client, 'kind' | 'deletedAt'> | null | undefined,
): TaskBillingStatus {
  const lineIds = [task.invoiceLineId, ...entries.filter((e) => e.taskId === task.id && !e.deletedAt).map((e) => e.invoiceLineId)];
  const invoices = lineIds.map((l) => activeInvoiceFor(l, idx)).filter((i): i is Invoice => !!i);
  if (!invoices.length) return isTaskBillable(task, client, project) ? 'not_invoiced' : 'not_billable';
  if (invoices.some((i) => i.status === 'draft')) return 'draft';
  if (invoices.some((i) => i.status !== 'paid')) return 'unpaid';
  return 'paid';
}

/** "Not paid" = everything still owed or not yet invoiced (the default client filter). */
export function isUnpaid(s: TaskBillingStatus): boolean {
  return s === 'not_invoiced' || s === 'draft' || s === 'unpaid';
}

export interface BuildFromTasksInput {
  tasks: readonly Task[];
  entries: readonly TimeEntry[];
  /** Fixed unit rate for every line (decimal string). Null → 0, editable on the draft. Ignored when `rateFor` is given. */
  rate?: string | null | undefined;
  /** Per-task unit rate (e.g. `taskLineRate(client, project, currency)`). */
  rateFor?: (task: Task) => string;
  /** Billing context; when given, tasks that are not billable for their client/project are skipped. */
  context?: TaskBillingContext;
  invoiceId: UUID;
  workspaceId: UUID;
  existingLines: readonly InvoiceLine[];
  index: BillingIndex;
  now: ISODateTime;
  newId: () => UUID;
}

export interface BuiltTaskLines {
  lines: InvoiceLine[];
  taskPatches: { id: UUID; patch: Pick<Task, 'invoiceLineId' | 'updatedAt'> }[];
  entryPatches: { id: UUID; patch: Pick<TimeEntry, 'invoiceLineId' | 'updatedAt'> }[];
  skipped: { id: UUID; reason: string }[];
}

export interface TaskBillingContext {
  clientOf: (task: Task) => Pick<Client, 'kind' | 'deletedAt'> | null | undefined;
  projectOf: (task: Task) => Pick<Project, 'type' | 'billingEnabled'> | null | undefined;
}

/** Why a task can't be added (null = it can). With a context, also checks client and project billability. */
export function taskInvoiceBlocker(task: Task, idx: BillingIndex, ctx?: TaskBillingContext): string | null {
  if (task.deletedAt) return 'deleted';
  if (task.status !== 'done') return 'not completed';
  if (!task.billable) return 'not billable';
  if (ctx) {
    const client = ctx.clientOf(task);
    if (client?.kind === 'self') return 'own work (Me) is never billed';
    if (!isClientBillable(client)) return 'no client';
    if (!isProjectBillable(ctx.projectOf(task))) return 'project not billable';
  }
  if (activeInvoiceFor(task.invoiceLineId, idx)) return 'already invoiced';
  return null;
}

export interface ClientInvoiceableInput {
  tasks: readonly Task[];
  clientId: UUID;
  index: BillingIndex;
  context: TaskBillingContext;
  /** Restrict to one project ("Only this project"). */
  projectId?: UUID | null;
}

/**
 * Completed, billable, not-yet-invoiced tasks of one client across all projects
 * (optionally only one project), newest completion first.
 */
export function invoiceableTasksForClient(input: ClientInvoiceableInput): Task[] {
  return input.tasks
    .filter(
      (t) =>
        t.clientId === input.clientId &&
        (!input.projectId || t.projectId === input.projectId) &&
        !taskInvoiceBlocker(t, input.index, input.context),
    )
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '') || a.title.localeCompare(b.title));
}

export function buildLinesFromTasks(input: BuildFromTasksInput): BuiltTaskLines {
  const skipped: { id: UUID; reason: string }[] = [];
  const lines: InvoiceLine[] = [];
  const taskPatches: BuiltTaskLines['taskPatches'] = [];
  const entryPatches: BuiltTaskLines['entryPatches'] = [];
  let order = input.existingLines.reduce((m, l) => (l.deletedAt ? m : Math.max(m, l.order)), -1) + 1;
  const tasks = [...input.tasks].sort((a, b) => (a.completedAt ?? '').localeCompare(b.completedAt ?? '') || a.title.localeCompare(b.title));
  for (const task of tasks) {
    const blocker = taskInvoiceBlocker(task, input.index, input.context);
    if (blocker) {
      skipped.push({ id: task.id, reason: blocker });
      continue;
    }
    const entries = input.entries.filter(
      (e) => e.taskId === task.id && !e.deletedAt && e.billable && !!e.endedAt && e.minutes > 0 && !activeInvoiceFor(e.invoiceLineId, input.index),
    );
    const minutes = entries.reduce((s, e) => s + e.minutes, 0);
    const quantity = minutes > 0 ? minutesToHours(minutes) : task.estimateMinutes && task.estimateMinutes > 0 ? minutesToHours(task.estimateMinutes) : '1';
    const basis = minutes > 0 ? '' : task.estimateMinutes && task.estimateMinutes > 0 ? ' (estimate)' : '';
    const id = input.newId();
    lines.push({
      id,
      workspaceId: input.workspaceId,
      createdAt: input.now,
      updatedAt: input.now,
      version: 0,
      deletedAt: null,
      invoiceId: input.invoiceId,
      description: `${task.title}${basis}`,
      quantity,
      unitRate: (input.rateFor ? input.rateFor(task) : input.rate) || '0',
      discountPercent: '0',
      order: order++,
      sourceType: 'task',
      sourceIds: [task.id],
    });
    taskPatches.push({ id: task.id, patch: { invoiceLineId: id, updatedAt: input.now } });
    for (const e of entries) entryPatches.push({ id: e.id, patch: { invoiceLineId: id, updatedAt: input.now } });
  }
  return { lines, taskPatches, entryPatches, skipped };
}

/** Payments are not needed for status (stored invoice status reflects them); kept for callers' convenience. */
export type { Payment };
