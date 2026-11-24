/** Automatic reminders ("nudges"), the daily summary and backup reminders. */
import type { AutomationSettings, ISODate, NudgeFrequency, Reminder, Task, WorkspaceSettings } from '../model/types';
import { osIdFor } from '../platform/platform';
import { isInternationalPhone } from './phone';
import { instantToLocal, localToInstant } from './recurrence';
import { RING_WINDOW_MINUTES } from './reminders';
import { lastWeekSentence, type WeekStats } from './productivity';
import { uninvoicedCount, uninvoicedSentence, type UninvoicedGroup } from './uninvoiced';

export const DEFAULT_AUTOMATION: AutomationSettings = {
  uninvoiced: { enabled: true, time: '10:00', frequency: 'daily' },
  morning: { enabled: true, time: '08:00', frequency: 'working_days' },
  evening: { enabled: true, time: '17:30', frequency: 'working_days' },
  phone: '',
  digestEmail: false,
  digestWhatsapp: false,
  backup: { enabled: true, frequency: 'weekly', time: '20:00', email: false, whatsapp: false },
  repeatMinutes: 10,
};

/** How often an unanswered reminder rings again (0 = once). */
export const REPEAT_CHOICES: readonly number[] = [5, 10, 15, 30, 0];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const FREQS: readonly NudgeFrequency[] = ['daily', 'working_days', 'weekly'];

function schedule(d: AutomationSettings['morning'], v: Partial<AutomationSettings['morning']> | undefined): AutomationSettings['morning'] {
  return {
    enabled: v?.enabled ?? d.enabled,
    time: v?.time && HHMM.test(v.time) ? v.time : d.time,
    frequency: v?.frequency && FREQS.includes(v.frequency) ? v.frequency : d.frequency,
  };
}

/** Stored settings with defaults filled in and bad values dropped. */
export function automationSettings(s: Pick<WorkspaceSettings, 'automation'> | null | undefined): AutomationSettings {
  const a = s?.automation ?? {};
  const d = DEFAULT_AUTOMATION;
  return {
    uninvoiced: schedule(d.uninvoiced, a.uninvoiced),
    morning: schedule(d.morning, a.morning),
    evening: schedule(d.evening, a.evening),
    phone: isInternationalPhone(a.phone) ? a.phone! : '',
    digestEmail: !!a.digestEmail,
    digestWhatsapp: !!a.digestWhatsapp,
    backup: {
      enabled: a.backup?.enabled ?? d.backup.enabled,
      frequency: a.backup?.frequency === 'daily' ? 'daily' : 'weekly',
      time: a.backup?.time && HHMM.test(a.backup.time) ? a.backup.time : d.backup.time,
      email: a.backup?.email ?? d.backup.email,
      whatsapp: !!a.backup?.whatsapp,
    },
    repeatMinutes: REPEAT_CHOICES.includes(a.repeatMinutes as number) ? (a.repeatMinutes as number) : d.repeatMinutes,
  };
}

// ------------------------------------------------------------------ stale tasks

/** Started tasks nobody has touched for this many days need a check. */
export const STALE_DAYS = 3;

export function staleTasks(open: readonly Task[], now: Date, days = STALE_DAYS): Task[] {
  const cutoff = now.getTime() - days * 86_400_000;
  return open
    .filter((t) => (t.status === 'in_progress' || t.status === 'in_review') && !t.blocked && Date.parse(t.updatedAt) < cutoff)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

// ------------------------------------------------------------------ nudges

export type NudgeKind = 'uninvoiced' | 'morning' | 'evening' | 'backup';

export interface NudgeFacts {
  groups: readonly UninvoicedGroup[];
  /** Open tasks of live projects. */
  open: readonly Pick<Task, 'title' | 'dueDate' | 'status'>[];
  stale: number;
  inbox: number;
  /** ISO instant of the last backup from this workspace, if known. */
  lastBackupAt: string | null;
  /** The workspace has anything worth backing up. */
  hasData: boolean;
  /** The server already sends backups automatically. */
  serverBackups: boolean;
  /** Completed tasks in the week of a day and the one before it. */
  week?: (date: ISODate) => Pick<WeekStats, 'lastWeek' | 'lastAverage'>;
}

export interface NudgePlanInput {
  settings: AutomationSettings;
  workingDays: readonly number[];
  holidays: readonly ISODate[];
  timezone: string;
  now: Date;
  facts: NudgeFacts;
  workspaceId: string;
  records?: Readonly<Record<string, NudgeRecord>>;
  /** Days ahead to schedule, so nudges keep coming when the app isn't opened. */
  days?: number;
}

/** What happened to one day's nudge on this device ("morning:2026-11-24"). */
export interface NudgeRecord {
  /** It was queued before its time, so it really went off. */
  planned?: boolean;
  ackAt?: string;
  snoozedUntil?: string;
}
/** "morning:2026-11-24" for a nudge's reminder id. */
export function nudgeDay(id: string): string | null {
  return nudgeKindOf(id) ? id.split(':').slice(1, 3).join(':') : null;
}

export const NUDGE_PREFIX = 'nudge:';
export const NUDGE_LINKS: Record<NudgeKind, string> = {
  uninvoiced: '/invoices/not-invoiced',
  morning: '/today',
  evening: '/today?show=tidy',
  backup: '/settings/data',
};

export function nudgeKindOf(id: string): NudgeKind | null {
  const k = id.startsWith(NUDGE_PREFIX) ? id.slice(NUDGE_PREFIX.length).split(':')[0] : '';
  return k in NUDGE_LINKS ? (k as NudgeKind) : null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function list(parts: string[]): string {
  return parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** Title and body of a nudge on `date`, or null when there is nothing to say. */
export function nudgeText(kind: NudgeKind, f: NudgeFacts, date: ISODate): { title: string; body: string } | null {
  switch (kind) {
    case 'uninvoiced': {
      const n = uninvoicedCount(f.groups);
      return n ? { title: `Invoice your finished work (${n})`, body: `${uninvoicedSentence(f.groups)}.` } : null;
    }
    case 'morning': {
      const overdue = f.open.filter((t) => t.dueDate && t.dueDate < date);
      const due = f.open.filter((t) => t.dueDate === date);
      const parts: string[] = [];
      if (overdue.length) parts.push(plural(overdue.length, 'overdue task'));
      if (due.length) parts.push(`${due.length} due today`);
      const week = f.week?.(date);
      // The average is reported even on a day with nothing due.
      if (!parts.length) return week?.lastWeek ? { title: 'Plan your day', body: `Nothing is due. ${lastWeekSentence(week)}` } : null;
      const first = (due[0] ?? overdue[0]).title;
      return { title: 'Plan your day', body: `${list(parts)}. Start with “${first}”.${week ? ` ${lastWeekSentence(week)}` : ''}` };
    }
    case 'evening': {
      const left = f.open.filter((t) => t.dueDate && t.dueDate <= date).length;
      const parts: string[] = [];
      if (left) parts.push(`${left} due or overdue`);
      if (f.stale) parts.push(`${f.stale} without an update`);
      if (f.inbox) parts.push(`${f.inbox} in your Inbox`);
      if (!parts.length) return null;
      return { title: 'Update your task list', body: `${list(parts)}. Mark what’s done and move the rest.` };
    }
    case 'backup': {
      if (!f.hasData) return null;
      return { title: 'Back up Fyrway', body: 'Send a fresh copy to your WhatsApp or email so you can always recover.' };
    }
  }
}

function hash(s: string): string {
  return osIdFor(s).toString(36);
}

function matches(freq: NudgeFrequency, date: ISODate, i: Pick<NudgePlanInput, 'workingDays' | 'holidays'>): boolean {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (freq === 'daily') return true;
  if (freq === 'weekly') return dow === (i.workingDays.includes(1) ? 1 : (i.workingDays[0] ?? 1));
  return i.workingDays.includes(dow) && !i.holidays.includes(date);
}

/**
 * Upcoming nudges as in-memory reminders, handed to the same scheduler as real reminders.
 * They are never stored: the id carries the day and a hash of the text, so changed wording
 * (or nothing left to say) replaces or cancels what the system had queued.
 */
export function planNudges(input: NudgePlanInput): Reminder[] {
  const { settings: s, facts, now, timezone } = input;
  const out: Reminder[] = [];
  const today = instantToLocal(now, timezone).date;
  const addDay = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const push = (kind: NudgeKind, date: ISODate, time: string) => {
    const text = nudgeText(kind, facts, date);
    if (!text) return;
    let at: Date;
    try {
      at = localToInstant(date, time, timezone);
    } catch {
      return;
    }
    const rec = input.records?.[`${kind}:${date}`];
    if (rec?.snoozedUntil) at = new Date(rec.snoozedUntil);
    // Kept after its time so it can ring again until it is opened, snoozed or stopped.
    if (at.getTime() < now.getTime() - RING_WINDOW_MINUTES * 60_000) return;
    const id = `${NUDGE_PREFIX}${kind}:${date}:${hash(`${input.workspaceId}|${time}|${text.title}|${text.body}`)}`;
    const iso = at.toISOString();
    const past = at.getTime() <= now.getTime();
    out.push({
      id,
      workspaceId: input.workspaceId,
      createdAt: iso,
      updatedAt: iso,
      version: 0,
      deletedAt: null,
      targetType: 'task',
      targetId: `${NUDGE_PREFIX}${kind}`,
      title: text.title,
      body: text.body,
      anchorAt: iso,
      offsetMinutes: 0,
      timezone,
      localTime: null,
      recurrence: null,
      nextFireAt: past ? null : iso,
      mode: 'notification',
      sound: true,
      state: past ? 'delivered' : 'scheduled',
      snoozedUntil: null,
      lastDeliveredAt: past ? iso : null,
      // Work finished after today's time creates no alarm of its own.
      ackAt: past && !rec?.planned ? iso : (rec?.ackAt ?? null),
      scheduledKey: null,
      osId: osIdFor(id),
    });
  };
  for (let d = 0; d < (input.days ?? 7); d++) {
    const date = addDay(d);
    for (const kind of ['uninvoiced', 'morning', 'evening'] as const) {
      const c = s[kind];
      if (c.enabled && matches(c.frequency, date, input)) push(kind, date, c.time);
    }
  }
  const b = s.backup;
  if (b.enabled && !facts.serverBackups) {
    const every = b.frequency === 'daily' ? 1 : 7;
    const last = facts.lastBackupAt ? instantToLocal(facts.lastBackupAt, timezone).date : null;
    let date = last ? new Date(Date.parse(`${last}T00:00:00Z`) + every * 86_400_000).toISOString().slice(0, 10) : today;
    if (date < today) date = today;
    // Today's time already passed → tomorrow.
    if (date === today && localToInstant(date, b.time, timezone).getTime() <= now.getTime()) date = addDay(1);
    push('backup', date, b.time);
  }
  return out;
}

export function backupDue(lastBackupAt: string | null, frequency: 'daily' | 'weekly', now: Date): boolean {
  if (!lastBackupAt) return true;
  // Half a day of slack so a backup made in the evening doesn't look overdue the next morning.
  const days = frequency === 'daily' ? 1.5 : 7.5;
  return now.getTime() - Date.parse(lastBackupAt) > days * 86_400_000;
}

// ------------------------------------------------------------------ summary to yourself

export interface DigestInput {
  greeting: string;
  name: string;
  date: string;
  today: ISODate;
  open: readonly (Pick<Task, 'title' | 'dueDate' | 'status' | 'blocked'> & { clientName?: string })[];
  groups: readonly UninvoicedGroup[];
  /** "USD 1,250.00" per currency owed to you. */
  owed: readonly string[];
  /** How last week went (`lastWeekSentence`). */
  lastWeek?: string;
}

/** The day's plan as a WhatsApp message to yourself (bounded: links are limited to ~2,000 characters). */
export function digestText(d: DigestInput): string {
  const line = (t: DigestInput['open'][number]) => `• ${clip(t.title, 60)}${t.clientName ? ` (${clip(t.clientName, 24)})` : ''}`;
  const section = (title: string, items: string[], max: number) =>
    items.length ? `*${title} (${items.length})*\n${items.slice(0, max).join('\n')}${items.length > max ? `\n… and ${items.length - max} more` : ''}` : '';
  const overdue = d.open.filter((t) => t.dueDate && t.dueDate < d.today).map(line);
  const due = d.open.filter((t) => t.dueDate === d.today).map(line);
  const doing = d.open.filter((t) => t.status === 'in_progress' && !(t.dueDate && t.dueDate <= d.today)).map(line);
  const blocked = d.open.filter((t) => t.blocked).length;
  const un = d.groups.map((g) => `• ${clip(g.client.name.replace(/^[~\s]+/, ''), 30)}: ${plural(g.tasks.length, 'task')}`);
  const n = uninvoicedCount(d.groups);
  const body = [
    `${d.greeting}${d.name ? ' ' + d.name : ''}, your Fyrway plan for ${d.date}:`,
    section('Overdue', overdue, 4),
    section('Due today', due, 4),
    section('In progress', doing, 3),
    blocked ? `${plural(blocked, 'task')} blocked` : '',
    un.length ? `*Not invoiced (${n})*\n${un.slice(0, 4).join('\n')}${un.length > 4 ? `\n… and ${un.length - 4} more` : ''}` : '',
    d.owed.length ? `Owed to you: ${d.owed.join(', ')}` : '',
  ].filter(Boolean);
  if (body.length === 1) body.push('Nothing is due. Enjoy the clear day.');
  if (d.lastWeek) body.push(d.lastWeek);
  return body.join('\n\n');
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
