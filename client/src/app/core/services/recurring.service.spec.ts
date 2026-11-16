import { describe, expect, it } from 'vitest';
import type { Task } from '../model/types';
import { taskDefaults } from '../data/defaults';
import { nextInstanceToCreate } from './recurring.service';

let n = 0;
const newId = () => `id-${++n}`;
function task(over: Partial<Task>): Task {
  return { ...taskDefaults('p1'), id: newId(), workspaceId: 'ws', createdAt: '', updatedAt: '', version: 0, title: 'Weekly report', ...over } as Task;
}

describe('nextInstanceToCreate', () => {
  const weekly = { freq: 'weekly' as const, interval: 1 };
  it('creates the next instance of a completed recurring task', () => {
    const t = task({ status: 'done', dueDate: '2026-11-16', recurrence: weekly });
    const next = nextInstanceToCreate(t, [t], { newId, now: 'now' });
    expect(next?.dueDate).toBe('2026-11-23');
    expect(next?.status).toBe('ready');
    expect(next?.recurrenceSourceId).toBe(t.id);
  });

  it('is idempotent when the task UI already created it', () => {
    const t = task({ status: 'done', dueDate: '2026-11-16', recurrence: weekly });
    const existing = task({ status: 'ready', dueDate: '2026-11-23', recurrence: weekly, recurrenceSourceId: t.id });
    expect(nextInstanceToCreate(t, [t, existing], { newId, now: 'now' })).toBeNull();
  });

  it('respects the series count', () => {
    const rule = { ...weekly, count: 2 };
    const first = task({ status: 'done', dueDate: '2026-11-09', recurrence: rule });
    const second = task({ status: 'done', dueDate: '2026-11-16', recurrence: rule, recurrenceSourceId: first.id });
    expect(nextInstanceToCreate(second, [first, second], { newId, now: 'now' })).toBeNull();
  });

  it('ignores non-recurring or unfinished tasks', () => {
    expect(nextInstanceToCreate(task({ status: 'done', dueDate: '2026-11-16' }), [], { newId, now: 'now' })).toBeNull();
    expect(nextInstanceToCreate(task({ status: 'in_progress', dueDate: '2026-11-16', recurrence: weekly }), [], { newId, now: 'now' })).toBeNull();
  });
});
