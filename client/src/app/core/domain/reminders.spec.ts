import { describe, expect, it } from 'vitest';
import type { Reminder } from '../model/types';
import { osIdFor } from '../platform/platform';
import {
  PRIVATE_BODY,
  PRIVATE_TITLE,
  applyReminderPatches,
  applyToPending,
  buildReminders,
  computeNextFire,
  dismissReminder,
  offsetLabel,
  onTargetChanged,
  reconcileReminders,
  remindersDueForInApp,
  snoozeReminder,
  upcomingReminders,
  type PendingOsNotification,
  type ReconcileInput,
} from './reminders';
import { instantToLocal } from './recurrence';

const NOW = '2026-11-16T10:00:00.000Z';
let seq = 0;
const newId = () => `r${String(++seq).padStart(4, '0')}`;

function make(over: Partial<Parameters<typeof buildReminders>[0]> = {}, targetOver = {}) {
  return buildReminders({
    target: { type: 'task', id: 'task1', title: 'Send proposal', anchorAt: '2026-11-17T09:00:00.000Z', timezone: 'Africa/Nairobi', ...targetOver },
    offsets: [60],
    mode: 'notification',
    sound: true,
    workspaceId: 'ws1',
    now: NOW,
    newId,
    ...over,
  });
}

/** Simulated device: records + OS pending queue; reconcile and apply results. */
class Device {
  pending: PendingOsNotification[] = [];
  log: { schedule: number; cancel: number }[] = [];
  constructor(public reminders: Reminder[]) {}
  run(now: string, extra: Partial<ReconcileInput> = {}) {
    const res = reconcileReminders({ reminders: this.reminders, pending: this.pending, now, privacyMode: false, ...extra });
    this.reminders = applyReminderPatches(this.reminders, res.patches);
    this.pending = applyToPending(this.pending, res);
    this.log.push({ schedule: res.schedule.length, cancel: res.cancel.length });
    return res;
  }
  /** The OS fires everything due by `now` (removes from pending). */
  osFire(now: string) {
    const fired = this.pending.filter((p) => p.at && Date.parse(p.at) <= Date.parse(now));
    this.pending = this.pending.filter((p) => !fired.includes(p));
    return fired;
  }
  patch(patches: { id: string; patch: Partial<Reminder> }[]) {
    this.reminders = applyReminderPatches(this.reminders, patches);
  }
}

describe('buildReminders', () => {
  it('creates one record per distinct offset with deterministic osIds', () => {
    const rs = make({ offsets: [15, 60, 15, 0, 1440] });
    expect(rs).toHaveLength(4);
    expect(rs.map((r) => r.offsetMinutes)).toEqual([1440, 60, 15, 0]);
    for (const r of rs) {
      expect(r.osId).toBe(osIdFor(r.id));
      expect(r.state).toBe('scheduled');
      expect(r.version).toBe(0);
    }
    expect(rs.map((r) => r.nextFireAt)).toEqual([
      '2026-11-16T09:00:00.000Z',
      '2026-11-17T08:00:00.000Z',
      '2026-11-17T08:45:00.000Z',
      '2026-11-17T09:00:00.000Z',
    ]);
    expect(rs.map((r) => r.body)).toEqual(['Due in 1 day', 'Due in 1 hour', 'Due in 15 minutes', 'Due now']);
  });
  it('labels offsets', () => {
    expect(offsetLabel(90)).toBe('Due in 1 hour 30 minutes');
    expect(offsetLabel(2 * 1440 + 1)).toBe('Due in 2 days 1 minute');
    expect(offsetLabel(-30)).toBe('Overdue by 30 minutes');
  });
  it('derives localTime from the anchor for recurring reminders', () => {
    const [r] = make({ recurrence: { freq: 'daily', interval: 1 } });
    expect(r?.localTime).toBe('12:00'); // 09:00Z in Nairobi (UTC+3)
    expect(() => make({ offsets: [1.5] })).toThrow();
    expect(() => make({}, { anchorAt: 'nope' })).toThrow();
  });
});

describe('computeNextFire', () => {
  it('handles one-off, snoozed, inactive states', () => {
    const [r] = make();
    if (!r) throw new Error();
    expect(computeNextFire(r, NOW)).toBe('2026-11-17T08:00:00.000Z');
    expect(computeNextFire({ ...r, state: 'snoozed', snoozedUntil: '2026-11-16T10:10:00.000Z' }, NOW)).toBe('2026-11-16T10:10:00.000Z');
    for (const st of ['delivered', 'dismissed', 'cancelled', 'missed'] as const) expect(computeNextFire({ ...r, state: st }, NOW)).toBeNull();
    expect(computeNextFire({ ...r, deletedAt: NOW }, NOW)).toBeNull();
  });
  it('recurring uses lastDeliveredAt as the series cursor', () => {
    const [r] = make({ recurrence: { freq: 'daily', interval: 1 }, offsets: [15] }, { anchorAt: '2026-11-16T06:00:00.000Z' });
    if (!r) throw new Error();
    // created at 10:00Z, first 09:00 Nairobi (06:00Z) occurrence today already passed → tomorrow 05:45Z
    expect(r.nextFireAt).toBe('2026-11-17T05:45:00.000Z');
    expect(computeNextFire({ ...r, lastDeliveredAt: '2026-11-17T05:45:00.000Z' })).toBe('2026-11-18T05:45:00.000Z');
    expect(computeNextFire({ ...r, recurrence: { freq: 'daily', interval: 1, count: 1 } })).toBeNull();
  });
});

describe('reconcileReminders', () => {
  it('schedules wanted notifications and is idempotent', () => {
    const d = new Device([...make({ offsets: [60, 15] }), ...make({}, { id: 'task2', title: 'Pay rent' })]);
    const r1 = d.run(NOW);
    expect(r1.schedule).toHaveLength(3);
    expect(r1.cancel).toEqual([]);
    for (const s of r1.schedule) {
      expect(s.key).toBe(`${s.reminderId}@${s.at}`);
      expect(s.osId).toBe(osIdFor(s.key));
      expect(s.deepLink).toMatch(/^\/tasks\/task[12]$/);
    }
    expect(r1.schedule.map((s) => s.at)).toEqual([...r1.schedule.map((s) => s.at)].sort());
    expect(r1.patches.every((p) => p.patch.scheduledKey)).toBe(true);
    const r2 = d.run(NOW);
    expect(r2).toEqual({ schedule: [], cancel: [], patches: [], missed: [], delivered: [] });
    // running later (but before any fire) is also a no-op
    expect(d.run('2026-11-16T20:00:00.000Z').schedule).toEqual([]);
  });

  it('redacts title and body in privacy mode', () => {
    const res = reconcileReminders({ reminders: make(), pending: [], now: NOW, privacyMode: true });
    expect(res.schedule[0]).toMatchObject({ title: PRIVATE_TITLE, body: PRIVATE_BODY, deepLink: '/tasks/task1' });
    expect(PRIVATE_BODY).toBe('Open Fyrway to view details');
    const custom = reconcileReminders({ reminders: make(), pending: [], now: NOW, privacyMode: false, deepLinkFor: (r) => `/x/${r.targetId}` });
    expect(custom.schedule[0]).toMatchObject({ title: 'Send proposal', deepLink: '/x/task1' });
  });

  it('respects horizon and max pending, soonest first, and fills freed slots later', () => {
    const rs: Reminder[] = [];
    for (let i = 0; i < 70; i++) rs.push(...make({ offsets: [0] }, { id: `t${i}`, anchorAt: new Date(Date.parse(NOW) + (i + 1) * 3_600_000).toISOString() }));
    rs.push(...make({ offsets: [0] }, { id: 'far', anchorAt: '2027-02-01T00:00:00.000Z' }));
    const d = new Device(rs);
    const r1 = d.run(NOW, { maxPending: 60 });
    expect(r1.schedule).toHaveLength(60);
    expect(r1.schedule.at(-1)?.at).toBe(new Date(Date.parse(NOW) + 60 * 3_600_000).toISOString());
    expect(r1.schedule.some((s) => s.reminderId === rs.at(-1)?.id)).toBe(false);
    // 5 hours later, 5 fired → the next 5 get scheduled
    const later = new Date(Date.parse(NOW) + 5 * 3_600_000).toISOString();
    d.osFire(later);
    const r2 = d.run(later, { maxPending: 60 });
    expect(r2.delivered).toHaveLength(5);
    expect(r2.missed).toHaveLength(0);
    expect(r2.schedule).toHaveLength(5);
    expect(d.pending).toHaveLength(60);
    expect(d.run(later, { maxPending: 60 }).schedule).toHaveLength(0);
  });

  it('cancels when a smaller max pending pushes reminders out, clearing scheduledKey', () => {
    const d = new Device(make({ offsets: [120, 60, 30] }));
    d.run(NOW);
    const r = d.run(NOW, { maxPending: 1 });
    expect(r.cancel).toHaveLength(2);
    expect(d.reminders.filter((x) => x.scheduledKey).length).toBe(1);
    expect(d.run(NOW, { maxPending: 1 }).cancel).toHaveLength(0);
  });

  it('reschedules on due-date edit and cancels on completion and deletion', () => {
    const d = new Device(make({ offsets: [60, 15] }));
    const first = d.run(NOW).schedule.map((s) => s.osId).sort((a, b) => a - b);
    d.patch(onTargetChanged({ reminders: d.reminders, target: { id: 'task1', anchorAt: '2026-11-18T09:00:00.000Z' }, now: NOW }));
    const r = d.run(NOW);
    expect(r.cancel).toEqual(first);
    expect(r.schedule.map((s) => s.at).sort()).toEqual(['2026-11-18T08:00:00.000Z', '2026-11-18T08:45:00.000Z']);
    expect(d.run(NOW).schedule).toEqual([]);

    d.patch(onTargetChanged({ reminders: d.reminders, target: { id: 'task1', done: true }, now: NOW }));
    expect(d.reminders.every((x) => x.state === 'cancelled' && x.nextFireAt === null)).toBe(true);
    const r2 = d.run(NOW);
    expect(r2.cancel).toHaveLength(2);
    expect(r2.schedule).toHaveLength(0);
    expect(d.pending).toHaveLength(0);
    // completion is idempotent
    expect(onTargetChanged({ reminders: d.reminders, target: { id: 'task1', done: true }, now: NOW })).toEqual([]);
    // reopen re-activates future reminders
    d.patch(onTargetChanged({ reminders: d.reminders, target: { id: 'task1', done: false }, now: NOW }));
    expect(d.reminders.every((x) => x.state === 'scheduled')).toBe(true);
    expect(d.run(NOW).schedule).toHaveLength(2);
  });

  it('cancels OS entries for deleted reminders and unknown keys; keeps keyless matches', () => {
    const rs = make({ offsets: [60, 15] });
    const d = new Device(rs);
    const r1 = d.run(NOW);
    const s0 = r1.schedule[0];
    if (!s0) throw new Error();
    // pending as reported by an OS that drops our key: match by osId
    d.pending = d.pending.map((p) => (p.osId === s0.osId ? { osId: p.osId } : p));
    d.pending.push({ osId: 999, key: 'ghost@2026-12-01T00:00:00.000Z' }, { osId: 1000 });
    const r2 = d.run(NOW);
    expect(r2.cancel).toEqual([999, 1000]);
    expect(r2.schedule).toEqual([]);
    d.reminders = d.reminders.map((x) => (x.id === s0.reminderId ? { ...x, deletedAt: NOW } : x));
    expect(d.run(NOW).cancel).toEqual([s0.osId]);
  });

  it('title edit with forceReschedule replaces the OS entry in place', () => {
    const d = new Device(make());
    const [s] = d.run(NOW).schedule;
    d.patch(onTargetChanged({ reminders: d.reminders, target: { id: 'task1', title: 'Send final proposal' }, now: NOW }));
    const r = d.run(NOW, { forceReschedule: [d.reminders[0]?.id ?? ''] });
    expect(r.cancel).toEqual([s?.osId]);
    expect(r.schedule[0]).toMatchObject({ osId: s?.osId, title: 'Send final proposal' });
  });

  it('marks never-scheduled past-due reminders missed and surfaces them in-app', () => {
    const rs = make({ offsets: [60, 0] }, { anchorAt: '2026-11-16T09:30:00.000Z' });
    const d = new Device(rs);
    const r = d.run(NOW);
    expect(r.schedule).toHaveLength(0);
    expect(r.missed.map((m) => m.at)).toEqual(['2026-11-16T08:30:00.000Z', '2026-11-16T09:30:00.000Z']);
    expect(d.reminders.every((x) => x.state === 'missed')).toBe(true);
    const banners = remindersDueForInApp(d.reminders, NOW);
    expect(banners.map((b) => [b.at, b.missed])).toEqual([
      ['2026-11-16T08:30:00.000Z', true],
      ['2026-11-16T09:30:00.000Z', true],
    ]);
    expect(d.run(NOW).patches).toEqual([]);
    // dismiss clears the banner
    const first = d.reminders[0];
    if (!first) throw new Error();
    d.patch([{ id: first.id, patch: dismissReminder(first, NOW) }]);
    expect(remindersDueForInApp(d.reminders, NOW)).toHaveLength(1);
  });

  it('device clock jumps forward past a scheduled fire: delivered, never double scheduled', () => {
    const d = new Device(make({ offsets: [60] }));
    d.run(NOW);
    const jump = '2026-11-17T12:00:00.000Z';
    // case A: OS still lists the entry (it is about to fire) → keep, mark delivered
    const rA = d.run(jump);
    expect(rA.delivered).toHaveLength(1);
    expect(rA.missed).toHaveLength(0);
    expect(rA.schedule).toHaveLength(0);
    expect(rA.cancel).toHaveLength(0);
    expect(d.reminders[0]?.state).toBe('delivered');
    expect(d.run(jump)).toMatchObject({ schedule: [], cancel: [], patches: [] });
    // case B: OS already fired it (removed from pending) → still nothing to do
    d.osFire(jump);
    expect(d.run(jump)).toMatchObject({ schedule: [], cancel: [], patches: [] });
    // clock jumps back before the fire time → not rescheduled (no duplicate)
    expect(d.run('2026-11-16T09:00:00.000Z')).toMatchObject({ schedule: [], cancel: [], patches: [] });
  });

  it('sleep/wake across several recurring occurrences: delivered + collapsed missed, then next scheduled', () => {
    const rs = make({ recurrence: { freq: 'daily', interval: 1 }, offsets: [0], localTime: '09:00' }, { anchorAt: '2026-11-17T06:00:00.000Z' });
    const d = new Device(rs);
    const r1 = d.run(NOW);
    expect(r1.schedule.map((s) => s.at)).toEqual(['2026-11-17T06:00:00.000Z']);
    const wake = '2026-11-20T07:00:00.000Z';
    d.osFire(wake);
    const r2 = d.run(wake);
    expect(r2.delivered.map((x) => x.at)).toEqual(['2026-11-17T06:00:00.000Z']);
    expect(r2.missed.map((x) => x.at)).toEqual(['2026-11-20T06:00:00.000Z']);
    expect(r2.schedule.map((s) => s.at)).toEqual(['2026-11-21T06:00:00.000Z']);
    expect(d.reminders[0]).toMatchObject({ state: 'scheduled', lastDeliveredAt: '2026-11-20T06:00:00.000Z', nextFireAt: '2026-11-21T06:00:00.000Z' });
    expect(d.run(wake)).toMatchObject({ schedule: [], cancel: [], patches: [] });
  });

  it('recurring reminders keep wall-clock time across DST (New York)', () => {
    const rs = make(
      { recurrence: { freq: 'daily', interval: 1 }, offsets: [15], localTime: '09:00' },
      { anchorAt: '2027-03-12T14:00:00.000Z', timezone: 'America/New_York' },
    );
    let d = new Device(rs);
    const fires: string[] = [];
    let now = '2027-03-11T00:00:00.000Z';
    for (let i = 0; i < 4; i++) {
      const r = d.run(now);
      const s = r.schedule[0];
      if (!s) throw new Error('nothing scheduled');
      fires.push(s.at);
      now = new Date(Date.parse(s.at) + 60_000).toISOString();
      d.osFire(now);
    }
    expect(fires).toEqual(['2027-03-12T13:45:00.000Z', '2027-03-13T13:45:00.000Z', '2027-03-14T12:45:00.000Z', '2027-03-15T12:45:00.000Z']);
    expect(fires.map((f) => instantToLocal(f, 'America/New_York').time)).toEqual(['08:45', '08:45', '08:45', '08:45']);
    d = new Device(d.reminders);
    expect(d.reminders[0]?.state).toBe('scheduled');
  });

  it('user timezone change re-anchors: old entry cancelled, new one scheduled', () => {
    const rs = make({ recurrence: { freq: 'daily', interval: 1 }, offsets: [0], localTime: '09:00' }, { anchorAt: '2026-11-17T06:00:00.000Z' });
    const d = new Device(rs);
    const [s1] = d.run(NOW).schedule;
    expect(s1?.at).toBe('2026-11-17T06:00:00.000Z');
    // user moves to Dubai and keeps "09:00 local"
    d.reminders = d.reminders.map((r) => ({ ...r, timezone: 'Asia/Dubai', anchorAt: '2026-11-17T05:00:00.000Z' }));
    const r = d.run(NOW);
    expect(r.cancel).toEqual([s1?.osId]);
    expect(r.schedule.map((s) => s.at)).toEqual(['2026-11-17T05:00:00.000Z']);
    // the device's own zone is irrelevant: same inputs, same output
    expect(d.run(NOW).schedule).toEqual([]);
  });

  it('snooze schedules a new key; delivered snooze completes a one-off', () => {
    const d = new Device(make({ offsets: [0] }, { anchorAt: '2026-11-16T10:30:00.000Z' }));
    d.run(NOW);
    const t1 = '2026-11-16T10:31:00.000Z';
    d.osFire(t1);
    d.run(t1);
    expect(d.reminders[0]?.state).toBe('delivered');
    const r0 = d.reminders[0];
    if (!r0) throw new Error();
    d.patch([{ id: r0.id, patch: snoozeReminder(r0, 10, t1) }]);
    const r = d.run(t1);
    expect(r.schedule.map((s) => s.at)).toEqual(['2026-11-16T10:41:00.000Z']);
    const t2 = '2026-11-16T10:42:00.000Z';
    d.osFire(t2);
    d.run(t2);
    expect(d.reminders[0]).toMatchObject({ state: 'delivered', lastDeliveredAt: '2026-11-16T10:41:00.000Z' });
    expect(() => snoozeReminder(r0, 0, t1)).toThrow();
  });

  it('snooze and dismiss on a recurring reminder advance the series', () => {
    const d = new Device(make({ recurrence: { freq: 'daily', interval: 1 }, offsets: [0], localTime: '09:00' }, { anchorAt: '2026-11-17T06:00:00.000Z' }));
    d.run(NOW);
    const t = '2026-11-17T06:01:00.000Z';
    d.osFire(t);
    d.run(t);
    const r0 = d.reminders[0];
    if (!r0) throw new Error();
    expect(r0.nextFireAt).toBe('2026-11-18T06:00:00.000Z');
    // stopping the one that just rang keeps tomorrow's
    expect(dismissReminder(r0, t)).toMatchObject({ state: 'scheduled', nextFireAt: '2026-11-18T06:00:00.000Z' });
    // with nothing ringing, dismiss skips the next occurrence
    const p = dismissReminder({ ...r0, ackAt: t }, t);
    expect(p).toMatchObject({ state: 'scheduled', nextFireAt: '2026-11-19T06:00:00.000Z' });
    // snooze the current occurrence → after the snooze fires the series continues
    const s = snoozeReminder({ ...r0, nextFireAt: '2026-11-17T06:00:00.000Z' }, 30, t);
    d.patch([{ id: r0.id, patch: s }]);
    expect(d.run(t).schedule.map((x) => x.at)).toEqual(['2026-11-17T06:31:00.000Z']);
    const t2 = '2026-11-17T06:40:00.000Z';
    d.osFire(t2);
    const r2 = d.run(t2);
    expect(r2.schedule.map((x) => x.at)).toEqual(['2026-11-18T06:00:00.000Z']);
    expect(d.reminders[0]?.state).toBe('scheduled');
    // a finished series is dismissed for good
    const ended = dismissReminder({ ...r0, recurrence: { freq: 'daily', interval: 1, count: 1 } }, t2);
    expect(ended).toMatchObject({ state: 'dismissed', nextFireAt: null });
  });

  it('deduplicates identical reminders for the same target (e.g. created on two devices)', () => {
    const a = make({ offsets: [60] });
    const b = make({ offsets: [60] });
    const d = new Device([...a, ...b]);
    const r = d.run(NOW);
    expect(r.schedule).toHaveLength(1);
    // once past, both are treated as delivered (not missed)
    const t = '2026-11-17T08:01:00.000Z';
    d.osFire(t);
    const r2 = d.run(t);
    expect(r2.missed).toHaveLength(0);
    expect(d.reminders.every((x) => x.state === 'delivered')).toBe(true);
  });

  it('upcomingReminders lists future fires in order', () => {
    const rs = make({ offsets: [15, 60] });
    expect(upcomingReminders(rs, NOW).map((u) => u.at)).toEqual(['2026-11-17T08:00:00.000Z', '2026-11-17T08:45:00.000Z']);
    expect(upcomingReminders(rs, NOW, 1)).toHaveLength(1);
  });

  it('remindersDueForInApp shows due-but-unhandled reminders when OS delivery is unavailable', () => {
    const rs = make({ offsets: [0] }, { anchorAt: '2026-11-16T10:30:00.000Z' });
    expect(remindersDueForInApp(rs, NOW)).toHaveLength(0);
    expect(remindersDueForInApp(rs, '2026-11-16T10:30:00.000Z')).toHaveLength(1);
  });
});
