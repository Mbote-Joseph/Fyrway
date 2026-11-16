import { describe, expect, it } from 'vitest';
import type { Invoice, InvoiceLine } from '../model/types';
import { makeProject, makeTask, makeTimeEntry } from './planning-fixtures';
import { buildBillingIndex, buildLinesFromTasks, isUnpaid, taskBillingStatus } from './task-billing';

let seq = 0;
const newId = () => `id-${++seq}`;
const now = '2026-11-16T10:00:00.000Z';

function inv(over: Partial<Invoice>): Invoice {
  return {
    id: 'inv1', workspaceId: 'w', createdAt: now, updatedAt: now, version: 0, deletedAt: null, clientId: 'c', projectId: 'p',
    currency: 'USD', status: 'draft', discountPercent: '0', taxRate: '0', taxLabel: 'Tax', notes: '', paymentInstructions: '', ...over,
  };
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

  it('reports not invoiced / draft / unpaid / paid from the linked invoice', () => {
    const idx = (status: Invoice['status']) => buildBillingIndex([line({ id: 'l1' })], [inv({ status })]);
    expect(taskBillingStatus({ ...t, invoiceLineId: null }, billable, [], buildBillingIndex([], []))).toBe('not_invoiced');
    expect(taskBillingStatus(t, billable, [], idx('draft'))).toBe('draft');
    expect(taskBillingStatus(t, billable, [], idx('issued'))).toBe('unpaid');
    expect(taskBillingStatus(t, billable, [], idx('partially_paid'))).toBe('unpaid');
    expect(taskBillingStatus(t, billable, [], idx('paid'))).toBe('paid');
    expect(taskBillingStatus(t, billable, [], idx('void'))).toBe('not_invoiced');
    expect(taskBillingStatus({ ...t, invoiceLineId: null }, personal, [], buildBillingIndex([], []))).toBe('not_billable');
  });

  it('counts time billed separately and treats paid as settled', () => {
    const idx = buildBillingIndex([line({ id: 'lt', sourceType: 'time' })], [inv({ status: 'issued' })]);
    const entry = makeTimeEntry({ taskId: 't1', invoiceLineId: 'lt' });
    expect(taskBillingStatus({ ...t, invoiceLineId: null }, billable, [entry], idx)).toBe('unpaid');
    expect(isUnpaid('paid')).toBe(false);
    expect(isUnpaid('not_invoiced') && isUnpaid('draft') && isUnpaid('unpaid')).toBe(true);
  });
});
