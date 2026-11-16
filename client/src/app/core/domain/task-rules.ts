/**
 * Task lifecycle rules shared by every view (board, list, Gantt, Today).
 *
 * Status model: backlog → ready → in_progress → in_review → done (cancelled is terminal
 * but reversible). `applyStatusChange` is the single place that stamps lifecycle fields.
 */
import type { ISODate, ISODateTime, RecurrenceRule, Task, TaskStatus, UUID } from '../model/types';
import { addDays, addMonths, dayOfWeek, daysInMonth, diffDays, isValidISODate, toDayNumber } from './dates';

export const OPEN_STATUSES: readonly TaskStatus[] = ['backlog', 'ready', 'in_progress', 'in_review'];
export const WIP_STATUSES: readonly TaskStatus[] = ['in_progress', 'in_review'];

export function isClosed(task: Pick<Task, 'status'>): boolean {
  return task.status === 'done' || task.status === 'cancelled';
}

export function isLive<T extends { deletedAt?: string | null; archivedAt?: string | null }>(r: T): boolean {
  return !r.deletedAt && !r.archivedAt;
}

/**
 * Patch to apply when `task` moves to `to`.
 * - first entry to in_progress stamps `startedAt` (kept on later re-entries)
 * - done stamps `completedAt`, sets progress 100 and clears the blocked flag
 * - leaving done (reopen) clears `completedAt`; progress drops back from 100 to the
 *   checklist ratio (or 0) so the item no longer reads as finished
 */
export function applyStatusChange(task: Task, to: TaskStatus, now: ISODateTime): Partial<Task> {
  if (task.status === to) return {};
  const patch: Partial<Task> = { status: to, updatedAt: now };
  if ((to === 'in_progress' || to === 'in_review') && !task.startedAt) patch.startedAt = now;
  if (to === 'done') {
    patch.completedAt = now;
    patch.progress = 100;
    if (task.blocked) {
      patch.blocked = false;
      patch.blockedReason = null;
      patch.blockedSince = null;
    }
  } else if (task.status === 'done') {
    patch.completedAt = null;
    if (task.progress >= 100) patch.progress = checklistRatio(task) ?? 0;
  }
  return patch;
}

export function isOverdue(task: Pick<Task, 'status' | 'dueDate'>, today: ISODate): boolean {
  return !isClosed(task) && !!task.dueDate && task.dueDate < today;
}

/** Due between today and today + days (inclusive), not closed. */
export function isDueSoon(task: Pick<Task, 'status' | 'dueDate'>, today: ISODate, days = 2): boolean {
  if (isClosed(task) || !task.dueDate) return false;
  return task.dueDate >= today && task.dueDate <= addDays(today, days);
}

function checklistRatio(task: Pick<Task, 'checklist'>): number | null {
  if (!task.checklist.length) return null;
  return Math.round((task.checklist.filter((c) => c.done).length / task.checklist.length) * 100);
}

/**
 * Progress 0..100. Done = 100. Cancelled = 0. With subtasks: roll-up weighted by
 * estimate when every subtask has one, otherwise by count. Without subtasks: the
 * manual progress, or the checklist ratio when progress was never set.
 */
export function taskProgress(task: Task, subtasks: Task[] = []): number {
  if (task.status === 'done') return 100;
  if (task.status === 'cancelled') return 0;
  const subs = subtasks.filter((s) => !s.deletedAt && s.status !== 'cancelled');
  if (subs.length) {
    const weighted = subs.every((s) => (s.estimateMinutes ?? 0) > 0);
    let num = 0;
    let den = 0;
    for (const s of subs) {
      const w = weighted ? (s.estimateMinutes as number) : 1;
      num += w * taskProgress(s);
      den += w;
    }
    return Math.round(num / den);
  }
  const manual = clamp(task.progress, 0, 100);
  if (manual === 0) return checklistRatio(task) ?? 0;
  return manual;
}

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}

// ------------------------------------------------------------------ recurrence (date-only)

/**
 * Next occurrence date after `date` for a date-only rule. Weekly rules use
 * Monday-based weeks; `byWeekday` defaults to the weekday of `date`. Monthly uses
 * `byMonthDay` (default: the day of `anchor`, else of `date`) clamped to month end.
 * Yearly clamps Feb 29 to Feb 28 in non-leap years.
 */
export function nextOccurrenceDate(date: ISODate, rule: RecurrenceRule, anchor?: ISODate): ISODate {
  const interval = Math.max(1, Math.trunc(rule.interval || 1));
  switch (rule.freq) {
    case 'daily':
      return addDays(date, interval);
    case 'weekly': {
      const days = [...new Set((rule.byWeekday?.length ? rule.byWeekday : [dayOfWeek(date)]).filter((d) => d >= 0 && d <= 6))];
      // Monday-based index: Mon=0..Sun=6
      const idx = days.map((d) => (d + 6) % 7).sort((a, b) => a - b);
      const cur = (dayOfWeek(date) + 6) % 7;
      const later = idx.find((i) => i > cur);
      if (later !== undefined) return addDays(date, later - cur);
      const weekStart = addDays(date, -cur);
      return addDays(weekStart, 7 * interval + (idx[0] as number));
    }
    case 'monthly': {
      const dom = rule.byMonthDay ?? Number((anchor ?? date).slice(8, 10));
      return addMonths(date, interval, dom);
    }
    case 'yearly': {
      const y = Number(date.slice(0, 4)) + interval;
      const m = Number(date.slice(5, 7));
      const d = Math.min(Number((anchor ?? date).slice(8, 10)), daysInMonth(y, m));
      return `${String(y).padStart(4, '0')}-${date.slice(5, 7)}-${String(d).padStart(2, '0')}`;
    }
  }
}

export interface RecurringInstanceDates {
  startDate: ISODate | null;
  dueDate: ISODate;
  /** 1-based occurrence number of the returned instance. */
  occurrence: number;
}

/**
 * Dates of the next instance of a recurring task, or null when the task has no rule,
 * no anchor date, or the series ended (`until` passed or `count` reached).
 * The anchor is `dueDate` (else `startDate`); the start keeps its offset from the due date.
 * `occurrence` is the 1-based number of `task` in its series (default 1).
 */
export function nextRecurringInstance(task: Task, occurrence = 1): RecurringInstanceDates | null {
  const rule = task.recurrence;
  if (!rule) return null;
  const anchor = task.dueDate ?? task.startDate;
  if (!anchor || !isValidISODate(anchor)) return null;
  if (rule.count != null && occurrence >= rule.count) return null;
  const next = nextOccurrenceDate(anchor, rule);
  if (rule.until && next > rule.until) return null;
  if (task.dueDate) {
    const offset = task.startDate ? diffDays(task.startDate, task.dueDate) : null;
    return { dueDate: next, startDate: offset === null ? null : addDays(next, offset), occurrence: occurrence + 1 };
  }
  return { startDate: next, dueDate: next, occurrence: occurrence + 1 };
}

/** A fresh Task record for the next instance (status ready, checklist reset). */
export function createNextRecurringTask(
  task: Task,
  ctx: { newId: () => UUID; now: ISODateTime; occurrence?: number },
): Task | null {
  const next = nextRecurringInstance(task, ctx.occurrence ?? 1);
  if (!next) return null;
  return {
    ...task,
    id: ctx.newId(),
    createdAt: ctx.now,
    updatedAt: ctx.now,
    version: 0,
    deletedAt: null,
    status: 'ready',
    startDate: next.startDate,
    dueDate: task.dueDate ? next.dueDate : next.startDate,
    progress: 0,
    startedAt: null,
    completedAt: null,
    archivedAt: null,
    blocked: false,
    blockedReason: null,
    blockedSince: null,
    blockedBy: null,
    wipOverrideReason: null,
    feedbackRequestedAt: null,
    feedbackResolvedAt: null,
    checklist: task.checklist.map((c) => ({ ...c, done: false })),
    acceptance: task.acceptance.map((c) => ({ ...c, done: false })),
    recurrenceSourceId: task.recurrenceSourceId ?? task.id,
  };
}

// ------------------------------------------------------------------ record builder

export interface TaskInit extends Partial<Task> {
  projectId: UUID;
  workspaceId: UUID;
  title: string;
}

/** Complete Task record with Fyrway defaults (used by generators and templates). */
export function buildTask(init: TaskInit, ctx: { id: UUID; now: ISODateTime }): Task {
  return {
    id: ctx.id,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    version: 0,
    deletedAt: null,
    wbsNodeId: null,
    parentTaskId: null,
    description: '',
    status: 'backlog',
    priority: 'medium',
    workType: 'planned',
    assignee: null,
    startDate: null,
    dueDate: null,
    dueTime: null,
    durationDays: null,
    estimateMinutes: null,
    constraint: 'asap',
    constraintDate: null,
    commitment: 'tentative',
    milestone: false,
    blocked: false,
    blockedReason: null,
    blockedSince: null,
    blockedBy: null,
    checklist: [],
    acceptance: [],
    tags: [],
    recurrence: null,
    recurrenceSourceId: null,
    progress: 0,
    order: 0,
    nextAction: null,
    reviewNotes: null,
    billable: false,
    customFields: [],
    startedAt: null,
    completedAt: null,
    archivedAt: null,
    wipOverrideReason: null,
    origin: 'manual',
    ...init,
  };
}

/** Deterministic UUID-shaped id derived from a seed string (for reproducible drafts). */
export function deterministicId(seed: string): UUID {
  // cyrb128-style mixing → 4×32-bit words
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const hex = [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16] as string, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Convenience used in tests and views. */
export function daysUntil(due: ISODate, today: ISODate): number {
  return toDayNumber(due) - toDayNumber(today);
}

