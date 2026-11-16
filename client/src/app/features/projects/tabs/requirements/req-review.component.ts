import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ReviewFinding, ReviewFindingKind, reviewRequirements, summarizeReviewDetail } from '../../../../core/domain/requirements';
import { EmptyStateComponent } from '../../../../shared/ui/empty-state.component';
import { ProjectContext } from '../../project-context';

const KIND_LABEL: Record<ReviewFindingKind, string> = {
  missing_acceptance: 'Missing criteria',
  duplicate: 'Possible duplicate',
  no_planned_work: 'No planned work',
  task_without_requirement: 'Task without requirement',
  vague: 'Vague wording',
};

/** Review step: findings with links to the affected items and the next action. */
@Component({
  selector: 'fy-req-review',
  imports: [RouterLink, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-label="Requirements review">
      <div class="row">
        <button class="btn primary" type="button" (click)="ran.set(true)">{{ ran() ? 'Run review again' : 'Run review' }}</button>
        <span class="muted small">Checks criteria, duplicates, planned work, vague wording@if (traceability()) {, and tasks without a requirement link}.</span>
      </div>
      @if (ran()) {
        <div class="banner" [class.success]="findings().length === 0" [class.info]="findings().length > 0" role="status">
          <div><strong>{{ summary().headline }}</strong>
            @if (summary().lines.length) { <div class="small">{{ summary().lines.join(' · ') }}</div> }</div>
        </div>
        @if (findings().length === 0) {
          <fy-empty icon="check" title="No findings" message="Every requirement has criteria and planned work." />
        } @else {
          <ul class="list card" aria-label="Review findings">
            @for (f of findings(); track $index) {
              <li class="list-item">
                <span class="chip" [class.overdue]="f.kind === 'duplicate' || f.kind === 'no_planned_work'" [class.due-soon]="f.kind !== 'duplicate' && f.kind !== 'no_planned_work'">{{ label[f.kind] }}</span>
                <div class="grow">
                  <div class="title">{{ f.message }}</div>
                  <div class="meta">Next: {{ f.nextAction }}</div>
                </div>
                @if (f.requirementId) {
                  <button class="btn sm" type="button" (click)="openRequirement.emit(f.requirementId)">Open {{ refOf(f.requirementId) }}</button>
                }
                @if (f.relatedId) {
                  <button class="btn ghost sm" type="button" (click)="openRequirement.emit(f.relatedId)">Open {{ refOf(f.relatedId) }}</button>
                }
                @if (f.taskId) {
                  <a class="btn sm" [routerLink]="['/tasks', f.taskId]">Open task</a>
                }
              </li>
            }
          </ul>
        }
      }
    </section>`,
})
export class RequirementReviewComponent {
  protected readonly ctx = inject(ProjectContext);
  readonly openRequirement = output<string>();
  protected readonly ran = signal(false);
  protected readonly label = KIND_LABEL;
  protected readonly traceability = computed(() => this.ctx.settings().traceabilityExpected);

  protected readonly findings = computed<ReviewFinding[]>(() =>
    reviewRequirements(this.ctx.requirements(), this.ctx.links(), this.ctx.tasks(), { traceabilityExpected: this.traceability() }),
  );
  protected readonly summary = computed(() => summarizeReviewDetail(this.findings()));
  private readonly refs = computed(() => new Map(this.ctx.requirements().map((r) => [r.id, r.ref])));
  protected refOf(id: string) {
    return this.refs().get(id) ?? 'requirement';
  }
}
