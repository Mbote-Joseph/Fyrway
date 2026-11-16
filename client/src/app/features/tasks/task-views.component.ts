import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** PLACEHOLDER contract — replaced by the owning feature team. Keep selector, class name and inputs. */
@Component({ selector: 'fy-task-views', changeDetection: ChangeDetectionStrategy.OnPush, template: `<p class="muted">Not built yet.</p>` })
export class TaskViewsComponent {
  readonly projectId = input<string | null>(null);
  /** 'list' | 'board' | 'calendar' */
  readonly view = input<'list' | 'board' | 'calendar'>('list');
}
