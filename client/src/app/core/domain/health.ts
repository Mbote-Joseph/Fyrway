/**
 * Project health with human reasons. Levels, worst wins:
 *  - done         project completed, or every non-cancelled task is done
 *  - not_started  no task started or done yet and the planned start is not in the past
 *  - off_track    planned end passed with open work · ≥3 overdue tasks or ≥25% overdue ·
 *                 critical path ≥5 days past planned end · occurred risk with impact ≥4
 *  - at_risk      any overdue · blocked work · critical path past planned end ·
 *                 negative float · high open risk (probability × impact ≥ 12) ·
 *                 issue follow-up overdue · progress ≥25 points behind elapsed time
 *  - on_track     otherwise
 */
import type { Dependency, ISODate, Issue, Project, Risk, Task } from '../model/types';
import { diffDays, humanDate, toDayNumber } from './dates';
import type { ScheduleResult } from './schedule';
import { isOverdue, taskProgress } from './task-rules';

export type HealthLevel = 'on_track' | 'at_risk' | 'off_track' | 'not_started' | 'done';

export interface ProjectHealthInput {
  project: Project;
  tasks: Task[];
  deps?: Dependency[];
  schedule?: ScheduleResult | null;
  today: ISODate;
  risks?: Risk[];
  issues?: Issue[];
}

export interface ProjectHealth {
  level: HealthLevel;
  progress: number;
  reasons: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Project progress: estimate-weighted when every open task has an estimate, else by count. */
export function projectProgress(tasks: Task[]): number {
  const live = tasks.filter((t) => !t.deletedAt && t.status !== 'cancelled' && !t.parentTaskId);
  if (!live.length) return 0;
  const subs = new Map<string, Task[]>();
  for (const t of tasks) if (t.parentTaskId && !t.deletedAt) subs.set(t.parentTaskId, [...(subs.get(t.parentTaskId) ?? []), t]);
  const weighted = live.every((t) => (t.estimateMinutes ?? 0) > 0);
  let num = 0;
  let den = 0;
  for (const t of live) {
    const w = weighted ? (t.estimateMinutes as number) : 1;
    num += w * taskProgress(t, subs.get(t.id) ?? []);
    den += w;
  }
  return Math.round(num / den);
}

export function projectHealth(input: ProjectHealthInput): ProjectHealth {
  const { project, today } = input;
  const tasks = input.tasks.filter((t) => !t.deletedAt && !t.archivedAt && t.status !== 'cancelled' && t.projectId === project.id);
  const progress = projectProgress(tasks);
  const open = tasks.filter((t) => t.status !== 'done');

  if (project.status === 'completed' || (tasks.length > 0 && open.length === 0)) {
    return { level: 'done', progress: tasks.length ? progress : 100, reasons: ['All work is done.'] };
  }
  const started = tasks.some((t) => t.status === 'in_progress' || t.status === 'in_review' || t.status === 'done' || !!t.startedAt);
  if (!tasks.length) {
    return { level: 'not_started', progress: 0, reasons: ['No tasks yet. Add work or start from a template.'] };
  }
  if (!started && (!project.plannedStart || project.plannedStart >= today) && !open.some((t) => isOverdue(t, today))) {
    const when = project.plannedStart && project.plannedStart > today ? ` Starts ${humanDate(project.plannedStart)}.` : '';
    return { level: 'not_started', progress, reasons: [`Nothing started yet.${when}`] };
  }

  const RANK = { on_track: 0, at_risk: 1, off_track: 2 } as const;
  let level: keyof typeof RANK = 'on_track';
  const reasons: string[] = [];
  const raise = (to: 'at_risk' | 'off_track', reason: string) => {
    reasons.push(reason);
    if (RANK[to] > RANK[level]) level = to;
  };

  const end = project.plannedEnd ?? null;
  if (end && end < today) raise('off_track', `Planned end (${humanDate(end)}) has passed with ${plural(open.length, 'open task')}.`);

  const overdue = open.filter((t) => isOverdue(t, today));
  if (overdue.length) {
    const severe = overdue.length >= 3 || overdue.length / tasks.length >= 0.25;
    raise(severe ? 'off_track' : 'at_risk', `${plural(overdue.length, 'task')} overdue`);
  }

  const blocked = open.filter((t) => t.blocked);
  if (blocked.length) {
    const first = blocked[0] as Task;
    const why = blocked.length === 1 && first.blockedReason ? `: ${first.blockedReason}` : '';
    const blockedIds = new Set(blocked.map((t) => t.id));
    const openIds = new Set(open.map((t) => t.id));
    const waiting = new Set(
      (input.deps ?? [])
        .filter((d) => !d.deletedAt && blockedIds.has(d.predecessorId) && openIds.has(d.successorId) && !blockedIds.has(d.successorId))
        .map((d) => d.successorId),
    ).size;
    const holding = waiting ? ` (holding up ${plural(waiting, 'more task')})` : '';
    raise('at_risk', `${plural(blocked.length, 'blocked task')}${why}${holding}`);
  }

  const sched = input.schedule;
  if (sched && end && sched.projectFinish && sched.projectFinish > end) {
    const slip = diffDays(sched.projectFinish, end);
    const label = sched.sufficient ? 'Critical path slips' : 'Schedule finishes';
    raise(slip >= 5 ? 'off_track' : 'at_risk', `${label} ${plural(slip, 'day')} past planned end`);
  }
  if (sched) {
    const neg = sched.conflicts.filter((c) => c.kind === 'negative_float').length;
    if (neg) raise('at_risk', `${plural(neg, 'task')} can't meet their date constraints`);
  }

  const risks = (input.risks ?? []).filter((r) => !r.deletedAt && r.projectId === project.id);
  for (const r of risks) {
    if (r.status === 'occurred' && r.impact >= 4) raise('off_track', `Risk occurred: ${r.title}`);
    else if ((r.status === 'open' || r.status === 'mitigating') && r.probability * r.impact >= 12) raise('at_risk', `High risk open: ${r.title}`);
  }
  const issues = (input.issues ?? []).filter((i) => !i.deletedAt && i.projectId === project.id && i.status !== 'resolved');
  const lateIssues = issues.filter((i) => i.followUpDate && i.followUpDate < today);
  if (lateIssues.length) raise('at_risk', `${plural(lateIssues.length, 'issue')} past follow-up date`);

  if (project.plannedStart && end && end > project.plannedStart && today > project.plannedStart) {
    const total = toDayNumber(end) - toDayNumber(project.plannedStart);
    const elapsed = Math.min(total, toDayNumber(today) - toDayNumber(project.plannedStart));
    const expected = Math.round((elapsed / total) * 100);
    if (expected - progress >= 25) raise('at_risk', `Progress ${progress}% vs ${expected}% of time elapsed`);
  }

  if (!reasons.length) reasons.push(open.length ? `${plural(open.length, 'open task')}, nothing late or blocked.` : 'On track.');
  return { level, progress, reasons };
}
