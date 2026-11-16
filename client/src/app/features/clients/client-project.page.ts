import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { ProjectBillingComponent } from '../invoices/project-billing.component';

/** /clients/:id/projects/:projectId — a client's project billing panel. */
@Component({
  selector: 'fy-client-project',
  imports: [RouterLink, ProjectBillingComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-header">
        <div>
          <p class="eyebrow"><a [routerLink]="['/clients', id()]">{{ client()?.name ?? 'Client' }}</a></p>
          <h1>{{ project()?.name ?? 'Project' }} billing</h1>
        </div>
        <a class="btn" [routerLink]="['/projects', projectId()]">Open project</a>
      </header>
      <fy-project-billing [projectId]="projectId()" />
    </div>
  `,
})
export class ClientProjectPage {
  private readonly store = inject(StoreService);
  readonly id = input.required<string>();
  readonly projectId = input.required<string>();
  protected readonly client = computed(() => this.store.get('client', this.id()));
  protected readonly project = computed(() => this.store.get('project', this.projectId()));
}
