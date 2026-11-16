/**
 * Weekly capacity / workload and estimate-versus-actual.
 *
 * Capacity: `weeklyCapacityHours` spread evenly over the calendar's working weekdays;
 * a holiday removes that day's share, non-working days have 0 capacity.
 * Planned: each non-cancelled task's `estimateMinutes`, spread evenly across the working
 * days between its start and due dates (inclusive). Only a due date (or only a start
 * date) → all of it on that day. No dates → counted in `unscheduledMinutes` (open tasks).
 * Actual: time entries (`minutes`) on the local date of `startedAt` in the workspace zone.
 */
import type { ISODate, Task, TimeEntry, UUID, WorkspaceSettings } from '../model/types';
import {
  WorkCalendar,
  addDays,
  fromDayNumber,
  instantToISODate,
  isValidISODate,
  isWorkingDayNumber,
  startOfWeek,
  toDayNumber,
  workingDaysBetween,
} from './dates';

export interface WorkloadDay {
  date: ISODate;
  capacityMinutes: number;
  plannedMinutes: number;
  actualMinutes: number;
  overloaded: boolean;
}

export interface WorkloadProject {
  projectId: UUID;
  plannedMinutes: number;
  actualMinutes: number;
  taskIds: UUID[];
}

export interface WeeklyWorkload {
  weekStart: ISODate;
  weekEnd: ISODate;
  capacityMinutes: number;
  plannedMinutes: number;
  actualMinutes: number;
  /** Estimates of open tasks with no dates (not placed in any week). */
  unscheduledMinutes: number;
  unscheduledTaskIds: UUID[];
  overloaded: boolean;
  overloadedDays: ISODate[];
  byProject: WorkloadProject[];
  byDay: WorkloadDay[];
  /** Tasks contributing planned minutes to this week. */
  taskIds: UUID[];
}

export interface WeeklyWorkloadInput {
  tasks: Task[];
  timeEntries: TimeEntry[];
  settings: WorkspaceSettings;
  /** Any date in the week; normalized to its Monday. */
  weekStart: ISODate;
  cal?: WorkCalendar;
}

function liveTask(t: Task): boolean {
  return !t.deletedAt && !t.archivedAt && t.status !== 'cancelled';
}

export function weeklyWorkload(input: WeeklyWorkloadInput): WeeklyWorkload {
  const { settings } = input;
  const cal: WorkCalendar = input.cal ?? { workingDays: settings.workingDays, holidays: settings.holidays };
  const weekStart = startOfWeek(input.weekStart);
  const w0 = toDayNumber(weekStart);
  const w6 = w0 + 6;
  const weekdays = new Set(cal.workingDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6));
  const perWeek = weekdays.size || 7;
  const perDayCapacity = (Math.max(0, settings.weeklyCapacityHours) * 60) / perWeek;

  const planned = new Array<number>(7).fill(0);
  const actual = new Array<number>(7).fill(0);
  const projPlanned = new Map<UUID, number>();
  const projActual = new Map<UUID, number>();
  const projTasks = new Map<UUID, Set<UUID>>();
  const taskIds: UUID[] = [];
  const unscheduledTaskIds: UUID[] = [];
  let unscheduled = 0;

  const addProj = (pid: UUID, tid: UUID | null, p: number, a: number) => {
    projPlanned.set(pid, (projPlanned.get(pid) ?? 0) + p);
    projActual.set(pid, (projActual.get(pid) ?? 0) + a);
    if (!projTasks.has(pid)) projTasks.set(pid, new Set());
    if (tid) (projTasks.get(pid) as Set<UUID>).add(tid);
  };

  for (const t of input.tasks) {
    if (!liveTask(t)) continue;
    const est = t.estimateMinutes ?? 0;
    if (est <= 0) continue;
    const start = t.startDate && isValidISODate(t.startDate) ? t.startDate : null;
    const due = t.dueDate && isValidISODate(t.dueDate) ? t.dueDate : null;
    if (!start && !due) {
      if (t.status !== 'done') {
        unscheduled += est;
        unscheduledTaskIds.push(t.id);
      }
      continue;
    }
    let inWeek = 0;
    if (start && due && due > start) {
      const n = workingDaysBetween(start, due, cal);
      if (n === 0) {
        inWeek = place(toDayNumber(due), est);
      } else {
        const share = est / n;
        const a = Math.max(toDayNumber(start), w0);
        const b = Math.min(toDayNumber(due), w6);
        for (let d = a; d <= b; d++) if (isWorkingDayNumber(d, cal)) inWeek += place(d, share);
      }
    } else {
      inWeek = place(toDayNumber((due ?? start) as ISODate), est);
    }
    if (inWeek > 0) {
      taskIds.push(t.id);
      addProj(t.projectId, t.id, inWeek, 0);
    }
  }

  function place(day: number, minutes: number): number {
    if (day < w0 || day > w6) return 0;
    planned[day - w0] = (planned[day - w0] as number) + minutes;
    return minutes;
  }

  for (const e of input.timeEntries) {
    if (e.deletedAt) continue;
    let date: ISODate;
    try {
      date = instantToISODate(e.startedAt, settings.timezone || 'UTC');
    } catch {
      continue;
    }
    const d = toDayNumber(date);
    if (d < w0 || d > w6) continue;
    const m = Math.max(0, e.minutes || 0);
    actual[d - w0] = (actual[d - w0] as number) + m;
    addProj(e.projectId, e.taskId ?? null, 0, m);
  }

  const byDay: WorkloadDay[] = [];
  for (let i = 0; i < 7; i++) {
    const dn = w0 + i;
    const cap = isWorkingDayNumber(dn, cal) ? perDayCapacity : 0;
    const p = Math.round(planned[i] as number);
    byDay.push({
      date: fromDayNumber(dn),
      capacityMinutes: Math.round(cap),
      plannedMinutes: p,
      actualMinutes: Math.round(actual[i] as number),
      overloaded: p > Math.round(cap),
    });
  }
  const capacityMinutes = byDay.reduce((s, d) => s + d.capacityMinutes, 0);
  const plannedMinutes = Math.round(planned.reduce((s, x) => s + x, 0));
  const actualMinutes = Math.round(actual.reduce((s, x) => s + x, 0));
  const byProject: WorkloadProject[] = [...projPlanned.keys()]
    .map((projectId) => ({
      projectId,
      plannedMinutes: Math.round(projPlanned.get(projectId) ?? 0),
      actualMinutes: Math.round(projActual.get(projectId) ?? 0),
      taskIds: [...(projTasks.get(projectId) ?? [])],
    }))
    .sort((a, b) => b.plannedMinutes - a.plannedMinutes || b.actualMinutes - a.actualMinutes || (a.projectId < b.projectId ? -1 : 1));

  return {
    weekStart,
    weekEnd: addDays(weekStart, 6),
    capacityMinutes,
    plannedMinutes,
    actualMinutes,
    unscheduledMinutes: Math.round(unscheduled),
    unscheduledTaskIds,
    overloaded: plannedMinutes > capacityMinutes,
    overloadedDays: byDay.filter((d) => d.overloaded).map((d) => d.date),
    byProject,
    byDay,
    taskIds,
  };
}

// ------------------------------------------------------------------ estimate vs actual

export type EstimateAccuracy = 'over' | 'under' | 'on_target' | 'no_estimate';

export interface EstimateVsActualRow {
  taskId: UUID;
  title: string;
  projectId: UUID;
  estimateMinutes: number | null;
  actualMinutes: number;
  /** actual − estimate; null without an estimate. */
  varianceMinutes: number | null;
  variancePct: number | null;
  /** over/under = more than 10% off the estimate. */
  accuracy: EstimateAccuracy;
}

export interface EstimateVsActual {
  rows: EstimateVsActualRow[];
  totals: {
    estimateMinutes: number;
    /** Actual minutes logged on estimated tasks. */
    actualMinutes: number;
    varianceMinutes: number;
    variancePct: number | null;
    /** Time logged on tasks without an estimate. */
    unestimatedActualMinutes: number;
    /** Time logged without a task. */
    unlinkedMinutes: number;
  };
}

/** Per-task estimate versus logged time (tasks with an estimate or any logged time). */
export function estimateVsActual(tasks: Task[], timeEntries: TimeEntry[]): EstimateVsActual {
  const logged = new Map<UUID, number>();
  let unlinked = 0;
  for (const e of timeEntries) {
    if (e.deletedAt) continue;
    const m = Math.max(0, e.minutes || 0);
    if (e.taskId) logged.set(e.taskId, (logged.get(e.taskId) ?? 0) + m);
    else unlinked += m;
  }
  const rows: EstimateVsActualRow[] = [];
  let est = 0;
  let act = 0;
  let unest = 0;
  const known = new Set<UUID>();
  for (const t of tasks) {
    if (t.deletedAt) continue;
    known.add(t.id);
    const estimate = t.estimateMinutes != null && t.estimateMinutes > 0 ? t.estimateMinutes : null;
    const actual = logged.get(t.id) ?? 0;
    if (estimate === null && actual === 0) continue;
    const variance = estimate === null ? null : actual - estimate;
    const pct = estimate === null || variance === null ? null : Math.round((variance / estimate) * 100);
    const accuracy: EstimateAccuracy = pct === null ? 'no_estimate' : pct > 10 ? 'over' : pct < -10 ? 'under' : 'on_target';
    rows.push({ taskId: t.id, title: t.title, projectId: t.projectId, estimateMinutes: estimate, actualMinutes: actual, varianceMinutes: variance, variancePct: pct, accuracy });
    if (estimate === null) unest += actual;
    else {
      est += estimate;
      act += actual;
    }
  }
  for (const [id, m] of logged) if (!known.has(id)) unlinked += m;
  return {
    rows,
    totals: {
      estimateMinutes: est,
      actualMinutes: act,
      varianceMinutes: act - est,
      variancePct: est > 0 ? Math.round(((act - est) / est) * 100) : null,
      unestimatedActualMinutes: unest,
      unlinkedMinutes: unlinked,
    },
  };
}
