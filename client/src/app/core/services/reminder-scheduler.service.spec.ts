import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import type { Invoice, Reminder } from '../model/types';
import type { NotificationAction, NotificationBridge, OsNotification, PermissionState } from '../platform/platform';
import { applyReminderPatches, buildReminders, onTargetChanged, snoozeReminder } from '../domain/reminders';
import { ReminderEngine, invoiceReminderEligible, type ReminderRunInput } from './reminder-scheduler.service';

class FakeBridge implements NotificationBridge {
  perm: PermissionState = 'granted';
  queue = new Map<number, OsNotification>();
  scheduleCalls = 0;
  async permission() {
    return this.perm;
  }
  async requestPermission() {
    return this.perm;
  }
  async capabilities() {
    return { closedApp: 'os' as const, alarm: 'fallback' as const, exact: 'not_applicable' as const, notes: [] };
  }
  async schedule(items: OsNotification[]) {
    this.scheduleCalls += items.length;
    for (const i of items) this.queue.set(i.osId, i);
  }
  async cancel(ids: number[]) {
    ids.forEach((i) => this.queue.delete(i));
  }
  async pending() {
    return [...this.queue.values()].map((i) => ({ osId: i.osId, key: i.key, at: i.at }));
  }
  onAction(_cb: (a: NotificationAction) => void) {}
}

const NOW = '2026-11-16T10:00:00.000Z';
let seq = 0;
const ids = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

function reminders(offsets: number[], anchorAt = '2026-11-16T12:00:00.000Z', title = 'Literature review'): Reminder[] {
  return buildReminders({
    target: { type: 'task', id: 'task-1', title, anchorAt, timezone: 'Africa/Nairobi' },
    offsets,
    mode: 'notification',
    sound: true,
    workspaceId: 'ws',
    now: NOW,
    newId: ids,
  });
}

async function run(engine: ReminderEngine, list: Reminder[], over: Partial<ReminderRunInput> = {}) {
  const res = await engine.run({ reminders: list, now: NOW, privacyMode: false, deepLinkFor: (r) => `/tasks/${r.targetId}`, ...over });
  return { res, next: applyReminderPatches(list, res.patches) };
}

describe('ReminderEngine', () => {
  it('schedules once and is idempotent (no duplicates on rerun)', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15, 60]);
    ({ next: list } = await run(engine, list));
    expect(bridge.queue.size).toBe(2);
    const { res } = await run(engine, list);
    expect(res.scheduled).toBe(0);
    expect(res.cancelled).toBe(0);
    expect(bridge.queue.size).toBe(2);
    expect(bridge.scheduleCalls).toBe(2);
  });

  it('permission denied → nothing scheduled, due reminders surface in-app', async () => {
    const bridge = new FakeBridge();
    bridge.perm = 'denied';
    const engine = new ReminderEngine(bridge);
    const list = reminders([150]); // fires 09:30, already due at 10:00
    const { res } = await run(engine, list);
    expect(res.permission).toBe('denied');
    expect(bridge.queue.size).toBe(0);
    expect(res.patches).toEqual([]);
    expect(res.inApp.map((x) => x.reminder.id)).toEqual([list[0]!.id]);
  });

  it('snooze replaces the OS entry with the snoozed instant', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15]);
    ({ next: list } = await run(engine, list));
    const before = [...bridge.queue.values()][0]!;
    list = [{ ...list[0]!, ...snoozeReminder(list[0]!, 10, NOW) }];
    ({ next: list } = await run(engine, list));
    const after = [...bridge.queue.values()];
    expect(after).toHaveLength(1);
    expect(after[0]!.at).toBe('2026-11-16T10:10:00.000Z');
    expect(after[0]!.osId).not.toBe(before.osId);
  });

  it('editing the title forces a reschedule with the new text', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15]);
    ({ next: list } = await run(engine, list));
    list = [{ ...list[0]!, title: 'Literature review (final)' }];
    await run(engine, list);
    const q = [...bridge.queue.values()];
    expect(q).toHaveLength(1);
    expect(q[0]!.title).toBe('Literature review (final)');
  });

  it('privacy mode toggling redacts pending notifications', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15]);
    ({ next: list } = await run(engine, list));
    await run(engine, list, { privacyMode: true });
    expect([...bridge.queue.values()][0]!.title).toBe('Fyrway reminder');
  });

  it('completing the target cancels its OS notifications', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15, 60]);
    ({ next: list } = await run(engine, list));
    const patches = onTargetChanged({ reminders: list, target: { id: 'task-1', done: true }, now: NOW });
    list = applyReminderPatches(list, patches);
    await run(engine, list);
    expect(bridge.queue.size).toBe(0);
  });

  it('due date change re-anchors without leaving the old alert behind', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15]);
    ({ next: list } = await run(engine, list));
    const patches = onTargetChanged({ reminders: list, target: { id: 'task-1', anchorAt: '2026-11-17T12:00:00.000Z' }, now: NOW });
    list = applyReminderPatches(list, patches);
    await run(engine, list);
    const q = [...bridge.queue.values()];
    expect(q.map((x) => x.at)).toEqual(['2026-11-17T11:45:00.000Z']);
  });

  it('a timezone change (rerun with the same instants) creates no duplicates', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15]);
    ({ next: list } = await run(engine, list));
    process.env['TZ'] = 'America/New_York';
    const { res } = await run(engine, list);
    expect(res.scheduled + res.cancelled).toBe(0);
    expect(bridge.queue.size).toBe(1);
  });

  it('cancels reminders whose invoice became ineligible (paid)', async () => {
    const bridge = new FakeBridge();
    const engine = new ReminderEngine(bridge);
    let list = reminders([15]).map((r) => ({ ...r, targetType: 'invoice' as const, targetId: 'inv-1' }));
    ({ next: list } = await run(engine, list, { eligible: () => true }));
    expect(bridge.queue.size).toBe(1);
    const { res, next } = await run(engine, list, { eligible: () => false });
    expect(next[0]!.state).toBe('cancelled');
    expect(res.patches[0]?.patch.state).toBe('cancelled');
    expect(bridge.queue.size).toBe(0);
  });
});

describe('invoiceReminderEligible', () => {
  const inv = { status: 'issued', deletedAt: null } as Invoice;
  it('allows issued unpaid invoices only', () => {
    expect(invoiceReminderEligible(inv, undefined, { balance: '10.00', paid: '0.00', total: '10.00' })).toBe(true);
    expect(invoiceReminderEligible({ ...inv, status: 'draft' }, undefined, null)).toBe(false);
    expect(invoiceReminderEligible(inv, undefined, { balance: '0.00', paid: '10.00', total: '10.00' })).toBe(false);
    expect(invoiceReminderEligible(inv, { type: 'personal' } as never, null)).toBe(false);
  });
});
