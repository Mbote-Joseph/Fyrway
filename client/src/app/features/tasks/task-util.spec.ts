import { describe, expect, it } from 'vitest';
import type { Task } from '../../core/model/types';
import { ageDays, emptyFilter, filterTasks, reorderInColumn, safeFilename, sortTasks } from './task-util';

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
