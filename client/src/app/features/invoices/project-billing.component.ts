import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** PLACEHOLDER contract — replaced by the owning feature team. Keep selector, class name and inputs. */
@Component({ selector: 'fy-project-billing', changeDetection: ChangeDetectionStrategy.OnPush, template: `<p class="muted">Not built yet.</p>` })
export class ProjectBillingComponent {
  readonly projectId = input.required<string>();
}
