import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** PLACEHOLDER contract — replaced by the owning feature team. Keep selector, class name and inputs. */
@Component({ selector: 'fy-time-log', changeDetection: ChangeDetectionStrategy.OnPush, template: `<p class="muted">Not built yet.</p>` })
export class TimeLogComponent {
  readonly projectId = input<string | null>(null);
  readonly taskId = input<string | null>(null);
}
