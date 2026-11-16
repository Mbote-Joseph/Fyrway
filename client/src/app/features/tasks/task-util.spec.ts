import { describe, expect, it } from 'vitest';
import type { Task } from '../../core/model/types';
import { ageDays, customFieldKey, detectMissedHandoff, emptyFilter, filterTasks, findMissedHandoffs, handoffLogged, reorderInColumn, safeFilename, sortTasks } from './task-util';

function t(over: Partial<Task>): Task {
  return {
    id: 'x', workspaceId: 'w', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z', version: 0,
    projectId: 'p', title: 'T', description: '', status: 'ready', priority: 'medium', workType: 'planned', constraint: 'asap',
    commitment: 'tentative', milestone: false, blocked: false, checklist: [], acceptance: [], tags: [], progress: 0, order: 0,
    billable: true, customFields: [], origin: 'manual', ...over,
  };
}

describe('task-util', () => {
  it('filters by ids, blocked and status', () => {
    const tasks = [t({ id: 'a', blocked: true }), t({ id: 'b', status: 'done' }), t({ id: 'c' })];
    expect(filterTasks(tasks, { ...emptyFilter(), ids: ['a', 'b'] }).map((x) => x.id)).toEqual(['a', 'b']);
    expect(filterTasks(tasks, { ...emptyFilter(), blocked: 'yes' }).map((x) => x.id)).toEqual(['a']);
    expect(filterTasks(tasks, { ...emptyFilter(), status: 'open' }).map((x) => x.id)).toEqual(['a', 'c']);
  });

  it('sorts due dates with undated last', () => {
    const tasks = [t({ id: 'a' }), t({ id: 'b', dueDate: '2026-11-20' }), t({ id: 'c', dueDate: '2026-11-10' })];
    expect(sortTasks(tasks, 'due', 1).map((x) => x.id)).toEqual(['c', 'b', 'a']);
  });

  it('reorders within a column', () => {
    const col = [t({ id: 'a', order: 1 }), t({ id: 'b', order: 2 }), t({ id: 'c', order: 3 })];
    const patches = reorderInColumn(col, 'c', -1);
    const map = new Map(patches.map((p) => [p.id, p.order]));
    expect(map.get('c')).toBeLessThan(map.get('b') ?? 0);
    expect(reorderInColumn(col, 'a', -1)).toEqual([]);
  });

  it('computes age from start for WIP', () => {
    expect(ageDays(t({ status: 'in_progress', startedAt: '2026-11-10T12:00:00.000Z' }), '2026-11-16')).toBeGreaterThanOrEqual(5);
  });

  it('makes filenames safe', () => {
    expect(safeFilename('../../etc/pass<wd>.txt')).toBe('pass_wd_.txt');
    expect(safeFilename('')).toBe('file');
  });
});

describe('missed handoffs', () => {
  const cal = { workingDays: [1, 2, 3, 4, 5], holidays: [] };
  // Monday 16 Nov 2026
  const today = '2026-11-16';

  it('flags review without resolution after more than 2 working days', () => {
    const task = t({ id: 'r', status: 'in_review', feedbackRequestedAt: '2026-11-10T09:00:00' });
    const h = detectMissedHandoff(task, { events: [], predecessors: [], today, calendar: cal });
    expect(h?.kind).toBe('review');
    expect(h?.message).toMatch(/In review for \d+ working days/);
    expect(detectMissedHandoff({ ...task, feedbackResolvedAt: '2026-11-12T09:00:00' }, { events: [], predecessors: [], today, calendar: cal })).toBeNull();
    // Friday request -> only Monday elapsed
    expect(detectMissedHandoff({ ...task, feedbackRequestedAt: '2026-11-13T09:00:00' }, { events: [], predecessors: [], today, calendar: cal })).toBeNull();
  });

  it('uses the latest move to review when feedback was never requested', () => {
    const task = t({ id: 'r', status: 'in_review', updatedAt: '2026-11-16T08:00:00' });
    const events = [{ entityId: 'r', type: 'status_changed' as const, to: 'in_review', at: '2026-11-09T09:00:00' }];
    expect(detectMissedHandoff(task, { events, predecessors: [], today, calendar: cal })?.kind).toBe('review');
  });

  it('flags a successor not started after its predecessor finished', () => {
    const pred = t({ id: 'p', title: 'Collect data', status: 'done', completedAt: '2026-11-09T12:00:00' });
    const succ = t({ id: 's', status: 'ready' });
    const found = findMissedHandoffs([pred, succ], [{ predecessorId: 'p', successorId: 's' }], [], today, cal);
    expect(found).toHaveLength(1);
    expect(found[0]?.task.id).toBe('s');
    expect(found[0]?.handoff.kind).toBe('successor');
    expect(found[0]?.handoff.message).toContain('“Collect data” finished');
    expect(findMissedHandoffs([pred, { ...succ, status: 'in_progress' }], [{ predecessorId: 'p', successorId: 's' }], [], today, cal)).toHaveLength(0);
  });

  it('detects already-logged handoffs per kind', () => {
    const ev = [{ entityId: 's', type: 'handoff_missed' as const, meta: { kind: 'successor' } }];
    expect(handoffLogged(ev, 's', 'successor')).toBe(true);
    expect(handoffLogged(ev, 's', 'review')).toBe(false);
  });
});

describe('customFieldKey', () => {
  it('slugs labels and rejects duplicates and blanks', () => {
    expect(customFieldKey('Client ticket #', [])).toBe('client_ticket');
    expect(customFieldKey('Client ticket', [{ key: 'client_ticket', label: 'x', value: '' }])).toBeNull();
    expect(customFieldKey('  ', [])).toBeNull();
    expect(customFieldKey('✓', [])).toBe('field_1');
  });
});
