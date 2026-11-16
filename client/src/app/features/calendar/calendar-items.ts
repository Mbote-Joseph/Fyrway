import type { Invoice, Project, Reminder, Task, WbsNode } from '../../core/model/types';
import { computeNextFire } from '../../core/domain/reminders';
import { instantToLocal } from '../../core/domain/recurrence';

export type CalKind = 'task' | 'milestone' | 'reminder' | 'invoice';

export interface CalItem {
  key: string;
  kind: CalKind;
  date: string;
  time?: string | null;
  title: string;
  link: string;
  projectId: string | null;
  tentative: boolean;
  done: boolean;
  overdue: boolean;
  task?: Task;
  color?: string;
}

export const KIND_LABELS: Record<CalKind, string> = { task: 'Task', milestone: 'Milestone', reminder: 'Reminder', invoice: 'Invoice due' };

export interface CalSource {
  tasks: Task[];
  nodes: WbsNode[];
  reminders: Reminder[];
  invoices: Invoice[];
  projects: Map<string, Project>;
  today: string;
}

/** Map store records to calendar items (pure; unit-testable). */
export function buildCalendarItems(src: CalSource): CalItem[] {
  const out: CalItem[] = [];
  const taskById = new Map(src.tasks.map((t) => [t.id, t]));
  const nodeById = new Map(src.nodes.map((n) => [n.id, n]));
  for (const t of src.tasks) {
    if (!t.dueDate || t.archivedAt || t.status === 'cancelled') continue;
    const done = t.status === 'done';
    out.push({
      key: 't:' + t.id, kind: 'task', date: t.dueDate, time: t.dueTime, title: t.title, link: `/tasks/${t.id}`,
      projectId: t.projectId, tentative: t.commitment === 'tentative', done, overdue: !done && t.dueDate < src.today, task: t,
      color: src.projects.get(t.projectId)?.color,
    });
  }
  for (const n of src.nodes) {
    if (!n.milestone || !n.milestoneDate) continue;
    out.push({
      key: 'm:' + n.id, kind: 'milestone', date: n.milestoneDate, title: n.title, link: `/projects/${n.projectId}`,
      projectId: n.projectId, tentative: false, done: n.approved, overdue: !n.approved && n.milestoneDate < src.today,
      color: src.projects.get(n.projectId)?.color,
    });
  }
  for (const r of src.reminders) {
    if (r.state !== 'scheduled' && r.state !== 'snoozed') continue;
    const at = computeNextFire(r);
    if (!at) continue;
    let local: { date: string; time: string };
    try {
      local = instantToLocal(at, r.timezone);
    } catch {
      continue;
    }
    let projectId: string | null = null;
    let link = '/today';
    if (r.targetType === 'task') {
      projectId = taskById.get(r.targetId)?.projectId ?? null;
      link = `/tasks/${r.targetId}`;
    } else if (r.targetType === 'milestone') {
      projectId = nodeById.get(r.targetId)?.projectId ?? null;
      link = projectId ? `/projects/${projectId}` : '/projects';
    } else if (r.targetType === 'project') {
      projectId = r.targetId;
      link = `/projects/${r.targetId}`;
    } else link = `/invoices/${r.targetId}`;
    out.push({ key: 'r:' + r.id, kind: 'reminder', date: local.date, time: local.time, title: r.title, link, projectId, tentative: false, done: false, overdue: false });
  }
  for (const i of src.invoices) {
    if (!i.dueDate || i.status === 'draft' || i.status === 'void' || i.status === 'paid') continue;
    out.push({
      key: 'i:' + i.id, kind: 'invoice', date: i.dueDate, title: `Invoice ${i.number ?? ''} due`.replace('  ', ' '), link: `/invoices/${i.id}`,
      projectId: i.projectId ?? null, tentative: false, done: false, overdue: i.dueDate < src.today,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99').localeCompare(b.time ?? '99') || a.title.localeCompare(b.title));
}
