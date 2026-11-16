import { describe, expect, it } from 'vitest';
import { makeDep, makeIssue, makeProject, makeRisk, makeTask } from './planning-fixtures';
import { projectHealth, projectProgress } from './health';
import { scheduleProject } from './schedule';

const today = '2026-11-16';
const active = makeProject({ plannedStart: '2026-11-02', plannedEnd: '2026-12-18' });

describe('projectProgress', () => {
  it('weights by estimate when complete, else by count; ignores cancelled and subtasks', () => {
    expect(projectProgress([])).toBe(0);
    expect(projectProgress([makeTask({ status: 'done', estimateMinutes: 60 }), makeTask({ estimateMinutes: 180 })])).toBe(25);
    expect(projectProgress([makeTask({ status: 'done' }), makeTask({}), makeTask({ status: 'cancelled' })])).toBe(50);
  });
});

describe('projectHealth', () => {
  it('done and not started', () => {
    expect(projectHealth({ project: active, tasks: [makeTask({ status: 'done' })], today }).level).toBe('done');
    expect(projectHealth({ project: makeProject({ status: 'completed' }), tasks: [], today }).level).toBe('done');
    expect(projectHealth({ project: active, tasks: [], today })).toEqual({
      level: 'not_started', progress: 0, reasons: ['No tasks yet. Add work or start from a template.'],
    });
    const future = makeProject({ plannedStart: '2026-12-01' });
    expect(projectHealth({ project: future, tasks: [makeTask({})], today }).reasons).toEqual(['Nothing started yet. Starts Tue, Dec 1.']);
  });

  it('on track with a friendly reason', () => {
    const tasks = [makeTask({ status: 'done' }), makeTask({ status: 'in_progress', dueDate: '2026-11-20' })];
    expect(projectHealth({ project: makeProject(), tasks, today })).toEqual({
      level: 'on_track', progress: 50, reasons: ['1 open task, nothing late or blocked.'],
    });
  });

  it('at risk: overdue, blocked (with downstream impact), risks, issues', () => {
    const blocked = makeTask({ id: 'bl', status: 'in_progress', blocked: true, blockedReason: 'Waiting on client logo' });
    const tasks = [
      makeTask({ status: 'done' }), makeTask({ status: 'done' }), makeTask({ status: 'done' }), makeTask({ status: 'done' }),
      makeTask({ status: 'in_progress', dueDate: '2026-11-13' }),
      blocked,
      makeTask({ id: 'next' }),
    ];
    const h = projectHealth({
      project: makeProject(),
      tasks,
      deps: [makeDep('bl', 'next')],
      today,
      risks: [makeRisk({ title: 'Client may cut budget', probability: 4, impact: 4 }), makeRisk({ title: 'Minor', probability: 1, impact: 2 })],
      issues: [makeIssue({ followUpDate: '2026-11-10' }), makeIssue({ followUpDate: '2026-11-10', status: 'resolved' })],
    });
    expect(h.level).toBe('at_risk');
    expect(h.reasons).toEqual([
      '1 task overdue',
      '1 blocked task: Waiting on client logo (holding up 1 more task)',
      'High risk open: Client may cut budget',
      '1 issue past follow-up date',
    ]);
  });

  it('off track: many overdue, critical path slip, ended plan, occurred risk', () => {
    const tasks = ['a', 'b', 'c'].map((id) => makeTask({ id, status: id === 'a' ? 'in_progress' : 'ready', startDate: '2026-11-02', dueDate: '2026-11-10', durationDays: 10 }));
    const project = makeProject({ plannedStart: '2026-11-02', plannedEnd: '2026-11-13' });
    const schedule = scheduleProject(tasks, [makeDep('a', 'b'), makeDep('b', 'c')], { workingDays: [1, 2, 3, 4, 5], holidays: [] }, { projectStart: '2026-11-02', today });
    const h = projectHealth({ project, tasks, schedule, today, risks: [makeRisk({ title: 'Server down', status: 'occurred', impact: 5 })] });
    expect(h.level).toBe('off_track');
    expect(h.reasons[0]).toBe('Planned end (Fri, Nov 13) has passed with 3 open tasks.');
    expect(h.reasons).toContain('3 tasks overdue');
    expect(h.reasons).toContain('Critical path slips 28 days past planned end'); // a ends Nov 13, b+c restart from today → Dec 11
    expect(h.reasons).toContain('Risk occurred: Server down');
  });

  it('flags progress behind elapsed time', () => {
    const p = makeProject({ plannedStart: '2026-11-01', plannedEnd: '2026-11-21' });
    const tasks = [makeTask({ status: 'in_progress', dueDate: '2026-11-20' }), makeTask({ dueDate: '2026-11-20' })];
    const h = projectHealth({ project: p, tasks, today });
    expect(h).toMatchObject({ level: 'at_risk', reasons: ['Progress 0% vs 75% of time elapsed'] });
  });
});
