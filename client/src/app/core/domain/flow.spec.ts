import { describe, expect, it } from 'vitest';
import { checkWip, computeFlowMetrics, detectConstraints, rankNextWork, wipOverridePatch } from './flow';
import { makeDep, makeEvent, makeProject, makeSettings, makeTask, makeTimeEntry } from './planning-fixtures';

const TODAY = '2026-11-16';

describe('checkWip', () => {
  const project = makeProject({ id: 'p-1', name: 'Thesis', wipLimit: 2 });

  it('allows moves when no limits are set', () => {
    const r = checkWip({ task: makeTask(), toStatus: 'in_progress', tasks: [], project, settings: makeSettings() });
    expect(r.allowed).toBe(true);
  });

  it('enforces status limits first, excluding the task itself', () => {
    const settings = makeSettings({ statusWipLimits: { in_progress: 2 } });
    const a = makeTask({ status: 'in_progress' });
    const b = makeTask({ status: 'in_progress' });
    const t = makeTask({ status: 'ready' });
    const r = checkWip({ task: t, toStatus: 'in_progress', tasks: [a, b, t], project: null, settings });
    expect(r).toMatchObject({ allowed: false, scope: 'status', limit: 2, current: 2 });
    expect(r.message).toBe('In progress is at its limit (2 of 2). Finish or move something first, or override with a reason.');
    expect(checkWip({ task: a, toStatus: 'in_progress', tasks: [a, b], project: null, settings }).allowed).toBe(true);
    const deleted = makeTask({ status: 'in_progress', deletedAt: '2026-11-01T00:00:00Z' });
    expect(checkWip({ task: t, toStatus: 'in_progress', tasks: [a, deleted, t], project: null, settings }).allowed).toBe(true);
  });

  it('enforces project limits for in_progress only', () => {
    const settings = makeSettings();
    const tasks = [makeTask({ status: 'in_progress' }), makeTask({ status: 'in_progress' }), makeTask({ status: 'in_progress', projectId: 'p-2' })];
    const t = makeTask({ status: 'ready' });
    const r = checkWip({ task: t, toStatus: 'in_progress', tasks, project, settings });
    expect(r).toMatchObject({ allowed: false, scope: 'project', current: 2, limit: 2 });
    expect(r.message).toMatch(/^Thesis is at its WIP limit \(2 of 2\)/);
    expect(checkWip({ task: t, toStatus: 'in_review', tasks, project, settings }).allowed).toBe(true);
  });

  it('enforces workspace limits across in_progress + in_review, except moves between WIP states', () => {
    const settings = makeSettings({ wipLimit: 2 });
    const tasks = [makeTask({ status: 'in_progress' }), makeTask({ status: 'in_review', projectId: 'p-9' })];
    const ready = makeTask({ status: 'ready' });
    expect(checkWip({ task: ready, toStatus: 'in_progress', tasks, settings })).toMatchObject({ allowed: false, scope: 'workspace', current: 2 });
    const doing = makeTask({ status: 'in_progress' });
    expect(checkWip({ task: doing, toStatus: 'in_review', tasks: [...tasks, doing], settings }).allowed).toBe(true);
  });

  it('reports the tightest limit when allowed', () => {
    const settings = makeSettings({ wipLimit: 10, statusWipLimits: { in_progress: 3 } });
    const r = checkWip({ task: makeTask(), toStatus: 'in_progress', tasks: [makeTask({ status: 'in_progress' })], settings });
    expect(r).toMatchObject({ allowed: true, scope: 'status', limit: 3, current: 1, message: 'In progress: 2 of 3.' });
  });

  it('override needs a reason', () => {
    expect(() => wipOverridePatch('  ')).toThrow(/reason/);
    expect(wipOverridePatch(' client deadline ')).toEqual({ wipOverrideReason: 'client deadline' });
  });
});

describe('rankNextWork', () => {
  const settings = makeSettings({ agingThresholdDays: 7 });
  const projects = [makeProject({ id: 'p-1' }), makeProject({ id: 'p-off', status: 'on_hold' })];

  it('explains why work is next and excludes what cannot move', () => {
    const overdue = makeTask({ id: 'o', title: 'Overdue', dueDate: '2026-11-13', priority: 'high' });
    const today = makeTask({ id: 'd', title: 'Due today', dueDate: TODAY, status: 'ready', estimateMinutes: 60 });
    const later = makeTask({ id: 'l', title: 'Later', dueDate: '2026-12-20', priority: 'low' });
    const blocked = makeTask({ id: 'b', blocked: true, dueDate: '2026-11-10' });
    const waiting = makeTask({ id: 'w', title: 'Waits on today' });
    const done = makeTask({ id: 'x', status: 'done' });
    const parked = makeTask({ id: 'h', projectId: 'p-off' });
    const ss = makeTask({ id: 's', title: 'SS successor' });
    const r = rankNextWork({
      tasks: [later, overdue, today, blocked, waiting, done, parked, ss],
      deps: [makeDep('d', 'w'), makeDep('d', 's', { type: 'SS' }), makeDep('x', 'l')],
      projects,
      today: TODAY,
      settings: makeSettings({ agingThresholdDays: 30 }),
    });
    // d: due today 40 + unblocks 16 + medium 10 + ready 10 + small 5 = 81; o: overdue 56 + high 20 = 76
    expect(r.map((x) => x.task.id)).toEqual(['d', 'o', 's', 'l']);
    expect(r[0]?.reasons).toEqual(['Due today', 'Unblocks 2 tasks', 'Ready to start', 'Small work package']);
    expect(r[0]?.unblocks).toBe(2);
    expect(r[1]?.reasons).toEqual(['Overdue by 3 days', 'High priority']);
    expect(r.every((x) => !x.heldBack)).toBe(true);
  });

  it('flags the critical path and finish-first work', () => {
    const a = makeTask({ id: 'a', title: 'A', durationDays: 3 });
    const b = makeTask({ id: 'b', title: 'B', durationDays: 1 });
    const c = makeTask({ id: 'c', title: 'C', durationDays: 1 });
    const wip = makeTask({ id: 'p', title: 'Doing', status: 'in_progress', startedAt: '2026-11-02T09:00:00.000Z' });
    const r = rankNextWork({ tasks: [a, b, c, wip], deps: [makeDep('a', 'b')], projects, today: TODAY, settings });
    const a1 = r.find((x) => x.task.id === 'a');
    expect(a1?.critical).toBe(true);
    expect(a1?.reasons).toContain('On the critical path');
    expect(r.find((x) => x.task.id === 'c')?.critical).toBe(false);
    const p = r.find((x) => x.task.id === 'p');
    expect(p?.reasons).toEqual(['Already in progress — finish it before starting more', 'In progress for 14 days']);
    // stop starting, start finishing: 35 + 10 + 5 aging = 50 beats critical 25 + unblock 8 + 10 = 43
    expect(r.map((x) => x.task.id).slice(0, 2)).toEqual(['p', 'a']);
  });

  it('holds back new work when WIP or capacity is full', () => {
    const wipSettings = makeSettings({ statusWipLimits: { in_progress: 1 } });
    const doing = makeTask({ id: 'p', status: 'in_progress' });
    const next = makeTask({ id: 'n', dueDate: '2026-11-13' });
    const r = rankNextWork({ tasks: [doing, next], deps: [], projects, today: TODAY, settings: wipSettings });
    expect(r.map((x) => [x.task.id, x.heldBack])).toEqual([['p', false], ['n', true]]);
    expect(r[1]?.heldBackReason).toBe('Held back: WIP limit reached (1 of 1)');

    const soon = makeTask({ id: 's', dueDate: '2026-11-17' });
    const far = makeTask({ id: 'f', dueDate: '2026-12-17' });
    const cap = rankNextWork({ tasks: [soon, far], deps: [], projects, today: TODAY, settings, capacityFull: true });
    expect(cap.find((x) => x.task.id === 'f')?.heldBackReason).toBe("Held back: this week's capacity is full");
    expect(cap.find((x) => x.task.id === 's')?.heldBack).toBe(false);

    const heavy = makeTask({ id: 'hv', status: 'in_progress', estimateMinutes: 2400 });
    const auto = rankNextWork({ tasks: [heavy, far], deps: [], projects, today: TODAY, settings });
    expect(auto.find((x) => x.task.id === 'f')?.heldBack).toBe(true);
  });

  it('is deterministic and handles empty input', () => {
    expect(rankNextWork({ tasks: [], deps: [], projects: [], today: TODAY, settings })).toEqual([]);
    const t1 = makeTask({ id: 'z', title: 'Same' });
    const t2 = makeTask({ id: 'y', title: 'Same' });
    const ids = (ts: typeof t1[]) => rankNextWork({ tasks: ts, deps: [], projects, today: TODAY, settings }).map((x) => x.task.id);
    expect(ids([t1, t2])).toEqual(ids([t2, t1]));
  });
});

describe('detectConstraints', () => {
  const NOW = '2026-11-16T12:00:00.000Z';

  it('finds WIP breaches, review queues, blocked chains and aging work', () => {
    const settings = makeSettings({ statusWipLimits: { in_progress: 1 }, wipLimit: 3, agingThresholdDays: 5 });
    const ip1 = makeTask({ id: 'ip1', status: 'in_progress', startedAt: '2026-11-01T00:00:00.000Z' });
    const ip2 = makeTask({ id: 'ip2', status: 'in_progress' });
    const r1 = makeTask({ id: 'r1', status: 'in_review' });
    const r2 = makeTask({ id: 'r2', status: 'in_review' });
    const r3 = makeTask({ id: 'r3', status: 'in_review' });
    const bl = makeTask({ id: 'bl', title: 'Get data access', blocked: true, blockedBy: 'Dr. Lee' });
    const bl2 = makeTask({ id: 'bl2', blocked: true, blockedBy: 'dr. lee' });
    const down1 = makeTask({ id: 'd1' });
    const down2 = makeTask({ id: 'd2' });
    const out = detectConstraints({
      tasks: [ip1, ip2, r1, r2, r3, bl, bl2, down1, down2],
      settings,
      deps: [makeDep('bl', 'd1'), makeDep('d1', 'd2')],
      events: [makeEvent('ip2', 'status_changed', '2026-11-02T00:00:00.000Z', { from: 'ready', to: 'in_progress' })],
      now: NOW,
    });
    expect(out.map((c) => [c.kind, c.confidence])).toEqual([
      ['wip_exceeded', 'confirmed'],
      ['wip_exceeded', 'confirmed'],
      ['review_queue', 'likely'],
      ['blocked_chain', 'confirmed'],
      ['blocked_chain', 'likely'],
      ['aging', 'likely'],
    ]);
    expect(out[0]).toMatchObject({ status: 'in_progress', message: 'In progress has 2 items — the limit is 1.' });
    expect(out[1]?.message).toBe('5 items in progress across the workspace — the limit is 3.');
    expect(out[2]?.message).toBe('Review is a likely constraint: 3 items waiting for review.');
    expect(out[3]).toMatchObject({ taskIds: ['bl', 'd1', 'd2'], message: '"Get data access" is blocked and holds up 2 downstream tasks.' });
    expect(out[4]?.message).toBe('2 items are waiting on Dr. Lee.');
    expect(out[5]).toMatchObject({ taskIds: ['ip1', 'ip2'], message: '2 items have been in progress longer than 5 days.' });
  });

  it('returns nothing for a healthy board', () => {
    expect(detectConstraints({ tasks: [makeTask({ status: 'in_progress' })], settings: makeSettings(), now: NOW })).toEqual([]);
  });
});

describe('computeFlowMetrics', () => {
  const NOW = '2026-11-16T12:00:00.000Z';
  const sc = (id: string, from: string, to: string, at: string) => makeEvent(id, 'status_changed', at, { from, to });

  it('derives metrics from event history with linkable task ids', () => {
    const a = makeTask({ id: 'a', status: 'done', createdAt: '2026-11-01T00:00:00.000Z', estimateMinutes: 120 });
    const b = makeTask({ id: 'b', status: 'done', createdAt: '2026-11-05T00:00:00.000Z', workType: 'unplanned', estimateMinutes: 30 });
    const c = makeTask({ id: 'c', status: 'in_progress', createdAt: '2026-11-01T00:00:00.000Z' });
    const d = makeTask({ id: 'd', status: 'done', createdAt: '2026-10-01T00:00:00.000Z', completedAt: '2026-10-20T00:00:00.000Z' });
    const e = makeTask({ id: 'e', status: 'in_review', createdAt: '2026-11-10T00:00:00.000Z', blocked: true, blockedSince: '2026-11-15T12:00:00.000Z' });
    const events = [
      sc('a', 'ready', 'in_progress', '2026-11-03T00:00:00.000Z'),
      sc('a', 'in_progress', 'ready', '2026-11-04T00:00:00.000Z'), // paused
      sc('a', 'ready', 'in_progress', '2026-11-06T00:00:00.000Z'),
      sc('a', 'in_progress', 'done', '2026-11-08T00:00:00.000Z'),
      sc('a', 'done', 'in_progress', '2026-11-09T00:00:00.000Z'), // reopened
      sc('a', 'in_progress', 'done', '2026-11-11T00:00:00.000Z'),
      sc('a', 'done', 'in_review', '2026-11-12T00:00:00.000Z'), // reopened again (counted once)
      sc('a', 'in_review', 'done', '2026-11-13T00:00:00.000Z'),
      sc('b', 'backlog', 'done', '2026-11-12T00:00:00.000Z'), // never in progress
      sc('c', 'ready', 'in_progress', '2026-11-02T12:00:00.000Z'),
      makeEvent('c', 'blocked', '2026-11-10T00:00:00.000Z'),
      makeEvent('c', 'unblocked', '2026-11-11T00:00:00.000Z'),
      makeEvent('c', 'blocked', '2026-10-25T00:00:00.000Z', { id: 'early' }), // sorted first; before window
      sc('e', 'ready', 'in_progress', '2026-11-14T12:00:00.000Z'),
      sc('e', 'in_progress', 'in_review', '2026-11-15T00:00:00.000Z'),
    ];
    const m = computeFlowMetrics({
      events,
      tasks: [a, b, c, d, e],
      from: '2026-11-01',
      to: '2026-11-15',
      now: NOW,
      timeEntries: [
        makeTimeEntry({ taskId: 'a', startedAt: '2026-11-06T09:00:00.000Z', minutes: 90 }),
        makeTimeEntry({ taskId: 'b', startedAt: '2026-11-12T09:00:00.000Z', minutes: 45 }),
        makeTimeEntry({ taskId: 'd', startedAt: '2026-10-12T09:00:00.000Z', minutes: 999 }),
      ],
    });
    expect(m.window).toEqual({ from: '2026-11-01T00:00:00.000Z', to: '2026-11-16T00:00:00.000Z', days: 15 });
    expect(m.wip).toEqual({ count: 2, byStatus: { in_progress: 1, in_review: 1 }, taskIds: ['c', 'e'] });
    expect(m.throughput).toMatchObject({ count: 2, taskIds: ['a', 'b'], perWeek: 0.9 });
    expect(m.leadTime).toMatchObject({ count: 2, items: [{ taskId: 'b', days: 7 }, { taskId: 'a', days: 12 }], medianDays: 9.5, p85Days: 12 });
    expect(m.cycleTime).toMatchObject({ count: 1, items: [{ taskId: 'a', days: 10 }], excludedTaskIds: ['b'] });
    expect(m.reopened).toEqual({ count: 1, taskIds: ['a'] });
    // c: Oct 25 → Nov 11 clipped to window start (Nov 1) = 10 days = 240h; e: blockedSince Nov 15 12:00 → window end Nov 16 00:00 = 12h
    expect(m.blockedTime.items).toEqual([{ taskId: 'c', hours: 240, open: false }, { taskId: 'e', hours: 12, open: true }]);
    expect(m.blockedTime.totalHours).toBe(252);
    expect(m.blockedTime.currentlyBlockedTaskIds).toEqual(['e']);
    expect(m.agingWip.items).toEqual([{ taskId: 'c', ageDays: 14, aging: true }, { taskId: 'e', ageDays: 2, aging: false }]);
    expect(m.agingWip.agingTaskIds).toEqual(['c']);
    expect(m.plannedVsUnplanned.planned).toEqual({ count: 3, estimateMinutes: 120, actualMinutes: 90, taskIds: ['a', 'c', 'e'] });
    expect(m.plannedVsUnplanned.unplanned).toEqual({ count: 1, estimateMinutes: 30, actualMinutes: 45, taskIds: ['b'] });
    expect(m.plannedVsUnplanned.unplannedShare).toBe(25);
  });

  it('clips open blocked intervals to now and respects time zones and instants', () => {
    const t = makeTask({ id: 't', status: 'in_progress', blocked: true });
    const m = computeFlowMetrics({
      events: [makeEvent('t', 'blocked', '2026-11-16T06:00:00.000Z')],
      tasks: [t],
      from: '2026-11-16',
      to: '2026-11-16',
      now: NOW,
    });
    expect(m.blockedTime.items).toEqual([{ taskId: 't', hours: 6, open: true }]);
    const z = computeFlowMetrics({ events: [], tasks: [], from: '2026-11-16', to: '2026-11-16', now: NOW, timezone: 'Asia/Dubai' });
    expect(z.window.from).toBe('2026-11-15T20:00:00.000Z');
    const inst = computeFlowMetrics({ events: [], tasks: [], from: '2026-11-16T00:00:00.000Z', to: '2026-11-16T06:00:00.000Z', now: NOW });
    expect(inst.window.to).toBe('2026-11-16T06:00:00.000Z');
  });

  it('falls back to task timestamps and handles empty history', () => {
    const done = makeTask({ id: 'q', status: 'done', createdAt: '2026-11-10T00:00:00.000Z', startedAt: '2026-11-11T00:00:00.000Z', completedAt: '2026-11-12T00:00:00.000Z' });
    const m = computeFlowMetrics({ events: [], tasks: [done], from: '2026-11-01', to: '2026-11-30', now: NOW });
    expect(m.throughput.count).toBe(1);
    expect(m.leadTime.averageDays).toBe(2);
    expect(m.cycleTime.averageDays).toBe(1);
    const empty = computeFlowMetrics({ events: [], tasks: [], from: '2026-11-01', to: '2026-11-30', now: NOW });
    expect(empty.leadTime).toMatchObject({ count: 0, averageDays: null });
    expect(empty.plannedVsUnplanned.unplannedShare).toBeNull();
  });
});
