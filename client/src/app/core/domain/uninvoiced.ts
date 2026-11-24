/** Finished, billable work that is not on any invoice yet, grouped by client (oldest first). */
import type { Client, CurrencyCode, Invoice, InvoiceLine, Project, Task, TimeEntry, UUID } from '../model/types';
import { minutesToHours } from './invoice';
import { computeInvoiceTotals, formatMoney, sumByCurrency } from './money';
import { activeInvoiceFor, buildBillingIndex, taskBillingStatus, taskInvoiceBlocker, taskLineRate } from './task-billing';

export interface UninvoicedInput {
  tasks: readonly Task[];
  clients: readonly Client[];
  projects: readonly Project[];
  entries: readonly TimeEntry[];
  lines: readonly InvoiceLine[];
  invoices: readonly Invoice[];
  /** Workspace currency for clients without one. */
  fallbackCurrency: CurrencyCode;
}

export interface UninvoicedGroup {
  client: Client;
  tasks: Task[];
  currency: CurrencyCode;
  /** Value at the client's or project's rate; null when no rate is set for any of the tasks. */
  estimate: string | null;
  /** Some tasks have no rate, so the estimate is a minimum. */
  partial: boolean;
  /** Earliest completion, YYYY-MM-DD ('' when unknown). */
  oldest: string;
}

export function uninvoicedWork(input: UninvoicedInput): UninvoicedGroup[] {
  const idx = buildBillingIndex(input.lines, input.invoices);
  const clients = new Map(input.clients.map((c) => [c.id, c]));
  const projects = new Map(input.projects.map((p) => [p.id, p]));
  const entriesByTask = new Map<UUID, TimeEntry[]>();
  for (const e of input.entries) {
    if (!e.taskId || e.deletedAt) continue;
    const l = entriesByTask.get(e.taskId);
    if (l) l.push(e);
    else entriesByTask.set(e.taskId, [e]);
  }
  const ctx = { clientOf: (t: Task) => clients.get(t.clientId ?? ''), projectOf: (t: Task) => projects.get(t.projectId) };
  const groups = new Map<UUID, Task[]>();
  for (const t of input.tasks) {
    if (t.archivedAt || taskInvoiceBlocker(t, idx, ctx)) continue;
    const client = ctx.clientOf(t)!;
    // Billed through its time entries ("Add billable time") counts as invoiced.
    if (taskBillingStatus(t, ctx.projectOf(t), entriesByTask.get(t.id) ?? [], idx, client) !== 'not_invoiced') continue;
    const l = groups.get(client.id);
    if (l) l.push(t);
    else groups.set(client.id, [t]);
  }
  const out: UninvoicedGroup[] = [];
  for (const [clientId, tasks] of groups) {
    const client = clients.get(clientId)!;
    const currency = client.defaultCurrency ?? input.fallbackCurrency;
    tasks.sort((a, b) => doneOn(a).localeCompare(doneOn(b)) || a.title.localeCompare(b.title));
    let priced = 0;
    const priceLines: { quantity: string; unitRate: string; discountPercent: string }[] = [];
    for (const t of tasks) {
      const rate = taskLineRate(client, projects.get(t.projectId), currency);
      if (Number(rate) <= 0) continue;
      const minutes = (entriesByTask.get(t.id) ?? [])
        .filter((e) => e.billable && !!e.endedAt && e.minutes > 0 && !activeInvoiceFor(e.invoiceLineId, idx))
        .reduce((s, e) => s + e.minutes, 0);
      const quantity = minutes > 0 ? minutesToHours(minutes) : t.estimateMinutes && t.estimateMinutes > 0 ? minutesToHours(t.estimateMinutes) : '1';
      priced++;
      priceLines.push({ quantity, unitRate: rate, discountPercent: '0' });
    }
    out.push({
      client,
      tasks,
      currency,
      estimate: priced ? computeInvoiceTotals(priceLines, { discountPercent: '0', taxRate: '0' }, []).subtotal : null,
      partial: priced < tasks.length,
      oldest: doneOn(tasks[0]),
    });
  }
  return out.sort((a, b) => a.oldest.localeCompare(b.oldest) || a.client.name.localeCompare(b.client.name));
}

function doneOn(t: Pick<Task, 'completedAt' | 'updatedAt'>): string {
  return (t.completedAt ?? t.updatedAt ?? '').slice(0, 10);
}

export function uninvoicedCount(groups: readonly UninvoicedGroup[]): number {
  return groups.reduce((n, g) => n + g.tasks.length, 0);
}

/** "3 finished tasks not invoiced: Acme (2), Karim (1)". */
export function uninvoicedSentence(groups: readonly UninvoicedGroup[], maxClients = 3): string {
  const n = uninvoicedCount(groups);
  if (!n) return '';
  const shown = groups.slice(0, maxClients).map((g) => `${g.client.name.replace(/^[~\s]+/, '')} (${g.tasks.length})`);
  const more = groups.length - shown.length;
  return `${n} finished ${n === 1 ? 'task' : 'tasks'} not invoiced: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Estimated value per currency, e.g. ["KES 16,250.00", "USD 662.50"]. */
export function uninvoicedTotals(groups: readonly UninvoicedGroup[]): string[] {
  const rows = groups.flatMap((g) => (g.estimate ? [{ currency: g.currency, amount: g.estimate }] : []));
  return (Object.entries(sumByCurrency(rows)) as [CurrencyCode, string][]).sort((a, b) => a[0].localeCompare(b[0])).map(([c, v]) => formatMoney(v, c));
}
