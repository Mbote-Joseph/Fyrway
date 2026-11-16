/**
 * Date-only calendar math for planning.
 *
 * `YYYY-MM-DD` values are CALENDAR dates, not instants. Every function here
 * converts them to a UTC day number (days since 1970-01-01) and works on
 * integers, so results never depend on the device timezone or DST.
 *
 * Weekdays follow JavaScript: 0 = Sunday … 6 = Saturday.
 */
import { DateTime } from 'luxon';
import type { ISODate } from '../model/types';

export interface WorkCalendar {
  /** 0=Sun..6=Sat. Empty = every day is a working day. */
  workingDays: number[];
  holidays: ISODate[];
}

export const DEFAULT_CALENDAR: WorkCalendar = { workingDays: [1, 2, 3, 4, 5], holidays: [] };

const MS_PER_DAY = 86_400_000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Safety bound for searches across non-working days (10 years). */
const MAX_SCAN_DAYS = 3660;

// ------------------------------------------------------------------ parsing

/** True when `s` is a real calendar date in `YYYY-MM-DD` form. */
export function isValidISODate(s: unknown): s is ISODate {
  if (typeof s !== 'string') return false;
  const m = ISO_RE.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysInMonth(y, mo);
}

/** Parse `YYYY-MM-DD` to a Date at 00:00 UTC. Throws on invalid input. */
export function parseISODate(s: ISODate): Date {
  return new Date(toDayNumber(s) * MS_PER_DAY);
}

/** Format a Date's UTC calendar fields as `YYYY-MM-DD`. */
export function formatISODate(d: Date): ISODate {
  if (Number.isNaN(d.getTime())) throw new RangeError('Invalid Date');
  return fromDayNumber(Math.floor(d.getTime() / MS_PER_DAY));
}

/** Days since 1970-01-01 for a calendar date. Throws on invalid input. */
export function toDayNumber(s: ISODate): number {
  const m = ISO_RE.exec(s);
  if (!m || !isValidISODate(s)) throw new RangeError(`Invalid date "${s}" (expected YYYY-MM-DD)`);
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / MS_PER_DAY);
}

/** Inverse of {@link toDayNumber}. */
export function fromDayNumber(n: number): ISODate {
  const d = new Date(n * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const mo = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return `${String(y).padStart(4, '0')}-${pad2(mo)}-${pad2(day)}`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

// ------------------------------------------------------------------ arithmetic

export function addDays(d: ISODate, n: number): ISODate {
  return fromDayNumber(toDayNumber(d) + Math.trunc(n));
}

/** `a − b` in calendar days (positive when `a` is later), like date-fns `differenceInDays`. */
export function diffDays(a: ISODate, b: ISODate): number {
  return toDayNumber(a) - toDayNumber(b);
}

/** Add calendar months, clamping the day to the month end (Jan 31 + 1 → Feb 28/29). */
export function addMonths(d: ISODate, n: number, dayOfMonth?: number): ISODate {
  const m = ISO_RE.exec(d);
  if (!m || !isValidISODate(d)) throw new RangeError(`Invalid date "${d}"`);
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + Math.trunc(n);
  const y = Math.floor(total / 12);
  const mo = (total % 12) + 1;
  const want = dayOfMonth ?? Number(m[3]);
  const day = Math.min(Math.max(1, want), daysInMonth(y, mo));
  return `${String(y).padStart(4, '0')}-${pad2(mo)}-${pad2(day)}`;
}

/** 0=Sun..6=Sat */
export function dayOfWeek(d: ISODate): number {
  return dayNumberWeekday(toDayNumber(d));
}

export function dayNumberWeekday(n: number): number {
  // 1970-01-01 was a Thursday (4).
  return (((n + 4) % 7) + 7) % 7;
}

/** Monday on or before `d`. */
export function startOfWeek(d: ISODate): ISODate {
  const n = toDayNumber(d);
  const wd = dayNumberWeekday(n);
  return fromDayNumber(n - ((wd + 6) % 7));
}

/** The 7 dates of the Monday-based week containing `d`. */
export function weekDates(d: ISODate): ISODate[] {
  const start = toDayNumber(startOfWeek(d));
  return Array.from({ length: 7 }, (_, i) => fromDayNumber(start + i));
}

export function compareISODate(a: ISODate, b: ISODate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minISODate(dates: (ISODate | null | undefined)[]): ISODate | null {
  let out: ISODate | null = null;
  for (const d of dates) if (d && (out === null || d < out)) out = d;
  return out;
}

export function maxISODate(dates: (ISODate | null | undefined)[]): ISODate | null {
  let out: ISODate | null = null;
  for (const d of dates) if (d && (out === null || d > out)) out = d;
  return out;
}

/** Today's calendar date in `tz` (IANA), or the device zone when omitted/invalid. */
export function todayISO(tz?: string, now: Date = new Date()): ISODate {
  let dt = DateTime.fromJSDate(now);
  if (tz) {
    const zoned = dt.setZone(tz);
    if (zoned.isValid) dt = zoned;
  }
  return dt.toISODate() ?? formatISODate(now);
}

/** Calendar date of an ISO instant in `tz` (default UTC). */
export function instantToISODate(instant: string, tz = 'UTC'): ISODate {
  const dt = DateTime.fromISO(instant, { zone: 'utc' });
  if (!dt.isValid) throw new RangeError(`Invalid instant "${instant}"`);
  const zoned = dt.setZone(tz);
  return (zoned.isValid ? zoned : dt).toISODate() ?? instant.slice(0, 10);
}

// ------------------------------------------------------------------ working days

interface CompiledCalendar {
  working: boolean[];
  holidays: Set<number>;
  wLen: number;
  hLen: number;
}

const compiled = new WeakMap<WorkCalendar, CompiledCalendar>();

function compile(cal: WorkCalendar): CompiledCalendar {
  const hit = compiled.get(cal);
  // Re-validate cheaply in case the caller mutated the calendar in place.
  if (hit && hit.wLen === cal.workingDays.length && hit.hLen === cal.holidays.length) return hit;
  const days = cal.workingDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const working = Array.from({ length: 7 }, (_, i) => days.length === 0 || days.includes(i));
  const holidays = new Set<number>();
  for (const h of cal.holidays) if (isValidISODate(h)) holidays.add(toDayNumber(h));
  const out = { working, holidays, wLen: cal.workingDays.length, hLen: cal.holidays.length };
  compiled.set(cal, out);
  return out;
}

export function isWorkingDayNumber(n: number, cal: WorkCalendar): boolean {
  const c = compile(cal);
  return c.working[dayNumberWeekday(n)] === true && !c.holidays.has(n);
}

export function isWorkingDay(d: ISODate, cal: WorkCalendar): boolean {
  return isWorkingDayNumber(toDayNumber(d), cal);
}

function scan(n: number, step: 1 | -1, cal: WorkCalendar): number {
  let cur = n;
  for (let i = 0; i < MAX_SCAN_DAYS; i++) {
    if (isWorkingDayNumber(cur, cal)) return cur;
    cur += step;
  }
  throw new RangeError('Calendar has no working days within 10 years');
}

/** `d` if it is a working day, otherwise the next working day. */
export function nextWorkingDay(d: ISODate, cal: WorkCalendar): ISODate {
  return fromDayNumber(scan(toDayNumber(d), 1, cal));
}

/** `d` if it is a working day, otherwise the previous working day. */
export function previousWorkingDay(d: ISODate, cal: WorkCalendar): ISODate {
  return fromDayNumber(scan(toDayNumber(d), -1, cal));
}

/**
 * Move `n` working days from `d`.
 * - n > 0: the n-th working day strictly after `d` (Fri + 1 → Mon).
 * - n < 0: the |n|-th working day strictly before `d`.
 * - n = 0: `d` moved forward to a working day (unchanged if `d` is one).
 */
export function addWorkingDays(d: ISODate, n: number, cal: WorkCalendar): ISODate {
  const k = Math.trunc(n);
  let cur = toDayNumber(d);
  if (k === 0) return fromDayNumber(scan(cur, 1, cal));
  const step: 1 | -1 = k > 0 ? 1 : -1;
  for (let left = Math.abs(k); left > 0; left--) cur = scan(cur + step, step, cal);
  return fromDayNumber(cur);
}

/** Working days in the inclusive range [a, b]; 0 when b < a. */
export function workingDaysBetween(a: ISODate, b: ISODate, cal: WorkCalendar): number {
  const start = toDayNumber(a);
  const end = toDayNumber(b);
  if (end < start) return 0;
  const c = compile(cal);
  const perWeek = c.working.filter(Boolean).length;
  const span = end - start + 1;
  const fullWeeks = Math.floor(span / 7);
  let count = fullWeeks * perWeek;
  for (let n = start + fullWeeks * 7; n <= end; n++) if (c.working[dayNumberWeekday(n)]) count++;
  for (const h of c.holidays) if (h >= start && h <= end && c.working[dayNumberWeekday(h)]) count--;
  return count;
}

/**
 * Fast working-day ordinal index used by the scheduler. Slot `i` is the i-th
 * working day counted from `anchor` (slot 0 = first working day on/after anchor;
 * negative slots precede it). Arrays grow lazily in both directions.
 */
export class WorkingDayIndex {
  private readonly fwd: number[] = [];
  private readonly back: number[] = [];
  private readonly anchor: number;

  constructor(
    anchor: ISODate,
    private readonly cal: WorkCalendar,
  ) {
    this.anchor = toDayNumber(anchor);
  }

  /** Day number of slot `i`. */
  dayOfSlot(i: number): number {
    if (i >= 0) {
      this.growFwd(i);
      return this.fwd[i] as number;
    }
    this.growBack(-i - 1);
    return this.back[-i - 1] as number;
  }

  dateOfSlot(i: number): ISODate {
    return fromDayNumber(this.dayOfSlot(i));
  }

  /** Slot of the first working day on or after `d`. */
  slotOnOrAfter(d: ISODate | number): number {
    const day = typeof d === 'number' ? d : toDayNumber(d);
    if (day >= this.anchor) {
      while (this.fwd.length === 0 || (this.fwd[this.fwd.length - 1] as number) < day) this.growFwd(this.fwd.length);
      return lowerBound(this.fwd, day);
    }
    // day < anchor: look in back (descending day numbers)
    while (this.back.length === 0 || (this.back[this.back.length - 1] as number) >= day) this.growBack(this.back.length);
    // back[j] descending; find the smallest j with back[j] < day → slots -(j) .. ; first on/after = index j-1
    let lo = 0;
    let hi = this.back.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.back[mid] as number) >= day) lo = mid + 1;
      else hi = mid;
    }
    // back[lo-1] is the smallest working day >= day among back, if lo>0
    return lo === 0 ? 0 : -lo;
  }

  /** Slot of the last working day on or before `d`. */
  slotOnOrBefore(d: ISODate | number): number {
    const day = typeof d === 'number' ? d : toDayNumber(d);
    const s = this.slotOnOrAfter(day);
    return this.dayOfSlot(s) === day ? s : s - 1;
  }

  private growFwd(i: number): void {
    while (this.fwd.length <= i) {
      const from = this.fwd.length === 0 ? this.anchor : (this.fwd[this.fwd.length - 1] as number) + 1;
      this.fwd.push(scan(from, 1, this.cal));
    }
  }

  private growBack(j: number): void {
    while (this.back.length <= j) {
      const from = this.back.length === 0 ? this.anchor - 1 : (this.back[this.back.length - 1] as number) - 1;
      this.back.push(scan(from, -1, this.cal));
    }
  }
}

function lowerBound(arr: number[], v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((arr[mid] as number) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Format for human copy, e.g. "Mon, Nov 16". Deterministic (en-US, UTC). */
export function humanDate(d: ISODate): string {
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const n = toDayNumber(d);
  const date = new Date(n * MS_PER_DAY);
  return `${DOW[dayNumberWeekday(n)]}, ${MON[date.getUTCMonth()]} ${date.getUTCDate()}`;
}
