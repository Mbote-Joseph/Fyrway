import { ChangeDetectionStrategy, Component, effect, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { StoreService } from '../../core/data/store.service';

/** Deep-link target for milestone reminders (`/milestones/:id`) → the owning project's WBS. */
@Component({
  selector: 'fy-milestone-redirect',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p class="page muted">Opening milestone…</p>`,
})
export class MilestoneRedirectPage {
  private readonly store = inject(StoreService);
  private readonly router = inject(Router);
  readonly id = input.required<string>();

  constructor() {
    effect(() => {
      const node = this.store.get('wbs_node', this.id());
      void this.router.navigateByUrl(node && !node.deletedAt ? `/projects/${node.projectId}/wbs` : '/not-found', { replaceUrl: true });
    });
  }
}
