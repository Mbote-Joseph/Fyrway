import { describe, expect, it } from 'vitest';
import { makeTask } from './planning-fixtures';
import {
  applyStatusChange,
  buildTask,
  createNextRecurringTask,
  deterministicId,
  isDueSoon,
  isOverdue,
  nextOccurrenceDate,
  nextRecurringInstance,
  taskProgress,
} from './task-rules';

const NOW = '2026-11-16T10:00:00.000Z';
const LATER = '2026-11-18T10:00:00.000Z';

describe('applyStatusChange', () => {
  it('stamps startedAt only on first entry to in progress', () => {
    const t = makeTask({ status: 'ready' });
    expect(applyStatusChange(t, 'in_progress', NOW)).toMatchObject({ status: 'in_progress', startedAt: NOW });
    const again = makeTask({ status: 'ready', startedAt: NOW });
    expect(applyStatusChange(again, 'in_progress', LATER).startedAt).toBeUndefined();
  });
  it('done sets completedAt, progress 100 and clears blocked', () => {
    const t = makeTask({ status: 'in_review', blocked: true, blockedReason: 'waiting' });
    expect(applyStatusChange(t, 'done', NOW)).toMatchObject({
      status: 'done', completedAt: NOW, progress: 100, blocked: false, blockedReason: null,
    });
  });
  it('reopening clears completedAt and the 100% progress', () => {
    const t = makeTask({
      status: 'done', completedAt: NOW, progress: 100,
      checklist: [{ id: 'a', text: 'a', done: true }, { id: 'b', text: 'b', done: false }],
    });
    expect(applyStatusChange(t, 'in_progress', LATER)).toMatchObject({ status: 'in_progress', completedAt: null, progress: 50 });
  });
  it('no-op for the same status', () => {
    expect(applyStatusChange(makeTask({ status: 'ready' }), 'ready', NOW)).toEqual({});
  });
});

describe('due helpers', () => {
  it('overdue and due soon', () => {
    const today = '2026-11-16';
    expect(isOverdue(makeTask({ dueDate: '2026-11-15' }), today)).toBe(true);
    expect(isOverdue(makeTask({ dueDate: '2026-11-15', status: 'done' }), today)).toBe(false);
    expect(isOverdue(makeTask({ dueDate: '2026-11-16' }), today)).toBe(false);
    expect(isOverdue(makeTask({}), today)).toBe(false);
    expect(isDueSoon(makeTask({ dueDate: '2026-11-18' }), today)).toBe(true);
    expect(isDueSoon(makeTask({ dueDate: '2026-11-19' }), today)).toBe(false);
    expect(isDueSoon(makeTask({ dueDate: '2026-11-19' }), today, 3)).toBe(true);
    expect(isDueSoon(makeTask({ dueDate: '2026-11-15' }), today)).toBe(false);
  });
});

describe('taskProgress', () => {
  it('uses manual progress, checklist ratio, and status', () => {
    expect(taskProgress(makeTask({ progress: 40 }))).toBe(40);
    expect(taskProgress(makeTask({ progress: 140 }))).toBe(100);
    expect(taskProgress(makeTask({ status: 'done', progress: 10 }))).toBe(100);
    expect(taskProgress(makeTask({ checklist: [{ id: 'a', text: '', done: true }, { id: 'b', text: '', done: false }, { id: 'c', text: '', done: false }, { id: 'd', text: '', done: false }] }))).toBe(25);
  });
  it('rolls up subtasks by estimate or count', () => {
    const parent = makeTask({});
    const a = makeTask({ status: 'done', estimateMinutes: 60 });
    const b = makeTask({ progress: 0, estimateMinutes: 180 });
    expect(taskProgress(parent, [a, b])).toBe(25);
    const c = makeTask({ progress: 0 });
    expect(taskProgress(parent, [a, c])).toBe(50);
    expect(taskProgress(parent, [a, makeTask({ status: 'cancelled' })])).toBe(100);
  });
});

describe('recurrence', () => {
  it('daily with interval', () => {
    expect(nextOccurrenceDate('2026-11-16', { freq: 'daily', interval: 3 })).toBe('2026-11-19');
  });
  it('weekly by weekday within and across weeks', () => {
    const rule = { freq: 'weekly' as const, interval: 2, byWeekday: [1, 4] }; // Mon, Thu
    expect(nextOccurrenceDate('2026-11-16', rule)).toBe('2026-11-19');
    expect(nextOccurrenceDate('2026-11-19', rule)).toBe('2026-11-30');
    expect(nextOccurrenceDate('2026-11-22', { freq: 'weekly', interval: 1, byWeekday: [0] })).toBe('2026-11-29');
    expect(nextOccurrenceDate('2026-11-18', { freq: 'weekly', interval: 1 })).toBe('2026-11-25');
  });
  it('monthly clamps to month end', () => {
    const rule = { freq: 'monthly' as const, interval: 1, byMonthDay: 31 };
    expect(nextOccurrenceDate('2026-01-31', rule)).toBe('2026-02-28');
    expect(nextOccurrenceDate('2026-02-28', rule)).toBe('2026-03-31');
    expect(nextOccurrenceDate('2026-11-15', { freq: 'monthly', interval: 2 })).toBe('2027-01-15');
  });
  it('yearly clamps leap day', () => {
    expect(nextOccurrenceDate('2024-02-29', { freq: 'yearly', interval: 1 })).toBe('2025-02-28');
  });
  it('nextRecurringInstance keeps the start offset and respects until/count', () => {
    const t = makeTask({ startDate: '2026-11-14', dueDate: '2026-11-16', recurrence: { freq: 'weekly', interval: 1 } });
    expect(nextRecurringInstance(t)).toEqual({ startDate: '2026-11-21', dueDate: '2026-11-23', occurrence: 2 });
    const until = makeTask({ dueDate: '2026-11-16', recurrence: { freq: 'weekly', interval: 1, until: '2026-11-20' } });
    expect(nextRecurringInstance(until)).toBeNull();
    const counted = makeTask({ dueDate: '2026-11-16', recurrence: { freq: 'daily', interval: 1, count: 3 } });
    expect(nextRecurringInstance(counted, 2)?.dueDate).toBe('2026-11-17');
    expect(nextRecurringInstance(counted, 3)).toBeNull();
    expect(nextRecurringInstance(makeTask({ recurrence: { freq: 'daily', interval: 1 } }))).toBeNull();
    expect(nextRecurringInstance(makeTask({ dueDate: '2026-11-16' }))).toBeNull();
  });
  it('createNextRecurringTask resets lifecycle fields', () => {
    const t = makeTask({
      id: 'series', status: 'done', completedAt: NOW, progress: 100, dueDate: '2026-11-16',
      recurrence: { freq: 'daily', interval: 1 }, checklist: [{ id: 'c', text: 'x', done: true }],
    });
    const next = createNextRecurringTask(t, { newId: () => 'n1', now: NOW });
    expect(next).toMatchObject({
      id: 'n1', status: 'ready', progress: 0, completedAt: null, dueDate: '2026-11-17', recurrenceSourceId: 'series', version: 0,
    });
    expect(next?.checklist[0]?.done).toBe(false);
  });
});

describe('builders', () => {
  it('buildTask fills defaults', () => {
    const t = buildTask({ projectId: 'p', workspaceId: 'w', title: 'x' }, { id: 'id', now: NOW });
    expect(t).toMatchObject({ status: 'backlog', constraint: 'asap', commitment: 'tentative', checklist: [], progress: 0 });
  });
  it('deterministicId is stable and UUID-shaped', () => {
    expect(deterministicId('a')).toBe(deterministicId('a'));
    expect(deterministicId('a')).not.toBe(deterministicId('b'));
    expect(deterministicId('seed')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
