import { describe, expect, it } from 'vitest';
import type { Client, Invoice, InvoiceLine } from '../model/types';
import { makeProject, makeTask, makeTimeEntry } from './planning-fixtures';
import {
  buildBillingIndex, buildLinesFromTasks, invoiceableTasksForClient, isTaskBillable, isUnpaid, taskBillingStatus, taskInvoiceBlocker, taskLineRate,
} from './task-billing';

let seq = 0;
const newId = () => `id-${++seq}`;
const now = '2026-11-16T10:00:00.000Z';

function inv(over: Partial<Invoice>): Invoice {
  return {
    id: 'inv1', workspaceId: 'w', createdAt: now, updatedAt: now, version: 0, deletedAt: null, clientId: 'c', projectId: 'p',
    currency: 'USD', status: 'draft', discountPercent: '0', taxRate: '0', taxLabel: 'Tax', notes: '', paymentInstructions: '', ...over,
  };
}
function client(over: Partial<Client>): Client {
  return { id: 'c', workspaceId: 'w', createdAt: now, updatedAt: now, version: 0, deletedAt: null, name: 'Acme', kind: 'individual', defaultCurrency: 'USD', ...over };
}
function line(over: Partial<InvoiceLine>): InvoiceLine {
  return {
    id: 'l1', workspaceId: 'w', createdAt: now, updatedAt: now, version: 0, deletedAt: null, invoiceId: 'inv1', description: 'x',
    quantity: '1', unitRate: '10', discountPercent: '0', order: 0, sourceType: 'task', sourceIds: [], ...over,
  };
}

describe('buildLinesFromTasks', () => {
  const project = makeProject({ type: 'freelance', billingEnabled: true });
  const empty = buildBillingIndex([], []);

  it('prices completed tasks from logged time, then estimate, then 1 unit, and marks task + entries billed', () => {
    const tLogged = makeTask({ id: 't1', title: 'Logo', status: 'done', billable: true, projectId: project.id });
    const tEst = makeTask({ id: 't2', title: 'Copy', status: 'done', billable: true, estimateMinutes: 90, projectId: project.id });
    const tNone = makeTask({ id: 't3', title: 'Call', status: 'done', billable: true, projectId: project.id });
    const open = makeTask({ id: 't4', title: 'Open', status: 'in_progress', billable: true });
    const e1 = makeTimeEntry({ id: 'e1', taskId: 't1', minutes: 75, endedAt: now, billable: true });
    const r = buildLinesFromTasks({
      tasks: [tLogged, tEst, tNone, open], entries: [e1], rate: '80.00', invoiceId: 'inv1', workspaceId: 'w',
      existingLines: [], index: empty, now, newId,
    });
    expect(r.lines.map((l) => [l.description, l.quantity, l.unitRate, l.sourceType])).toEqual(
      expect.arrayContaining([['Logo', '1.250', '80.00', 'task'], ['Copy (estimate)', '1.500', '80.00', 'task'], ['Call', '1', '80.00', 'task']]),
    );
    expect(r.taskPatches.map((p) => p.id).sort()).toEqual(['t1', 't2', 't3']);
    expect(r.entryPatches.map((p) => p.id)).toEqual(['e1']);
    expect(r.skipped).toEqual([{ id: 't4', reason: 'not completed' }]);
  });

  it('never bills a task twice, but allows it again after the invoice is voided', () => {
    const t = makeTask({ id: 't1', status: 'done', billable: true, invoiceLineId: 'l1' });
    const live = buildBillingIndex([line({ id: 'l1' })], [inv({ status: 'issued' })]);
    expect(buildLinesFromTasks({ tasks: [t], entries: [], rate: '1', invoiceId: 'inv2', workspaceId: 'w', existingLines: [], index: live, now, newId }).lines).toHaveLength(0);
    const voided = buildBillingIndex([line({ id: 'l1' })], [inv({ status: 'void' })]);
    expect(buildLinesFromTasks({ tasks: [t], entries: [], rate: '1', invoiceId: 'inv2', workspaceId: 'w', existingLines: [], index: voided, now, newId }).lines).toHaveLength(1);
  });
});

describe('taskBillingStatus', () => {
  const billable = makeProject({ type: 'freelance', billingEnabled: true });
  const personal = makeProject({ type: 'personal', billingEnabled: false });
  const t = makeTask({ id: 't1', billable: true, invoiceLineId: 'l1' });
  const acme = client({});

  it('reports not invoiced / draft / unpaid / paid from the linked invoice', () => {
    const idx = (status: Invoice['status']) => buildBillingIndex([line({ id: 'l1' })], [inv({ status })]);
    expect(taskBillingStatus({ ...t, invoiceLineId: null }, billable, [], buildBillingIndex([], []), acme)).toBe('not_invoiced');
    expect(taskBillingStatus(t, billable, [], idx('draft'), acme)).toBe('draft');
    expect(taskBillingStatus(t, billable, [], idx('issued'), acme)).toBe('unpaid');
    expect(taskBillingStatus(t, billable, [], idx('partially_paid'), acme)).toBe('unpaid');
    expect(taskBillingStatus(t, billable, [], idx('paid'), acme)).toBe('paid');
    expect(taskBillingStatus(t, billable, [], idx('void'), acme)).toBe('not_invoiced');
    expect(taskBillingStatus({ ...t, invoiceLineId: null }, personal, [], buildBillingIndex([], []), acme)).toBe('not_billable');
  });

  it('counts time billed separately and treats paid as settled', () => {
    const idx = buildBillingIndex([line({ id: 'lt', sourceType: 'time' })], [inv({ status: 'issued' })]);
    const entry = makeTimeEntry({ taskId: 't1', invoiceLineId: 'lt' });
    expect(taskBillingStatus({ ...t, invoiceLineId: null }, billable, [entry], idx, acme)).toBe('unpaid');
    expect(isUnpaid('paid')).toBe(false);
    expect(isUnpaid('not_invoiced') && isUnpaid('draft') && isUnpaid('unpaid')).toBe(true);
  });
});

describe('billing with clients', () => {
  const billable = makeProject({ id: 'p1', type: 'freelance', billingEnabled: true, currency: 'USD', hourlyRate: '50.00' });
  const other = makeProject({ id: 'p2', type: 'freelance', billingEnabled: true, currency: 'KES', hourlyRate: '5000' });
  const personal = makeProject({ id: 'p3', type: 'personal', billingEnabled: false });
  const group = client({ id: 'g', kind: 'group', name: 'Studio', hourlyRate: null });
  const me = client({ id: 'me', kind: 'self', name: 'Me (personal)' });
  const solo = client({ id: 's', name: 'Ana', hourlyRate: '90.00' });
  const clients = new Map([group, me, solo].map((c) => [c.id, c]));
  const projects = new Map([billable, other, personal].map((p) => [p.id, p]));
  const context = { clientOf: (t: { clientId?: string | null }) => clients.get(t.clientId ?? ''), projectOf: (t: { projectId: string }) => projects.get(t.projectId) };
  const empty = buildBillingIndex([], []);

  it('never bills the self client, personal projects or non-billable tasks', () => {
    expect(isTaskBillable({ billable: true }, group, billable)).toBe(true);
    expect(isTaskBillable({ billable: true }, me, billable)).toBe(false);
    expect(isTaskBillable({ billable: true }, group, personal)).toBe(false);
    expect(isTaskBillable({ billable: false }, group, billable)).toBe(false);
    expect(isTaskBillable({ billable: true }, undefined, billable)).toBe(false);
    const mine = makeTask({ id: 'm1', clientId: 'me', projectId: 'p1', status: 'done', billable: true });
    expect(taskBillingStatus(mine, billable, [], empty, me)).toBe('not_billable');
    expect(taskInvoiceBlocker(mine, empty, context)).toMatch(/never billed/);
  });

  it('prefers the client rate, then the project rate in the same currency, else 0', () => {
    expect(taskLineRate(solo, billable, 'USD')).toBe('90.00');
    expect(taskLineRate(group, billable, 'USD')).toBe('50.00');
    expect(taskLineRate(group, other, 'USD')).toBe('0');
    expect(taskLineRate(null, null, 'USD')).toBe('0');
  });

  it("picks one client's completed tasks across projects and prices each line", () => {
    const tasks = [
      makeTask({ id: 'a', title: 'A', clientId: 'g', projectId: 'p1', status: 'done', billable: true }),
      makeTask({ id: 'b', title: 'B', clientId: 'g', projectId: 'p2', status: 'done', billable: true }),
      makeTask({ id: 'c', title: 'C', clientId: 's', projectId: 'p1', status: 'done', billable: true }),
      makeTask({ id: 'd', title: 'D', clientId: 'g', projectId: 'p1', status: 'in_progress', billable: true }),
      makeTask({ id: 'e', title: 'E', clientId: 'g', projectId: 'p3', status: 'done', billable: true }),
      makeTask({ id: 'f', title: 'F', clientId: 'me', projectId: 'p1', status: 'done', billable: true }),
    ];
    const picked = invoiceableTasksForClient({ tasks, clientId: 'g', index: empty, context });
    expect(picked.map((t) => t.id).sort()).toEqual(['a', 'b']);
    expect(invoiceableTasksForClient({ tasks, clientId: 'g', index: empty, context, projectId: 'p1' }).map((t) => t.id)).toEqual(['a']);
    expect(invoiceableTasksForClient({ tasks, clientId: 'me', index: empty, context })).toEqual([]);
    const built = buildLinesFromTasks({
      tasks, entries: [], invoiceId: 'inv', workspaceId: 'w', existingLines: [], index: empty, now, newId, context,
      rateFor: (t) => taskLineRate(clients.get(t.clientId ?? ''), projects.get(t.projectId), 'USD'),
    });
    const rates = Object.fromEntries(built.lines.map((l) => [l.description, l.unitRate]));
    expect(rates).toEqual({ A: '50.00', B: '0', C: '90.00' });
    expect(built.skipped.map((x) => x.id).sort()).toEqual(['d', 'e', 'f']);
  });
});
