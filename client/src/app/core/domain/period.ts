/** Calendar periods to total amounts over. Weeks run Monday to Sunday; quarters and half-years are of the calendar year. */
import type { ISODate } from '../model/types';
import { addDays, daysInMonth, isValidISODate } from './dates';
import { weekStart } from './productivity';

export type PeriodKey =
  | 'today' | 'yesterday'
  | 'this_week' | 'last_week'
  | 'this_month' | 'last_month'
  | 'this_quarter' | 'last_quarter'
  | 'this_half' | 'last_half'
  | 'this_year' | 'last_year'
  | 'all' | 'custom';

export const PERIOD_GROUPS: readonly { label: string; options: readonly { key: PeriodKey; label: string }[] }[] = [
  { label: 'Day', options: [{ key: 'today', label: 'Today' }, { key: 'yesterday', label: 'Yesterday' }] },
  { label: 'Week', options: [{ key: 'this_week', label: 'This week' }, { key: 'last_week', label: 'Last week' }] },
  { label: 'Month', options: [{ key: 'this_month', label: 'This month' }, { key: 'last_month', label: 'Last month' }] },
  { label: 'Quarter', options: [{ key: 'this_quarter', label: 'This quarter' }, { key: 'last_quarter', label: 'Last quarter' }] },
  { label: 'Half-year', options: [{ key: 'this_half', label: 'This half-year' }, { key: 'last_half', label: 'Last half-year' }] },
  { label: 'Year', options: [{ key: 'this_year', label: 'This year' }, { key: 'last_year', label: 'Last year' }] },
  { label: 'Other', options: [{ key: 'all', label: 'All time' }, { key: 'custom', label: 'Custom dates' }] },
];

/** Both days included; null = no limit on that side. */
export interface DateRange {
  from: ISODate | null;
  to: ISODate | null;
}

/** The block of `size` months (1, 3, 6 or 12, counted from January) that holds `today`, moved by `offset` blocks. */
function monthBlock(today: ISODate, size: number, offset: number): DateRange {
  const month0 = +today.slice(5, 7) - 1;
  const first = +today.slice(0, 4) * 12 + month0 - (month0 % size) + offset * size;
  const last = first + size - 1;
  const ym = (n: number) => `${String(Math.floor(n / 12)).padStart(4, '0')}-${String((n % 12) + 1).padStart(2, '0')}`;
  return { from: `${ym(first)}-01`, to: `${ym(last)}-${daysInMonth(Math.floor(last / 12), (last % 12) + 1)}` };
}

export function rangeFor(key: PeriodKey, today: ISODate, custom: DateRange = { from: null, to: null }): DateRange {
  switch (key) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const d = addDays(today, -1); return { from: d, to: d }; }
    case 'this_week': { const s = weekStart(today); return { from: s, to: addDays(s, 6) }; }
    case 'last_week': { const s = addDays(weekStart(today), -7); return { from: s, to: addDays(s, 6) }; }
    case 'this_month': return monthBlock(today, 1, 0);
    case 'last_month': return monthBlock(today, 1, -1);
    case 'this_quarter': return monthBlock(today, 3, 0);
    case 'last_quarter': return monthBlock(today, 3, -1);
    case 'this_half': return monthBlock(today, 6, 0);
    case 'last_half': return monthBlock(today, 6, -1);
    case 'this_year': return monthBlock(today, 12, 0);
    case 'last_year': return monthBlock(today, 12, -1);
    case 'all': return { from: null, to: null };
    case 'custom': {
      const from = isValidISODate(custom.from) ? custom.from : null;
      const to = isValidISODate(custom.to) ? custom.to : null;
      return from && to && from > to ? { from: to, to: from } : { from, to };
    }
  }
}

export function inRange(day: string | null | undefined, r: DateRange): boolean {
  if (!r.from && !r.to) return true;
  if (!day) return false;
  const d = day.slice(0, 10);
  return (!r.from || d >= r.from) && (!r.to || d <= r.to);
}
