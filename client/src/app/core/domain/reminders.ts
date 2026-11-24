/**
 * Reminder model + idempotent OS schedule reconciliation (see docs/reminders.md).
 *
 * A Reminder record is durable (synced) state. The OS notification queue is a
 * derived cache: `reconcileReminders` compares the wanted notifications with
 * the OS pending list and returns the minimal schedule/cancel delta plus
 * record patches. Running it again with the resulting pending set is a no-op.
 *
 * Dedup key: `${reminderId}@${fireAtISO}`; OS id: `osIdFor(key)`.
 */
import type {
  ISODateTime,
  RecurrenceRule,
  Reminder,
  ReminderTargetType,
  UUID,
} from '../model/types';
import { osIdFor, type OsNotification } from '../platform/platform';
import { instantToLocal, nextOccurrence } from './recurrence';

export const PRIVATE_TITLE = 'Fyrway reminder';
export const PRIVATE_BODY = 'Open Fyrway to view details';

export interface ReminderTarget {
  type: ReminderTargetType;
  id: UUID;
  title: string;
  /** Due instant (UTC ISO). For recurring reminders: the first occurrence. */
  anchorAt: ISODateTime;
  timezone: string;
  /** Optional body text; defaults to a description of the offset. */
  body?: string;
}

export interface BuildRemindersInput {
  target: ReminderTarget;
  /** Minutes before anchor; duplicates are removed. */
  offsets: readonly number[];
  mode: Reminder['mode'];
  sound: boolean;
  recurrence?: RecurrenceRule | null;
  /** HH:mm wall-clock time for recurrence (defaults to the anchor's local time). */
  localTime?: string | null;
  workspaceId: UUID;
  now: ISODateTime;
  newId: () => UUID;
}

const MIN = 60_000;

function ms(iso: ISODateTime | Date): number {
  const t = typeof iso === 'string' ? Date.parse(iso) : iso.getTime();
  if (Number.isNaN(t)) throw new RangeError(`Invalid instant: ${String(iso)}`);
  return t;
}
const toIso = (t: number): ISODateTime => new Date(t).toISOString();

export function reminderKey(reminderId: UUID, fireAt: ISODateTime): string {
  return `${reminderId}@${fireAt}`;
}

/** Minutes an unanswered reminder keeps ringing (phones limit how many alerts can be queued). */
export const RING_WINDOW_MINUTES = 180;
/** Repeats given to every queued reminder, soonest first, before any gets more. */
const FIRST_REPEATS = 6;

/** The `n`th repeat of an unanswered reminder: "<id>~r<n>@<instant of the repeat>". */
export function repeatKey(reminderId: UUID, n: number, at: ISODateTime): string {
  return `${reminderId}~r${n}@${at}`;
}
export function repeatCount(repeatMinutes: number): number {
  return repeatMinutes > 0 ? Math.floor(RING_WINDOW_MINUTES / repeatMinutes) : 0;
}

/** OS ids of the reminder's alert at `base` (n = 0) and its repeats. */
export function ringOsIds(reminderId: UUID, base: ISODateTime, repeatMinutes: number): number[] {
  const ids = [osIdFor(reminderKey(reminderId, base))];
  for (let n = 1; n <= repeatCount(repeatMinutes); n++) ids.push(osIdFor(repeatKey(reminderId, n, toIso(ms(base) + n * repeatMinutes * MIN))));
  return ids;
}

/** When the reminder went off, while nobody has opened, snoozed or stopped it yet; else null. */
export function ringingSince(r: Reminder, now: ISODateTime | Date): ISODateTime | null {
  if (r.deletedAt || r.state === 'cancelled' || r.state === 'dismissed') return null;
  const t = ms(now);
  let base: ISODateTime | null = null;
  const due = r.state === 'missed' ? (r.nextFireAt ?? null) : computeNextFire(r);
  if (due && ms(due) <= t) base = due;
  else if (r.state !== 'snoozed') base = r.lastDeliveredAt ?? null;
  if (!base) return null;
  const at = ms(base);
  if (at > t || t - at >= RING_WINDOW_MINUTES * MIN) return null;
  return r.ackAt && ms(r.ackAt) >= at ? null : toIso(at);
}

export function parseReminderKey(key: string): { reminderId: string; at: ISODateTime; repeat?: number } | null {
  const i = key.lastIndexOf('@');
  if (i <= 0) return null;
  const at = key.slice(i + 1);
  if (Number.isNaN(Date.parse(at))) return null;
  const m = /^(.+)~r(\d+)$/.exec(key.slice(0, i));
  return m ? { reminderId: m[1], at, repeat: Number(m[2]) } : { reminderId: key.slice(0, i), at };
}

/** "Due now", "Due in 15 minutes", "Due in 1 hour 30 minutes", "Due in 2 days". */
export function offsetLabel(minutes: number): string {
  if (minutes === 0) return 'Due now';
  const after = minutes < 0;
  let m = Math.abs(minutes);
  const parts: string[] = [];
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const d = Math.floor(m / 1440);
  m -= d * 1440;
  const h = Math.floor(m / 60);
  m -= h * 60;
  if (d) parts.push(unit(d, 'day'));
  if (h) parts.push(unit(h, 'hour'));
  if (m) parts.push(unit(m, 'minute'));
  return after ? `Overdue by ${parts.join(' ')}` : `Due in ${parts.join(' ')}`;
}

/** One reminder record per distinct offset. */
export function buildReminders(input: BuildRemindersInput): Reminder[] {
  const { target, now } = input;
  ms(target.anchorAt);
  const offsets = [...new Set(input.offsets)];
  for (const o of offsets) if (!Number.isInteger(o)) throw new RangeError(`Invalid offset ${o}`);
  const recurrence = input.recurrence ?? null;
  const localTime = input.localTime ?? (recurrence ? instantToLocal(target.anchorAt, target.timezone).time : null);
  return offsets
    .sort((a, b) => b - a)
    .map((offsetMinutes) => {
      const id = input.newId();
      const r: Reminder = {
        id,
        workspaceId: input.workspaceId,
        createdAt: now,
        updatedAt: now,
        version: 0,
        deletedAt: null,
        targetType: target.type,
        targetId: target.id,
        title: target.title,
        body: target.body ?? offsetLabel(offsetMinutes),
        anchorAt: target.anchorAt,
        offsetMinutes,
        timezone: target.timezone,
        localTime,
        recurrence,
        nextFireAt: null,
        mode: input.mode,
        sound: input.sound,
        state: 'scheduled',
        snoozedUntil: null,
        lastDeliveredAt: null,
        scheduledKey: null,
        osId: osIdFor(id),
      };
      r.nextFireAt = computeNextFire(r, now);
      return r;
    });
}

/** Recurring: first fire (occurrence − offset) strictly after `after`. */
export function recurringFireAfter(r: Reminder, after: number): number | null {
  if (!r.recurrence) return null;
  const local = instantToLocal(r.anchorAt, r.timezone);
  const occ = nextOccurrence(r.recurrence, {
    startDate: local.date,
    localTime: r.localTime ?? local.time,
    timezone: r.timezone,
    after: new Date(after + r.offsetMinutes * MIN),
  });
  return occ ? occ.getTime() - r.offsetMinutes * MIN : null;
}

/** True when the reminder can never fire again without user action. */
export function isInactive(r: Reminder): boolean {
  return (
    !!r.deletedAt ||
    r.state === 'cancelled' ||
    r.state === 'dismissed' ||
    r.state === 'delivered' ||
    r.state === 'missed'
  );
}

/**
 * The instant this reminder should next fire (may be in the past when it is
 * due but not yet handled), or null. `snoozedUntil` wins. For recurring
 * reminders, `lastDeliveredAt` is the cursor of the last handled occurrence.
 */
export function computeNextFire(r: Reminder, _now?: ISODateTime | Date): ISODateTime | null {
  if (isInactive(r)) return null;
  if (r.state === 'snoozed' && r.snoozedUntil) return toIso(ms(r.snoozedUntil));
  if (!r.recurrence) return toIso(ms(r.anchorAt) - r.offsetMinutes * MIN);
  const cursor = r.lastDeliveredAt ? ms(r.lastDeliveredAt) : ms(r.createdAt) - MIN;
  const next = recurringFireAfter(r, cursor);
  return next === null ? null : toIso(next);
}

export function snoozeReminder(r: Reminder, minutes: number, now: ISODateTime): Partial<Reminder> {
  if (!(minutes > 0)) throw new RangeError('Snooze minutes must be > 0');
  const until = toIso(ms(now) + Math.round(minutes) * MIN);
  const patch: Partial<Reminder> = { state: 'snoozed', snoozedUntil: until, nextFireAt: until, ackAt: now, updatedAt: now };
  if (r.recurrence) {
    // The occurrence being snoozed counts as handled for the series cursor.
    // After it rang, nextFireAt is already the following occurrence: that one must still come.
    const rang = ringingSince(r, now);
    const cur = rang ? ms(rang) : Math.max(r.lastDeliveredAt ? ms(r.lastDeliveredAt) : -Infinity, r.nextFireAt ? ms(r.nextFireAt) : -Infinity);
    if (Number.isFinite(cur)) patch.lastDeliveredAt = toIso(cur);
  }
  return patch;
}

/** One-off → dismissed. Recurring → advance to the next future occurrence. */
export function dismissReminder(r: Reminder, now: ISODateTime): Partial<Reminder> {
  if (!r.recurrence) return { state: 'dismissed', snoozedUntil: null, nextFireAt: null, ackAt: now, updatedAt: now };
  const cursor = Math.max(
    r.lastDeliveredAt ? ms(r.lastDeliveredAt) : -Infinity,
    // Stopping one that rang keeps the next occurrence; dismissing an upcoming one skips it.
    r.nextFireAt && !ringingSince(r, now) ? ms(r.nextFireAt) : -Infinity,
    ms(now),
  );
  const next = recurringFireAfter(r, cursor);
  if (next === null) return { state: 'dismissed', snoozedUntil: null, nextFireAt: null, lastDeliveredAt: toIso(cursor), ackAt: toIso(cursor), updatedAt: now };
  return { state: 'scheduled', snoozedUntil: null, nextFireAt: toIso(next), lastDeliveredAt: toIso(cursor), ackAt: toIso(cursor), updatedAt: now };
}

// ------------------------------------------------------------------ reconcile

export interface PendingOsNotification {
  osId: number;
  key?: string;
  at?: string;
}

export interface ReconcileInput {
  reminders: readonly Reminder[];
  pending: readonly PendingOsNotification[];
  now: ISODateTime | Date;
  privacyMode: boolean;
  horizonDays?: number;
  /** Keep below the OS limit (iOS allows 64 pending local notifications). */
  maxPending?: number;
  deepLinkFor?: (r: Reminder) => string;
  /** Ring unanswered reminders again every N minutes (0 or missing = once). Silent reminders never repeat. */
  repeatMinutes?: number;
  /** Reminder ids whose OS entries must be replaced (e.g. title edited). */
  forceReschedule?: readonly UUID[];
}

export interface ReconcileResult {
  /** Apply `cancel` BEFORE `schedule` (a forced reschedule reuses the osId). */
  schedule: OsNotification[];
  cancel: number[];
  patches: { id: UUID; patch: Partial<Reminder> }[];
  /** Fire instants that passed without an OS notification (surface in-app). */
  missed: { reminderId: UUID; at: ISODateTime; title: string }[];
  /** Fire instants that passed while handed to the OS (assumed delivered). */
  delivered: { reminderId: UUID; at: ISODateTime }[];
}

export function defaultDeepLink(r: Pick<Reminder, 'targetType' | 'targetId'>): string {
  return `/${r.targetType}s/${r.targetId}`;
}

function dedupKey(r: Reminder, at: ISODateTime): string {
  return `${r.targetType}:${r.targetId}:${r.mode}@${at}`;
}

export function reconcileReminders(input: ReconcileInput): ReconcileResult {
  const now = ms(input.now);
  const horizonEnd = now + (input.horizonDays ?? 30) * 86_400_000;
  const maxPending = input.maxPending ?? 60;
  const deepLinkFor = input.deepLinkFor ?? defaultDeepLink;
  const every = input.repeatMinutes ?? 0;
  const repeats = repeatCount(every);
  // Keep room for repeats of the soonest reminders.
  const maxFirst = repeats ? Math.max(1, maxPending - Math.ceil(maxPending * 0.4)) : maxPending;
  const force = new Set(input.forceReschedule ?? []);
  const reminders = [...input.reminders].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byId = new Map(reminders.map((r) => [r.id, r]));

  // Fire instants already handed to the OS, per target (cross-record dedup).
  const covered = new Set<string>();
  for (const r of reminders) {
    const k = r.scheduledKey ? parseReminderKey(r.scheduledKey) : null;
    if (k) covered.add(dedupKey(r, k.at));
  }

  const patches = new Map<UUID, Partial<Reminder>>();
  const setPatch = (orig: Reminder, cur: Reminder, patch: Partial<Reminder>) => {
    Object.assign(cur, patch);
    const p = patches.get(orig.id) ?? {};
    for (const [k, v] of Object.entries(patch) as [keyof Reminder, unknown][]) {
      if (orig[k] === v || (orig[k] == null && v == null)) delete (p as Record<string, unknown>)[k];
      else (p as Record<string, unknown>)[k] = v;
    }
    patches.set(orig.id, p);
  };

  const missed: ReconcileResult['missed'] = [];
  const delivered: ReconcileResult['delivered'] = [];
  const candidates: { r: Reminder; cur: Reminder; at: ISODateTime; t: number; key: string }[] = [];

  for (const orig of reminders) {
    if (isInactive(orig)) continue;
    const cur: Reminder = { ...orig };
    let lastMissed: ISODateTime | null = null;
    for (let guard = 0; guard < 10_000; guard++) {
      const fire = computeNextFire(cur);
      if (fire === null) {
        // Recurring series ended: nothing left to fire.
        setPatch(orig, cur, { nextFireAt: null, state: 'delivered', snoozedUntil: null });
        break;
      }
      const t = ms(fire);
      const key = reminderKey(orig.id, fire);
      if (t > now) {
        setPatch(orig, cur, { nextFireAt: fire });
        candidates.push({ r: orig, cur, at: fire, t, key });
        break;
      }
      // Past due: decide delivered (OS had it) vs missed (never handed over).
      const wasScheduled = orig.scheduledKey === key || covered.has(dedupKey(orig, fire));
      if (wasScheduled) delivered.push({ reminderId: orig.id, at: fire });
      else lastMissed = fire;
      if (cur.recurrence) {
        const cursor = Math.max(t, cur.lastDeliveredAt ? ms(cur.lastDeliveredAt) : -Infinity);
        setPatch(orig, cur, { state: 'scheduled', snoozedUntil: null, lastDeliveredAt: toIso(cursor) });
        continue;
      }
      if (wasScheduled)
        setPatch(orig, cur, { state: 'delivered', lastDeliveredAt: fire, nextFireAt: null, snoozedUntil: null });
      else setPatch(orig, cur, { state: 'missed', nextFireAt: fire, scheduledKey: null });
      break;
    }
    if (lastMissed) missed.push({ reminderId: orig.id, at: lastMissed, title: orig.title });
  }

  candidates.sort((a, b) => a.t - b.t || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const selected: typeof candidates = [];
  const seenDedup = new Set<string>();
  for (const c of candidates) {
    const dk = dedupKey(c.cur, c.at);
    const isDup = seenDedup.has(dk);
    seenDedup.add(dk);
    const pick = !isDup && c.t <= horizonEnd && selected.length < maxFirst;
    if (pick) {
      selected.push(c);
      setPatch(c.r, c.cur, { scheduledKey: c.key });
    } else if (c.cur.scheduledKey) {
      setPatch(c.r, c.cur, { scheduledKey: null });
    }
  }

  const wanted = new Map<string, OsNotification>();
  const want = (r: Reminder, key: string, at: ISODateTime) =>
    wanted.set(key, {
      osId: osIdFor(key),
      reminderId: r.id,
      key,
      title: input.privacyMode ? PRIVATE_TITLE : r.title,
      body: input.privacyMode ? PRIVATE_BODY : r.body,
      at,
      sound: r.sound,
      mode: r.mode,
      deepLink: deepLinkFor(r),
    });
  for (const c of selected) want(c.cur, c.key, c.at);
  if (repeats) {
    const wantRepeat = (r: Reminder, base: number, n: number) => {
      const t = base + n * every * MIN;
      if (t > now && wanted.size < maxPending) want(r, repeatKey(r.id, n, toIso(t)), toIso(t));
    };
    // Already went off and unanswered: these come first.
    for (const orig of reminders) {
      const r = { ...orig, ...patches.get(orig.id) };
      const since = r.sound ? ringingSince(r, toIso(now)) : null;
      if (since) for (let n = 1; n <= repeats; n++) wantRepeat(r, ms(since), n);
    }
    for (const [from, to] of [[1, FIRST_REPEATS], [FIRST_REPEATS + 1, repeats]])
      for (const c of selected) if (c.cur.sound) for (let n = from; n <= Math.min(to, repeats); n++) wantRepeat(c.cur, c.t, n);
  }
  const wantedByOsId = new Map([...wanted.values()].map((w) => [w.osId, w]));

  const cancel = new Set<number>();
  const present = new Set<string>();
  for (const p of input.pending) {
    const parsed = p.key ? parseReminderKey(p.key) : null;
    const w = p.key ? wanted.get(p.key) : wantedByOsId.get(p.osId);
    if (w && w.osId === p.osId) {
      if (force.has(w.reminderId)) cancel.add(p.osId);
      else present.add(w.key);
      continue;
    }
    // Snoozed from the notification (same entry, moved later) while the reminder is queued again: keep one.
    const moved = !!parsed && !!p.at && ms(parsed.at) <= now && ms(p.at) > now;
    if (moved && [...wanted.values()].some((x) => x.reminderId === parsed.reminderId)) {
      cancel.add(p.osId);
      continue;
    }
    // A past entry for a still-active reminder is firing / has fired: leave it.
    const at = parsed?.at ?? p.at;
    if (at && ms(at) <= now) {
      const r = parsed ? byId.get(parsed.reminderId) : undefined;
      const gone = parsed && (!r || r.deletedAt || r.state === 'cancelled' || r.state === 'dismissed');
      if (!gone) continue;
    }
    cancel.add(p.osId);
  }

  const schedule = [...wanted.values()].filter((w) => !present.has(w.key));
  const outPatches: ReconcileResult['patches'] = [];
  for (const r of reminders) {
    const p = patches.get(r.id);
    if (p && Object.keys(p).length) outPatches.push({ id: r.id, patch: p });
  }
  return { schedule, cancel: [...cancel].sort((a, b) => a - b), patches: outPatches, missed, delivered };
}

/** Apply reconcile patches to records (helper for callers and tests). */
export function applyReminderPatches(reminders: readonly Reminder[], patches: ReconcileResult['patches']): Reminder[] {
  const m = new Map(patches.map((p) => [p.id, p.patch]));
  return reminders.map((r) => (m.has(r.id) ? { ...r, ...m.get(r.id) } : r));
}

/** Pending set after applying a reconcile result (cancel first, then schedule). */
export function applyToPending(
  pending: readonly PendingOsNotification[],
  res: Pick<ReconcileResult, 'schedule' | 'cancel'>,
): PendingOsNotification[] {
  const cancel = new Set(res.cancel);
  const out = new Map<number, PendingOsNotification>();
  for (const p of pending) if (!cancel.has(p.osId)) out.set(p.osId, p);
  for (const s of res.schedule) out.set(s.osId, { osId: s.osId, key: s.key, at: s.at });
  return [...out.values()];
}

// ------------------------------------------------------------------ target changes

export interface TargetChange {
  id: UUID;
  anchorAt?: ISODateTime | null;
  title?: string;
  done?: boolean;
  deleted?: boolean;
}

/** Patches for reminders of a target whose due date/title/completion changed. */
export function onTargetChanged(input: {
  reminders: readonly Reminder[];
  target: TargetChange;
  now: ISODateTime;
}): { id: UUID; patch: Partial<Reminder> }[] {
  const { target, now } = input;
  const out: { id: UUID; patch: Partial<Reminder> }[] = [];
  for (const r of input.reminders) {
    if (r.targetId !== target.id || r.deletedAt) continue;
    if (target.deleted || target.done || target.anchorAt === null) {
      if (r.state !== 'cancelled') out.push({ id: r.id, patch: { state: 'cancelled', nextFireAt: null, snoozedUntil: null, updatedAt: now } });
      continue;
    }
    const patch: Partial<Reminder> = {};
    if (target.title !== undefined && target.title !== r.title) patch.title = target.title;
    const reanchor = target.anchorAt !== undefined && target.anchorAt !== r.anchorAt;
    const reopened = target.done === false && r.state === 'cancelled';
    if (reanchor || reopened) {
      const anchorAt = (reanchor ? target.anchorAt : r.anchorAt) as ISODateTime;
      Object.assign(patch, { anchorAt, state: 'scheduled' as const, snoozedUntil: null });
      if (r.recurrence) patch.localTime = instantToLocal(anchorAt, r.timezone).time;
      else patch.lastDeliveredAt = null;
      const next = computeNextFire({ ...r, ...patch }, now);
      if (reopened && !reanchor && (next === null || ms(next) <= ms(now))) {
        // Reopening must not resurrect stale past-due alerts.
        delete patch.anchorAt;
        delete patch.state;
        delete patch.snoozedUntil;
        delete patch.lastDeliveredAt;
        delete patch.localTime;
      } else patch.nextFireAt = next;
    }
    if (Object.keys(patch).length) out.push({ id: r.id, patch: { ...patch, updatedAt: now } });
  }
  return out;
}

// ------------------------------------------------------------------ in-app

export interface InAppReminder {
  reminder: Reminder;
  at: ISODateTime;
  missed: boolean;
}

/** Reminders to show as in-app banners now (due or missed, not yet handled). */
export function remindersDueForInApp(reminders: readonly Reminder[], now: ISODateTime | Date): InAppReminder[] {
  const t = ms(now);
  const out: InAppReminder[] = [];
  for (const r of reminders) {
    if (r.deletedAt) continue;
    if (r.state === 'missed' && r.nextFireAt) out.push({ reminder: r, at: r.nextFireAt, missed: true });
    else if (r.state === 'scheduled' || r.state === 'snoozed') {
      const f = computeNextFire(r);
      if (f && ms(f) <= t) out.push({ reminder: r, at: f, missed: false });
    }
  }
  return out.sort((a, b) => ms(a.at) - ms(b.at));
}

/** Upcoming fires (for Settings → Reminders and the Today view). */
export function upcomingReminders(
  reminders: readonly Reminder[],
  now: ISODateTime | Date,
  limit = 20,
): { reminder: Reminder; at: ISODateTime }[] {
  const t = ms(now);
  const out: { reminder: Reminder; at: ISODateTime }[] = [];
  for (const r of reminders) {
    const f = computeNextFire(r);
    if (f && ms(f) > t) out.push({ reminder: r, at: f });
  }
  return out.sort((a, b) => ms(a.at) - ms(b.at)).slice(0, limit);
}
