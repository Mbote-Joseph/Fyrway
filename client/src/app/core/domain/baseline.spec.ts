import { describe, expect, it } from 'vitest';
import { makeDep, makeTask } from './planning-fixtures';
import { captureBaseline, compareToBaseline, summarizeBaseline } from './baseline';
import { scheduleProject } from './schedule';

const cal = { workingDays: [1, 2, 3, 4, 5], holidays: [] };

describe('captureBaseline', () => {
  it('snapshots task dates, falling back to the computed schedule', () => {
    const a = makeTask({ id: 'a', title: 'A', startDate: '2026-11-16', dueDate: '2026-11-18', estimateMinutes: 600 });
    const b = makeTask({ id: 'b', title: 'B', durationDays: 2 });
    const x = makeTask({ id: 'x', status: 'cancelled' });
    const schedule = scheduleProject([a, b], [makeDep('a', 'b')], cal, { projectStart: '2026-11-16', today: '2026-11-16' });
    expect(captureBaseline([a, b, x], schedule)).toEqual([
      { taskId: 'a', title: 'A', start: '2026-11-16', finish: '2026-11-18', durationDays: 3, estimateMinutes: 600 },
      { taskId: 'b', title: 'B', start: '2026-11-19', finish: '2026-11-20', durationDays: 2, estimateMinutes: null },
    ]);
    expect(captureBaseline([b])[0]).toMatchObject({ start: null, finish: null, durationDays: 2 });
    expect(captureBaseline([])).toEqual([]);
  });
});

describe('compareToBaseline', () => {
  const baseline = [
    { taskId: 'a', title: 'A', start: '2026-11-16', finish: '2026-11-18', durationDays: 3 },
    { taskId: 'b', title: 'B', start: '2026-11-19', finish: '2026-11-20', durationDays: 2 },
    { taskId: 'c', title: 'C', start: '2026-11-23', finish: '2026-11-23', durationDays: 1 },
    { taskId: 'gone', title: 'Gone', start: '2026-11-23', finish: '2026-11-23', durationDays: 1 },
  ];
  const tasks = [
    makeTask({ id: 'a', title: 'A', startDate: '2026-11-16', dueDate: '2026-11-18', durationDays: 3 }),
    makeTask({ id: 'b', title: 'B', startDate: '2026-11-23', dueDate: '2026-11-25', durationDays: 3 }),
    makeTask({ id: 'c', title: 'C', startDate: '2026-11-20', dueDate: '2026-11-20', durationDays: 1 }),
    makeTask({ id: 'gone', status: 'cancelled' }),
    makeTask({ id: 'new', title: 'New', dueDate: '2026-11-30' }),
  ];
  const rows = compareToBaseline(baseline, tasks);

  it('computes deltas and statuses', () => {
    expect(rows.map((r) => [r.taskId, r.status, r.startDelta, r.finishDelta, r.durationDelta])).toEqual([
      ['a', 'unchanged', 0, 0, 0],
      ['b', 'slipped', 4, 5, 1],
      ['c', 'pulled_in', -3, -3, 0],
      ['gone', 'removed', null, null, null],
      ['new', 'added', null, null, null],
    ]);
  });
  it('accepts a Baseline record and summarizes', () => {
    const rec = { id: 'bl', workspaceId: 'ws-1', createdAt: '', updatedAt: '', version: 0, projectId: 'p-1', number: 1, name: 'Plan v1', capturedAt: '', entries: baseline };
    expect(compareToBaseline(rec, tasks)).toEqual(rows);
    expect(summarizeBaseline(rows).text).toBe('Since baseline: 1 slipped (up to 5 days), 1 pulled in, 1 added, 1 removed.');
    expect(summarizeBaseline(compareToBaseline(baseline.slice(0, 1), tasks.slice(0, 1))).text).toBe('On baseline. Nothing moved.');
  });
});
