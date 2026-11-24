import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { CommandsService } from '../../core/services/commands.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { TaskCountComponent } from './task-count.component';
import { TaskViewsComponent } from './task-views.component';
import type { TaskFilter } from './task-util';

type View = 'list' | 'board' | 'calendar';

/** /tasks — all tasks with a view switcher and URL filters (?ids=&status=&project=&client=&blocked=1&q=&view=). */
@Component({
  selector: 'fy-tasks-page',
  imports: [TaskViewsComponent, TaskCountComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="page">
    <div class="page-header">
      <div>
        <p class="eyebrow">All projects</p>
        <h1>Tasks</h1>
      </div>
      <button type="button" class="btn primary" (click)="commands.run('new-task')"><fy-icon name="plus" /> New task</button>
    </div>
    <section class="card" style="margin-bottom: var(--fyr-space-16)" aria-label="Task count"><fy-task-count /></section>
    <div class="tabs" role="tablist" aria-label="Task view">
      @for (v of views; track v.id) {
        <button type="button" role="tab" [attr.aria-selected]="current() === v.id" (click)="setView(v.id)">
          <fy-icon [name]="v.icon" [size]="16" /> {{ v.label }}
        </button>
      }
    </div>
    <fy-task-views [projectId]="null" [view]="current()" [initialFilter]="filter()" />
  </div>`,
})
export class TasksPage {
  protected readonly commands = inject(CommandsService);
  private readonly router = inject(Router);

  readonly ids = input<string>();
  readonly status = input<string>();
  readonly project = input<string>();
  readonly client = input<string>();
  readonly blocked = input<string>();
  readonly q = input<string>();
  readonly view = input<string>();

  protected readonly views: { id: View; label: string; icon: string }[] = [
    { id: 'list', label: 'List', icon: 'listView' },
    { id: 'board', label: 'Board', icon: 'board' },
    { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  ];
  protected readonly current = computed<View>(() => {
    const v = this.view();
    return v === 'board' || v === 'calendar' ? v : 'list';
  });
  protected readonly filter = computed<Partial<TaskFilter>>(() => {
    const f: Partial<TaskFilter> = {};
    const ids = this.ids();
    if (ids) f.ids = ids.split(',').map((s) => s.trim()).filter(Boolean);
    const st = this.status();
    if (st) f.status = st as TaskFilter['status'];
    if (this.project()) f.projectId = this.project() as string;
    if (this.client()) f.clientId = this.client() as string;
    const b = this.blocked();
    if (b === '1' || b === 'true' || b === 'yes') f.blocked = 'yes';
    if (this.q()) f.q = this.q() as string;
    return f;
  });

  protected setView(v: View) {
    void this.router.navigate([], { queryParams: { view: v === 'list' ? null : v }, queryParamsHandling: 'merge', replaceUrl: true });
  }
}
