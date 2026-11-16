/**
 * Schedule baselines: snapshot planned dates/durations and compare later plans to them.
 * Deltas are in CALENDAR days (positive = later / longer).
 */
import type { Baseline, BaselineEntry, ISODate, Task, UUID } from '../model/types';
import { diffDays } from './dates';
import type { ScheduleResult } from './schedule';

function plannedDates(t: Task, schedule?: ScheduleResult): { start: ISODate | null; finish: ISODate | null; duration: number | null } {
  const s = schedule?.byId[t.id];
  return {
    start: t.startDate ?? s?.earlyStart ?? null,
    finish: t.dueDate ?? s?.earlyFinish ?? null,
    duration: t.durationDays ?? s?.durationDays ?? null,
  };
}

/** Snapshot of every live, non-cancelled task. Uses task dates, falling back to the schedule. */
export function captureBaseline(tasks: Task[], schedule?: ScheduleResult): BaselineEntry[] {
  return tasks
    .filter((t) => !t.deletedAt && t.status !== 'cancelled')
    .map((t) => {
      const p = plannedDates(t, schedule);
      return {
        taskId: t.id,
        title: t.title,
        start: p.start,
        finish: p.finish,
        durationDays: p.duration,
        estimateMinutes: t.estimateMinutes ?? null,
      };
    });
}

export type BaselineStatus = 'unchanged' | 'slipped' | 'pulled_in' | 'added' | 'removed';

export interface BaselineComparison {
  taskId: UUID;
  title: string;
  /** Calendar days current start − baseline start (null when either side has no date). */
  startDelta: number | null;
  finishDelta: number | null;
  durationDelta: number | null;
  status: BaselineStatus;
  baseline: BaselineEntry | null;
  current: { start: ISODate | null; finish: ISODate | null; durationDays: number | null } | null;
}

const delta = (a: ISODate | null | undefined, b: ISODate | null | undefined): number | null => (a && b ? diffDays(a, b) : null);

/**
 * Compare current tasks with a baseline. Status uses the finish delta (start delta when no
 * finish): > 0 slipped, < 0 pulled in. Tasks absent from the baseline are `added`; baseline
 * tasks now deleted, cancelled or missing are `removed`. Rows: baseline order, then added.
 */
export function compareToBaseline(baseline: BaselineEntry[] | Baseline, tasks: Task[], schedule?: ScheduleResult): BaselineComparison[] {
  const entries = Array.isArray(baseline) ? baseline : baseline.entries;
  const live = new Map(tasks.filter((t) => !t.deletedAt && t.status !== 'cancelled').map((t) => [t.id, t]));
  const seen = new Set<UUID>();
  const out: BaselineComparison[] = [];
  for (const e of entries) {
    seen.add(e.taskId);
    const t = live.get(e.taskId);
    if (!t) {
      out.push({ taskId: e.taskId, title: e.title, startDelta: null, finishDelta: null, durationDelta: null, status: 'removed', baseline: e, current: null });
      continue;
    }
    const p = plannedDates(t, schedule);
    const startDelta = delta(p.start, e.start);
    const finishDelta = delta(p.finish, e.finish);
    const durationDelta = p.duration != null && e.durationDays != null ? p.duration - e.durationDays : null;
    const key = finishDelta ?? startDelta ?? 0;
    out.push({
      taskId: t.id,
      title: t.title,
      startDelta,
      finishDelta,
      durationDelta,
      status: key > 0 ? 'slipped' : key < 0 ? 'pulled_in' : 'unchanged',
      baseline: e,
      current: { start: p.start, finish: p.finish, durationDays: p.duration },
    });
  }
  for (const t of live.values()) {
    if (seen.has(t.id)) continue;
    const p = plannedDates(t, schedule);
    out.push({
      taskId: t.id,
      title: t.title,
      startDelta: null,
      finishDelta: null,
      durationDelta: null,
      status: 'added',
      baseline: null,
      current: { start: p.start, finish: p.finish, durationDays: p.duration },
    });
  }
  return out;
}

/** Counts per status plus the largest finish slip, for a one-line summary. */
export function summarizeBaseline(rows: BaselineComparison[]): { counts: Record<BaselineStatus, number>; maxSlipDays: number; text: string } {
  const counts: Record<BaselineStatus, number> = { unchanged: 0, slipped: 0, pulled_in: 0, added: 0, removed: 0 };
  let maxSlipDays = 0;
  for (const r of rows) {
    counts[r.status]++;
    if (r.status === 'slipped') maxSlipDays = Math.max(maxSlipDays, r.finishDelta ?? r.startDelta ?? 0);
  }
  const parts: string[] = [];
  if (counts.slipped) parts.push(`${counts.slipped} slipped (up to ${maxSlipDays} ${maxSlipDays === 1 ? 'day' : 'days'})`);
  if (counts.pulled_in) parts.push(`${counts.pulled_in} pulled in`);
  if (counts.added) parts.push(`${counts.added} added`);
  if (counts.removed) parts.push(`${counts.removed} removed`);
  return { counts, maxSlipDays, text: parts.length ? `Since baseline: ${parts.join(', ')}.` : 'On baseline. Nothing moved.' };
}
