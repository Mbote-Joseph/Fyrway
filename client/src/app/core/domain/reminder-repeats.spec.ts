import { describe, expect, it } from 'vitest';
import type { Reminder } from '../model/types';
import { osIdFor } from '../platform/platform';
import { DEFAULT_AUTOMATION, automationSettings, nudgeDay, planNudges } from './automation';
import { applyReminderPatches, applyToPending, buildReminders, dismissReminder, parseReminderKey, reconcileReminders, reminderKey, repeatKey, ringOsIds, ringingSince, snoozeReminder } from './reminders';

const MIN = 60_000;
const T0 = '2026-11-24T10:00:00.000Z';
const at = (m: number) => new Date(Date.parse(T0) + m * MIN).toISOString();
let n = 0;
const make = (o: Partial<Parameters<typeof buildReminders>[0]> = {}): Reminder =>
  buildReminders({ target: { type: 'task', id: 't', title: 'Call Asha', anchorAt: T0, timezone: 'Africa/Nairobi' }, offsets: [0], mode: 'notification', sound: true, workspaceId: 'w', now: at(-60), newId: () => `r${++n}`, ...o })[0];
const run = (reminders: Reminder[], now: string, pending: { osId: number; key?: string; at?: string }[] = [], o = {}) =>
  reconcileReminders({ reminders, pending, now, privacyMode: false, repeatMinutes: 10, ...o });
const minutes = (r: { schedule: { at: string }[] }) => r.schedule.map((s) => (Date.parse(s.at) - Date.parse(T0)) / MIN).sort((a, b) => a - b);
const every10 = (from: number, to: number) => Array.from({ length: (to - from) / 10 + 1 }, (_, i) => from + i * 10);

describe('ring again until answered', () => {
  it('queues the reminder and its repeats every 10 minutes for 3 hours, once', () => {
    const r = make();
    const first = run([r], at(-30));
    expect(minutes(first)).toEqual(every10(0, 180));
    const pending = applyToPending([], first);
    const after = applyReminderPatches([r], first.patches);
    expect(run(after, at(-29), pending)).toMatchObject({ schedule: [], cancel: [] });
    expect(first.schedule.every((s) => s.reminderId === r.id && s.osId === osIdFor(s.key))).toBe(true);
  });

  it('keeps ringing after it went off and stops when opened, snoozed, stopped or done', () => {
    const r = make();
    const first = run([r], at(-30));
    const fired = applyReminderPatches(applyReminderPatches([r], first.patches), run(applyReminderPatches([r], first.patches), at(1), applyToPending([], first)).patches)[0];
    const pending = applyToPending([], first).filter((p) => p.at! > at(25));
    expect(fired.state).toBe('delivered');
    expect(ringingSince(fired, at(25))).toBe(T0);
    expect(run([fired], at(25), pending)).toMatchObject({ schedule: [], cancel: [] });
    const stops: Partial<Reminder>[] = [{ ackAt: at(25) }, dismissReminder(fired, at(25)), { state: 'cancelled' }];
    for (const patch of stops) {
      const res = run([{ ...fired, ...patch }], at(25), pending);
      expect([res.schedule.length, res.cancel.length]).toEqual([0, pending.length]);
      expect(ringingSince({ ...fired, ...patch }, at(25))).toBeNull();
    }
    const snoozed = { ...fired, ...snoozeReminder(fired, 10, at(25)) };
    expect(ringingSince(snoozed, at(26))).toBeNull();
    expect(minutes(run([snoozed], at(26), []))).toEqual(every10(35, 215));
    expect(ringingSince(snoozed, at(36))).toBe(at(35)); // and then rings again
    expect(ringingSince(fired, at(181))).toBeNull();
  });

  it('a stopped daily reminder waits for tomorrow', () => {
    const daily = { ...make({ recurrence: { freq: 'daily', interval: 1 } }), createdAt: at(-60) };
    const first = run([daily], at(-30));
    const fired = applyReminderPatches([daily], [...first.patches, ...run(applyReminderPatches([daily], first.patches), at(2), []).patches])[0];
    expect(ringingSince(fired, at(5))).toBe(T0);
    const stopped = { ...fired, ...dismissReminder(fired, at(5)) };
    expect(ringingSince(stopped, at(6))).toBeNull();
    expect(minutes(run([stopped], at(6), []))[0]).toBe(24 * 60);
    const snoozed = { ...fired, ...snoozeReminder(fired, 10, at(5)) };
    const later = applyReminderPatches([snoozed], run([snoozed], at(16), []).patches)[0];
    expect(later.nextFireAt).toBe(at(24 * 60));
    expect(ringingSince(stopped, at(24 * 60 + 1))).toBe(at(24 * 60));
  });

  it('never repeats silent reminders, or when repeats are off', () => {
    expect(minutes(run([make({ sound: false })], at(-30)))).toEqual([0]);
    expect(minutes(run([make()], at(-30), [], { repeatMinutes: 0 }))).toEqual([0]);
    expect(minutes(run([make()], at(-30), [], { repeatMinutes: 30 }))).toEqual([0, 30, 60, 90, 120, 150, 180]);
  });

  it('stays within the phone limit: every reminder first, soonest repeats next, unanswered ones always', () => {
    const many = Array.from({ length: 50 }, (_, i) => make({ target: { type: 'task', id: `t${i}`, title: `T${i}`, anchorAt: at(i), timezone: 'UTC' } }));
    const res = run(many, at(-30), [], { maxPending: 60 });
    expect(res.schedule).toHaveLength(60);
    const firsts = res.schedule.filter((s) => !parseReminderKey(s.key)?.repeat);
    expect(firsts).toHaveLength(36);
    const repeats = res.schedule.filter((s) => parseReminderKey(s.key)?.repeat);
    expect([...new Set(repeats.map((s) => s.reminderId))]).toEqual(many.slice(0, 4).map((r) => r.id));
    const rung = { ...many[49], state: 'delivered' as const, lastDeliveredAt: at(-35), nextFireAt: null };
    const withRung = run([...many.slice(0, 49), rung], at(-30), [], { maxPending: 60 });
    expect(withRung.schedule.filter((s) => s.reminderId === rung.id)).toHaveLength(18);
    expect(withRung.schedule).toHaveLength(60);
  });

  it('does not ring twice after Snooze on the notification itself', () => {
    const r = make();
    const key = reminderKey(r.id, T0);
    const snoozed = { ...r, scheduledKey: key, ...snoozeReminder({ ...r, state: 'delivered' }, 10, at(1)) };
    // The phone moved the same alert to +11; the app queues its own at +11.
    const res = run([snoozed], at(2), [{ osId: osIdFor(key), key, at: at(11) }]);
    expect(res.cancel).toEqual([osIdFor(key)]);
    expect(minutes(res)[0]).toBe(11);
  });

  it('keys', () => {
    expect(parseReminderKey(repeatKey('abc', 3, at(30)))).toEqual({ reminderId: 'abc', at: at(30), repeat: 3 });
    expect(parseReminderKey(reminderKey('nudge:morning:2026-11-24:x', T0))).toEqual({ reminderId: 'nudge:morning:2026-11-24:x', at: T0 });
    expect(ringOsIds('abc', T0, 30)).toEqual([osIdFor(`abc@${T0}`), ...[1, 2, 3, 4, 5, 6].map((i) => osIdFor(repeatKey('abc', i, at(i * 30))))]);
  });
});

describe('automatic reminders ring too', () => {
  const now = new Date('2026-11-24T05:20:00Z'); // 08:20 in Nairobi, 20 minutes after "Plan your day"
  const plan = (records = {}) =>
    planNudges({
      settings: DEFAULT_AUTOMATION, workingDays: [1, 2, 3, 4, 5], holidays: [], timezone: 'Africa/Nairobi', now, workspaceId: 'w', days: 1, records,
      facts: { groups: [], open: [{ title: 'Report', dueDate: '2026-11-24', status: 'ready' }], stale: 0, inbox: 0, lastBackupAt: null, hasData: false, serverBackups: true },
    }).find((r) => r.id.startsWith('nudge:morning'))!;
  const day = 'morning:2026-11-24';

  it('only when it really went off, until answered or snoozed', () => {
    expect(nudgeDay(plan().id)).toBe(day);
    expect(ringingSince(plan(), now)).toBeNull(); // created after its time
    expect(ringingSince(plan({ [day]: { planned: true } }), now)).toBe('2026-11-24T05:00:00.000Z');
    expect(ringingSince(plan({ [day]: { planned: true, ackAt: '2026-11-24T05:05:00.000Z' } }), now)).toBeNull();
    const later = plan({ [day]: { planned: true, ackAt: '2026-11-24T05:20:00.000Z', snoozedUntil: '2026-11-24T05:30:00.000Z' } });
    expect([later.nextFireAt, ringingSince(later, now), ringingSince(later, '2026-11-24T05:31:00.000Z')]).toEqual(['2026-11-24T05:30:00.000Z', null, '2026-11-24T05:30:00.000Z']);
  });

  it('repeat setting', () => {
    expect(automationSettings({ automation: { repeatMinutes: 0 } }).repeatMinutes).toBe(0);
    expect(automationSettings({ automation: { repeatMinutes: 1 } }).repeatMinutes).toBe(10);
  });
});
