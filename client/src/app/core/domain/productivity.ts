/** Task counts from a chosen day, and how this week compares with the week before (Monday to Sunday). */
import type { ISODate, Task } from '../model/types';

export type CountPreset = 'week' | 'last7' | 'month' | 'last30' | 'year' | 'all';
export const DEFAULT_COUNT_FROM: CountPreset = 'last7';
export const COUNT_PRESETS: readonly { value: CountPreset; label: string }[] = [
  { value: 'last7', label: 'Last 7 days' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'year', label: 'This year' },
  { value: 'all', label: 'All time' },
];
/** Completed tasks shown in lists unless asked for more. */
export const DONE_WINDOW_DAYS = 7;

function utc(d: ISODate): number {
  return Date.parse(`${d}T00:00:00Z`);
}
function plusDays(d: ISODate, n: number): ISODate {
  return new Date(utc(d) + n * 86_400_000).toISOString().slice(0, 10);
}
export function weekStart(d: ISODate): ISODate {
  return plusDays(d, -((new Date(utc(d)).getUTCDay() + 6) % 7));
}
function isDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(utc(v)) && plusDays(v, 0) === v;
}

/** A stored choice: a preset, or a date that is not in the future. Anything else is the default. */
export function countFromSetting(v: unknown, today: ISODate): CountPreset | ISODate {
  if (typeof v !== 'string') return DEFAULT_COUNT_FROM;
  if (COUNT_PRESETS.some((p) => p.value === v)) return v as CountPreset;
  return isDate(v) && v <= today ? v : DEFAULT_COUNT_FROM;
}

/** First day that counts, or null for all time. */
export function countFromDate(choice: CountPreset | ISODate, today: ISODate): ISODate | null {
  switch (choice) {
    case 'all': return null;
    case 'week': return weekStart(today);
    case 'last7': return plusDays(today, -6);
    case 'month': return `${today.slice(0, 7)}-01`;
    case 'last30': return plusDays(today, -29);
    case 'year': return `${today.slice(0, 4)}-01-01`;
    default: return choice;
  }
}

/** Calendar day of an instant on this device. */
export function localDay(iso: string | null | undefined): ISODate | null {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Day a task was completed; null when it isn't done or the day is unknown. */
export function doneDay(t: Pick<Task, 'status' | 'completedAt'>): ISODate | null {
  return t.status === 'done' ? localDay(t.completedAt) : null;
}

export function doneSince(t: Pick<Task, 'status' | 'completedAt'>, from: ISODate | null): boolean {
  if (t.status !== 'done') return false;
  if (!from) return true;
  const d = doneDay(t);
  return !!d && d >= from;
}

export function taskCounts(tasks: readonly Task[], from: ISODate | null): { completed: number; added: number } {
  let completed = 0;
  let added = 0;
  for (const t of tasks) {
    if (t.status === 'cancelled') continue;
    if (doneSince(t, from)) completed++;
    if (!from || (localDay(t.createdAt) ?? '') >= from) added++;
  }
  return { completed, added };
}

/** Completed tasks per calendar day. */
export function completedByDay(tasks: readonly Task[]): ReadonlyMap<ISODate, number> {
  const out = new Map<ISODate, number>();
  for (const t of tasks) {
    const d = doneDay(t);
    if (d) out.set(d, (out.get(d) ?? 0) + 1);
  }
  return out;
}

export interface WorkCalendarDays {
  workingDays: readonly number[];
  holidays: readonly ISODate[];
}

export interface WeekStats {
  today: number;
  thisWeek: number;
  /** Per working day so far, today included. */
  thisAverage: number;
  lastWeek: number;
  /** Per working day. A week without working days counts all seven days. */
  lastAverage: number;
  lastFrom: ISODate;
  lastTo: ISODate;
}

export function weekStats(byDay: ReadonlyMap<ISODate, number>, today: ISODate, cal: WorkCalendarDays): WeekStats {
  const start = weekStart(today);
  const lastFrom = plusDays(start, -7);
  const span = (from: ISODate, days: number) => {
    let total = 0;
    let work = 0;
    for (let i = 0; i < days; i++) {
      const d = plusDays(from, i);
      total += byDay.get(d) ?? 0;
      if (cal.workingDays.includes(new Date(utc(d)).getUTCDay()) && !cal.holidays.includes(d)) work++;
    }
    return { total, work };
  };
  const last = span(lastFrom, 7);
  const elapsed = Math.round((utc(today) - utc(start)) / 86_400_000) + 1;
  const now = span(start, elapsed);
  return {
    today: byDay.get(today) ?? 0,
    thisWeek: now.total,
    thisAverage: now.total / (now.work || elapsed),
    lastWeek: last.total,
    lastAverage: last.total / (last.work || 7),
    lastFrom,
    lastTo: plusDays(lastFrom, 6),
  };
}

/** "2.4", "3". */
export function averageText(n: number): string {
  return String(Number(n.toFixed(1)));
}

/** "Last week: 12 tasks finished, an average of 2.4 a working day." */
export function lastWeekSentence(s: Pick<WeekStats, 'lastWeek' | 'lastAverage'>): string {
  if (!s.lastWeek) return 'No tasks finished last week.';
  return `Last week: ${s.lastWeek} ${s.lastWeek === 1 ? 'task' : 'tasks'} finished, an average of ${averageText(s.lastAverage)} a working day.`;
}

/** What it takes to do better than the week before. */
export function weekTarget(s: WeekStats): string {
  if (!s.lastWeek) return s.thisWeek ? 'Every task you finish this week raises your average.' : 'Finish one task to start your average.';
  const gap = s.lastWeek - s.thisWeek;
  if (gap < 0) return `You’re ${-gap} ahead of last week’s total. Keep going.`;
  if (gap === 0) return 'You’ve matched last week’s total. One more beats it.';
  return `Finish ${gap + 1} more this week to beat last week’s total.`;
}
