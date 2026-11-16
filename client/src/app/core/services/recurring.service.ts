import { Injectable, Injector, effect, inject, untracked } from '@angular/core';
import { StoreService } from '../data/store.service';
import { newId, nowIso } from '../data/ids';
import type { ISODateTime, Task, UUID } from '../model/types';
import { createNextRecurringTask } from '../domain/task-rules';

/**
 * Next instance for a completed recurring task, or null when the series ended or
 * the instance already exists (idempotent with the task UI, which may create it too:
 * an open instance of the same series on/after the next due date counts as existing).
 */
export function nextInstanceToCreate(done: Task, all: readonly Task[], ctx: { newId: () => UUID; now: ISODateTime }): Task | null {
  if (!done.recurrence || done.status !== 'done' || done.deletedAt) return null;
  const series = done.recurrenceSourceId ?? done.id;
  const members = all.filter((t) => !t.deletedAt && (t.id === series || t.recurrenceSourceId === series));
  const anchor = done.dueDate ?? done.startDate ?? '';
  const occurrence = Math.max(1, members.filter((t) => (t.dueDate ?? t.startDate ?? '') <= anchor).length);
  const next = createNextRecurringTask(done, { newId: ctx.newId, now: ctx.now, occurrence });
  if (!next) return null;
  const nextKey = next.dueDate ?? next.startDate ?? '';
  const exists = members.some((t) => t.id !== done.id && (t.dueDate ?? t.startDate ?? '') >= nextKey && (t.dueDate ?? t.startDate ?? '') !== '');
  return exists ? null : next;
}

/** Ensures the next instance of a recurring task exists once an instance is completed. */
@Injectable({ providedIn: 'root' })
export class RecurringService {
  private readonly store = inject(StoreService);
  private readonly injector = inject(Injector);
  private readonly seenDone = new Set<UUID>();
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    // Already-completed tasks at startup are not re-processed (avoid resurrecting old series).
    for (const t of this.store.list('task')()) if (t.status === 'done') this.seenDone.add(t.id);
    effect(
      () => {
        const tasks = this.store.list('task')();
        untracked(() => this.process(tasks));
      },
      { injector: this.injector },
    );
  }

  private process(tasks: Task[]) {
    const fresh = tasks.filter((t) => t.status === 'done' && t.recurrence && !this.seenDone.has(t.id));
    for (const t of tasks) if (t.status === 'done') this.seenDone.add(t.id);
    if (!fresh.length) return;
    // Defer so a task UI creating the instance in the same tick wins (idempotency check below).
    setTimeout(() => {
      const all = this.store.snapshot('task');
      for (const t of fresh) {
        const cur = this.store.get('task', t.id);
        if (!cur) continue;
        const next = nextInstanceToCreate(cur, all.filter((x) => x.workspaceId === cur.workspaceId), { newId, now: nowIso() });
        if (next) {
          const { id, workspaceId, createdAt, version, ...rest } = next;
          void createdAt;
          void version;
          const rec = this.store.create('task', { ...rest, id, workspaceId });
          all.push(rec);
        }
      }
    }, 300);
  }
}
