import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { Task } from '../../core/model/types';
import { STATUS_LABELS, daysBetween, localToday } from '../util/format';

/**
 * Task status chip. Always pairs color with a text label (and a dot symbol),
 * per the brand accessibility rule. Blocked and overdue override the base status.
 */
@Component({
  selector: 'fy-status-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="chip" [class]="'chip ' + view().cls" [attr.title]="view().title">{{ view().label }}</span>`,
})
export class StatusChipComponent {
  readonly task = input.required<Pick<Task, 'status' | 'blocked' | 'dueDate' | 'blockedReason'>>();
  readonly today = input<string>(localToday());

  protected readonly view = computed(() => {
    const t = this.task();
    if (t.status === 'done') return { cls: 'done', label: 'Done', title: '' };
    if (t.status === 'cancelled') return { cls: 'planned', label: 'Cancelled', title: '' };
    if (t.blocked) return { cls: 'blocked', label: 'Blocked', title: t.blockedReason ?? '' };
    if (t.dueDate) {
      const d = daysBetween(this.today(), t.dueDate);
      if (d < 0) return { cls: 'overdue', label: 'Overdue', title: `${-d} days overdue` };
      if (d <= 2 && t.status !== 'in_progress' && t.status !== 'in_review') return { cls: 'due-soon', label: 'Due soon', title: '' };
    }
    if (t.status === 'in_progress' || t.status === 'in_review') return { cls: 'in-progress', label: STATUS_LABELS[t.status], title: '' };
    return { cls: 'planned', label: STATUS_LABELS[t.status], title: '' };
  });
}
