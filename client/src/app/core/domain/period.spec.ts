import { describe, expect, it } from 'vitest';
import { PERIOD_GROUPS, inRange, rangeFor, type PeriodKey } from './period';

describe('rangeFor', () => {
  const cases: [PeriodKey, string, string, string][] = [
    ['today', '2026-11-24', '2026-11-24', '2026-11-24'],
    ['yesterday', '2026-03-01', '2026-02-28', '2026-02-28'],
    ['this_week', '2026-11-24', '2026-11-23', '2026-11-29'],
    ['this_week', '2026-11-29', '2026-11-23', '2026-11-29'], // Sunday ends the week
    ['last_week', '2026-11-23', '2026-11-16', '2026-11-22'],
    ['this_month', '2028-02-10', '2028-02-01', '2028-02-29'],
    ['last_month', '2026-01-31', '2025-12-01', '2025-12-31'],
    ['this_quarter', '2026-11-24', '2026-10-01', '2026-12-31'],
    ['last_quarter', '2026-02-15', '2025-10-01', '2025-12-31'],
    ['this_half', '2026-06-30', '2026-01-01', '2026-06-30'],
    ['this_half', '2026-07-01', '2026-07-01', '2026-12-31'],
    ['last_half', '2026-06-30', '2025-07-01', '2025-12-31'],
    ['this_year', '2026-11-24', '2026-01-01', '2026-12-31'],
    ['last_year', '2026-11-24', '2025-01-01', '2025-12-31'],
  ];
  it.each(cases)('%s on %s', (key, today, from, to) => expect(rangeFor(key, today)).toEqual({ from, to }));

  it('custom dates: either side may be open, and reversed dates are swapped', () => {
    expect(rangeFor('custom', '2026-11-24', { from: '2026-05-01', to: null })).toEqual({ from: '2026-05-01', to: null });
    expect(rangeFor('custom', '2026-11-24', { from: '2026-05-09', to: '2026-05-01' })).toEqual({ from: '2026-05-01', to: '2026-05-09' });
    expect(rangeFor('custom', '2026-11-24', { from: 'x', to: '' })).toEqual({ from: null, to: null });
  });
  it('every option gives a range', () => {
    for (const g of PERIOD_GROUPS) for (const o of g.options) expect(rangeFor(o.key, '2026-11-24')).toBeDefined();
  });
});

describe('inRange', () => {
  it('includes both ends', () => {
    const r = { from: '2026-11-01', to: '2026-11-30' };
    expect(['2026-10-31', '2026-11-01', '2026-11-30T21:00:00Z', '2026-12-01', null].map((d) => inRange(d, r))).toEqual([false, true, true, false, false]);
    expect(inRange(null, { from: null, to: null })).toBe(true);
  });
});
