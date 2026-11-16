/**
 * Flow (The Phoenix Project, First Way) — WIP policies, "what's next" ranking,
 * constraint detection and flow metrics from event history. See docs/metrics.md.
 */
import { DateTime } from 'luxon';
import type {
  ActivityEvent,
  ISODate,
  ISODateTime,
  Priority,
  Project,
  Task,
  TaskStatus,
  TimeEntry,
  UUID,
  WorkType,
  WorkspaceSettings,
} from '../model/types';
import { WorkCalendar, addDays, diffDays, instantToISODate, isValidISODate, minISODate } from './dates';
import { DependencyLike, ScheduleResult, scheduleProject } from './schedule';
import { isClosed } from './task-rules';

const DAY_MS = 86_400_000;
const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
  cancelled: 'Cancelled',
};

function isWip(s: TaskStatus): boolean {
  return s === 'in_progress' || s === 'in_review';
}

function liveTask(t: Task): boolean {
  return !t.deletedAt && !t.archivedAt;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// ------------------------------------------------------------------ WIP policy

export type WipScope = 'workspace' | 'project' | 'status';

export interface WipCheck {
  allowed: boolean;
  scope: WipScope | null;
  limit: number;
  current: number;
  message: string;
}

export interface WipCheckInput {
  task: Task;
  toStatus: TaskStatus;
  tasks: Task[];
  project?: Project | null;
  settings: WorkspaceSettings;
}

/**
 * Whether moving `task` to `toStatus` respects WIP limits. Checked in order:
 * status limit (statusWipLimits[toStatus]), project limit (in_progress only,
 * project.wipLimit > 0), workspace limit (wipLimit counts in_progress + in_review;
 * not checked when moving between two WIP statuses). `current` excludes the task.
 * A limit is hit when current ≥ limit. Blocked moves can be overridden with a logged reason.
 */
export function checkWip(input: WipCheckInput): WipCheck {
  const { task, toStatus, settings, project } = input;
  if (!isWip(toStatus) || task.status === toStatus) {
    return { allowed: true, scope: null, limit: 0, current: 0, message: '' };
  }
  const others = input.tasks.filter((t) => liveTask(t) && t.id !== task.id);
  const candidates: WipCheck[] = [];

  const statusLimit = settings.statusWipLimits[toStatus] ?? 0;
  if (statusLimit > 0) {
    const current = others.filter((t) => t.status === toStatus).length;
    candidates.push({
      allowed: current < statusLimit,
      scope: 'status',
      limit: statusLimit,
      current,
      message:
        current < statusLimit
          ? `${STATUS_LABEL[toStatus]}: ${current + 1} of ${statusLimit}.`
          : `${STATUS_LABEL[toStatus]} is at its limit (${current} of ${statusLimit}). Finish or move something first, or override with a reason.`,
    });
  }
  if (toStatus === 'in_progress' && project && project.wipLimit > 0) {
    const current = others.filter((t) => t.projectId === project.id && t.status === 'in_progress').length;
    candidates.push({
      allowed: current < project.wipLimit,
      scope: 'project',
      limit: project.wipLimit,
      current,
      message:
        current < project.wipLimit
          ? `${project.name}: ${current + 1} of ${project.wipLimit} in progress.`
          : `${project.name} is at its WIP limit (${current} of ${project.wipLimit}). Finish something in this project first, or override with a reason.`,
    });
  }
  if (settings.wipLimit > 0 && !isWip(task.status)) {
    const current = others.filter((t) => isWip(t.status)).length;
    candidates.push({
      allowed: current < settings.wipLimit,
      scope: 'workspace',
      limit: settings.wipLimit,
      current,
      message:
        current < settings.wipLimit
          ? `Workspace WIP: ${current + 1} of ${settings.wipLimit}.`
          : `Your WIP limit is reached (${current} of ${settings.wipLimit}). Finish something first, or override with a reason.`,
    });
  }
  const blocked = candidates.find((c) => !c.allowed);
  if (blocked) return blocked;
  if (!candidates.length) return { allowed: true, scope: null, limit: 0, current: 0, message: '' };
  // tightest remaining headroom
  return [...candidates].sort((a, b) => a.limit - a.current - (b.limit - b.current))[0] as WipCheck;
}

/** Patch recording an explicit WIP override. Throws when the reason is empty. */
export function wipOverridePatch(reason: string): Pick<Task, 'wipOverrideReason'> {
  const r = (reason ?? '').trim();
  if (!r) throw new Error('Give a reason to override the WIP limit.');
  return { wipOverrideReason: r };
}

// ------------------------------------------------------------------ next work

export interface RankedWork {
  task: Task;
  score: number;
  reasons: string[];
  heldBack: boolean;
  heldBackReason?: string;
  critical: boolean;
  /** Open direct successors this task unblocks. */
  unblocks: number;
}

export interface RankNextWorkInput {
  tasks: Task[];
  deps: DependencyLike[];
  projects: Project[];
  today: ISODate;
  settings: WorkspaceSettings;
  /** Precomputed schedules by project id; computed when absent. */
  schedules?: Record<UUID, ScheduleResult>;
  /** Override the capacity check (default: WIP estimates ≥ weekly capacity). */
  capacityFull?: boolean;
}

const PRIORITY_SCORE: Record<Priority, number> = { urgent: 30, high: 20, medium: 10, low: 0 };
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
const INACTIVE_PROJECT = new Set(['archived', 'completed', 'on_hold']);

/**
 * Ranks open, unblocked work and explains why each item is next. Excluded: blocked,
 * done/cancelled, archived/deleted, tasks in archived/completed/on-hold projects, and
 * tasks with an unfinished FS predecessor. When WIP or weekly capacity is full,
 * not-started work is kept in the list but marked `heldBack` with a reason.
 */
export function rankNextWork(input: RankNextWorkInput): RankedWork[] {
  const { settings, today } = input;
  const tz = settings.timezone || 'UTC';
  const projects = new Map(input.projects.map((p) => [p.id, p]));
  const tasks = input.tasks.filter(liveTask);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const deps = input.deps.filter((d) => !d.deletedAt && byId.has(d.predecessorId) && byId.has(d.successorId));

  const projectOk = (t: Task) => {
    const p = projects.get(t.projectId);
    return !p || (!p.deletedAt && !p.archivedAt && !INACTIVE_PROJECT.has(p.status));
  };
  const waiting = new Set<UUID>();
  const unblocks = new Map<UUID, number>();
  for (const d of deps) {
    const pred = byId.get(d.predecessorId) as Task;
    const succ = byId.get(d.successorId) as Task;
    if (d.type === 'FS' && !isClosed(pred)) waiting.add(succ.id);
    if (!isClosed(succ)) unblocks.set(pred.id, (unblocks.get(pred.id) ?? 0) + 1);
  }
  const candidates = tasks.filter((t) => !isClosed(t) && !t.blocked && projectOk(t) && !waiting.has(t.id));

  // critical path per project
  const critical = new Set<UUID>();
  const cal: WorkCalendar = { workingDays: settings.workingDays, holidays: settings.holidays };
  for (const pid of new Set(candidates.map((t) => t.projectId))) {
    let sched = input.schedules?.[pid];
    if (!sched) {
      const ptasks = tasks.filter((t) => t.projectId === pid);
      const ids = new Set(ptasks.map((t) => t.id));
      const pdeps = deps.filter((d) => ids.has(d.predecessorId) && ids.has(d.successorId));
      if (!pdeps.length) continue;
      const p = projects.get(pid);
      const earliest = minISODate(ptasks.flatMap((t) => [t.startDate, t.dueDate]).filter((d): d is string => !!d && isValidISODate(d)));
      const projectStart = (p?.plannedStart && isValidISODate(p.plannedStart) ? p.plannedStart : null) ?? earliest ?? today;
      sched = scheduleProject(ptasks, pdeps, cal, { projectStart, today });
    }
    if (sched.sufficient) for (const id of sched.criticalPath) critical.add(id);
  }

  const capacity = Math.max(0, settings.weeklyCapacityHours) * 60;
  const wipMinutes = tasks.filter((t) => isWip(t.status)).reduce((s, t) => s + Math.max(0, t.estimateMinutes ?? 0), 0);
  const capacityFull = input.capacityFull ?? (capacity > 0 && wipMinutes >= capacity);

  const out: RankedWork[] = candidates.map((t) => {
    const reasons: string[] = [];
    let score = 0;
    if (t.status === 'in_progress') {
      score += 35;
      reasons.push('Already in progress — finish it before starting more');
    } else if (t.status === 'in_review') {
      score += 15;
      reasons.push('In review — close it out');
    }
    if (t.dueDate && isValidISODate(t.dueDate)) {
      const days = diffDays(t.dueDate, today);
      if (days < 0) {
        score += 50 + Math.min(-days, 10) * 2;
        reasons.push(`Overdue by ${plural(-days, 'day')}`);
      } else if (days === 0) {
        score += 40;
        reasons.push('Due today');
      } else if (days <= 2) {
        score += 30;
        reasons.push(days === 1 ? 'Due tomorrow' : `Due in ${days} days`);
      } else if (days <= 7) {
        score += 10;
        reasons.push('Due this week');
      }
    }
    const isCritical = critical.has(t.id);
    if (isCritical) {
      score += 25;
      reasons.push('On the critical path');
    }
    const n = unblocks.get(t.id) ?? 0;
    if (n > 0) {
      score += 8 * Math.min(n, 4);
      reasons.push(`Unblocks ${plural(n, 'task')}`);
    }
    score += PRIORITY_SCORE[t.priority];
    if (t.priority === 'urgent' || t.priority === 'high') reasons.push(`${t.priority === 'urgent' ? 'Urgent' : 'High'} priority`);
    if (t.status === 'ready') {
      score += 10;
      reasons.push('Ready to start');
    }
    if ((t.estimateMinutes != null && t.estimateMinutes > 0 && t.estimateMinutes <= 120) || t.durationDays === 1) {
      score += 5;
      reasons.push('Small work package');
    }
    const since = isWip(t.status) && t.startedAt ? t.startedAt : t.createdAt;
    const age = ageDays(since, today, tz);
    if (age !== null && age > settings.agingThresholdDays) {
      score += 5;
      reasons.push(isWip(t.status) ? `In progress for ${age} days` : `Waiting ${age} days`);
    }
    if (t.workType === 'unplanned') reasons.push('Unplanned work');

    let heldBackReason: string | undefined;
    if (!isWip(t.status)) {
      const wip = checkWip({ task: t, toStatus: 'in_progress', tasks, project: projects.get(t.projectId) ?? null, settings });
      if (!wip.allowed) {
        heldBackReason = `Held back: ${wip.scope === 'project' ? 'project WIP' : 'WIP'} limit reached (${wip.current} of ${wip.limit})`;
      } else if (capacityFull) {
        const urgentDate = t.dueDate && isValidISODate(t.dueDate) && t.dueDate <= addDays(today, 2);
        if (!urgentDate) heldBackReason = "Held back: this week's capacity is full";
      }
    }
    const item: RankedWork = { task: t, score, reasons, heldBack: !!heldBackReason, critical: isCritical, unblocks: n };
    if (heldBackReason) {
      item.heldBackReason = heldBackReason;
      item.reasons.push(heldBackReason);
    }
    return item;
  });

  return out.sort(
    (a, b) =>
      Number(a.heldBack) - Number(b.heldBack) ||
      b.score - a.score ||
      cmpNullable(a.task.dueDate, b.task.dueDate) ||
      PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] ||
      a.task.title.localeCompare(b.task.title) ||
      (a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0),
  );
}

function cmpNullable(a?: string | null, b?: string | null): number {
  if (a && b) return a < b ? -1 : a > b ? 1 : 0;
  return a ? -1 : b ? 1 : 0;
}

function ageDays(instant: string | null | undefined, today: ISODate, tz: string): number | null {
  if (!instant) return null;
  try {
    return diffDays(today, instantToISODate(instant, tz));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ constraints

export type FlowConstraintKind = 'wip_exceeded' | 'review_queue' | 'blocked_chain' | 'aging';

export interface FlowConstraint {
  kind: FlowConstraintKind;
  status?: TaskStatus;
  message: string;
  taskIds: UUID[];
  /** confirmed = a policy is broken; likely = a pattern suggests a bottleneck. */
  confidence: 'likely' | 'confirmed';
}

export interface DetectConstraintsInput {
  tasks: Task[];
  settings: WorkspaceSettings;
  events?: ActivityEvent[];
  deps?: DependencyLike[];
  now?: ISODateTime;
}

/** Likely or confirmed constraints in the current flow of work. */
export function detectConstraints(input: DetectConstraintsInput): FlowConstraint[] {
  const { settings } = input;
  const nowMs = Date.parse(input.now ?? new Date().toISOString());
  const open = input.tasks.filter((t) => liveTask(t) && !isClosed(t));
  const out: FlowConstraint[] = [];
  const inStatus = (s: TaskStatus) => open.filter((t) => t.status === s);

  for (const s of ['backlog', 'ready', 'in_progress', 'in_review'] as TaskStatus[]) {
    const limit = settings.statusWipLimits[s] ?? 0;
    const items = inStatus(s);
    if (limit > 0 && items.length > limit) {
      out.push({
        kind: 'wip_exceeded',
        status: s,
        confidence: 'confirmed',
        taskIds: items.map((t) => t.id),
        message: `${STATUS_LABEL[s]} has ${items.length} items — the limit is ${limit}.`,
      });
    }
  }
  const wip = open.filter((t) => isWip(t.status));
  if (settings.wipLimit > 0 && wip.length > settings.wipLimit) {
    out.push({
      kind: 'wip_exceeded',
      confidence: 'confirmed',
      taskIds: wip.map((t) => t.id),
      message: `${wip.length} items in progress across the workspace — the limit is ${settings.wipLimit}.`,
    });
  }

  const review = inStatus('in_review');
  const doing = inStatus('in_progress');
  if (review.length >= 3 || (review.length >= 2 && review.length > doing.length)) {
    out.push({
      kind: 'review_queue',
      status: 'in_review',
      confidence: 'likely',
      taskIds: review.map((t) => t.id),
      message: `Review is a likely constraint: ${plural(review.length, 'item')} waiting for review.`,
    });
  }

  // blocked chains via dependencies
  const blocked = open.filter((t) => t.blocked);
  const openById = new Map(open.map((t) => [t.id, t]));
  const succ = new Map<UUID, UUID[]>();
  for (const d of input.deps ?? []) {
    if (d.deletedAt || !openById.has(d.successorId)) continue;
    const l = succ.get(d.predecessorId);
    if (l) l.push(d.successorId);
    else succ.set(d.predecessorId, [d.successorId]);
  }
  const chains: FlowConstraint[] = [];
  for (const b of blocked) {
    const seen = new Set<UUID>([b.id]);
    const queue = [b.id];
    const down: UUID[] = [];
    for (let h = 0; h < queue.length; h++) {
      for (const nb of succ.get(queue[h] as UUID) ?? []) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        down.push(nb);
        queue.push(nb);
      }
    }
    if (down.length) {
      chains.push({
        kind: 'blocked_chain',
        confidence: 'confirmed',
        taskIds: [b.id, ...down],
        message: `"${b.title}" is blocked and holds up ${plural(down.length, 'downstream task')}.`,
      });
    }
  }
  chains.sort((a, b) => b.taskIds.length - a.taskIds.length);
  out.push(...chains);
  const byOwner = new Map<string, { name: string; ids: UUID[] }>();
  for (const b of blocked) {
    const name = (b.blockedBy ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const g = byOwner.get(key) ?? { name, ids: [] };
    g.ids.push(b.id);
    byOwner.set(key, g);
  }
  for (const g of [...byOwner.values()].sort((a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name))) {
    if (g.ids.length >= 2) {
      out.push({ kind: 'blocked_chain', confidence: 'likely', taskIds: g.ids, message: `${g.ids.length} items are waiting on ${g.name}.` });
    }
  }

  // aging WIP
  const firstStart = firstInProgressMap(input.events ?? []);
  const aged = wip
    .map((t) => {
      const start = firstStart.get(t.id) ?? (t.startedAt ? Date.parse(t.startedAt) : null);
      return { t, age: start === null ? null : (nowMs - start) / DAY_MS };
    })
    .filter((x): x is { t: Task; age: number } => x.age !== null && x.age > settings.agingThresholdDays)
    .sort((a, b) => b.age - a.age);
  if (aged.length) {
    out.push({
      kind: 'aging',
      confidence: 'likely',
      taskIds: aged.map((x) => x.t.id),
      message: `${plural(aged.length, 'item has', 'items have')} been in progress longer than ${settings.agingThresholdDays} days.`,
    });
  }
  return out;
}

function sortedTaskEvents(events: ActivityEvent[]): ActivityEvent[] {
  return events
    .filter((e) => e.entityType === 'task' && !e.deletedAt && !Number.isNaN(Date.parse(e.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function firstInProgressMap(events: ActivityEvent[]): Map<UUID, number> {
  const m = new Map<UUID, number>();
  for (const e of sortedTaskEvents(events)) {
    if (e.type === 'status_changed' && e.to === 'in_progress' && !m.has(e.entityId)) m.set(e.entityId, Date.parse(e.at));
  }
  return m;
}

// ------------------------------------------------------------------ flow metrics

export interface DurationStats {
  count: number;
  averageDays: number | null;
  medianDays: number | null;
  p85Days: number | null;
  items: { taskId: UUID; days: number }[];
  taskIds: UUID[];
}

export interface WorkTypeEffort {
  count: number;
  estimateMinutes: number;
  actualMinutes: number;
  taskIds: UUID[];
}

export interface FlowMetrics {
  window: { from: ISODateTime; to: ISODateTime; days: number };
  wip: { count: number; byStatus: { in_progress: number; in_review: number }; taskIds: UUID[] };
  throughput: { count: number; perWeek: number; taskIds: UUID[] };
  leadTime: DurationStats;
  cycleTime: DurationStats & { excludedTaskIds: UUID[] };
  blockedTime: {
    totalHours: number;
    items: { taskId: UUID; hours: number; open: boolean }[];
    currentlyBlockedTaskIds: UUID[];
    taskIds: UUID[];
  };
  agingWip: {
    thresholdDays: number;
    items: { taskId: UUID; ageDays: number; aging: boolean }[];
    agingTaskIds: UUID[];
    taskIds: UUID[];
  };
  plannedVsUnplanned: Record<WorkType, WorkTypeEffort> & { taskIds: UUID[]; unplannedShare: number | null };
  reopened: { count: number; taskIds: UUID[] };
}

export interface FlowMetricsInput {
  events: ActivityEvent[];
  tasks: Task[];
  /** ISODate = start of that local day; ISODateTime = exact instant. */
  from: ISODate | ISODateTime;
  /** ISODate = through the end of that local day (inclusive); ISODateTime = exclusive instant. */
  to: ISODate | ISODateTime;
  now: ISODateTime;
  timeEntries?: TimeEntry[];
  /** Zone for ISODate window bounds (default UTC). */
  timezone?: string;
  agingThresholdDays?: number;
}

function boundary(v: string, tz: string, end: boolean): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    let dt = DateTime.fromISO(v, { zone: tz });
    if (!dt.isValid) dt = DateTime.fromISO(v, { zone: 'utc' });
    dt = dt.startOf('day');
    return (end ? dt.plus({ days: 1 }) : dt).toMillis();
  }
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) throw new RangeError(`Invalid window bound "${v}"`);
  return ms;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function stats(items: { taskId: UUID; days: number }[]): DurationStats {
  const sorted = [...items].sort((a, b) => a.days - b.days || (a.taskId < b.taskId ? -1 : 1));
  const n = sorted.length;
  if (!n) return { count: 0, averageDays: null, medianDays: null, p85Days: null, items: [], taskIds: [] };
  const vals = sorted.map((x) => x.days);
  const median = n % 2 ? (vals[(n - 1) / 2] as number) : ((vals[n / 2 - 1] as number) + (vals[n / 2] as number)) / 2;
  return {
    count: n,
    averageDays: round1(vals.reduce((s, x) => s + x, 0) / n),
    medianDays: round1(median),
    p85Days: round1(vals[Math.ceil(0.85 * n) - 1] as number),
    items: sorted,
    taskIds: sorted.map((x) => x.taskId),
  };
}

/** Flow report metrics from actual event history. Definitions: docs/metrics.md. */
export function computeFlowMetrics(input: FlowMetricsInput): FlowMetrics {
  const tz = input.timezone || 'UTC';
  const from = boundary(input.from, tz, false);
  const to = boundary(input.to, tz, true);
  const now = Date.parse(input.now);
  const clipEnd = Math.min(to, now);
  const threshold = input.agingThresholdDays ?? 7;
  const tasks = input.tasks.filter((t) => !t.deletedAt);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const events = sortedTaskEvents(input.events).filter((e) => byId.has(e.entityId));
  const inWindow = (ms: number) => ms >= from && ms < to;

  const firstIP = new Map<UUID, number>();
  const lastDone = new Map<UUID, number>();
  const reopenedIds = new Set<UUID>();
  const touched = new Set<UUID>();
  const blockStart = new Map<UUID, number>();
  const blockedMs = new Map<UUID, number>();
  const lastUnblock = new Map<UUID, number>();
  const addBlocked = (id: UUID, a: number, b: number) => {
    const lo = Math.max(a, from);
    const hi = Math.min(b, clipEnd);
    if (hi > lo) blockedMs.set(id, (blockedMs.get(id) ?? 0) + (hi - lo));
    else if (!blockedMs.has(id)) blockedMs.set(id, 0);
  };

  for (const e of events) {
    const at = Date.parse(e.at);
    const id = e.entityId;
    if (e.type === 'status_changed') {
      if (inWindow(at)) touched.add(id);
      if (e.to === 'in_progress' && !firstIP.has(id)) firstIP.set(id, at);
      if (e.to === 'done') lastDone.set(id, at);
      if (e.from === 'done' && e.to !== 'done' && inWindow(at)) reopenedIds.add(id);
    } else if (e.type === 'blocked') {
      if (!blockStart.has(id)) blockStart.set(id, at);
    } else if (e.type === 'unblocked') {
      const start = blockStart.get(id) ?? (byId.get(id)?.blockedSince ? Date.parse(byId.get(id)?.blockedSince as string) : null);
      if (start !== null && !Number.isNaN(start)) addBlocked(id, start, at);
      blockStart.delete(id);
      lastUnblock.set(id, at);
    }
  }
  // fallbacks from task fields
  for (const t of tasks) {
    if (!firstIP.has(t.id) && t.startedAt) firstIP.set(t.id, Date.parse(t.startedAt));
    if (t.status === 'done' && !lastDone.has(t.id) && t.completedAt) lastDone.set(t.id, Date.parse(t.completedAt));
    const open = blockStart.get(t.id);
    if (open !== undefined) addBlocked(t.id, open, now);
    else if (t.blocked && t.blockedSince) {
      const since = Date.parse(t.blockedSince);
      if (!Number.isNaN(since) && since >= (lastUnblock.get(t.id) ?? -Infinity)) {
        addBlocked(t.id, since, now);
        blockStart.set(t.id, since);
      }
    }
  }

  // WIP (current)
  const wipTasks = tasks.filter((t) => !t.archivedAt && isWip(t.status));
  // throughput
  const doneInWindow = tasks.filter((t) => t.status === 'done' && lastDone.has(t.id) && inWindow(lastDone.get(t.id) as number));
  for (const t of doneInWindow) touched.add(t.id);
  const windowDays = Math.max(1, (to - from) / DAY_MS);

  const lead = doneInWindow.map((t) => ({ taskId: t.id, days: round1(((lastDone.get(t.id) as number) - Date.parse(t.createdAt)) / DAY_MS) }));
  const cycleItems: { taskId: UUID; days: number }[] = [];
  const excluded: UUID[] = [];
  for (const t of doneInWindow) {
    const s = firstIP.get(t.id);
    const d = lastDone.get(t.id) as number;
    if (s === undefined || s > d) excluded.push(t.id);
    else cycleItems.push({ taskId: t.id, days: round1((d - s) / DAY_MS) });
  }

  const blockedItems = [...blockedMs.entries()]
    .filter(([, ms]) => ms > 0)
    .map(([taskId, ms]) => ({ taskId, hours: round1(ms / 3_600_000), open: blockStart.has(taskId) || !!byId.get(taskId)?.blocked }))
    .sort((a, b) => b.hours - a.hours || (a.taskId < b.taskId ? -1 : 1));

  const agingItems = wipTasks
    .filter((t) => firstIP.has(t.id))
    .map((t) => {
      const ageDays = round1((now - (firstIP.get(t.id) as number)) / DAY_MS);
      return { taskId: t.id, ageDays, aging: ageDays > threshold };
    })
    .sort((a, b) => b.ageDays - a.ageDays || (a.taskId < b.taskId ? -1 : 1));

  // planned vs unplanned: tasks worked in the window
  const actualByTask = new Map<UUID, number>();
  for (const e of input.timeEntries ?? []) {
    if (e.deletedAt || !e.taskId || !byId.has(e.taskId)) continue;
    const at = Date.parse(e.startedAt);
    if (!inWindow(at)) continue;
    touched.add(e.taskId);
    actualByTask.set(e.taskId, (actualByTask.get(e.taskId) ?? 0) + Math.max(0, e.minutes || 0));
  }
  for (const t of wipTasks) touched.add(t.id);
  const effort = (): WorkTypeEffort => ({ count: 0, estimateMinutes: 0, actualMinutes: 0, taskIds: [] });
  const pvu: Record<WorkType, WorkTypeEffort> = { planned: effort(), unplanned: effort() };
  const touchedIds = tasks.filter((t) => touched.has(t.id)).map((t) => t.id);
  for (const id of touchedIds) {
    const t = byId.get(id) as Task;
    const bucket = pvu[t.workType === 'unplanned' ? 'unplanned' : 'planned'];
    bucket.count++;
    bucket.estimateMinutes += Math.max(0, t.estimateMinutes ?? 0);
    bucket.actualMinutes += actualByTask.get(id) ?? 0;
    bucket.taskIds.push(id);
  }
  const total = pvu.planned.count + pvu.unplanned.count;

  return {
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), days: round1(windowDays) },
    wip: {
      count: wipTasks.length,
      byStatus: {
        in_progress: wipTasks.filter((t) => t.status === 'in_progress').length,
        in_review: wipTasks.filter((t) => t.status === 'in_review').length,
      },
      taskIds: wipTasks.map((t) => t.id),
    },
    throughput: { count: doneInWindow.length, perWeek: round1(doneInWindow.length / (windowDays / 7)), taskIds: doneInWindow.map((t) => t.id) },
    leadTime: stats(lead),
    cycleTime: { ...stats(cycleItems), excludedTaskIds: excluded },
    blockedTime: {
      totalHours: round1(blockedItems.reduce((s, x) => s + x.hours, 0)),
      items: blockedItems,
      currentlyBlockedTaskIds: tasks.filter((t) => t.blocked && !isClosed(t)).map((t) => t.id),
      taskIds: blockedItems.map((x) => x.taskId),
    },
    agingWip: {
      thresholdDays: threshold,
      items: agingItems,
      agingTaskIds: agingItems.filter((x) => x.aging).map((x) => x.taskId),
      taskIds: agingItems.map((x) => x.taskId),
    },
    plannedVsUnplanned: { ...pvu, taskIds: touchedIds, unplannedShare: total ? Math.round((pvu.unplanned.count / total) * 100) : null },
    reopened: { count: reopenedIds.size, taskIds: tasks.filter((t) => reopenedIds.has(t.id)).map((t) => t.id) },
  };
}

