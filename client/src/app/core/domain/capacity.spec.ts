import { describe, expect, it } from 'vitest';
import { estimateVsActual, weeklyWorkload } from './capacity';
import { makeSettings, makeTask, makeTimeEntry } from './planning-fixtures';

describe('weeklyWorkload', () => {
  const settings = makeSettings({ weeklyCapacityHours: 40, timezone: 'Africa/Nairobi' });

  it('spreads estimates over working days and compares with capacity', () => {
    const tasks = [
      makeTask({ id: 'a', projectId: 'p-1', startDate: '2026-11-16', dueDate: '2026-11-20', estimateMinutes: 600 }),
      makeTask({ id: 'b', projectId: 'p-2', startDate: '2026-11-19', dueDate: '2026-11-24', estimateMinutes: 480 }),
      makeTask({ id: 'c', projectId: 'p-1', dueDate: '2026-11-22', estimateMinutes: 60 }),
      makeTask({ id: 'u', estimateMinutes: 90 }),
      makeTask({ id: 'x', status: 'cancelled', dueDate: '2026-11-17', estimateMinutes: 999 }),
      makeTask({ id: 'n', dueDate: '2026-11-30', estimateMinutes: 300 }),
    ];
    const entries = [
      makeTimeEntry({ taskId: 'a', startedAt: '2026-11-16T22:30:00.000Z', minutes: 45 }), // Tue in Nairobi
      makeTimeEntry({ projectId: 'p-2', taskId: 'b', startedAt: '2026-11-19T08:00:00.000Z', minutes: 30 }),
      makeTimeEntry({ startedAt: '2026-11-25T08:00:00.000Z', minutes: 500 }), // next week
      makeTimeEntry({ startedAt: '2026-11-17T08:00:00.000Z', minutes: 500, deletedAt: '2026-11-18T00:00:00.000Z' }),
    ];
    const w = weeklyWorkload({ tasks, timeEntries: entries, settings, weekStart: '2026-11-18' });
    expect(w.weekStart).toBe('2026-11-16');
    expect(w.weekEnd).toBe('2026-11-22');
    expect(w.capacityMinutes).toBe(2400);
    expect(w.byDay.map((d) => d.plannedMinutes)).toEqual([120, 120, 120, 240, 240, 0, 60]);
    expect(w.byDay.map((d) => d.actualMinutes)).toEqual([0, 45, 0, 30, 0, 0, 0]);
    expect(w.plannedMinutes).toBe(900);
    expect(w.actualMinutes).toBe(75);
    expect(w.unscheduledMinutes).toBe(90);
    expect(w.unscheduledTaskIds).toEqual(['u']);
    expect(w.overloaded).toBe(false);
    expect(w.overloadedDays).toEqual(['2026-11-22']); // planned work on a non-working Sunday
    expect(w.byProject).toEqual([
      { projectId: 'p-1', plannedMinutes: 660, actualMinutes: 45, taskIds: ['a', 'c'] },
      { projectId: 'p-2', plannedMinutes: 240, actualMinutes: 30, taskIds: ['b'] },
    ]);
    expect(w.taskIds).toEqual(['a', 'b', 'c']);
  });

  it('holidays reduce capacity and overload is flagged', () => {
    const s = makeSettings({ weeklyCapacityHours: 10, holidays: ['2026-11-18'] });
    const w = weeklyWorkload({
      tasks: [makeTask({ startDate: '2026-11-16', dueDate: '2026-11-17', estimateMinutes: 600 })],
      timeEntries: [],
      settings: s,
      weekStart: '2026-11-16',
    });
    expect(w.capacityMinutes).toBe(480);
    expect(w.byDay[2]?.capacityMinutes).toBe(0);
    expect(w.overloaded).toBe(true);
    expect(w.overloadedDays).toEqual(['2026-11-16', '2026-11-17']);
  });

  it('handles empty inputs', () => {
    const w = weeklyWorkload({ tasks: [], timeEntries: [], settings, weekStart: '2026-11-16' });
    expect(w).toMatchObject({ plannedMinutes: 0, actualMinutes: 0, overloaded: false, byProject: [] });
    expect(w.byDay).toHaveLength(7);
  });
});

describe('estimateVsActual', () => {
  it('compares estimates with logged time', () => {
    const tasks = [
      makeTask({ id: 'a', title: 'A', estimateMinutes: 60 }),
      makeTask({ id: 'b', title: 'B', estimateMinutes: 120 }),
      makeTask({ id: 'c', title: 'C' }),
      makeTask({ id: 'd', title: 'D' }),
    ];
    const entries = [
      makeTimeEntry({ taskId: 'a', minutes: 90 }),
      makeTimeEntry({ taskId: 'b', minutes: 60 }),
      makeTimeEntry({ taskId: 'b', minutes: 55 }),
      makeTimeEntry({ taskId: 'c', minutes: 30 }),
      makeTimeEntry({ taskId: null, minutes: 15 }),
    ];
    const r = estimateVsActual(tasks, entries);
    expect(r.rows.map((x) => [x.taskId, x.actualMinutes, x.varianceMinutes, x.variancePct, x.accuracy])).toEqual([
      ['a', 90, 30, 50, 'over'],
      ['b', 115, -5, -4, 'on_target'],
      ['c', 30, null, null, 'no_estimate'],
    ]);
    expect(r.totals).toEqual({
      estimateMinutes: 180, actualMinutes: 205, varianceMinutes: 25, variancePct: 14, unestimatedActualMinutes: 30, unlinkedMinutes: 15,
    });
  });
  it('empty input', () => {
    expect(estimateVsActual([], []).totals.variancePct).toBeNull();
  });
});
