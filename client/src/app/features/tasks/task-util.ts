import type { ActivityEvent, CustomField, Dependency, ISODate, Priority, Task, TaskStatus, WorkType } from '../../core/model/types';
import { addDays, workingDaysBetween, type WorkCalendar } from '../../core/domain/dates';
import { PRIORITY_RANK, daysBetween, localToday } from '../../shared/util/format';

/** Pure view-model helpers for task lists (tested in task-util.spec.ts). */

export const BOARD_STATUSES: TaskStatus[] = ['backlog', 'ready', 'in_progress', 'in_review', 'done'];

export interface TaskFilter {
  q: string;
  status: TaskStatus | '' | 'open';
  priority: Priority | '';
  projectId: string;
  clientId: string;
  assignee: string;
  tag: string;
  workType: WorkType | '';
  blocked: '' | 'yes' | 'no';
  ids: string[] | null;
}

export function emptyFilter(): TaskFilter {
  return { q: '', status: '', priority: '', projectId: '', clientId: '', assignee: '', tag: '', workType: '', blocked: '', ids: null };
}

export type TaskSortKey = 'due' | 'priority' | 'title' | 'status' | 'project' | 'client' | 'updated' | 'order';

export function filterTasks(tasks: readonly Task[], f: TaskFilter): Task[] {
  const q = f.q.trim().toLowerCase();
  const ids = f.ids ? new Set(f.ids) : null;
  return tasks.filter((t) => {
    if (t.archivedAt) return false;
    if (ids && !ids.has(t.id)) return false;
    if (f.status === 'open' && (t.status === 'done' || t.status === 'cancelled')) return false;
    if (f.status && f.status !== 'open' && t.status !== f.status) return false;
    if (f.priority && t.priority !== f.priority) return false;
    if (f.projectId && t.projectId !== f.projectId) return false;
    if (f.clientId && t.clientId !== f.clientId) return false;
    if (f.assignee && (t.assignee ?? '') !== f.assignee) return false;
    if (f.tag && !t.tags.includes(f.tag)) return false;
    if (f.workType && t.workType !== f.workType) return false;
    if (f.blocked === 'yes' && !t.blocked) return false;
    if (f.blocked === 'no' && t.blocked) return false;
    if (q && !`${t.title} ${t.description} ${t.tags.join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

const STATUS_ORDER: Record<TaskStatus, number> = { backlog: 0, ready: 1, in_progress: 2, in_review: 3, done: 4, cancelled: 5 };

export function sortTasks(
  tasks: Task[],
  key: TaskSortKey,
  dir: 1 | -1,
  projectName: (id: string) => string = () => '',
  clientName: (id: string | null | undefined) => string = () => '',
): Task[] {
  const cmp = (a: Task, b: Task): number => {
    switch (key) {
      case 'due':
        return cmpDate(a.dueDate, b.dueDate);
      case 'priority':
        return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      case 'title':
        return a.title.localeCompare(b.title);
      case 'status':
        return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      case 'project':
        return projectName(a.projectId).localeCompare(projectName(b.projectId));
      case 'client':
        return clientName(a.clientId).localeCompare(clientName(b.clientId));
      case 'updated':
        return a.updatedAt.localeCompare(b.updatedAt);
      case 'order':
        return a.order - b.order;
    }
  };
  return [...tasks].sort((a, b) => cmp(a, b) * dir || a.order - b.order || a.id.localeCompare(b.id));
}

function cmpDate(a?: string | null, b?: string | null) {
  if (a && b) return a.localeCompare(b);
  return a ? -1 : b ? 1 : 0;
}

/** Days an open item has been waiting/in progress (since start for WIP, else since creation). */
export function ageDays(t: Pick<Task, 'status' | 'startedAt' | 'createdAt'>, today: ISODate): number {
  const since = (t.status === 'in_progress' || t.status === 'in_review') && t.startedAt ? t.startedAt : t.createdAt;
  const d = new Date(since);
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return Math.max(0, daysBetween(local, today));
}

export function isAging(t: Task, today: ISODate, thresholdDays: number): boolean {
  if (t.status === 'done' || t.status === 'cancelled') return false;
  return ageDays(t, today) > thresholdDays;
}

/**
 * New `order` values when moving a task up/down within its column. Returns patches
 * (only changed tasks). Orders are renumbered 1000-spaced to keep them stable.
 */
export function reorderInColumn(column: readonly Task[], taskId: string, delta: -1 | 1): { id: string; order: number }[] {
  const list = [...column].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const i = list.findIndex((t) => t.id === taskId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return [];
  [list[i], list[j]] = [list[j] as Task, list[i] as Task];
  const out: { id: string; order: number }[] = [];
  list.forEach((t, idx) => {
    const order = (idx + 1) * 1000;
    if (t.order !== order) out.push({ id: t.id, order });
  });
  return out;
}

/** Safe attachment filename: strips path separators and control characters. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim();
  return (cleaned || 'file').slice(0, 120);
}

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', zip: 'application/zip',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg',
};

/** Type from the file name, for systems that don't report one. */
export function mimeForName(name: string): string {
  return MIME_BY_EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

// ------------------------------------------------------------------ missed handoffs

/** Working days a handoff may wait before it counts as missed. */
export const HANDOFF_GRACE_DAYS = 2;

export interface MissedHandoff {
  kind: 'review' | 'successor';
  message: string;
}

export interface HandoffContext {
  /** Events for this task (any type; only `status_changed` → in_review is used). */
  events: readonly Pick<ActivityEvent, 'entityId' | 'type' | 'to' | 'at'>[];
  /** Predecessor tasks of this task (undefined = deleted). */
  predecessors: readonly (Pick<Task, 'title' | 'status' | 'completedAt'> | undefined)[];
  today: ISODate;
  calendar: WorkCalendar;
}

/**
 * A handoff is missed when work sits in review without resolved feedback, or when a
 * predecessor finished and this task still hasn't started, for more than
 * HANDOFF_GRACE_DAYS working days.
 */
export function detectMissedHandoff(
  t: Pick<Task, 'id' | 'status' | 'feedbackRequestedAt' | 'feedbackResolvedAt' | 'updatedAt'>,
  ctx: HandoffContext,
): MissedHandoff | null {
  const elapsed = (iso: string) => workingDaysBetween(addDays(localToday(new Date(iso)), 1), ctx.today, ctx.calendar);
  if (t.status === 'in_review' && !t.feedbackResolvedAt) {
    let lastReview: string | null = null;
    for (const e of ctx.events) {
      if (e.entityId === t.id && e.type === 'status_changed' && e.to === 'in_review' && (!lastReview || e.at > lastReview)) lastReview = e.at;
    }
    const since = t.feedbackRequestedAt ?? lastReview ?? t.updatedAt;
    const d = elapsed(since);
    if (d > HANDOFF_GRACE_DAYS) return { kind: 'review', message: `In review for ${d} working days without feedback resolution.` };
  }
  if (t.status === 'backlog' || t.status === 'ready') {
    for (const pt of ctx.predecessors) {
      if (pt && pt.status === 'done' && pt.completedAt) {
        const d = elapsed(pt.completedAt);
        if (d > HANDOFF_GRACE_DAYS) return { kind: 'successor', message: `“${pt.title}” finished ${d} working days ago and this task hasn't started.` };
      }
    }
  }
  return null;
}

/** Missed handoffs across many tasks in O(tasks + deps + events). */
export function findMissedHandoffs(
  tasks: readonly Task[],
  deps: readonly Pick<Dependency, 'predecessorId' | 'successorId'>[],
  events: readonly Pick<ActivityEvent, 'entityId' | 'type' | 'to' | 'at'>[],
  today: ISODate,
  calendar: WorkCalendar,
): { task: Task; handoff: MissedHandoff }[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const predsOf = new Map<string, Task[]>();
  for (const d of deps) {
    const p = byId.get(d.predecessorId);
    if (!p) continue;
    const l = predsOf.get(d.successorId);
    if (l) l.push(p);
    else predsOf.set(d.successorId, [p]);
  }
  const reviewEvents = new Map<string, Pick<ActivityEvent, 'entityId' | 'type' | 'to' | 'at'>[]>();
  for (const e of events) {
    if (e.type !== 'status_changed' || e.to !== 'in_review') continue;
    const l = reviewEvents.get(e.entityId);
    if (l) l.push(e);
    else reviewEvents.set(e.entityId, [e]);
  }
  const out: { task: Task; handoff: MissedHandoff }[] = [];
  for (const t of tasks) {
    if (t.archivedAt || t.deletedAt) continue;
    if (t.status !== 'in_review' && t.status !== 'backlog' && t.status !== 'ready') continue;
    const h = detectMissedHandoff(t, { events: reviewEvents.get(t.id) ?? [], predecessors: predsOf.get(t.id) ?? [], today, calendar });
    if (h) out.push({ task: t, handoff: h });
  }
  return out;
}

/** True when a `handoff_missed` event of this kind was already logged for the task. */
export function handoffLogged(
  events: readonly Pick<ActivityEvent, 'entityId' | 'type' | 'meta'>[],
  taskId: string,
  kind: MissedHandoff['kind'],
): boolean {
  return events.some((e) => e.entityId === taskId && e.type === 'handoff_missed' && (e.meta as { kind?: string } | null)?.kind === kind);
}

// ------------------------------------------------------------------ custom fields

/** Stable key for a custom field label, unique among `existing`; null when the label is empty or taken. */
export function customFieldKey(label: string, existing: readonly CustomField[]): string | null {
  const l = label.trim();
  if (!l) return null;
  const key = l.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `field_${existing.length + 1}`;
  return existing.some((f) => f.key === key) ? null : key;
}
