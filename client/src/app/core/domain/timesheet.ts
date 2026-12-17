/**
 * Weekly timesheet: logged time per project (and task) per day of a Monday-based week.
 * A running timer counts up to `now`. Days follow the workspace time zone.
 */
import type { ISODate, TimeEntry } from '../model/types';
import { instantToISODate, weekDates } from './dates';

export interface TimesheetRow {
  projectId: string;
  taskId: string | null;
  /** Minutes per day, Monday first (7 values). */
  minutes: number[];
  total: number;
  billable: number;
  running: boolean;
}

export interface Timesheet {
  days: ISODate[];
  rows: TimesheetRow[];
  dayTotals: number[];
  total: number;
  billable: number;
}

export function weeklyTimesheet(
  entries: readonly Pick<TimeEntry, 'projectId' | 'taskId' | 'startedAt' | 'endedAt' | 'minutes' | 'billable' | 'deletedAt'>[],
  anyDayInWeek: ISODate,
  tz = 'UTC',
  now: Date = new Date(),
): Timesheet {
  const days = weekDates(anyDayInWeek);
  const index = new Map(days.map((d, i) => [d, i]));
  const rows = new Map<string, TimesheetRow>();
  for (const e of entries) {
    if (e.deletedAt) continue;
    const day = instantToISODate(e.startedAt, tz);
    const i = index.get(day);
    if (i === undefined) continue;
    const running = !e.endedAt;
    const mins = running ? Math.max(0, Math.round((now.getTime() - new Date(e.startedAt).getTime()) / 60000)) : e.minutes;
    const k = `${e.projectId}|${e.taskId ?? ''}`;
    const r = rows.get(k) ?? { projectId: e.projectId, taskId: e.taskId ?? null, minutes: [0, 0, 0, 0, 0, 0, 0], total: 0, billable: 0, running: false };
    r.minutes[i] = (r.minutes[i] ?? 0) + mins;
    r.total += mins;
    if (e.billable) r.billable += mins;
    r.running ||= running;
    rows.set(k, r);
  }
  const list = [...rows.values()].sort((a, b) => b.total - a.total);
  const dayTotals = days.map((_, i) => list.reduce((s, r) => s + (r.minutes[i] ?? 0), 0));
  return { days, rows: list, dayTotals, total: dayTotals.reduce((a, b) => a + b, 0), billable: list.reduce((s, r) => s + r.billable, 0) };
}

/** "2:05" style hours and minutes ("" for zero). */
export function hhmm(minutes: number): string {
  if (!minutes) return '';
  const m = Math.round(minutes);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
