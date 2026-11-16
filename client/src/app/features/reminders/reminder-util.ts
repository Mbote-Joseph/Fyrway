import type { Reminder, ReminderState, ReminderTargetType } from '../../core/model/types';
import type { StoreService } from '../../core/data/store.service';

export const OFFSET_PRESETS: { minutes: number; label: string }[] = [
  { minutes: 0, label: 'At time' },
  { minutes: 5, label: '5 min before' },
  { minutes: 15, label: '15 min before' },
  { minutes: 30, label: '30 min before' },
  { minutes: 60, label: '1 h before' },
  { minutes: 1440, label: '1 day before' },
  { minutes: 2880, label: '2 days before' },
];

export const STATE_LABELS: Record<ReminderState, string> = {
  scheduled: 'Scheduled',
  snoozed: 'Snoozed',
  delivered: 'Delivered',
  missed: 'Missed',
  dismissed: 'Dismissed',
  cancelled: 'Cancelled',
};

export const STATE_CHIP: Record<ReminderState, string> = {
  scheduled: 'in-progress',
  snoozed: 'due-soon',
  delivered: 'done',
  missed: 'overdue',
  dismissed: 'planned',
  cancelled: 'planned',
};

export function offsetText(minutes: number): string {
  const p = OFFSET_PRESETS.find((o) => o.minutes === minutes);
  if (p) return p.label;
  if (minutes % 1440 === 0) return `${minutes / 1440} days before`;
  if (minutes % 60 === 0) return `${minutes / 60} h before`;
  return `${minutes} min before`;
}

export interface ReminderTargetInfo {
  title: string;
  date: string | null;
  time: string | null;
  link: string;
  exists: boolean;
}

/** Resolve the reminder target (title, anchor date/time, route). Reactive when called in computed. */
export function resolveTarget(store: StoreService, type: ReminderTargetType, id: string): ReminderTargetInfo {
  switch (type) {
    case 'task': {
      const t = store.get('task', id);
      return { title: t?.title ?? 'Task', date: t?.dueDate ?? null, time: t?.dueTime ?? null, link: `/tasks/${id}`, exists: !!t && !t.deletedAt };
    }
    case 'milestone': {
      const n = store.get('wbs_node', id);
      return { title: n?.title ?? 'Milestone', date: n?.milestoneDate ?? null, time: null, link: n ? `/projects/${n.projectId}` : '/projects', exists: !!n && !n.deletedAt };
    }
    case 'project': {
      const p = store.get('project', id);
      return { title: p?.name ?? 'Project', date: p?.plannedEnd ?? null, time: null, link: `/projects/${id}`, exists: !!p && !p.deletedAt };
    }
    case 'invoice': {
      const i = store.get('invoice', id);
      const title = i ? `Invoice ${i.number ?? 'draft'} follow-up` : 'Invoice follow-up';
      return { title, date: i?.dueDate ?? null, time: null, link: `/invoices/${id}`, exists: !!i && !i.deletedAt };
    }
  }
}

export function reminderLink(store: StoreService, r: Pick<Reminder, 'targetType' | 'targetId'>): string {
  return resolveTarget(store, r.targetType, r.targetId).link;
}

export function timeZones(): string[] {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (fn) return fn('timeZone');
  } catch {
    /* fall through */
  }
  return ['UTC', 'Africa/Nairobi', 'Asia/Dubai', 'Europe/London', 'America/New_York', 'America/Los_Angeles'];
}

export function formatInstant(iso: string | null | undefined, tz?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', ...(tz ? { timeZone: tz } : {}),
    });
  } catch {
    return new Date(iso).toLocaleString();
  }
}
