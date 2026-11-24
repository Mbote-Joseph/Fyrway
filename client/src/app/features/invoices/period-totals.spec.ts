import { describe, expect, it } from 'vitest';
import type { InvoiceStatus, Payment } from '../../core/model/types';
import { periodTotals, type InvoiceRow } from './billing-util';

const row = (id: string, issueDate: string | null, total: string, paid: string, status: InvoiceStatus = 'issued', currency = 'USD') =>
  ({
    invoice: { id, issueDate, createdAt: '2026-11-05T09:00:00Z', currency },
    status,
    totals: { total, paid, balance: (Number(total) - Number(paid)).toFixed(2) },
  }) as unknown as InvoiceRow;
const pay = (invoiceId: string, amount: string, date: string) => ({ invoiceId, amount, date, deletedAt: null }) as unknown as Payment;
const NOV = { from: '2026-11-01', to: '2026-11-30' };

describe('periodTotals', () => {
  const rows = [
    row('a', '2026-11-03', '100.00', '40.00', 'partially_paid'),
    row('b', '2026-10-20', '300.00', '50.00', 'overdue'),
    row('c', '2026-10-01', '80.00', '80.00', 'paid'),
    row('d', '2026-10-02', '70.00', '0.00', 'draft'),
    row('e', '2026-10-02', '60.00', '0.00', 'void'),
    row('f', '2026-09-02', '500.00', '0.00', 'issued', 'KES'),
  ];
  const payments = [pay('a', '40.00', '2026-11-04'), pay('b', '50.00', '2026-11-10'), pay('c', '80.00', '2026-10-05'), pay('e', '60.00', '2026-11-10')];

  it('counts invoices by date, and keeps what is owed from outside the period in sight', () => {
    const [usd, kes] = [...periodTotals(rows, payments, NOV)].sort((x, y) => y.currency.localeCompare(x.currency));
    expect(usd).toMatchObject({ currency: 'USD', count: 1, total: '100.00', paid: '40.00', balance: '60.00', otherPending: '250.00', otherPendingCount: 1, received: '90.00' });
    expect(kes).toMatchObject({ currency: 'KES', count: 0, total: '0.00', otherPending: '500.00', otherPendingCount: 1 });
  });
  it('pending inside plus outside is the same for every period', () => {
    for (const r of [NOV, { from: '2026-10-01', to: '2026-10-31' }, { from: null, to: null }, { from: '2026-11-24', to: '2026-11-24' }]) {
      const usd = periodTotals(rows, payments, r).find((t) => t.currency === 'USD')!;
      expect(Number(usd.balance) + Number(usd.otherPending)).toBe(310);
    }
  });
  it('is empty when there is nothing to show', () => {
    expect(periodTotals([row('c', '2026-10-01', '80.00', '80.00', 'paid')], [], NOV)).toEqual([]);
  });
});
