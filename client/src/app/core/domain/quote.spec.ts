import { describe, expect, it } from 'vitest';
import type { Quote } from '../model/types';
import { computeInvoiceTotals, parseDecimal } from './money';
import { depositAmount, depositGross, depositLine, depositNet, finalInvoiceLines, quoteDisplayStatus, quoteNumber, quoteTotals } from './quote';

const line = (description: string, unitRate: string, quantity = '1', discountPercent = '0') => ({ id: description, description, quantity, unitRate, discountPercent });
const q = (o: Partial<Quote> = {}) => ({
  number: 'Q-261118-4F2', lines: [line('Design', '1200'), line('Build', '800', '2', '10')], discountPercent: '0', taxRate: '5',
  status: 'sent' as const, validUntil: '2026-12-01', depositPercent: '30', ...o,
});

describe('quotes', () => {
  it('numbers quotes from the date and id', () => {
    expect(quoteNumber('4f2a9c1e-0000-4000-8000-000000000000', '2026-11-18')).toBe('Q-261118-4F2');
  });

  it('totals like invoices and works out the deposit, rounding half-up', () => {
    const t = quoteTotals(q());
    expect(t).toMatchObject({ subtotal: '2640.00', tax: '132.00', total: '2772.00' });
    expect(depositAmount(t.total, '30')).toBe('831.60');
    expect(depositAmount('100.01', '50')).toBe('50.01'); // 50.005 → 50.01
    expect(depositAmount('100.00', '0')).toBe('0.00');
    expect(depositAmount('100.00', '120')).toBe('0.00');
    expect(depositAmount('100.00', 'abc')).toBe('0.00');
    expect(quoteTotals(q({ lines: [line('Bad', 'x')] })).total).toBe('0.00');
  });

  it('expires sent or draft quotes after their valid-until date', () => {
    expect(quoteDisplayStatus(q(), '2026-12-02')).toBe('expired');
    expect(quoteDisplayStatus(q(), '2026-12-01')).toBe('sent');
    expect(quoteDisplayStatus(q({ status: 'accepted' }), '2027-01-01')).toBe('accepted');
    expect(quoteDisplayStatus(q({ validUntil: null }), '2030-01-01')).toBe('sent');
  });

  it('splits a taxed, discounted quote into deposit + final invoice that add up to the quote total', () => {
    const quote = q({ discountPercent: '10' });
    const t = quoteTotals(quote);
    expect(t).toMatchObject({ subtotal: '2640.00', discount: '264.00', taxableAmount: '2376.00', tax: '118.80', total: '2494.80' });
    const dep = depositLine(quote, 'Villa');
    expect(dep).toEqual({ description: 'Deposit (30%) for quote Q-261118-4F2 — Villa', quantity: '1', unitRate: '712.80', discountPercent: '0' });
    expect(depositNet(quote)).toBe('712.80');
    expect(depositGross(quote)).toBe('748.44');
    const depInv = computeInvoiceTotals([dep], { discountPercent: '0', taxRate: '5' }, []);
    const lines = finalInvoiceLines(quote, { number: 'FYR-0005', net: dep.unitRate });
    expect(lines.map((l) => l.description)).toEqual(['Design', 'Build', 'Discount (10%)', 'Less deposit paid (invoice FYR-0005)']);
    const finalInv = computeInvoiceTotals(lines, { discountPercent: '0', taxRate: '5' }, []);
    expect(finalInv.total).toBe('1746.36');
    expect(parseDecimal(depInv.total) + parseDecimal(finalInv.total)).toBe(parseDecimal(t.total));
    expect(finalInvoiceLines(q(), null)).toHaveLength(2);
    expect(finalInvoiceLines(q({ lines: [line('', '0'), line('Kept', '5')] }), null)).toHaveLength(1);
  });
});
