import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { RouterLink } from '@angular/router';
import type { Task } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { StatusChipComponent } from '../../shared/ui/status-chip.component';
import { PRIORITY_LABELS, formatDue, localToday } from '../../shared/util/format';
import { TaskActionsService } from '../tasks/task-actions.service';

/** One actionable task line on Today: link to detail + mark done / start / unblock. */
@Component({
  selector: 'fy-today-task-row',
  imports: [RouterLink, IconComponent, StatusChipComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'today-row' },
  template: `
    <div class="grow">
      <a [routerLink]="['/tasks', task().id]" class="t-title">{{ task().title }}</a>
      <div class="meta small">
        <span>{{ projectName() }}</span>
        @if (clientName()) { · <span class="client">For {{ clientName() }}</span> }
        @if (task().dueDate) { · <span class="mono">Due {{ due() }}</span> }
        · {{ priority() }}
        @if (task().workType === 'unplanned') { · <span class="unplanned">Unplanned</span> }
        @if (detail()) { · <span>{{ detail() }}</span> }
      </div>
      <ng-content />
    </div>
    <div class="row acts">
      <fy-status-chip [task]="task()" />
      @if (task().blocked) {
        <button type="button" class="btn sm" (click)="actions.unblock(task())" [attr.aria-label]="'Unblock ' + task().title">Unblock</button>
      } @else if (task().status !== 'in_progress' && task().status !== 'in_review') {
        <button type="button" class="btn sm" (click)="actions.start(task())" [attr.aria-label]="'Start ' + task().title"><fy-icon name="play" [size]="14" /> Start</button>
      }
      <button type="button" class="btn sm" (click)="actions.markDone(task())" [attr.aria-label]="'Mark ' + task().title + ' done'"><fy-icon name="check" [size]="14" /> Done</button>
    </div>`,
  styles: [`
    :host { display: flex; gap: 8px; align-items: center; padding: 10px 0; border-top: 1px solid var(--fyr-border); flex-wrap: wrap; }
    :host(:first-child) { border-top: 0; }
    .grow { flex: 1 1 220px; min-width: 0; }
    .t-title { font-weight: 700; color: var(--fyr-text); text-decoration: none; }
    .t-title:hover { text-decoration: underline; }
    .meta { color: var(--fyr-text-muted); }
    .client { font-weight: 600; }
    .unplanned { color: var(--fyr-due-soon); font-weight: 600; }
    .acts { gap: 6px; flex-wrap: nowrap; }
  `],
})
export class TodayTaskRowComponent {
  protected readonly actions = inject(TaskActionsService);
  private readonly store = inject(StoreService);
  readonly task = input.required<Task>();
  protected readonly clientName = computed(() => this.store.get('client', this.task().clientId)?.name ?? '');
  readonly projectName = input('');
  readonly detail = input('');
  protected due() {
    return formatDue(this.task().dueDate, this.task().dueTime, localToday());
  }
  protected priority() {
    return `${PRIORITY_LABELS[this.task().priority]} priority`;
  }
}
