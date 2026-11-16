/**
 * DST-safe recurrence expansion in an IANA time zone.
 *
 * Occurrences are generated as LOCAL calendar dates + a wall-clock time and
 * converted to instants per occurrence, so "every day at 09:00" stays 09:00
 * across DST changes.
 *
 * - Nonexistent local time (spring forward gap, e.g. 02:30 in New York on the
 *   second Sunday of March) → shifted forward by the gap (03:30 local).
 * - Ambiguous local time (fall back, e.g. 01:30 on the first Sunday of
 *   November) → the FIRST (earlier, daylight-time) instant.
 * - Monthly `byMonthDay` beyond the month length clamps to the last day;
 *   yearly Feb 29 clamps to Feb 28 in non-leap years.
 * - `until` is an inclusive local date; `count` counts occurrences from the
 *   series start (including ones before `after`).
 */
import { DateTime, IANAZone } from 'luxon';
import type { ISODate, RecurrenceRule } from '../model/types';

export interface RecurrenceOptions {
  /** First local date of the series. */
  startDate: ISODate;
  /** Local wall-clock time 'HH:mm'. */
  localTime: string;
  timezone: string;
}

export interface LocalDate {
  y: number;
  m: number;
  d: number;
}

const MAX_ITERATIONS = 200_000;

export function isValidTimeZone(tz: string): boolean {
  return IANAZone.isValidZone(tz);
}

function zoneOf(tz: string): IANAZone {
  const z = IANAZone.create(tz);
  if (!z.isValid) throw new RangeError(`Invalid time zone: ${tz}`);
  return z;
}

export function parseLocalTime(t: string): { h: number; min: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m) throw new RangeError(`Invalid local time: ${t}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new RangeError(`Invalid local time: ${t}`);
  return { h, min };
}

export function parseLocalDate(d: ISODate): LocalDate {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) throw new RangeError(`Invalid date: ${d}`);
  const r = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (r.m < 1 || r.m > 12 || r.d < 1 || r.d > daysInMonth(r.y, r.m)) throw new RangeError(`Invalid date: ${d}`);
  return r;
}

export function formatLocalDate(d: LocalDate): ISODate {
  return `${String(d.y).padStart(4, '0')}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Days since epoch for a local calendar date (pure calendar arithmetic). */
function dayNumber(d: LocalDate): number {
  return Math.floor(Date.UTC(d.y, d.m - 1, d.d) / 86_400_000);
}

function fromDayNumber(n: number): LocalDate {
  const dt = new Date(n * 86_400_000);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function weekday(d: LocalDate): number {
  return new Date(Date.UTC(d.y, d.m - 1, d.d)).getUTCDay();
}

/**
 * Convert a local wall-clock date+time in `tz` to an instant, with explicit
 * gap (shift forward) and overlap (earliest) handling.
 */
export function localToInstant(date: ISODate | LocalDate, time: string, tz: string): Date {
  const zone = zoneOf(tz);
  const d = typeof date === 'string' ? parseLocalDate(date) : date;
  const { h, min } = parseLocalTime(time);
  const wall = Date.UTC(d.y, d.m - 1, d.d, h, min);
  const offsets = new Set<number>();
  for (const probe of [-36, -12, 0, 12, 36]) offsets.add(zone.offset(wall + probe * 3_600_000));
  const valid: number[] = [];
  for (const o of offsets) {
    const t = wall - o * 60_000;
    if (zone.offset(t) === o) valid.push(t);
  }
  if (valid.length > 0) return new Date(Math.min(...valid));
  // Gap: interpret with the offset in force just before the transition,
  // which lands the same distance past the transition (shift forward).
  const before = zone.offset(wall - 36 * 3_600_000);
  return new Date(wall - before * 60_000);
}

/** Local date ('YYYY-MM-DD') and time ('HH:mm') of an instant in `tz`. */
export function instantToLocal(at: Date | string, tz: string): { date: ISODate; time: string } {
  const dt = DateTime.fromJSDate(typeof at === 'string' ? new Date(at) : at, { zone: zoneOf(tz) });
  return { date: dt.toFormat('yyyy-MM-dd'), time: dt.toFormat('HH:mm') };
}

function validateRule(rule: RecurrenceRule): number {
  const interval = rule.interval == null ? 1 : rule.interval;
  if (!Number.isInteger(interval) || interval < 1) throw new RangeError('interval must be ≥ 1');
  if (rule.byWeekday?.some((w) => w < 0 || w > 6 || !Number.isInteger(w))) throw new RangeError('byWeekday must be 0..6');
  if (rule.byMonthDay !== undefined && (rule.byMonthDay < 1 || rule.byMonthDay > 31)) throw new RangeError('byMonthDay must be 1..31');
  return interval;
}

/**
 * Lazily generate local occurrence dates of a rule in order (respects
 * `until` and `count`). Dates before `startDate` are never produced.
 */
export function* occurrenceDates(rule: RecurrenceRule, startDate: ISODate): Generator<LocalDate> {
  const interval = validateRule(rule);
  const start = parseLocalDate(startDate);
  const startN = dayNumber(start);
  const untilN = rule.until ? dayNumber(parseLocalDate(rule.until)) : Infinity;
  const maxCount = rule.count != null && rule.count > 0 ? rule.count : Infinity;
  if (rule.count != null && rule.count <= 0) return;
  let produced = 0;
  let guard = 0;
  const emit = (d: LocalDate): 'ok' | 'skip' | 'stop' => {
    const n = dayNumber(d);
    if (n < startN) return 'skip';
    if (n > untilN) return 'stop';
    return 'ok';
  };
  switch (rule.freq) {
    case 'daily':
      for (let k = 0; ; k++) {
        if (++guard > MAX_ITERATIONS) return;
        const d = fromDayNumber(startN + k * interval);
        if (emit(d) === 'stop') return;
        yield d;
        if (++produced >= maxCount) return;
      }
    case 'weekly': {
      const days = [...new Set(rule.byWeekday?.length ? rule.byWeekday : [weekday(start)])].sort((a, b) => a - b);
      const weekStart = startN - weekday(start); // Sunday of the start week
      for (let k = 0; ; k++) {
        if (++guard > MAX_ITERATIONS) return;
        for (const wd of days) {
          const d = fromDayNumber(weekStart + k * 7 * interval + wd);
          const e = emit(d);
          if (e === 'stop') return;
          if (e === 'skip') continue;
          yield d;
          if (++produced >= maxCount) return;
        }
      }
    }
    case 'monthly': {
      const dom = rule.byMonthDay ?? start.d;
      for (let k = 0; ; k++) {
        if (++guard > MAX_ITERATIONS) return;
        const mi = start.m - 1 + k * interval;
        const y = start.y + Math.floor(mi / 12);
        const m = (mi % 12) + 1;
        const d = { y, m, d: Math.min(dom, daysInMonth(y, m)) };
        const e = emit(d);
        if (e === 'stop') return;
        if (e === 'skip') continue;
        yield d;
        if (++produced >= maxCount) return;
      }
    }
    case 'yearly':
      for (let k = 0; ; k++) {
        if (++guard > MAX_ITERATIONS) return;
        const y = start.y + k * interval;
        const d = { y, m: start.m, d: Math.min(start.d, daysInMonth(y, start.m)) };
        if (emit(d) === 'stop') return;
        yield d;
        if (++produced >= maxCount) return;
      }
  }
}

/** Generate occurrence instants in order. */
export function* occurrenceInstants(rule: RecurrenceRule, opts: RecurrenceOptions): Generator<Date> {
  zoneOf(opts.timezone);
  parseLocalTime(opts.localTime);
  for (const d of occurrenceDates(rule, opts.startDate)) yield localToInstant(d, opts.localTime, opts.timezone);
}

/** Earliest occurrence strictly after `after`, or null when the series ended. */
export function nextOccurrence(rule: RecurrenceRule, opts: RecurrenceOptions & { after: Date }): Date | null {
  const t = opts.after.getTime();
  zoneOf(opts.timezone);
  parseLocalTime(opts.localTime);
  // Skip the (comparatively expensive) zone conversion for dates that are
  // certainly before `after` (UTC offsets are within ±14h).
  const skipBefore = t - 2 * 86_400_000;
  for (const d of occurrenceDates(rule, opts.startDate)) {
    if (Date.UTC(d.y, d.m - 1, d.d, 23, 59) < skipBefore) continue;
    const inst = localToInstant(d, opts.localTime, opts.timezone);
    if (inst.getTime() > t) return inst;
  }
  return null;
}

/** Occurrences with from ≤ t ≤ to (inclusive), at most `limit` (default 1000). */
export function occurrencesBetween(
  rule: RecurrenceRule,
  opts: RecurrenceOptions & { from: Date; to: Date; limit?: number },
): Date[] {
  const out: Date[] = [];
  const from = opts.from.getTime();
  const to = opts.to.getTime();
  const limit = opts.limit ?? 1000;
  for (const inst of occurrenceInstants(rule, opts)) {
    const t = inst.getTime();
    if (t > to) break;
    if (t >= from) {
      out.push(inst);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Human description, e.g. "Every 2 weeks on Mon, Wed". */
export function describeRule(rule: RecurrenceRule): string {
  const n = rule.interval > 1 ? rule.interval : 1;
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[rule.freq];
  let s = n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (rule.freq === 'weekly' && rule.byWeekday?.length)
    s += ` on ${[...rule.byWeekday].sort((a, b) => a - b).map((d) => names[d]).join(', ')}`;
  if (rule.freq === 'monthly' && rule.byMonthDay) s += ` on day ${rule.byMonthDay}`;
  if (rule.until) s += ` until ${rule.until}`;
  if (rule.count) s += `, ${rule.count} times`;
  return s;
}
