import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CurrencyCode, InvoiceTotals } from '../model/types';
import {
  CURRENCY_INFO,
  compareDecimal,
  computeInvoiceTotals,
  formatMoney,
  isValidDecimal,
  lineAmount,
  mulRound,
  normalizeDecimal,
  parseDecimal,
  percentOf,
  sumByCurrency,
  toDecimalString,
  withPayments,
} from './money';

interface Fixture {
  name: string;
  currency: CurrencyCode;
  discountPercent: string;
  taxRate: string;
  lines: { quantity: string; unitRate: string; discountPercent: string }[];
  payments: string[];
  expected: InvoiceTotals;
}

const fixtures = JSON.parse(
  readFileSync(new URL('../../../../../docs/billing-fixtures.json', import.meta.url), 'utf8'),
) as Fixture[];

describe('parseDecimal / toDecimalString', () => {
  it('parses exact values into minor units', () => {
    expect(parseDecimal('1250.00')).toBe(125000n);
    expect(parseDecimal('1250')).toBe(125000n);
    expect(parseDecimal('0.1')).toBe(10n);
    expect(parseDecimal('-10.5')).toBe(-1050n);
    expect(parseDecimal(' 7.00 ')).toBe(700n);
    expect(parseDecimal('+3')).toBe(300n);
    expect(parseDecimal('.5')).toBe(50n);
  });

  it('rounds longer decimals ROUND_HALF_UP (ties away from zero)', () => {
    expect(parseDecimal('0.005')).toBe(1n);
    expect(parseDecimal('0.0049999')).toBe(0n);
    expect(parseDecimal('2.675')).toBe(268n);
    expect(parseDecimal('1.005')).toBe(101n);
    expect(parseDecimal('-0.005')).toBe(-1n);
    expect(parseDecimal('-2.675')).toBe(-268n);
    expect(parseDecimal('2.665')).toBe(267n);
    expect(parseDecimal('999999999999999.995')).toBe(100000000000000000n);
  });

  it('supports other scales', () => {
    expect(parseDecimal('1.2345', 3)).toBe(1235n);
    expect(parseDecimal('1.5', 0)).toBe(2n);
    expect(parseDecimal('-1.5', 0)).toBe(-2n);
    expect(toDecimalString(1235n, 3)).toBe('1.235');
    expect(toDecimalString(5n, 0)).toBe('5');
  });

  it('rejects invalid strings', () => {
    for (const bad of ['', ' ', '-', '.', 'abc', '1,000.00', '1e3', 'NaN', 'Infinity', '1.2.3', '--1', '١٢']) {
      expect(() => parseDecimal(bad), bad).toThrow();
      expect(isValidDecimal(bad)).toBe(false);
    }
    expect(() => parseDecimal(12 as unknown as string)).toThrow();
  });

  it('formats minor units', () => {
    expect(toDecimalString(0n)).toBe('0.00');
    expect(toDecimalString(5n)).toBe('0.05');
    expect(toDecimalString(-5n)).toBe('-0.05');
    expect(toDecimalString(-1050n)).toBe('-10.50');
    expect(toDecimalString(1234567890123456789n)).toBe('12345678901234567.89');
    expect(normalizeDecimal('10')).toBe('10.00');
    expect(normalizeDecimal('-0.004')).toBe('0.00');
  });
});

describe('mulRound / percentOf', () => {
  it('multiplies exactly then rounds once', () => {
    expect(mulRound('1.333', '75.00')).toBe('99.98'); // 99.975 → 99.98
    expect(mulRound('0.1', '0.1')).toBe('0.01');
    expect(mulRound('1.005', '1')).toBe('1.01');
    expect(mulRound('-1.005', '1')).toBe('-1.01');
    expect(mulRound('3', '0.335')).toBe('1.01'); // 1.005
    expect(mulRound('123456789.123', '1000.001', 3)).toBe('123456912579.789');
  });

  it('computes percentages of minor amounts half-up', () => {
    expect(percentOf(1000n, '16')).toBe(160n);
    expect(percentOf(10n, '5')).toBe(1n); // 0.5 → 1
    expect(percentOf(10n, '15')).toBe(2n); // 1.5 → 2
    expect(percentOf(-10n, '15')).toBe(-2n);
    expect(percentOf(12345n, '7.25')).toBe(895n); // 895.0125
    expect(percentOf(0n, '16')).toBe(0n);
  });
});

describe('formatMoney', () => {
  it('uses ISO codes with grouping and 2 digits', () => {
    expect(formatMoney('1250', 'USD')).toBe('USD 1,250.00');
    expect(formatMoney(16250000n, 'KES')).toBe('KES 162,500.00');
    expect(formatMoney('-10', 'USD')).toBe('USD -10.00');
    expect(formatMoney('0.005', 'AED')).toBe('AED 0.01');
    expect(formatMoney('999', 'AED')).toBe('AED 999.00');
    expect(formatMoney('1000000000.5', 'KES')).toBe('KES 1,000,000,000.50');
    expect(formatMoney(0n, 'USD')).toBe('USD 0.00');
  });

  it('has currency metadata for every supported code', () => {
    for (const c of ['USD', 'AED', 'KES'] as const) {
      expect(CURRENCY_INFO[c].minorDigits).toBe(2);
      expect(CURRENCY_INFO[c].code).toBe(c);
    }
  });
});

describe('sumByCurrency', () => {
  it('never adds across currencies', () => {
    const s = sumByCurrency([
      { currency: 'USD', amount: '10.00' },
      { currency: 'KES', amount: '1000' },
      { currency: 'USD', amount: '0.005' },
      { currency: 'AED', amount: '-5' },
      { currency: 'KES', amount: '0.10' },
    ]);
    expect(s).toEqual({ USD: '10.01', KES: '1000.10', AED: '-5.00' });
  });
  it('returns empty for no items and rejects unknown currencies', () => {
    expect(sumByCurrency([])).toEqual({});
    expect(() => sumByCurrency([{ currency: 'EUR' as CurrencyCode, amount: '1' }])).toThrow();
  });
});

describe('lineAmount', () => {
  it('rounds qty × rate × (1 − d%) once', () => {
    expect(lineAmount({ quantity: '1', unitRate: '2.675', discountPercent: '0' })).toBe('2.68');
    expect(lineAmount({ quantity: '3', unitRate: '19.99', discountPercent: '12.5' })).toBe('52.47'); // 52.47375
    expect(lineAmount({ quantity: '2', unitRate: '10', discountPercent: '100' })).toBe('0.00');
    expect(lineAmount({ quantity: '2', unitRate: '10', discountPercent: '' })).toBe('20.00');
  });
  it('rejects discounts outside 0..100', () => {
    expect(() => lineAmount({ quantity: '1', unitRate: '1', discountPercent: '101' })).toThrow();
    expect(() => lineAmount({ quantity: '1', unitRate: '1', discountPercent: '-1' })).toThrow();
  });
});

describe('computeInvoiceTotals (shared fixtures)', () => {
  it('has at least 12 fixture cases', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(12);
  });
  for (const f of fixtures) {
    it(f.name, () => {
      expect(computeInvoiceTotals(f.lines, f, f.payments)).toEqual(f.expected);
    });
  }

  it('ignores deleted lines and payments', () => {
    const t = computeInvoiceTotals(
      [
        { quantity: '1', unitRate: '100', discountPercent: '0' },
        { quantity: '1', unitRate: '50', discountPercent: '0', deletedAt: '2026-01-01T00:00:00Z' },
      ],
      { discountPercent: '0', taxRate: '0' },
      [{ amount: '10' }, { amount: '20', deletedAt: '2026-01-01T00:00:00Z' }],
    );
    expect(t.subtotal).toBe('100.00');
    expect(t.paid).toBe('10.00');
    expect(t.balance).toBe('90.00');
  });

  it('rejects invoice discount > 100% or negative tax', () => {
    expect(() => computeInvoiceTotals([], { discountPercent: '100.01', taxRate: '0' })).toThrow();
    expect(() => computeInvoiceTotals([], { discountPercent: '0', taxRate: '-1' })).toThrow();
  });

  it('withPayments recomputes paid/balance on a snapshot', () => {
    const snap = computeInvoiceTotals([{ quantity: '1', unitRate: '100', discountPercent: '0' }], {
      discountPercent: '0',
      taxRate: '16',
    });
    expect(withPayments(snap, ['16.00', { amount: '50' }])).toMatchObject({ paid: '66.00', balance: '50.00' });
  });

  it('compareDecimal compares across scales', () => {
    expect(compareDecimal('1.50', '1.5')).toBe(0);
    expect(compareDecimal('1.499', '1.5')).toBe(-1);
    expect(compareDecimal('-1', '-2')).toBe(1);
  });
});
