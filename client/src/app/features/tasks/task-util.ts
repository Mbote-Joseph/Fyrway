import type { ISODate, Priority, Task, TaskStatus, WorkType } from '../../core/model/types';
import { PRIORITY_RANK, daysBetween } from '../../shared/util/format';

/** Pure view-model helpers for task lists (tested in task-util.spec.ts). */

export const BOARD_STATUSES: TaskStatus[] = ['backlog', 'ready', 'in_progress', 'in_review', 'done'];

export interface TaskFilter {
  q: string;
  status: TaskStatus | '' | 'open';
  priority: Priority | '';
  projectId: string;
  assignee: string;
  tag: string;
  workType: WorkType | '';
  blocked: '' | 'yes' | 'no';
  ids: string[] | null;
}

export function emptyFilter(): TaskFilter {
  return { q: '', status: '', priority: '', projectId: '', assignee: '', tag: '', workType: '', blocked: '', ids: null };
}

export type TaskSortKey = 'due' | 'priority' | 'title' | 'status' | 'project' | 'updated' | 'order';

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

export function sortTasks(tasks: Task[], key: TaskSortKey, dir: 1 | -1, projectName: (id: string) => string = () => ''): Task[] {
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
