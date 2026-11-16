import { ApplicationRef, EnvironmentInjector, Injectable, createComponent, inject } from '@angular/core';
import { Router } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { defaultSettings } from '../../core/data/defaults';
import { checkWip, type WipCheck } from '../../core/domain/flow';
import { nextInstanceToCreate } from '../../core/services/recurring.service';
import type { Task, TaskStatus } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { STATUS_LABELS } from '../../shared/util/format';
import { WipDialogComponent } from './wip-dialog.component';
import { handoffLogged, type MissedHandoff } from './task-util';

/**
 * The one path for task status changes from any UI (Today, board, list, detail).
 * Enforces WIP policy (dialog with "Keep in Ready" / "Override and start" + logged reason)
 * and creates the next recurring instance on completion.
 */
@Injectable({ providedIn: 'root' })
export class TaskActionsService {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly appRef = inject(ApplicationRef);
  private readonly env = inject(EnvironmentInjector);
  private readonly router = inject(Router);

  /** Log a missed handoff once per task and kind (used by task detail and Today). */
  recordMissedHandoff(task: Pick<Task, 'id'>, h: MissedHandoff): void {
    if (handoffLogged(this.store.list('event')(), task.id, h.kind)) return;
    this.store.logEvent('task', task.id, 'handoff_missed', { message: h.message, meta: { kind: h.kind } });
  }

  /** WIP check for a proposed move (allowed when no policy applies). */
  wipFor(task: Task, to: TaskStatus): WipCheck {
    return checkWip({
      task,
      toStatus: to,
      tasks: this.store.list('task')(),
      project: this.store.get('project', task.projectId) ?? null,
      settings: this.store.workspace()?.settings ?? defaultSettings(),
    });
  }

  /** Change status with WIP enforcement. Resolves true when the change was applied. */
  async setStatus(task: Task, to: TaskStatus, extra: Partial<Task> = {}): Promise<boolean> {
    const cur = this.store.get('task', task.id) ?? task;
    if (cur.status === to && !Object.keys(extra).length) return true;
    const wip = this.wipFor(cur, to);
    if (!wip.allowed) {
      const reason = await this.askOverride(wip, cur.title);
      if (!reason) {
        this.toast.show(`“${cur.title}” stays in ${STATUS_LABELS[cur.status]}.`);
        return false;
      }
      this.store.transaction(() => {
        this.store.update('task', cur.id, { ...extra, status: to, wipOverrideReason: reason });
        this.store.logEvent('task', cur.id, 'wip_override', { message: reason, meta: { scope: wip.scope, limit: wip.limit, current: wip.current } });
      });
      this.toast.success('WIP limit overridden. Reason logged in activity.');
      return true;
    }
    const wasDone = cur.status === 'done';
    this.store.transaction(() => {
      this.store.update('task', cur.id, { ...extra, status: to });
      if (to === 'done' && !wasDone) this.spawnRecurring(cur);
    });
    return true;
  }

  start(task: Task) {
    return this.setStatus(task, 'in_progress');
  }

  async markDone(task: Task) {
    const ok = await this.setStatus(task, 'done');
    if (ok) {
      this.toast.success(`Marked “${task.title}” done.`, {
        label: 'Undo',
        run: () => this.store.update('task', task.id, { status: task.status }),
      });
    }
    return ok;
  }

  unblock(task: Task) {
    this.store.update('task', task.id, { blocked: false });
    this.toast.success(`“${task.title}” is unblocked.`);
  }

  async block(task: Task) {
    const reason = await this.confirm.prompt('Mark as blocked', 'What is it blocked by?', {
      message: 'Name the blocker so it stays visible, e.g. “Waiting for dataset access approval”.',
      confirmLabel: 'Mark blocked',
    });
    if (!reason) return;
    this.store.update('task', task.id, { blocked: true, blockedReason: reason });
  }

  remove(task: Task) {
    const subtasks = this.store.list('task')().filter((t) => t.parentTaskId === task.id);
    this.store.transaction(() => {
      this.store.remove('task', task.id);
      for (const s of subtasks) this.store.remove('task', s.id);
    });
    this.toast.success('Moved to Trash.', {
      label: 'Undo',
      run: () =>
        this.store.transaction(() => {
          this.store.restore('task', task.id);
          for (const s of subtasks) this.store.restore('task', s.id);
        }),
    });
  }

  /** On completing a recurring task, create the next instance once (idempotent with RecurringService). */
  private spawnRecurring(task: Task) {
    if (!task.recurrence) return;
    const done = { ...task, status: 'done' as const };
    const all = this.store.list('task')();
    const next = nextInstanceToCreate(done, all, { newId, now: nowIso() });
    if (!next) return;
    const created = this.store.create('task', next);
    setTimeout(() =>
      this.toast.success(`Next “${task.title}” scheduled.`, { label: 'Open', run: () => void this.router.navigate(['/tasks', created.id]) }),
    );
  }

  private askOverride(check: WipCheck, title: string): Promise<string | null> {
    return new Promise((resolve) => {
      const ref = createComponent(WipDialogComponent, { environmentInjector: this.env });
      ref.setInput('check', check);
      ref.setInput('taskTitle', title);
      const host = ref.location.nativeElement as HTMLElement;
      document.body.appendChild(host);
      this.appRef.attachView(ref.hostView);
      const sub = ref.instance.done.subscribe((v) => {
        sub.unsubscribe();
        this.appRef.detachView(ref.hostView);
        ref.destroy();
        host.remove();
        resolve(v);
      });
    });
  }
}
