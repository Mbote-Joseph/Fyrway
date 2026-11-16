/**
 * Fyrway scheduling engine (CPM over working days). See docs/scheduling.md.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * TIME MODEL
 *   Dates are calendar dates (YYYY-MM-DD). Scheduling happens on WORKING-DAY SLOTS:
 *   slot i is the i-th working day of the WorkCalendar (weekdays in `workingDays`,
 *   minus `holidays`), counted from the project start. A task occupies the half-open
 *   slot range [s, f) where f = s + D and D is its duration in working days.
 *     start date  = date of slot s          (for D > 0)
 *     finish date = date of slot f − 1      (the last working day it occupies)
 *   A milestone (D = 0) is an end-of-day event: its single date is slot f − 1 (= s − 1).
 *   So "milestone on Fri" lets FS successors start on Mon, and a milestone that follows a
 *   task finishing Fri also lands on Fri.
 *
 * DURATION (first that applies)
 *   milestone flag → 0;  durationDays (≥ 0);  working days between startDate and dueDate
 *   (inclusive);  ceil(estimateMinutes / 480);  otherwise 1 (counted as an assumption).
 *
 * DEPENDENCIES (lag L in working days; negative L = lead)
 *   FS  successor.s ≥ pred.f + L      start after the predecessor finishes
 *   SS  successor.s ≥ pred.s + L      start when the predecessor starts
 *   FF  successor.f ≥ pred.f + L      finish when the predecessor finishes
 *   SF  successor.f ≥ pred.s + L      finish when the predecessor starts
 *   Links must join two tasks of the same workspace AND project, never the same task,
 *   never duplicate a pair, and never form a cycle (validateDependency).
 *
 * FORWARD PASS (early dates), in topological order. Lower bounds on s:
 *   - project start; not-started tasks (backlog/ready) also never start before today
 *   - start_no_earlier_than: constraintDate (fallback startDate)
 *   - committed tasks with a startDate: never earlier than that date (a promise)
 *   - every dependency rule above
 *   Pinned tasks ignore those bounds: `fixed` (constraintDate ?? startDate ?? dueDate),
 *   done tasks (their recorded dates / completion day) and started tasks (their startDate
 *   or startedAt day). A pinned task that breaks a link is reported, not moved.
 * BACKWARD PASS (late dates): end = deadline (opts.deadline) or the latest early finish.
 *   finish_no_later_than caps the late finish. Total float = ls − s (working days).
 *   Critical = open task whose float ≤ 0 or equals the lowest float of all open tasks
 *   (the longest path). criticalPath lists critical tasks by early start.
 *   A critical path is only reported when inputs are SUFFICIENT: at least one active
 *   task, no dependency cycle, at least one link when there are 2+ tasks, and at most
 *   half the durations assumed. Otherwise `insufficientReasons` explains why.
 *
 * CONFLICTS are computed against each task's CURRENT planned dates (what the user sees):
 *   dependency_violation, constraint_violation, overdue, non_working_day, missing_dates
 *   (open tasks only) and negative_float (from the CPM pass).
 *
 * RESCHEDULE PROPOSALS (proposeReschedule) only push tasks that currently violate a
 * dependency (directly or because a predecessor is being pushed), forward to the earliest
 * slot that satisfies all incoming links, keeping their working-day span. `fixed` and
 * `committed` tasks are never moved — they come back as `blocked` changes with a reason.
 * Done and cancelled tasks are untouched. Nothing is applied until the user confirms.
 *
 * Cancelled, archived and deleted tasks — and links touching them — are ignored.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import type { Dependency, DependencyType, ISODate, Task, UUID } from '../model/types';
import {
  WorkCalendar,
  WorkingDayIndex,
  humanDate,
  instantToISODate,
  isValidISODate,
  isWorkingDay,
  minISODate,
  workingDaysBetween,
} from './dates';

export const DEPENDENCY_TYPES: readonly DependencyType[] = ['FS', 'SS', 'FF', 'SF'];

export const DEPENDENCY_LABELS: Record<DependencyType, string> = {
  FS: 'Finish → Start',
  SS: 'Start → Start',
  FF: 'Finish → Finish',
  SF: 'Start → Finish',
};

export interface DependencyInput {
  /** Set when validating an edit of an existing link (excluded from duplicate/cycle checks). */
  id?: UUID;
  predecessorId: UUID;
  successorId: UUID;
  type: DependencyType;
  lagDays: number;
}

export type DependencyLike = DependencyInput & { deletedAt?: string | null };

export type DependencyErrorCode =
  | 'invalid'
  | 'self'
  | 'missing'
  | 'cross-workspace'
  | 'cross-project'
  | 'duplicate'
  | 'cycle';

export type DependencyValidation =
  | { ok: true }
  | { ok: false; error: string; code: DependencyErrorCode; cycle?: UUID[] };

export type ConflictKind =
  | 'dependency_violation'
  | 'constraint_violation'
  | 'overdue'
  | 'non_working_day'
  | 'missing_dates'
  | 'negative_float';

export interface ScheduleConflict {
  taskId: UUID;
  kind: ConflictKind;
  message: string;
  /** The other task involved (dependency violations). */
  relatedTaskId?: UUID;
}

export type DurationSource = 'milestone' | 'duration' | 'dates' | 'estimate' | 'default';

export interface TaskSchedule {
  taskId: UUID;
  earlyStart: ISODate;
  earlyFinish: ISODate;
  lateStart: ISODate;
  lateFinish: ISODate;
  /** Working days the task can slip without moving the project end (negative = late). */
  totalFloat: number;
  critical: boolean;
  durationDays: number;
  durationSource: DurationSource;
  /** True when the task's dates are fixed (fixed constraint, done, or already started). */
  pinned: boolean;
}

export interface ScheduleOptions {
  projectStart: ISODate;
  today: ISODate;
  /** Optional planned end used as the backward-pass anchor (enables negative float). */
  deadline?: ISODate | null;
}

export interface ScheduleResult {
  /** Same order as the input tasks (scheduled tasks only). */
  tasks: TaskSchedule[];
  byId: Record<UUID, TaskSchedule>;
  criticalPath: UUID[];
  conflicts: ScheduleConflict[];
  sufficient: boolean;
  insufficientReasons: string[];
  /** Non-blocking notes, e.g. assumed durations. */
  assumptions: string[];
  projectStart: ISODate;
  /** Latest early finish, null when nothing is scheduled. */
  projectFinish: ISODate | null;
  /** Task ids along a dependency cycle (a → b → … → a), if any. */
  cycle: UUID[] | null;
}

export interface RescheduleChange {
  taskId: UUID;
  title: string;
  from: { start: ISODate | null; due: ISODate | null };
  to: { start: ISODate | null; due: ISODate | null };
  /** Working days moved (or that would be needed for blocked changes). */
  shiftWorkingDays: number;
  reason: string;
  /** True when the task needs to move but is fixed/committed; nothing will be applied. */
  blocked: boolean;
  warnings: string[];
}

export interface RescheduleOptions {
  today?: ISODate;
}

// ------------------------------------------------------------------ helpers

function isActive(t: Task): boolean {
  return !t.deletedAt && !t.archivedAt && t.status !== 'cancelled';
}

function liveDeps<T extends DependencyLike>(deps: T[], ids: Set<UUID>): T[] {
  return deps.filter(
    (d) => !d.deletedAt && d.predecessorId !== d.successorId && ids.has(d.predecessorId) && ids.has(d.successorId),
  );
}

function lagLabel(d: { type: DependencyType; lagDays: number }): string {
  const lag = Math.trunc(d.lagDays || 0);
  return lag === 0 ? d.type : `${d.type}${lag > 0 ? '+' : '−'}${Math.abs(lag)}d`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Duration in working days and where it came from. */
export function taskDuration(t: Task, cal: WorkCalendar): { days: number; source: DurationSource } {
  if (t.milestone) return { days: 0, source: 'milestone' };
  if (t.durationDays != null && Number.isFinite(t.durationDays) && t.durationDays >= 0) {
    return { days: Math.round(t.durationDays), source: 'duration' };
  }
  if (t.startDate && t.dueDate && isValidISODate(t.startDate) && isValidISODate(t.dueDate) && t.dueDate >= t.startDate) {
    return { days: Math.max(1, workingDaysBetween(t.startDate, t.dueDate, cal)), source: 'dates' };
  }
  if (t.estimateMinutes != null && t.estimateMinutes > 0) {
    return { days: Math.ceil(t.estimateMinutes / 480), source: 'estimate' };
  }
  return { days: 1, source: 'default' };
}

/** Slot boundary for a task "starting" on date d (milestones: end of that day). */
function startBound(idx: WorkingDayIndex, d: ISODate, D: number): number {
  return D === 0 ? idx.slotOnOrBefore(d) + 1 : idx.slotOnOrAfter(d);
}

/** Finish boundary f for a task finishing on date d. */
function finishBound(idx: WorkingDayIndex, d: ISODate): number {
  return idx.slotOnOrBefore(d) + 1;
}

function startDateOf(idx: WorkingDayIndex, s: number, D: number): ISODate {
  return idx.dateOfSlot(D === 0 ? s - 1 : s);
}

function finishDateOf(idx: WorkingDayIndex, f: number): ISODate {
  return idx.dateOfSlot(f - 1);
}

/** Current planned [s, f) from the task's own dates, or null when it has none. */
function currentSlots(t: Task, D: number, idx: WorkingDayIndex): { s: number; f: number } | null {
  const start = t.startDate && isValidISODate(t.startDate) ? t.startDate : null;
  const due = t.dueDate && isValidISODate(t.dueDate) ? t.dueDate : null;
  if (D === 0) {
    const d = due ?? start;
    if (!d) return null;
    const f = finishBound(idx, d);
    return { s: f, f };
  }
  if (start && due) {
    const s = idx.slotOnOrAfter(start);
    return { s, f: Math.max(s, finishBound(idx, due)) };
  }
  if (start) {
    const s = idx.slotOnOrAfter(start);
    return { s, f: s + D };
  }
  if (due) {
    const f = finishBound(idx, due);
    return { s: f - D, f };
  }
  return null;
}

/** Lower bound on successor start implied by one link. */
function requiredStart(type: DependencyType, lag: number, pred: { s: number; f: number }, succD: number): number {
  switch (type) {
    case 'FS':
      return pred.f + lag;
    case 'SS':
      return pred.s + lag;
    case 'FF':
      return pred.f + lag - succD;
    case 'SF':
      return pred.s + lag - succD;
  }
}

interface Graph {
  order: number[]; // topological order of task indices (cycle members appended)
  cycle: UUID[] | null;
  incoming: { from: number; type: DependencyType; lag: number }[][];
  outgoing: { to: number; type: DependencyType; lag: number }[][];
  linkCount: number;
}

function buildGraph(tasks: Task[], deps: DependencyLike[]): Graph {
  const index = new Map<UUID, number>();
  tasks.forEach((t, i) => index.set(t.id, i));
  const n = tasks.length;
  const incoming: Graph['incoming'] = Array.from({ length: n }, () => []);
  const outgoing: Graph['outgoing'] = Array.from({ length: n }, () => []);
  const live = liveDeps(deps, new Set(index.keys()));
  const indeg = new Array<number>(n).fill(0);
  for (const d of live) {
    const p = index.get(d.predecessorId) as number;
    const s = index.get(d.successorId) as number;
    const lag = Math.trunc(Number.isFinite(d.lagDays) ? d.lagDays : 0);
    incoming[s]?.push({ from: p, type: d.type, lag });
    outgoing[p]?.push({ to: s, type: d.type, lag });
    indeg[s] = (indeg[s] as number) + 1;
  }
  const order: number[] = [];
  const queue: number[] = [];
  for (let i = 0; i < n; i++) if (indeg[i] === 0) queue.push(i);
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head] as number;
    order.push(i);
    for (const e of outgoing[i] as Graph['outgoing'][number]) {
      indeg[e.to] = (indeg[e.to] as number) - 1;
      if (indeg[e.to] === 0) queue.push(e.to);
    }
  }
  let cycle: UUID[] | null = null;
  if (order.length < n) {
    const seen = new Set(order);
    const rest: number[] = [];
    for (let i = 0; i < n; i++) if (!seen.has(i)) rest.push(i);
    const restIds = new Set(rest.map((i) => (tasks[i] as Task).id));
    cycle = findCycle(live.filter((d) => restIds.has(d.predecessorId) && restIds.has(d.successorId)));
    order.push(...rest);
  }
  return { order, cycle, incoming, outgoing, linkCount: live.length };
}

// ------------------------------------------------------------------ cycles & validation

/**
 * First dependency cycle found, as task ids [a, b, …] meaning a → b → … → a,
 * or null. Deterministic: nodes and edges are explored in input order.
 */
export function findCycle(deps: DependencyLike[]): UUID[] | null {
  const adj = new Map<UUID, UUID[]>();
  for (const d of deps) {
    if (d.deletedAt) continue;
    if (!adj.has(d.predecessorId)) adj.set(d.predecessorId, []);
    if (!adj.has(d.successorId)) adj.set(d.successorId, []);
    (adj.get(d.predecessorId) as UUID[]).push(d.successorId);
  }
  const color = new Map<UUID, 0 | 1 | 2>();
  for (const root of adj.keys()) {
    if (color.get(root)) continue;
    const stack: { id: UUID; next: number }[] = [{ id: root, next: 0 }];
    const path: UUID[] = [root];
    color.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1] as { id: UUID; next: number };
      const nbrs = adj.get(top.id) as UUID[];
      if (top.next >= nbrs.length) {
        color.set(top.id, 2);
        stack.pop();
        path.pop();
        continue;
      }
      const nb = nbrs[top.next++] as UUID;
      const c = color.get(nb) ?? 0;
      if (c === 1) return path.slice(path.indexOf(nb));
      if (c === 0) {
        color.set(nb, 1);
        stack.push({ id: nb, next: 0 });
        path.push(nb);
      }
    }
  }
  return null;
}

/** Path from `from` to `to` following predecessor → successor links, or null. */
function findPath(from: UUID, to: UUID, deps: DependencyLike[]): UUID[] | null {
  const adj = new Map<UUID, UUID[]>();
  for (const d of deps) {
    const list = adj.get(d.predecessorId);
    if (list) list.push(d.successorId);
    else adj.set(d.predecessorId, [d.successorId]);
  }
  const parent = new Map<UUID, UUID | null>([[from, null]]);
  const queue: UUID[] = [from];
  for (let h = 0; h < queue.length; h++) {
    const cur = queue[h] as UUID;
    if (cur === to) {
      const out: UUID[] = [];
      for (let c: UUID | null = cur; c !== null; c = parent.get(c) ?? null) out.push(c);
      return out.reverse();
    }
    for (const nb of adj.get(cur) ?? []) {
      if (!parent.has(nb)) {
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }
  return null;
}

/** Check a proposed (or edited) link before saving it. */
export function validateDependency(
  dep: DependencyInput,
  tasks: Task[],
  existing: DependencyLike[],
): DependencyValidation {
  if (!DEPENDENCY_TYPES.includes(dep.type)) {
    return { ok: false, code: 'invalid', error: `Unknown dependency type "${String(dep.type)}". Use FS, SS, FF or SF.` };
  }
  if (!Number.isInteger(dep.lagDays) || Math.abs(dep.lagDays) > 999) {
    return { ok: false, code: 'invalid', error: 'Lag must be a whole number of working days between −999 and 999.' };
  }
  if (dep.predecessorId === dep.successorId) {
    return { ok: false, code: 'self', error: "A task can't depend on itself." };
  }
  const byId = new Map(tasks.filter((t) => !t.deletedAt).map((t) => [t.id, t]));
  const pred = byId.get(dep.predecessorId);
  const succ = byId.get(dep.successorId);
  if (!pred || !succ) {
    return { ok: false, code: 'missing', error: `${!pred ? 'Predecessor' : 'Successor'} task not found. It may have been deleted.` };
  }
  if (pred.workspaceId !== succ.workspaceId) {
    return { ok: false, code: 'cross-workspace', error: 'cross-workspace: tasks in different workspaces cannot be linked.' };
  }
  if (pred.projectId !== succ.projectId) {
    return { ok: false, code: 'cross-project', error: 'Dependencies can only link tasks in the same project.' };
  }
  const others = existing.filter((d) => !d.deletedAt && (dep.id === undefined || d.id !== dep.id));
  const dup = others.find((d) => d.predecessorId === dep.predecessorId && d.successorId === dep.successorId);
  if (dup) {
    return { ok: false, code: 'duplicate', error: `"${pred.title}" and "${succ.title}" are already linked (${lagLabel(dup)}).` };
  }
  const back = findPath(dep.successorId, dep.predecessorId, others);
  if (back) {
    const cycle = [dep.predecessorId, ...back.slice(0, -1)];
    const names = [...cycle, dep.predecessorId].map((id) => `"${byId.get(id)?.title ?? id}"`).join(' → ');
    return { ok: false, code: 'cycle', cycle, error: `This link would create a loop: ${names}.` };
  }
  return { ok: true };
}

// ------------------------------------------------------------------ CPM

/** Forward/backward pass, conflicts and critical path. See the header comment. */
export function scheduleProject(
  tasksIn: Task[],
  deps: DependencyLike[],
  cal: WorkCalendar,
  opts: ScheduleOptions,
): ScheduleResult {
  const tasks = tasksIn.filter(isActive);
  const n = tasks.length;
  const idx = new WorkingDayIndex(opts.projectStart, cal);
  const g = buildGraph(tasks, deps);
  const dur = tasks.map((t) => taskDuration(t, cal));
  const D = dur.map((d) => d.days);
  const baseSlot = idx.slotOnOrAfter(opts.projectStart);
  const todaySlot = idx.slotOnOrAfter(opts.today);

  const s = new Array<number>(n).fill(0);
  const f = new Array<number>(n).fill(0);
  const pinned = new Array<boolean>(n).fill(false);
  const cur = tasks.map((t, i) => currentSlots(t, D[i] as number, idx));

  // ---- forward pass
  for (const i of g.order) {
    const t = tasks[i] as Task;
    const Di = D[i] as number;
    const ms = Di === 0 ? 1 : 0;
    let pin: number | null = null;
    if (t.constraint === 'fixed') {
      const d = t.constraintDate ?? (Di === 0 ? (t.dueDate ?? t.startDate) : t.startDate);
      if (d && isValidISODate(d)) pin = startBound(idx, d, Di);
      else if (t.dueDate && isValidISODate(t.dueDate)) pin = finishBound(idx, t.dueDate) - Di;
    }
    if (pin === null && t.status === 'done') {
      const c = cur[i];
      if (c) pin = c.s;
      else if (t.completedAt) pin = finishBound(idx, instantToISODate(t.completedAt)) - Di;
    }
    if (pin === null && (t.status === 'in_progress' || t.status === 'in_review')) {
      const st = t.startDate && isValidISODate(t.startDate) ? t.startDate : t.startedAt ? instantToISODate(t.startedAt) : null;
      if (st) pin = startBound(idx, st, Di);
    }
    let es: number;
    if (pin !== null) {
      es = pin;
      pinned[i] = true;
    } else {
      es = baseSlot + ms;
      if (t.status === 'backlog' || t.status === 'ready') es = Math.max(es, todaySlot + ms);
      if (t.constraint === 'start_no_earlier_than') {
        const d = t.constraintDate ?? t.startDate;
        if (d && isValidISODate(d)) es = Math.max(es, startBound(idx, d, Di));
      }
      if (t.commitment === 'committed') {
        const d = Di === 0 ? (t.dueDate ?? t.startDate) : t.startDate;
        if (d && isValidISODate(d)) es = Math.max(es, startBound(idx, d, Di));
      }
      for (const e of g.incoming[i] as Graph['incoming'][number]) {
        es = Math.max(es, requiredStart(e.type, e.lag, { s: s[e.from] as number, f: f[e.from] as number }, Di));
      }
    }
    s[i] = es;
    f[i] = es + Di;
  }

  // ---- backward pass
  let maxF = -Infinity;
  for (let i = 0; i < n; i++) maxF = Math.max(maxF, f[i] as number);
  const end = opts.deadline && isValidISODate(opts.deadline) ? finishBound(idx, opts.deadline) : maxF;
  const ls = new Array<number>(n).fill(0);
  const lf = new Array<number>(n).fill(0);
  for (let k = g.order.length - 1; k >= 0; k--) {
    const i = g.order[k] as number;
    const t = tasks[i] as Task;
    const Di = D[i] as number;
    let late = end;
    if (t.constraint === 'finish_no_later_than') {
      const d = t.constraintDate ?? t.dueDate;
      if (d && isValidISODate(d)) late = Math.min(late, finishBound(idx, d));
    }
    for (const e of g.outgoing[i] as Graph['outgoing'][number]) {
      const sls = ls[e.to] as number;
      const slf = lf[e.to] as number;
      switch (e.type) {
        case 'FS':
          late = Math.min(late, sls - e.lag);
          break;
        case 'SS':
          late = Math.min(late, sls - e.lag + Di);
          break;
        case 'FF':
          late = Math.min(late, slf - e.lag);
          break;
        case 'SF':
          late = Math.min(late, slf - e.lag + Di);
          break;
      }
    }
    lf[i] = late;
    ls[i] = late - Di;
  }

  // ---- sufficiency
  const insufficientReasons: string[] = [];
  const assumptions: string[] = [];
  const assumed = dur.filter((d) => d.source === 'default').length;
  if (assumed) assumptions.push(`${plural(assumed, 'task')} assumed 1 working day (no duration, dates or estimate).`);
  if (n === 0) insufficientReasons.push('No active tasks to schedule yet.');
  if (g.cycle) {
    const byId = new Map(tasks.map((t) => [t.id, t.title]));
    const loop = [...g.cycle, g.cycle[0] as UUID].map((id) => `"${byId.get(id) ?? id}"`).join(' → ');
    insufficientReasons.push(`Dependencies loop: ${loop}. Remove one link to compute a critical path.`);
  }
  if (n > 1 && g.linkCount === 0) insufficientReasons.push('Link tasks with dependencies to find the critical path.');
  if (n > 0 && assumed * 2 > n) {
    insufficientReasons.push('Most tasks have no duration, dates or estimate. Add estimates for a reliable critical path.');
  }
  const sufficient = insufficientReasons.length === 0;

  // ---- results
  let minFloat = Infinity;
  for (let i = 0; i < n; i++) if ((tasks[i] as Task).status !== 'done') minFloat = Math.min(minFloat, (ls[i] as number) - (s[i] as number));
  const out: TaskSchedule[] = [];
  const byId: Record<UUID, TaskSchedule> = {};
  for (let i = 0; i < n; i++) {
    const t = tasks[i] as Task;
    const Di = D[i] as number;
    const float = (ls[i] as number) - (s[i] as number);
    const row: TaskSchedule = {
      taskId: t.id,
      earlyStart: startDateOf(idx, s[i] as number, Di),
      earlyFinish: finishDateOf(idx, f[i] as number),
      lateStart: startDateOf(idx, ls[i] as number, Di),
      lateFinish: finishDateOf(idx, lf[i] as number),
      totalFloat: float,
      critical: sufficient && t.status !== 'done' && (float <= 0 || float === minFloat),
      durationDays: Di,
      durationSource: (dur[i] as { source: DurationSource }).source,
      pinned: pinned[i] as boolean,
    };
    out.push(row);
    byId[t.id] = row;
  }
  const pos = new Map<number, number>();
  g.order.forEach((i, k) => pos.set(i, k));
  const criticalPath = sufficient
    ? out
        .map((r, i) => ({ r, i }))
        .filter((x) => x.r.critical)
        .sort((a, b) => (s[a.i] as number) - (s[b.i] as number) || (f[a.i] as number) - (f[b.i] as number) || (pos.get(a.i) as number) - (pos.get(b.i) as number))
        .map((x) => x.r.taskId)
    : [];

  const conflicts = computeConflicts(tasks, g, D, cur, cal, opts, ls, s);
  return {
    tasks: out,
    byId,
    criticalPath,
    conflicts,
    sufficient,
    insufficientReasons,
    assumptions,
    projectStart: opts.projectStart,
    projectFinish: n ? finishDateOf(idx, maxF) : null,
    cycle: g.cycle,
  };
}

function computeConflicts(
  tasks: Task[],
  g: Graph,
  D: number[],
  cur: ({ s: number; f: number } | null)[],
  cal: WorkCalendar,
  opts: ScheduleOptions,
  ls: number[],
  es: number[],
): ScheduleConflict[] {
  const out: ScheduleConflict[] = [];
  tasks.forEach((t, i) => {
    const open = t.status !== 'done';
    const Di = D[i] as number;
    const c = cur[i];
    // dependency violations (current dates of both sides)
    if (open && c) {
      for (const e of g.incoming[i] as Graph['incoming'][number]) {
        const pc = cur[e.from];
        if (!pc) continue;
        const need = requiredStart(e.type, e.lag, pc, Di);
        if (c.s < need) {
          const pred = tasks[e.from] as Task;
          const gap = need - c.s;
          const label = lagLabel({ type: e.type, lagDays: e.lag });
          const what =
            e.type === 'FS'
              ? `starts before "${pred.title}" finishes`
              : e.type === 'SS'
                ? `starts before "${pred.title}" starts`
                : e.type === 'FF'
                  ? `finishes before "${pred.title}" finishes`
                  : `finishes before "${pred.title}" starts`;
          out.push({
            taskId: t.id,
            relatedTaskId: pred.id,
            kind: 'dependency_violation',
            message: `${capitalize(what)} (${label}). Move it ${plural(gap, 'working day')} later.`,
          });
        }
      }
    }
    // constraints
    if (open && t.constraint !== 'asap') {
      const cd = t.constraintDate;
      if (!cd) {
        if (t.constraint === 'fixed' && !t.startDate && !t.dueDate) {
          out.push({ taskId: t.id, kind: 'constraint_violation', message: 'Fixed constraint has no date.' });
        }
      } else if (t.constraint === 'fixed') {
        const planned = Di === 0 ? (t.dueDate ?? t.startDate) : t.startDate;
        if (planned && planned !== cd) {
          out.push({ taskId: t.id, kind: 'constraint_violation', message: `Fixed to ${humanDate(cd)} but planned for ${humanDate(planned)}.` });
        }
      } else if (t.constraint === 'start_no_earlier_than') {
        const st = Di === 0 ? (t.dueDate ?? t.startDate) : t.startDate;
        if (st && st < cd) {
          out.push({ taskId: t.id, kind: 'constraint_violation', message: `Can't start before ${humanDate(cd)} but planned for ${humanDate(st)}.` });
        }
      } else if (t.constraint === 'finish_no_later_than') {
        if (t.dueDate && t.dueDate > cd) {
          out.push({ taskId: t.id, kind: 'constraint_violation', message: `Must finish by ${humanDate(cd)} but due ${humanDate(t.dueDate)}.` });
        }
      }
    }
    if (open && t.dueDate && isValidISODate(t.dueDate) && t.dueDate < opts.today) {
      out.push({ taskId: t.id, kind: 'overdue', message: `Overdue since ${humanDate(t.dueDate)}.` });
    }
    if (open) {
      for (const [label, d] of [['Start', t.startDate], ['Due', t.dueDate]] as const) {
        if (d && isValidISODate(d) && !isWorkingDay(d, cal)) {
          out.push({ taskId: t.id, kind: 'non_working_day', message: `${label} date ${humanDate(d)} is not a working day.` });
        }
      }
      if (!t.startDate || !t.dueDate) {
        const which = !t.startDate && !t.dueDate ? 'No dates yet' : !t.startDate ? 'No start date' : 'No due date';
        if (!(Di === 0 && (t.startDate || t.dueDate))) {
          out.push({ taskId: t.id, kind: 'missing_dates', message: `${which}. Fyrway scheduled it from dependencies.` });
        }
      }
      const float = (ls[i] as number) - (es[i] as number);
      if (float < 0) {
        out.push({
          taskId: t.id,
          kind: 'negative_float',
          message: `Needs ${plural(-float, 'working day')} more than its constraints allow.`,
        });
      }
    }
  });
  return out;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ------------------------------------------------------------------ reschedule proposal

/**
 * Preview of the date changes needed to satisfy dependencies. Pure: apply with
 * {@link rescheduleToPatches} after the user confirms.
 */
export function proposeReschedule(
  tasksIn: Task[],
  deps: DependencyLike[],
  cal: WorkCalendar,
  opts: RescheduleOptions = {},
): RescheduleChange[] {
  const tasks = tasksIn.filter(isActive);
  if (!tasks.length) return [];
  const anchor =
    minISODate(tasks.flatMap((t) => [t.startDate, t.dueDate].filter((d): d is string => !!d && isValidISODate(d)))) ??
    opts.today ??
    '2000-01-03';
  const idx = new WorkingDayIndex(anchor, cal);
  const g = buildGraph(tasks, deps);
  const D = tasks.map((t) => taskDuration(t, cal).days);
  const slots = tasks.map((t, i) => currentSlots(t, D[i] as number, idx));
  const moved = new Map<number, number>(); // index -> shift
  const changes: RescheduleChange[] = [];

  for (const i of g.order) {
    const t = tasks[i] as Task;
    const c = slots[i];
    if (!c || t.status === 'done') continue;
    const span = c.f - c.s;
    let need = -Infinity;
    let driver: { from: number; type: DependencyType; lag: number } | null = null;
    for (const e of g.incoming[i] as Graph['incoming'][number]) {
      const pc = slots[e.from];
      if (!pc) continue;
      const r = requiredStart(e.type, e.lag, pc, span);
      if (r > need) {
        need = r;
        driver = e;
      }
    }
    if (!driver || c.s >= need) continue;
    const shift = need - c.s;
    const pred = tasks[driver.from] as Task;
    const ns = need;
    const nf = need + span;
    const to = {
      start: t.startDate ? startDateOf(idx, ns, span) : null,
      due: t.dueDate ? finishDateOf(idx, nf) : null,
    };
    if (!t.startDate && !t.dueDate) continue;
    const why = moved.has(driver.from)
      ? `Follows "${pred.title}", which moves later (${lagLabel({ type: driver.type, lagDays: driver.lag })}).`
      : `Breaks its link to "${pred.title}" (${lagLabel({ type: driver.type, lagDays: driver.lag })}).`;
    const base = {
      taskId: t.id,
      title: t.title,
      from: { start: t.startDate ?? null, due: t.dueDate ?? null },
      to,
      shiftWorkingDays: shift,
    };
    if (t.constraint === 'fixed' || t.commitment === 'committed') {
      const kind = t.constraint === 'fixed' ? 'Fixed date' : 'Committed date';
      changes.push({
        ...base,
        blocked: true,
        reason: `${kind} — not moved. ${why} It needs ${plural(shift, 'working day')} more; review it by hand.`,
        warnings: [],
      });
      continue;
    }
    const warnings: string[] = [];
    if (t.constraint === 'finish_no_later_than' && t.constraintDate && to.due && to.due > t.constraintDate) {
      warnings.push(`Would finish after its finish-no-later-than date (${humanDate(t.constraintDate)}).`);
    }
    for (const [label, d] of [['start', to.start], ['due', to.due]] as const) {
      if (d && !isWorkingDay(d, cal)) warnings.push(`New ${label} date is not a working day.`);
    }
    slots[i] = { s: ns, f: nf };
    moved.set(i, shift);
    changes.push({ ...base, blocked: false, reason: `${why} Moves ${plural(shift, 'working day')} later.`, warnings });
  }
  return changes;
}

/** Date patches for the non-blocked changes the user confirmed. */
export function rescheduleToPatches(
  changes: RescheduleChange[],
): { taskId: UUID; patch: { startDate?: ISODate | null; dueDate?: ISODate | null } }[] {
  return changes
    .filter((c) => !c.blocked)
    .map((c) => {
      const patch: { startDate?: ISODate | null; dueDate?: ISODate | null } = {};
      if (c.to.start !== c.from.start) patch.startDate = c.to.start;
      if (c.to.due !== c.from.due) patch.dueDate = c.to.due;
      return { taskId: c.taskId, patch };
    });
}

/** Human label like "FS+2d". */
export function dependencyLabel(d: Pick<Dependency, 'type' | 'lagDays'>): string {
  return lagLabel(d);
}

/** Predecessors / successors of a task (live links only). */
export function linksOf(taskId: UUID, deps: DependencyLike[]): { predecessors: DependencyLike[]; successors: DependencyLike[] } {
  const live = deps.filter((d) => !d.deletedAt);
  return {
    predecessors: live.filter((d) => d.successorId === taskId),
    successors: live.filter((d) => d.predecessorId === taskId),
  };
}
