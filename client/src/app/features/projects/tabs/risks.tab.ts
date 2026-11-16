import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../../core/data/store.service';
import type { ChangeRequest, Issue, Risk } from '../../../core/model/types';
import { nowIso } from '../../../core/data/ids';
import { ToastService } from '../../../shared/ui/toast.service';
import { ConfirmService } from '../../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { formatDate, formatDateTime } from '../../../shared/util/format';
import { ProjectContext } from '../project-context';

type Sub = 'risks' | 'issues' | 'changes' | 'log';

/** Risks (P×I), issues with follow-up, change requests and the scope-decision log. */
@Component({
  selector: 'fy-project-risks',
  imports: [FormsModule, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './risks.tab.html',
  styles: [
    `.score { font-weight: 700; } .score.high { color: var(--fyr-blocked); } .score.med { color: var(--fyr-due-soon); }
     .table td .input, .table td .select { min-width: 90px; } .table td .input.wide { min-width: 180px; }
     .req-picks { display: flex; flex-wrap: wrap; gap: 8px; }`,
  ],
})
export class ProjectRisksTab {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly ctx = inject(ProjectContext);
  protected readonly sub = signal<Sub>('risks');
  protected readonly formatDate = formatDate;
  protected readonly formatDateTime = formatDateTime;

  protected readonly risks = computed(() =>
    this.store
      .list('risk')()
      .filter((r) => r.projectId === this.ctx.id())
      .sort((a, b) => b.probability * b.impact - a.probability * a.impact),
  );
  protected readonly issues = computed(() =>
    this.store
      .list('issue')()
      .filter((r) => r.projectId === this.ctx.id())
      .sort((a, b) => (a.followUpDate ?? '9999').localeCompare(b.followUpDate ?? '9999')),
  );
  protected readonly changes = computed(() =>
    this.store
      .list('change_request')()
      .filter((r) => r.projectId === this.ctx.id())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  );
  protected readonly decisions = computed(() =>
    this.store
      .list('decision')()
      .filter((d) => d.projectId === this.ctx.id())
      .sort((a, b) => b.date.localeCompare(a.date)),
  );
  /** Scope-decision log: decided change requests and recorded project decisions, newest first. */
  protected readonly log = computed(() => {
    const reqs = new Map(this.ctx.requirements().map((r) => [r.id, r.ref]));
    const rows = [
      ...this.changes()
        .filter((c) => c.decision !== 'pending')
        .map((c) => ({
          id: c.id,
          at: c.decidedAt ?? c.updatedAt,
          title: `Change request ${c.decision}: ${c.title}`,
          detail: [c.decisionNote, c.requirementIds.map((id) => reqs.get(id)).filter(Boolean).join(', ')].filter(Boolean).join(' · '),
          kind: 'change' as const,
        })),
      ...this.decisions().map((d) => ({ id: d.id, at: d.date, title: d.title, detail: d.decision, kind: 'decision' as const })),
    ];
    return rows.sort((a, b) => b.at.localeCompare(a.at));
  });

  protected readonly openTasks = computed(() => this.ctx.tasks().filter((t) => t.status !== 'done' && t.status !== 'cancelled'));

  protected scoreClass(r: Risk) {
    const s = r.probability * r.impact;
    return s >= 15 ? 'high' : s >= 8 ? 'med' : '';
  }
  protected scoreLabel(r: Risk) {
    const s = r.probability * r.impact;
    return s >= 15 ? 'High' : s >= 8 ? 'Medium' : 'Low';
  }

  protected readonly scale = [1, 2, 3, 4, 5];
  protected val(e: Event): string {
    return (e.target as HTMLInputElement).value;
  }

  // ------------------------------------------------------------ risks
  protected newRisk = '';
  protected addRisk() {
    const title = this.newRisk.trim();
    if (!title) return;
    this.store.create('risk', { projectId: this.ctx.id(), title, probability: 3, impact: 3, owner: 'me', mitigation: '', status: 'open' });
    this.newRisk = '';
    this.toast.success('Risk added.');
  }
  protected setRisk(r: Risk, patch: Partial<Risk>) {
    if (patch.probability != null) patch.probability = clamp(Number(patch.probability));
    if (patch.impact != null) patch.impact = clamp(Number(patch.impact));
    this.store.update('risk', r.id, patch);
  }

  // ------------------------------------------------------------ issues
  protected newIssue = '';
  protected addIssue() {
    const title = this.newIssue.trim();
    if (!title) return;
    this.store.create('issue', { projectId: this.ctx.id(), title, description: '', owner: 'me', status: 'open', followUpDate: null, resolution: '', taskId: null });
    this.newIssue = '';
    this.toast.success('Issue added.');
  }
  protected setIssue(i: Issue, patch: Partial<Issue>) {
    this.store.update('issue', i.id, patch);
  }
  protected isLate(i: Issue) {
    return i.status !== 'resolved' && !!i.followUpDate && i.followUpDate < this.ctx.today();
  }

  // ------------------------------------------------------------ change requests
  protected newChange = '';
  protected addChange() {
    const title = this.newChange.trim();
    if (!title) return;
    this.store.create('change_request', { projectId: this.ctx.id(), title, description: '', impact: '', requestedBy: '', decision: 'pending', decidedAt: null, decisionNote: '', requirementIds: [] });
    this.newChange = '';
    this.toast.success('Change request added.');
  }
  protected setChange(c: ChangeRequest, patch: Partial<ChangeRequest>) {
    if (patch.decision && patch.decision !== c.decision) patch.decidedAt = patch.decision === 'pending' ? null : nowIso();
    this.store.update('change_request', c.id, patch);
  }
  protected toggleReq(c: ChangeRequest, id: string, on: boolean) {
    const ids = on ? [...new Set([...c.requirementIds, id])] : c.requirementIds.filter((x) => x !== id);
    this.store.update('change_request', c.id, { requirementIds: ids });
  }

  // ------------------------------------------------------------ decisions
  protected newDecision = '';
  protected newDecisionText = '';
  protected addDecision() {
    const title = this.newDecision.trim();
    if (!title) return;
    this.store.create('decision', {
      projectId: this.ctx.id(),
      title,
      context: 'Scope',
      decision: this.newDecisionText.trim(),
      consequences: '',
      date: this.ctx.today(),
    });
    this.newDecision = '';
    this.newDecisionText = '';
    this.toast.success('Decision logged.');
  }

  protected async remove(entity: 'risk' | 'issue' | 'change_request' | 'decision', id: string, title: string) {
    if (!(await this.confirm.confirm(`Move “${title}” to Trash?`, 'You can undo this right after.', { danger: true, confirmLabel: 'Move to Trash' }))) return;
    this.store.remove(entity, id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore(entity, id) });
  }
}

function clamp(n: number) {
  return Math.min(5, Math.max(1, Math.round(Number.isFinite(n) ? n : 3)));
}
