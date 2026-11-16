import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TaskViewsComponent } from '../../tasks/task-views.component';
import { NotebookComponent } from '../../notes/notebook.component';
import { ProjectBillingComponent } from '../../invoices/project-billing.component';
import { ActivityFeedComponent } from '../../../shared/ui/activity-feed.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ProjectContext } from '../project-context';
import { CommentBoxComponent } from '../../tasks/comment-box.component';

@Component({
  selector: 'fy-project-tasks-tab',
  imports: [TaskViewsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tabs" role="tablist" aria-label="Task view">
      <button type="button" role="tab" [attr.aria-selected]="view() === 'list'" (click)="view.set('list')">List</button>
      <button type="button" role="tab" [attr.aria-selected]="view() === 'board'" (click)="view.set('board')">Board</button>
    </div>
    <fy-task-views [projectId]="ctx.id()" [view]="view()" />`,
})
export class ProjectTasksTab {
  protected readonly ctx = inject(ProjectContext);
  protected readonly view = signal<'list' | 'board'>('list');
}

@Component({
  selector: 'fy-project-calendar-tab',
  imports: [TaskViewsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<fy-task-views [projectId]="ctx.id()" view="calendar" />`,
})
export class ProjectCalendarTab {
  protected readonly ctx = inject(ProjectContext);
}

@Component({
  selector: 'fy-project-notes-tab',
  imports: [NotebookComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<fy-notebook [projectId]="ctx.id()" />`,
})
export class ProjectNotesTab {
  protected readonly ctx = inject(ProjectContext);
}

@Component({
  selector: 'fy-project-activity-tab',
  imports: [ActivityFeedComponent, CommentBoxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<section class="card" aria-label="Project activity">
    <fy-comment-box entityType="project" [entityId]="ctx.id()" />
    <fy-activity [projectId]="ctx.id()" [limit]="200" />
  </section>`,
})
export class ProjectActivityTab {
  protected readonly ctx = inject(ProjectContext);
}

@Component({
  selector: 'fy-project-billing-tab',
  imports: [ProjectBillingComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let p = ctx.project();
    @if (p && p.type !== 'personal' && p.billingEnabled) {
      <fy-project-billing [projectId]="p.id" />
    } @else {
      <fy-empty icon="invoices" title="Billing is off for this project"
        [message]="p?.type === 'personal' ? 'Personal projects are never billed.' : 'Turn billing on in Edit project to invoice this work.'" />
    }`,
})
export class ProjectBillingTab {
  protected readonly ctx = inject(ProjectContext);
}
