import { describe, expect, it } from 'vitest';
import type { Dependency, Task } from '../model/types';
import type { WorkCalendar } from './dates';
import { makeDep, makeTask } from './planning-fixtures';
import {
  findCycle,
  proposeReschedule,
  rescheduleToPatches,
  scheduleProject,
  taskDuration,
  validateDependency,
} from './schedule';

const cal: WorkCalendar = { workingDays: [1, 2, 3, 4, 5], holidays: ['2026-11-26'] };
const opts = { projectStart: '2026-11-16', today: '2026-11-16' }; // Monday

function run(tasks: Task[], deps: Dependency[], o: Partial<typeof opts> & { deadline?: string } = {}) {
  return scheduleProject(tasks, deps, cal, { ...opts, ...o });
}

describe('taskDuration', () => {
  it('prefers milestone, durationDays, dates, estimate, then 1', () => {
    expect(taskDuration(makeTask({ milestone: true, durationDays: 4 }), cal)).toEqual({ days: 0, source: 'milestone' });
    expect(taskDuration(makeTask({ durationDays: 4 }), cal)).toEqual({ days: 4, source: 'duration' });
    expect(taskDuration(makeTask({ startDate: '2026-11-20', dueDate: '2026-11-24' }), cal)).toEqual({ days: 3, source: 'dates' });
    expect(taskDuration(makeTask({ estimateMinutes: 600 }), cal)).toEqual({ days: 2, source: 'estimate' });
    expect(taskDuration(makeTask({}), cal)).toEqual({ days: 1, source: 'default' });
    expect(taskDuration(makeTask({ startDate: '2026-11-24', dueDate: '2026-11-20' }), cal).source).toBe('default');
  });
});

describe('scheduleProject — forward/backward pass', () => {
  const A = makeTask({ id: 'A', title: 'Design', durationDays: 3 });
  const B = makeTask({ id: 'B', title: 'Build', durationDays: 2 });
  const C = makeTask({ id: 'C', title: 'Ship', durationDays: 1 });
  const D = makeTask({ id: 'D', title: 'Docs', durationDays: 1 });
  const deps = [makeDep('A', 'B'), makeDep('B', 'C'), makeDep('A', 'D')];

  it('computes early/late dates, float and the critical path', () => {
    const r = run([A, B, C, D], deps);
    expect(r.sufficient).toBe(true);
    expect(r.byId['A']).toMatchObject({ earlyStart: '2026-11-16', earlyFinish: '2026-11-18', totalFloat: 0, critical: true });
    expect(r.byId['B']).toMatchObject({ earlyStart: '2026-11-19', earlyFinish: '2026-11-20', critical: true });
    expect(r.byId['C']).toMatchObject({ earlyStart: '2026-11-23', earlyFinish: '2026-11-23' });
    expect(r.byId['D']).toMatchObject({
      earlyStart: '2026-11-19', earlyFinish: '2026-11-19', lateStart: '2026-11-23', lateFinish: '2026-11-23', totalFloat: 2, critical: false,
    });
    expect(r.criticalPath).toEqual(['A', 'B', 'C']);
    expect(r.projectFinish).toBe('2026-11-23');
    expect(r.tasks.map((t) => t.taskId)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('is independent of input order', () => {
    const r1 = run([A, B, C, D], deps);
    const r2 = run([D, C, B, A], [...deps].reverse());
    expect(r2.byId).toEqual(r1.byId);
    expect(r2.criticalPath).toEqual(r1.criticalPath);
  });

  it('applies positive lag and negative lag (lead) in working days', () => {
    const lag = run([A, B], [makeDep('A', 'B', { lagDays: 2 })]);
    expect(lag.byId['B']?.earlyStart).toBe('2026-11-23'); // Wed finish + 2 working days gap
    const lead = run([A, B], [makeDep('A', 'B', { lagDays: -1 })]);
    expect(lead.byId['B']?.earlyStart).toBe('2026-11-18');
  });

  it('supports SS, FF and SF', () => {
    const ss = run([A, B], [makeDep('A', 'B', { type: 'SS', lagDays: 1 })]);
    expect(ss.byId['B']?.earlyStart).toBe('2026-11-17');
    const B1 = makeTask({ id: 'B', durationDays: 1 });
    const ff = run([A, B1], [makeDep('A', 'B', { type: 'FF' })]);
    expect(ff.byId['B']).toMatchObject({ earlyStart: '2026-11-18', earlyFinish: '2026-11-18' });
    const A2 = makeTask({ id: 'A', durationDays: 3, constraint: 'start_no_earlier_than', constraintDate: '2026-11-18' });
    const sf = run([A2, B1], [makeDep('A', 'B', { type: 'SF' })]);
    expect(sf.byId['B']).toMatchObject({ earlyStart: '2026-11-17', earlyFinish: '2026-11-17' });
    // backward pass through SS: predecessor late finish allows for its own duration
    expect(ss.byId['A']?.totalFloat).toBe(0);
  });

  it('skips weekends and holidays', () => {
    const long = makeTask({ id: 'L', durationDays: 8, constraint: 'start_no_earlier_than', constraintDate: '2026-11-23' });
    const r = run([long], []);
    expect(r.byId['L']).toMatchObject({ earlyStart: '2026-11-23', earlyFinish: '2026-12-03' });
  });

  it('places milestones at end of day', () => {
    const M = makeTask({ id: 'M', milestone: true, title: 'Design approved' });
    const S = makeTask({ id: 'S', durationDays: 1 });
    const r = run([A, M, S], [makeDep('A', 'M'), makeDep('M', 'S')]);
    expect(r.byId['M']).toMatchObject({ earlyStart: '2026-11-18', earlyFinish: '2026-11-18', durationDays: 0 });
    expect(r.byId['S']?.earlyStart).toBe('2026-11-19');
    expect(r.criticalPath).toEqual(['A', 'M', 'S']);
    const lone = run([makeTask({ id: 'K', milestone: true })], []);
    expect(lone.byId['K']?.earlyStart).toBe('2026-11-16');
  });

  it('honors SNET, FNLT (negative float) and fixed constraints', () => {
    const snet = run([makeTask({ id: 'X', constraint: 'start_no_earlier_than', constraintDate: '2026-11-19' })], []);
    expect(snet.byId['X']?.earlyStart).toBe('2026-11-19');

    const fnlt = run([makeTask({ id: 'Y', durationDays: 5, constraint: 'finish_no_later_than', constraintDate: '2026-11-18' })], []);
    expect(fnlt.byId['Y']?.totalFloat).toBe(-2);
    expect(fnlt.conflicts.some((c) => c.kind === 'negative_float' && c.taskId === 'Y')).toBe(true);

    const F = makeTask({ id: 'F', durationDays: 1, constraint: 'fixed', constraintDate: '2026-11-17' });
    const r = run([A, F], [makeDep('A', 'F')]);
    expect(r.byId['F']).toMatchObject({ earlyStart: '2026-11-17', pinned: true });
    expect(r.byId['A']?.totalFloat).toBe(-1);
  });

  it('committed start is a floor; tentative dates are not', () => {
    const committed = makeTask({ id: 'C1', startDate: '2026-11-18', dueDate: '2026-11-18', commitment: 'committed' });
    const tentative = makeTask({ id: 'T1', startDate: '2026-11-18', dueDate: '2026-11-18' });
    const r = run([committed, tentative], []);
    expect(r.byId['C1']?.earlyStart).toBe('2026-11-18');
    expect(r.byId['T1']?.earlyStart).toBe('2026-11-16');
  });

  it('pins done and started work; never starts new work before today', () => {
    const done = makeTask({ id: 'Dn', status: 'done', startDate: '2026-11-09', dueDate: '2026-11-10' });
    const wip = makeTask({ id: 'W', status: 'in_progress', startDate: '2026-11-12', durationDays: 3 });
    const fresh = makeTask({ id: 'N', durationDays: 1 });
    const r = run([done, wip, fresh], [makeDep('Dn', 'W'), makeDep('W', 'N')], { today: '2026-11-18', projectStart: '2026-11-09' });
    expect(r.byId['Dn']).toMatchObject({ earlyStart: '2026-11-09', earlyFinish: '2026-11-10', pinned: true, critical: false });
    expect(r.byId['W']).toMatchObject({ earlyStart: '2026-11-12', earlyFinish: '2026-11-16', pinned: true });
    expect(r.byId['N']?.earlyStart).toBe('2026-11-18');
    const doneNoDates = makeTask({ id: 'Dc', status: 'done', completedAt: '2026-11-13T15:00:00.000Z' });
    expect(run([doneNoDates], [], { projectStart: '2026-11-09' }).byId['Dc']?.earlyFinish).toBe('2026-11-13');
  });

  it('uses a deadline for the backward pass', () => {
    const r = run([A, B], [makeDep('A', 'B')], { deadline: '2026-11-19' });
    expect(r.byId['B']?.totalFloat).toBe(-1);
    expect(r.criticalPath).toEqual(['A', 'B']);
    const slack = run([A, B], [makeDep('A', 'B')], { deadline: '2026-11-25' });
    expect(slack.byId['A']?.totalFloat).toBe(3);
    expect(slack.criticalPath).toEqual(['A', 'B']); // lowest float = longest path
  });

  it('ignores cancelled/deleted tasks and their links', () => {
    const X = makeTask({ id: 'X', status: 'cancelled', durationDays: 10 });
    const Z = makeTask({ id: 'Z', deletedAt: '2026-11-01T00:00:00.000Z' });
    const r = run([A, X, B, Z], [makeDep('A', 'X'), makeDep('X', 'B'), makeDep('A', 'B'), makeDep('Z', 'B')]);
    expect(r.byId['X']).toBeUndefined();
    expect(r.byId['B']?.earlyStart).toBe('2026-11-19');
  });
});

describe('scheduleProject — sufficiency', () => {
  it('flags empty projects, missing links, mostly-assumed durations and cycles', () => {
    expect(run([], []).insufficientReasons).toEqual(['No active tasks to schedule yet.']);
    expect(run([], []).projectFinish).toBeNull();

    const two = run([makeTask({ id: 'a', durationDays: 1 }), makeTask({ id: 'b', durationDays: 1 })], []);
    expect(two.sufficient).toBe(false);
    expect(two.criticalPath).toEqual([]);
    expect(two.insufficientReasons[0]).toMatch(/Link tasks/);

    const guessed = run([makeTask({ id: 'a' }), makeTask({ id: 'b' })], [makeDep('a', 'b')]);
    expect(guessed.sufficient).toBe(false);
    expect(guessed.assumptions[0]).toBe('2 tasks assumed 1 working day (no duration, dates or estimate).');

    const a = makeTask({ id: 'a', title: 'Alpha', durationDays: 1 });
    const b = makeTask({ id: 'b', title: 'Beta', durationDays: 1 });
    const c = makeTask({ id: 'c', title: 'Gamma', durationDays: 1 });
    const loop = run([a, b, c], [makeDep('a', 'b'), makeDep('b', 'c'), makeDep('c', 'b')]);
    expect(loop.sufficient).toBe(false);
    expect(loop.cycle).toEqual(['b', 'c']);
    expect(loop.insufficientReasons.join(' ')).toContain('"Beta" → "Gamma" → "Beta"');
    expect(loop.tasks).toHaveLength(3); // still returns dates for every task
  });
});

describe('scheduleProject — conflicts against current dates', () => {
  it('reports dependency, constraint, overdue, non-working-day and missing-date conflicts', () => {
    const A = makeTask({ id: 'A', title: 'Design', startDate: '2026-11-16', dueDate: '2026-11-18' });
    const B = makeTask({ id: 'B', title: 'Build', startDate: '2026-11-17', dueDate: '2026-11-18' });
    const late = makeTask({ id: 'L', dueDate: '2026-11-13', startDate: '2026-11-12' });
    const weekend = makeTask({ id: 'W', startDate: '2026-11-21', dueDate: '2026-11-23' });
    const undated = makeTask({ id: 'U' });
    const fixed = makeTask({ id: 'F', constraint: 'fixed', constraintDate: '2026-11-20', startDate: '2026-11-19', dueDate: '2026-11-19' });
    const fnlt = makeTask({ id: 'Q', constraint: 'finish_no_later_than', constraintDate: '2026-11-19', startDate: '2026-11-19', dueDate: '2026-11-20' });
    const snet = makeTask({ id: 'S', constraint: 'start_no_earlier_than', constraintDate: '2026-11-19', startDate: '2026-11-18', dueDate: '2026-11-19' });
    const doneLate = makeTask({ id: 'Dn', status: 'done', dueDate: '2026-11-10', startDate: '2026-11-10' });
    const r = run([A, B, late, weekend, undated, fixed, fnlt, snet, doneLate], [makeDep('A', 'B')]);
    const kinds = (id: string) => r.conflicts.filter((c) => c.taskId === id).map((c) => c.kind);
    const depMsg = r.conflicts.find((c) => c.kind === 'dependency_violation');
    expect(depMsg).toMatchObject({ taskId: 'B', relatedTaskId: 'A' });
    expect(depMsg?.message).toBe('Starts before "Design" finishes (FS). Move it 2 working days later.');
    expect(kinds('L')).toEqual(['overdue']);
    expect(kinds('W')).toEqual(['non_working_day']);
    expect(kinds('U')).toEqual(['missing_dates']);
    expect(kinds('F')).toEqual(['constraint_violation']);
    expect(kinds('Q')).toContain('constraint_violation');
    expect(kinds('S')).toEqual(['constraint_violation']);
    expect(kinds('Dn')).toEqual([]);
  });

  it('checks SS/FF/SF links with lag against current dates', () => {
    const A = makeTask({ id: 'A', title: 'A', startDate: '2026-11-18', dueDate: '2026-11-20' });
    const B = makeTask({ id: 'B', startDate: '2026-11-18', dueDate: '2026-11-19' });
    const ss = run([A, B], [makeDep('A', 'B', { type: 'SS', lagDays: 1 })]).conflicts.filter((c) => c.kind === 'dependency_violation');
    expect(ss[0]?.message).toBe('Starts before "A" starts (SS+1d). Move it 1 working day later.');
    const ff = run([A, B], [makeDep('A', 'B', { type: 'FF' })]).conflicts.filter((c) => c.kind === 'dependency_violation');
    expect(ff[0]?.message).toMatch(/^Finishes before "A" finishes \(FF\)/);
    const sfOk = run([A, B], [makeDep('A', 'B', { type: 'SF' })]).conflicts.filter((c) => c.kind === 'dependency_violation');
    expect(sfOk).toEqual([]);
  });
});

describe('findCycle', () => {
  it('returns null for DAGs and the loop otherwise', () => {
    expect(findCycle([makeDep('a', 'b'), makeDep('b', 'c'), makeDep('a', 'c')])).toBeNull();
    expect(findCycle([makeDep('a', 'b'), makeDep('b', 'c'), makeDep('c', 'a')])).toEqual(['a', 'b', 'c']);
    expect(findCycle([makeDep('a', 'a')])).toEqual(['a']);
    expect(findCycle([makeDep('a', 'b'), makeDep('b', 'a', { deletedAt: '2026-01-01T00:00:00Z' })])).toBeNull();
    expect(findCycle([])).toBeNull();
  });
});

describe('validateDependency', () => {
  const a = makeTask({ id: 'a', title: 'Alpha' });
  const b = makeTask({ id: 'b', title: 'Beta' });
  const c = makeTask({ id: 'c', title: 'Gamma' });
  const other = makeTask({ id: 'o', workspaceId: 'ws-2' });
  const otherProject = makeTask({ id: 'op', projectId: 'p-2' });
  const tasks = [a, b, c, other, otherProject];
  const dep = (p: string, s: string, extra: Partial<{ type: 'FS' | 'SS' | 'FF' | 'SF'; lagDays: number; id: string }> = {}) => ({
    predecessorId: p, successorId: s, type: 'FS' as const, lagDays: 0, ...extra,
  });

  it('accepts a valid link', () => {
    expect(validateDependency(dep('a', 'b'), tasks, [])).toEqual({ ok: true });
  });
  it('rejects self, missing, cross-workspace, cross-project and bad input', () => {
    expect(validateDependency(dep('a', 'a'), tasks, [])).toMatchObject({ ok: false, code: 'self' });
    expect(validateDependency(dep('a', 'zzz'), tasks, [])).toMatchObject({ ok: false, code: 'missing' });
    const cw = validateDependency(dep('a', 'o'), tasks, []);
    expect(cw).toMatchObject({ ok: false, code: 'cross-workspace' });
    expect(cw.ok === false && cw.error).toContain('cross-workspace');
    expect(validateDependency(dep('a', 'op'), tasks, [])).toMatchObject({ ok: false, code: 'cross-project' });
    expect(validateDependency(dep('a', 'b', { lagDays: 1.5 }), tasks, [])).toMatchObject({ ok: false, code: 'invalid' });
    expect(validateDependency({ ...dep('a', 'b'), type: 'XX' as never }, tasks, [])).toMatchObject({ ok: false, code: 'invalid' });
  });
  it('rejects duplicates but allows editing the same link', () => {
    const existing = [makeDep('a', 'b', { id: 'd1', type: 'SS', lagDays: 2 })];
    const dup = validateDependency(dep('a', 'b'), tasks, existing);
    expect(dup).toMatchObject({ ok: false, code: 'duplicate' });
    expect(dup.ok === false && dup.error).toBe('"Alpha" and "Beta" are already linked (SS+2d).');
    expect(validateDependency(dep('a', 'b', { id: 'd1', type: 'FF' }), tasks, existing)).toEqual({ ok: true });
  });
  it('rejects cycles and names them', () => {
    const existing = [makeDep('a', 'b'), makeDep('b', 'c')];
    const r = validateDependency(dep('c', 'a'), tasks, existing);
    expect(r).toMatchObject({ ok: false, code: 'cycle', cycle: ['c', 'a', 'b'] });
    expect(r.ok === false && r.error).toBe('This link would create a loop: "Gamma" → "Alpha" → "Beta" → "Gamma".');
    expect(validateDependency(dep('b', 'a'), tasks, [makeDep('a', 'b')])).toMatchObject({ code: 'cycle' });
    expect(validateDependency(dep('c', 'a'), tasks, [makeDep('a', 'b'), makeDep('b', 'c', { deletedAt: 'x' })])).toEqual({ ok: true });
  });
});

describe('proposeReschedule', () => {
  it('pushes violating tasks and cascades, keeping working-day spans', () => {
    const A = makeTask({ id: 'A', title: 'Design', startDate: '2026-11-16', dueDate: '2026-11-18' });
    const B = makeTask({ id: 'B', title: 'Build', startDate: '2026-11-17', dueDate: '2026-11-18' });
    const C = makeTask({ id: 'C', title: 'Ship', startDate: '2026-11-19', dueDate: '2026-11-19' });
    const ok = makeTask({ id: 'K', startDate: '2026-12-01', dueDate: '2026-12-01' });
    const changes = proposeReschedule([A, B, C, ok], [makeDep('A', 'B'), makeDep('B', 'C'), makeDep('A', 'K')], cal);
    expect(changes).toEqual([
      {
        taskId: 'B', title: 'Build', from: { start: '2026-11-17', due: '2026-11-18' }, to: { start: '2026-11-19', due: '2026-11-20' },
        shiftWorkingDays: 2, blocked: false, warnings: [], reason: 'Breaks its link to "Design" (FS). Moves 2 working days later.',
      },
      {
        taskId: 'C', title: 'Ship', from: { start: '2026-11-19', due: '2026-11-19' }, to: { start: '2026-11-23', due: '2026-11-23' },
        shiftWorkingDays: 2, blocked: false, warnings: [], reason: 'Follows "Build", which moves later (FS). Moves 2 working days later.',
      },
    ]);
    expect(rescheduleToPatches(changes)).toEqual([
      { taskId: 'B', patch: { startDate: '2026-11-19', dueDate: '2026-11-20' } },
      { taskId: 'C', patch: { startDate: '2026-11-23', dueDate: '2026-11-23' } },
    ]);
  });

  it('never moves fixed or committed tasks, and leaves done tasks alone', () => {
    const A = makeTask({ id: 'A', title: 'Design', startDate: '2026-11-16', dueDate: '2026-11-18' });
    const committed = makeTask({ id: 'Cm', startDate: '2026-11-17', dueDate: '2026-11-17', commitment: 'committed' });
    const fixed = makeTask({ id: 'Fx', startDate: '2026-11-17', dueDate: '2026-11-17', constraint: 'fixed', constraintDate: '2026-11-17' });
    const done = makeTask({ id: 'Dn', status: 'done', startDate: '2026-11-17', dueDate: '2026-11-17' });
    const after = makeTask({ id: 'Af', startDate: '2026-11-18', dueDate: '2026-11-18' });
    const changes = proposeReschedule(
      [A, committed, fixed, done, after],
      [makeDep('A', 'Cm'), makeDep('A', 'Fx'), makeDep('A', 'Dn'), makeDep('Cm', 'Af')],
      cal,
    );
    expect(changes.map((c) => [c.taskId, c.blocked])).toEqual([['Cm', true], ['Fx', true]]);
    expect(changes[0]?.reason).toMatch(/^Committed date — not moved/);
    expect(changes[1]?.reason).toMatch(/^Fixed date — not moved/);
    expect(rescheduleToPatches(changes)).toEqual([]);
  });

  it('warns when a push breaks a finish-no-later-than date and handles holidays/lag', () => {
    const A = makeTask({ id: 'A', title: 'A', startDate: '2026-11-23', dueDate: '2026-11-25' });
    const B = makeTask({ id: 'B', startDate: '2026-11-24', dueDate: '2026-11-24', constraint: 'finish_no_later_than', constraintDate: '2026-11-25' });
    const [ch] = proposeReschedule([A, B], [makeDep('A', 'B', { lagDays: 1 })], cal);
    expect(ch?.to).toEqual({ start: '2026-11-30', due: '2026-11-30' }); // skips Thanksgiving + Fri lag
    expect(ch?.warnings[0]).toMatch(/finish-no-later-than/);
  });

  it('returns nothing when there are no violations or no tasks', () => {
    expect(proposeReschedule([], [], cal)).toEqual([]);
    const A = makeTask({ id: 'A', startDate: '2026-11-16', dueDate: '2026-11-16' });
    const B = makeTask({ id: 'B', startDate: '2026-11-17', dueDate: '2026-11-17' });
    expect(proposeReschedule([A, B], [makeDep('A', 'B')], cal)).toEqual([]);
  });
});

describe('performance', () => {
  it('schedules 2,000 tasks and 3,000 dependencies in under 500 ms', () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const tasks: Task[] = [];
    for (let i = 0; i < 2000; i++) {
      tasks.push(makeTask({ id: `t${i}`, durationDays: 1 + Math.floor(rand() * 5), constraint: i % 97 === 0 ? 'finish_no_later_than' : 'asap', constraintDate: i % 97 === 0 ? '2027-03-01' : null }));
    }
    const deps: Dependency[] = [];
    const seen = new Set<string>();
    const types = ['FS', 'SS', 'FF', 'SF'] as const;
    while (deps.length < 3000) {
      const a = Math.floor(rand() * 1999);
      const b = a + 1 + Math.floor(rand() * Math.min(50, 1999 - a));
      const key = `${a}-${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deps.push(makeDep(`t${a}`, `t${b}`, { type: types[deps.length % 4], lagDays: (deps.length % 5) - 1 }));
    }
    const t0 = performance.now();
    const r = scheduleProject(tasks, deps, cal, opts);
    const elapsed = performance.now() - t0;
    expect(r.tasks).toHaveLength(2000);
    expect(r.sufficient).toBe(true);
    expect(r.criticalPath.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(500);
    const t1 = performance.now();
    proposeReschedule(tasks, deps, cal);
    expect(performance.now() - t1).toBeLessThan(500);
  });
});
