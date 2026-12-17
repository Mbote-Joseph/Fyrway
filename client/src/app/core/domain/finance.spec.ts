import { describe, expect, it } from 'vitest';
import type { Expense, Invoice, InvoiceLine } from '../model/types';
import { buildLinesFromExpenses, expenseTotals, expensesByCategory, profitByCurrency, unbilledExpenses } from './expense';
import { budgetUse, clientPayStats, combinedTotal, convertMinor, taxSummary } from './finance';
import { buildRepeatDraft, dueRepeatDates, nextRepeatDate, stableId } from './recurring-invoice';
import { hhmm, weeklyTimesheet } from './timesheet';
import { buildIcs } from './ics';

const base = { workspaceId: 'w', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', version: 0 };
const exp = (over: Partial<Expense>): Expense => ({
  ...base, id: over.id ?? 'x', date: '2026-12-02', amount: '100.00', currency: 'KES', category: 'Transport', vendor: 'Taxi', note: '',
  projectId: 'p1', clientId: 'c1', billable: false, invoiceLineId: null, ...over,
});

describe('expenses', () => {
  const xs = [exp({ id: 'a', amount: '250.50' }), exp({ id: 'b', amount: '49.50', category: 'Software & subscriptions' }), exp({ id: 'c', currency: 'USD', amount: '10' }), exp({ id: 'd', deletedAt: '2026-12-03T00:00:00Z' })];

  it('totals per currency, ignoring the trash and out-of-range dates', () => {
    expect(expenseTotals(xs)).toEqual(new Map([['KES', 30000n], ['USD', 1000n]]));
    expect(expenseTotals(xs, '2026-12-03')).toEqual(new Map());
  });

  it('groups by category, biggest first', () => {
    expect(expensesByCategory(xs).map((r) => [r.category, r.currency, r.amount])).toEqual([
      ['Transport', 'KES', 25050n], ['Software & subscriptions', 'KES', 4950n], ['Transport', 'USD', 1000n],
    ]);
  });

  it('billable expenses become invoice lines once, in the invoice currency only', () => {
    const list = [exp({ id: 'a', billable: true, note: 'to site' }), exp({ id: 'b', billable: true, currency: 'USD' }), exp({ id: 'c', billable: true, invoiceLineId: 'old' }), exp({ id: 'e', billable: true })];
    const existing = [{ sourceType: 'expense' as const, sourceIds: ['e'], deletedAt: null }];
    let n = 0;
    const out = buildLinesFromExpenses({ expenses: list, invoiceId: 'i', workspaceId: 'w', currency: 'KES', existingLines: existing, startOrder: 3, now: 'now', newId: () => `l${++n}` });
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatchObject({ description: 'Transport: Taxi (to site), 2026-12-02', quantity: '1', unitRate: '100.00', order: 3, sourceType: 'expense', sourceIds: ['a'] });
    expect(out.patches).toEqual([{ id: 'a', patch: { invoiceLineId: 'l1' } }]);
    expect(unbilledExpenses(list, { clientId: 'c1', currency: 'KES' }).map((x) => x.id)).toEqual(['a', 'e']);
    // On a project invoice: the client's expenses without a project match; another project's do not.
    const mixed = [exp({ id: 'np', billable: true, projectId: null }), exp({ id: 'p2', billable: true, projectId: 'p2' }), exp({ id: 'p1', billable: true })];
    expect(unbilledExpenses(mixed, { clientId: 'c1', projectId: 'p1', currency: 'KES' }).map((x) => x.id)).toEqual(['np', 'p1']);
  });

  it('profit = received - spent per currency', () => {
    const rows = profitByCurrency(new Map([['KES', 100000n]]), new Map([['KES', 25000n], ['USD', 1000n]]));
    expect(rows).toEqual([
      { currency: 'KES', received: 100000n, spent: 25000n, profit: 75000n, margin: 75 },
      { currency: 'USD', received: 0n, spent: 1000n, profit: -1000n, margin: null },
    ]);
  });
});

describe('repeating invoices', () => {
  const src: Invoice = {
    ...base, id: 'inv-1', clientId: 'c1', projectId: 'p1', number: 'FYR-0001', currency: 'KES', status: 'issued', issueDate: '2026-10-31', dueDate: '2026-11-14',
    discountPercent: '0', taxRate: '16', taxLabel: 'VAT', notes: 'Monthly retainer', paymentInstructions: '', repeat: { every: 'month', nextDate: '2026-11-30' },
  };
  const line = (over: Partial<InvoiceLine>): InvoiceLine => ({ ...base, id: 'l', invoiceId: 'inv-1', description: 'Retainer', quantity: '1', unitRate: '50000', discountPercent: '0', order: 0, sourceType: 'manual', sourceIds: [], ...over });

  it('steps by week, month (clamped to month end), quarter and year', () => {
    expect(nextRepeatDate('2026-12-16', 'week')).toBe('2026-12-23');
    expect(nextRepeatDate('2027-01-31', 'month')).toBe('2027-02-28');
    expect(nextRepeatDate('2026-11-30', 'quarter')).toBe('2027-02-28');
    expect(nextRepeatDate('2028-02-29', 'year')).toBe('2029-02-28');
  });

  it('catches up on missed dates, stops at until, skips voided patterns', () => {
    expect(dueRepeatDates(src, '2027-01-05')).toEqual(['2026-11-30', '2026-12-30']);
    expect(dueRepeatDates({ ...src, repeat: { ...src.repeat!, until: '2026-12-01' } }, '2027-03-01')).toEqual(['2026-11-30']);
    expect(dueRepeatDates({ ...src, status: 'void' }, '2027-03-01')).toEqual([]);
    expect(dueRepeatDates(src, '2026-11-29')).toEqual([]);
  });

  it('draft copies lines as plain items, keeps payment terms and gets a stable id', () => {
    const d = buildRepeatDraft(src, [line({ id: 'b', order: 1, description: 'Hosting', sourceType: 'time', sourceIds: ['t'] }), line({ id: 'a' }), line({ id: 'z', deletedAt: 'x' })], '2026-11-30', 14);
    expect(d.invoice).toMatchObject({ status: 'draft', number: null, issueDate: '2026-11-30', dueDate: '2026-12-14', repeat: null, repeatOf: 'inv-1', taxRate: '16' });
    expect(d.lines.map((l) => [l.description, l.order, l.sourceType, l.sourceIds])).toEqual([['Retainer', 0, 'manual', []], ['Hosting', 1, 'manual', []]]);
    expect(d.invoice.id).toBe(buildRepeatDraft(src, [], '2026-11-30', 14).invoice.id);
    expect(d.invoice.id).not.toBe(buildRepeatDraft(src, [], '2026-12-30', 14).invoice.id);
    expect(stableId('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('budgets', () => {
  const p = { id: 'p1', budgetHours: 10, budgetAmount: '20000', hourlyRate: '1000', currency: 'KES' as const };
  const t = (minutes: number, over = {}) => ({ projectId: 'p1', minutes, startedAt: '2026-12-01T08:00:00Z', endedAt: '2026-12-01T09:00:00Z', deletedAt: null, ...over });

  it('hours and cost (time × rate + expenses in the project currency)', () => {
    const u = budgetUse(p, [t(480), t(60, { projectId: 'other' })], [{ projectId: 'p1', currency: 'KES', amount: '2500' }, { projectId: 'p1', currency: 'USD', amount: '99' }]);
    expect(u).toMatchObject({ hoursUsed: 8, hoursShare: 0.8, amountUsed: 1050000n, amountShare: 0.525, level: 'warn' });
  });
  it('over at 100%, none without a budget, running timers count', () => {
    expect(budgetUse(p, [t(0, { endedAt: null })], [], new Date('2026-12-01T19:00:00Z')).level).toBe('over');
    expect(budgetUse({ ...p, budgetHours: null, budgetAmount: null }, [t(999)], []).level).toBe('none');
  });
});

describe('exchange rates', () => {
  it('converts with the saved rate and reports currencies without one', () => {
    expect(convertMinor(10000n, 'USD', 'KES', { USD: '129.5' })).toBe(1295000n);
    expect(convertMinor(10000n, 'KES', 'KES', {})).toBe(10000n);
    expect(convertMinor(10000n, 'AED', 'KES', { USD: '129.5' })).toBeNull();
    expect(combinedTotal(new Map([['KES', 50000n], ['USD', 1000n], ['AED', 500n]]), 'KES', { USD: '129.5', AED: 'oops' })).toEqual({ total: 179500n, missing: ['AED'] });
  });
});

describe('tax summary', () => {
  it('sums tax on issued invoices in the period, with the paid share received', () => {
    const v = (over: object) => ({ invoice: { currency: 'KES' as const, status: 'issued' as const, issueDate: '2026-12-01', taxLabel: 'VAT', taxRate: '16' }, status: 'issued', total: 11600n, paid: 5800n, tax: 1600n, taxable: 10000n, ...over });
    const rows = taxSummary([v({}), v({ status: 'paid', paid: 11600n }), v({ status: 'draft' }), v({ invoice: { currency: 'KES', status: 'issued', issueDate: '2025-01-01', taxLabel: 'VAT', taxRate: '16' } })], '2026-01-01', '2026-12-31');
    expect(rows).toEqual([{ currency: 'KES', label: 'VAT', rate: '16', invoices: 2, taxable: 20000n, tax: 3200n, total: 23200n, taxReceived: 2400n }]);
  });
});

describe('client payment habits', () => {
  it('days to pay, late share and slow payer', () => {
    const v = (id: string, status: string, due: string, total = 1000n, paid = 1000n) => ({ invoice: { id, clientId: 'c', currency: 'KES' as const, status: 'issued' as const, issueDate: '2026-10-01', dueDate: due }, status, total, paid, balance: total - paid });
    const s = clientPayStats('c', [v('a', 'paid', '2026-10-15'), v('b', 'paid', '2026-10-05'), v('c', 'overdue', '2026-10-10', 1000n, 0n)], [
      { invoiceId: 'a', date: '2026-10-11', amount: '10.00' },
      { invoiceId: 'b', date: '2026-10-06', amount: '4.00' },
      { invoiceId: 'b', date: '2026-10-21', amount: '6.00' },
    ]);
    expect(s).toMatchObject({ invoices: 3, paidInvoices: 2, avgDaysToPay: 15, lateShare: 0.5, avgDaysLate: 16, overdueNow: 1, slowPayer: true });
    expect(s.owed).toEqual(new Map([['KES', 1000n]]));
  });
});

describe('timesheet', () => {
  it('puts minutes on the right weekday in the time zone, with totals', () => {
    const e = (startedAt: string, minutes: number, over = {}) => ({ projectId: 'p', taskId: null, startedAt, endedAt: startedAt, minutes, billable: true, deletedAt: null, ...over });
    // 22:30 UTC Sunday is Monday 01:30 in Nairobi.
    const ts = weeklyTimesheet([e('2026-12-13T22:30:00Z', 90), e('2026-12-16T09:00:00Z', 30, { billable: false }), e('2026-12-21T09:00:00Z', 60)], '2026-12-16', 'Africa/Nairobi');
    expect(ts.days[0]).toBe('2026-12-14');
    expect(ts.rows[0]?.minutes).toEqual([90, 0, 30, 0, 0, 0, 0]);
    expect([ts.total, ts.billable]).toEqual([120, 90]);
    expect(hhmm(125)).toBe('2:05');
    expect(hhmm(0)).toBe('');
  });
});

describe('ics', () => {
  it('writes all-day events with escaping and folding', () => {
    const s = buildIcs([{ uid: 't1', date: '2026-12-31', title: 'Ship v2, finally; really', description: 'Line 1\nLine 2', category: 'Task' }, { uid: 'bad', date: 'nope', title: 'x' }], 'Fyrway', new Date('2026-12-16T10:00:00Z'));
    expect(s).toContain('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101');
    expect(s).toContain('SUMMARY:Ship v2\\, finally\\; really');
    expect(s).toContain('DESCRIPTION:Line 1\\nLine 2');
    expect(s).not.toContain('UID:bad');
    const long = buildIcs([{ uid: 'l', date: '2026-12-31', title: 'x'.repeat(200) }], 'F');
    expect(long.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
  });
});
