import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** PLACEHOLDER contract — replaced by the owning feature team. Keep selector, class name and inputs. */
@Component({ selector: 'fy-reminder-editor', changeDetection: ChangeDetectionStrategy.OnPush, template: `<p class="muted">Not built yet.</p>` })
export class ReminderEditorComponent {
  readonly targetType = input.required<'task' | 'milestone' | 'project' | 'invoice'>();
  readonly targetId = input.required<string>();
}
