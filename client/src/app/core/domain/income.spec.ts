import { describe, expect, it } from 'vitest';
import type { CurrencyCode } from '../model/types';
import { incomeByClient, incomeByMonth, monthsBetween, periodRange, totalsByCurrency, type IncomeInvoice } from './income';

const inv = (id: string, clientId: string, currency: CurrencyCode, issueDate: string | null, total: number, balance: number, status = 'issued', overdue = false): IncomeInvoice => ({
  invoice: { id, clientId, currency, status: status as IncomeInvoice['invoice']['status'], issueDate, dueDate: null },
  total: BigInt(total * 100), balance: BigInt(balance * 100), overdue,
});
const pay = (invoiceId: string, date: string, amount: string) => ({ invoiceId, date, amount, deletedAt: null });

const invoices = [
  inv('a', 'saeed', 'AED', '2026-10-05', 1000, 0, 'paid'),
  inv('b', 'saeed', 'AED', '2026-11-02', 500, 200, 'partially_paid', true),
  inv('c', 'beta', 'USD', '2026-11-10', 95, 95, 'issued'),
  inv('d', 'beta', 'USD', '2026-11-11', 50, 50, 'draft'),
  inv('e', 'beta', 'USD', '2026-11-12', 70, 70, 'void'),
  inv('f', 'old', 'KES', '2025-12-20', 10000, 0, 'paid'),
];
const payments = [pay('a', '2026-10-20', '600.00'), pay('a', '2026-11-03', '400.00'), pay('b', '2026-11-15', '300.00'), pay('f', '2026-01-05', '10000'), pay('e', '2026-11-12', '70')];

describe('income report', () => {
  it('lists months in a range', () => {
    expect(monthsBetween('2026-11-01', '2027-02-28')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });

  it('adds up invoiced (by issue date) and received (by payment date) per month and currency', () => {
    const rows = incomeByMonth(invoices, payments, '2026-01-01', '2026-12-31');
    const r = (month: string, cur: string) => rows.find((x) => x.month === month && x.currency === cur);
    expect(r('2026-10', 'AED')).toMatchObject({ invoiced: 100000n, received: 60000n, pending: 0n, invoices: 1 });
    expect(r('2026-11', 'AED')).toMatchObject({ invoiced: 50000n, received: 70000n, pending: 20000n, overdue: 20000n, invoices: 1 });
    expect(r('2026-11', 'USD')).toMatchObject({ invoiced: 9500n, received: 0n, pending: 9500n, invoices: 1 }); // draft and void left out
    expect(r('2026-01', 'KES')).toMatchObject({ invoiced: 0n, received: 1000000n }); // paid this year, invoiced last year
  });

  it('ranks clients by money received and totals each currency separately', () => {
    const rows = incomeByClient(invoices, payments, '2026-11-01', '2026-11-30');
    expect(rows.map((r) => `${r.clientId}:${r.currency}`)).toEqual(['saeed:AED', 'beta:USD']);
    expect(rows[0]).toMatchObject({ invoiced: 50000n, received: 70000n, pending: 20000n, overdue: 20000n });
    expect(totalsByCurrency(rows)).toEqual([
      { currency: 'AED', invoiced: 50000n, received: 70000n, pending: 20000n, overdue: 20000n, invoices: 1 },
      { currency: 'USD', invoiced: 9500n, received: 0n, pending: 9500n, overdue: 0n, invoices: 1 },
    ]);
  });

  it('works out preset periods', () => {
    expect(periodRange('this_month', '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodRange('last_month', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(periodRange('this_year', '2026-11-18')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(periodRange('last_12', '2026-11-18')).toEqual({ from: '2025-12-01', to: '2026-11-30' });
    expect(periodRange('last_12', '2026-12-05')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });
});
