import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../../../core/data/store.service';
import type { TraceLink, TraceTargetType } from '../../../../core/model/types';
import { traceabilityRows } from '../../../../core/domain/requirements';
import { ToastService } from '../../../../shared/ui/toast.service';
import { EmptyStateComponent } from '../../../../shared/ui/empty-state.component';
import { ProjectContext } from '../../project-context';

const STATUS: Record<string, { label: string; cls: string }> = {
  verified: { label: 'Verified', cls: 'done' },
  traced: { label: 'Traced', cls: 'in-progress' },
  partial: { label: 'Partial', cls: 'due-soon' },
  untraced: { label: 'Not traced', cls: 'blocked' },
};

/** Requirement → deliverable → work package → task → verification evidence, with link management. */
@Component({
  selector: 'fy-req-trace',
  imports: [FormsModule, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-label="Traceability">
      @if (ctx.requirements().length === 0) {
        <fy-empty icon="link" title="Nothing to trace yet" message="Add requirements first, then link them to WBS nodes, tasks and evidence." />
      } @else {
        <div class="table-wrap">
          <table class="table" aria-label="Traceability matrix">
            <thead><tr><th>Requirement</th><th>Deliverable / phase</th><th>Work package</th><th>Task</th><th>Verification evidence</th><th>Status</th></tr></thead>
            <tbody>
              @for (r of rows(); track $index) {
                <tr>
                  <td><span class="mono">{{ r.ref }}</span> {{ r.title }}</td>
                  <td>{{ r.deliverable?.title ?? '—' }}</td>
                  <td>{{ r.workPackage?.title ?? '—' }}</td>
                  <td>{{ r.task?.title ?? '—' }}</td>
                  <td>
                    @for (e of r.evidence; track e.linkId) {
                      <label class="checkbox small"><input type="checkbox" [checked]="e.verified" (change)="setVerified(e.linkId, $any($event.target).checked)" /> {{ e.text }}</label>
                    } @empty { — }
                  </td>
                  <td><span class="chip" [class]="'chip ' + status[r.status].cls">{{ status[r.status].label }}</span></td>
                </tr>
              }
            </tbody>
          </table>
        </div>

        <div class="card stack" aria-label="Manage trace links">
          <h3>Manage links</h3>
          <div class="field"><label for="tr-req">Requirement</label>
            <select id="tr-req" class="select" [ngModel]="reqId()" (ngModelChange)="reqId.set($event)">
              <option value="">Choose a requirement</option>
              @for (r of ctx.requirements(); track r.id) { <option [value]="r.id">{{ r.ref }} {{ r.title }}</option> }
            </select></div>
          @if (reqId()) {
            <ul class="list">
              @for (l of linksOf(); track l.id) {
                <li class="list-item">
                  <span class="tag">{{ typeLabel[l.targetType] }}</span>
                  <span class="grow">{{ describe(l) }}</span>
                  @if (l.targetType === 'evidence') {
                    <label class="checkbox small"><input type="checkbox" [checked]="l.verified" (change)="setVerified(l.id, $any($event.target).checked)" /> Verified</label>
                  }
                  <button class="btn ghost sm" type="button" (click)="remove(l)" [attr.aria-label]="'Remove link ' + describe(l)">Remove</button>
                </li>
              } @empty { <li class="muted small">No links yet.</li> }
            </ul>
            <form class="grid-2" (submit)="$event.preventDefault(); add()">
              <div class="field"><label for="tr-type">Link to</label>
                <select id="tr-type" class="select" name="type" [(ngModel)]="type"><option value="wbs_node">WBS node</option><option value="task">Task</option><option value="evidence">Verification evidence</option></select></div>
              @if (type === 'evidence') {
                <div class="field"><label for="tr-ev">Evidence (test, URL, sign-off)</label><input id="tr-ev" class="input" name="ev" [(ngModel)]="evidence" /></div>
                <label class="checkbox"><input type="checkbox" name="ver" [(ngModel)]="verified" /> Verified</label>
              } @else if (type === 'wbs_node') {
                <div class="field"><label for="tr-node">WBS node</label>
                  <select id="tr-node" class="select" name="node" [(ngModel)]="targetId"><option value="">Choose…</option>
                    @for (n of ctx.nodes(); track n.id) { <option [value]="n.id">{{ n.title }}</option> }</select></div>
              } @else {
                <div class="field"><label for="tr-task">Task</label>
                  <select id="tr-task" class="select" name="task" [(ngModel)]="targetId"><option value="">Choose…</option>
                    @for (t of ctx.tasks(); track t.id) { <option [value]="t.id">{{ t.title }}</option> }</select></div>
              }
              <div class="row"><button class="btn primary" type="submit">Add link</button></div>
            </form>
          }
        </div>
      }
    </section>`,
})
export class RequirementTraceComponent {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected readonly ctx = inject(ProjectContext);
  protected readonly status = STATUS;
  protected readonly typeLabel: Record<TraceTargetType, string> = { wbs_node: 'WBS node', task: 'Task', evidence: 'Evidence' };
  protected readonly rows = computed(() => traceabilityRows(this.ctx.requirements(), this.ctx.links(), this.ctx.nodes(), this.ctx.tasks()));
  protected readonly reqId = signal('');
  protected readonly linksOf = computed(() => this.ctx.links().filter((l) => l.requirementId === this.reqId()));
  protected type: TraceTargetType = 'task';
  protected targetId = '';
  protected evidence = '';
  protected verified = false;

  protected describe(l: TraceLink) {
    if (l.targetType === 'evidence') return l.evidence ?? '';
    if (l.targetType === 'task') return this.ctx.taskById().get(l.targetId ?? '')?.title ?? 'Deleted task';
    return this.ctx.nodes().find((n) => n.id === l.targetId)?.title ?? 'Deleted node';
  }

  protected add() {
    const requirementId = this.reqId();
    if (!requirementId) return;
    if (this.type === 'evidence' ? !this.evidence.trim() : !this.targetId) {
      this.toast.error(this.type === 'evidence' ? 'Describe the evidence.' : 'Choose what to link.');
      return;
    }
    if (this.type !== 'evidence' && this.linksOf().some((l) => l.targetType === this.type && l.targetId === this.targetId)) {
      this.toast.error('That link already exists.');
      return;
    }
    this.store.create('trace_link', {
      projectId: this.ctx.id(),
      requirementId,
      targetType: this.type,
      targetId: this.type === 'evidence' ? null : this.targetId,
      evidence: this.type === 'evidence' ? this.evidence.trim() : null,
      verified: this.type === 'evidence' ? this.verified : false,
    });
    this.targetId = '';
    this.evidence = '';
    this.verified = false;
    this.toast.success('Link added.');
  }
  protected setVerified(id: string, verified: boolean) {
    this.store.update('trace_link', id, { verified });
  }
  protected remove(l: TraceLink) {
    this.store.remove('trace_link', l.id);
    this.toast.success('Link removed.', { label: 'Undo', run: () => this.store.restore('trace_link', l.id) });
  }
}
