import { describe, expect, it } from 'vitest';
import type { Invoice, InvoiceLine, Payment } from '../../core/model/types';
import { agingBucketFor, agingByCurrency, billingByCurrency, invoiceViews, labelEvery, trendBuckets } from './report-utils';

const base = { workspaceId: 'w', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', version: 0, deletedAt: null };

function inv(id: string, currency: Invoice['currency'], status: Invoice['status'], dueDate: string | null): Invoice {
  return {
    ...base,
    id,
    clientId: 'c',
    currency,
    status,
    dueDate,
    issueDate: '2026-10-01',
    discountPercent: '0',
    taxRate: '0',
    taxLabel: 'Tax',
    notes: '',
    paymentInstructions: '',
  };
}
function line(invoiceId: string, rate: string): InvoiceLine {
  return { ...base, id: `l-${invoiceId}`, invoiceId, description: 'x', quantity: '1', unitRate: rate, discountPercent: '0', order: 0, sourceType: 'manual', sourceIds: [] };
}
function pay(invoiceId: string, amount: string): Payment {
  return { ...base, id: `p-${invoiceId}`, invoiceId, amount, date: '2026-10-05', reference: '', paymentKey: `k-${invoiceId}` };
}

describe('labelEvery', () => {
  const slot = (n: number) => 584 / n; // plot width of the chart, in its own units
  it('names every column when the names fit', () => {
    expect(labelEvery(['Took longer', 'Took less', 'On target', 'No estimate'], slot(4))).toBe(1);
    expect(labelEvery([], slot(1))).toBe(1);
  });
  it('never lets neighbouring names touch', () => {
    for (const days of [7, 14, 30, 60, 90]) {
      const labels = trendBuckets('2026-11-24', days).map((b) => b.label);
      const every = labelEvery(labels, slot(labels.length));
      expect(every * slot(labels.length)).toBeGreaterThan(Math.max(...labels.map((l) => l.length)) * 6.7);
    }
  });
});

describe('trendBuckets', () => {
  it('uses daily buckets for 7 days and 7-day buckets for 30 days', () => {
    const d7 = trendBuckets('2026-11-16', 7);
    expect(d7).toHaveLength(7);
    expect(d7[0]).toMatchObject({ from: '2026-11-10', to: '2026-11-10' });
    expect(d7[6]).toMatchObject({ from: '2026-11-16', to: '2026-11-16' });
    const d30 = trendBuckets('2026-11-16', 30);
    expect(d30.at(-1)).toMatchObject({ from: '2026-11-10', to: '2026-11-16' });
    expect(d30[0]?.from).toBe('2026-10-18');
    expect(d30).toHaveLength(5);
  });
});

describe('billing per currency', () => {
  const today = '2026-11-16';
  const invoices = [
    inv('a', 'USD', 'issued', '2026-12-01'),
    inv('b', 'USD', 'partially_paid', '2026-10-01'),
    inv('c', 'KES', 'issued', '2026-07-01'),
    inv('d', 'AED', 'draft', null),
    inv('e', 'AED', 'void', '2026-10-01'),
  ];
  const lines = [line('a', '100.00'), line('b', '50.00'), line('c', '1000.00'), line('d', '10.00'), line('e', '10.00')];
  const payments = [pay('b', '20.00')];
  const views = invoiceViews(invoices, lines, payments, today);

  it('subtotals per currency and never mixes currencies', () => {
    const rows = billingByCurrency(views);
    expect(rows.map((r) => r.currency)).toEqual(['USD', 'KES']);
    expect(rows[0]).toMatchObject({ invoiced: '150.00', paid: '20.00', outstanding: '130.00', overdueCount: 1, overdue: '30.00' });
    expect(rows[1]).toMatchObject({ invoiced: '1000.00', outstanding: '1000.00' });
  });

  it('buckets outstanding balances by days past due', () => {
    expect(agingBucketFor('2026-11-20', today)).toBe('Not yet due');
    expect(agingBucketFor('2026-11-01', today)).toBe('1–30 days');
    expect(agingBucketFor('2026-08-01', today)).toBe('Over 90 days');
    const aging = agingByCurrency(views, today);
    const usd = aging.find((a) => a.currency === 'USD')!;
    expect(usd.total).toBe('130.00');
    expect(usd.buckets.find((b) => b.bucket === 'Not yet due')?.amount).toBe('100.00');
    expect(usd.buckets.find((b) => b.bucket === '31–60 days')?.amount).toBe('30.00');
    expect(aging.find((a) => a.currency === 'KES')?.buckets.find((b) => b.bucket === 'Over 90 days')?.count).toBe(1);
  });
});
