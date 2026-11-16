import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormArray, FormBuilder, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../../../core/data/store.service';
import { nowIso } from '../../../../core/data/ids';
import type { ReqPriority, ReqReviewStatus, Requirement } from '../../../../core/model/types';
import { nextRequirementRef } from '../../../../core/domain/requirements';
import { ToastService } from '../../../../shared/ui/toast.service';
import { ConfirmService } from '../../../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../../../shared/ui/empty-state.component';
import { ProjectContext } from '../../project-context';
import { RequirementImportComponent } from './req-import.component';
import { RequirementReviewComponent } from './req-review.component';
import { RequirementTraceComponent } from './req-trace.component';
import { RequirementAiComponent } from './req-ai.component';
import { PRIORITY_LABEL, REVIEW_CHIP, REVIEW_LABEL } from './req-labels';

type Sub = 'register' | 'import' | 'review' | 'trace';

/** Requirements register with import, review, traceability and optional AI suggestions. */
@Component({
  selector: 'fy-project-requirements',
  imports: [
    ReactiveFormsModule,
    FormsModule,
    EmptyStateComponent,
    RequirementImportComponent,
    RequirementReviewComponent,
    RequirementTraceComponent,
    RequirementAiComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './requirements.tab.html',
  styles: [
    `.toolbar { gap: var(--fyr-space-8); } .ac { margin: 0; padding-left: 18px; font-size: 0.8125rem; }
     .ac-row { display: flex; gap: 8px; align-items: center; } .ac-row .input { flex: 1; }
     dialog.wide { width: min(760px, calc(100vw - 32px)); } td.desc { max-width: 320px; }`,
  ],
})
export class ProjectRequirementsTab {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly ctx = inject(ProjectContext);
  protected readonly PRIORITY_LABEL = PRIORITY_LABEL;
  protected readonly REVIEW_LABEL = REVIEW_LABEL;
  protected readonly REVIEW_CHIP = REVIEW_CHIP;
  protected readonly priorities: ReqPriority[] = ['must', 'should', 'could', 'wont'];
  protected readonly statuses: ReqReviewStatus[] = ['draft', 'in_review', 'approved', 'changed', 'rejected'];

  protected readonly sub = signal<Sub>('register');
  protected readonly q = signal('');
  protected readonly fPriority = signal<ReqPriority | ''>('');
  protected readonly fStatus = signal<ReqReviewStatus | ''>('');

  protected readonly filtered = computed(() => {
    const q = this.q().trim().toLowerCase();
    const p = this.fPriority();
    const s = this.fStatus();
    return this.ctx.requirements().filter(
      (r) =>
        (!p || r.priority === p) &&
        (!s || r.reviewStatus === s) &&
        (!q || `${r.ref} ${r.title} ${r.description} ${r.source}`.toLowerCase().includes(q)),
    );
  });

  // ------------------------------------------------------------------ edit dialog

  private readonly dlg = viewChild<ElementRef<HTMLDialogElement>>('reqDlg');
  protected readonly editingId = signal<string | null>(null);
  protected readonly editingRef = signal('');
  protected readonly form = this.fb.group({
    title: this.fb.control('', [Validators.required, Validators.maxLength(300)]),
    source: this.fb.control(''),
    priority: this.fb.control<ReqPriority>('should'),
    description: this.fb.control(''),
    reviewStatus: this.fb.control<ReqReviewStatus>('draft'),
    acceptance: new FormArray<FormControl<string>>([]),
  });
  protected get acceptance() {
    return this.form.controls.acceptance;
  }
  protected addCriterion(value = '') {
    this.acceptance.push(this.fb.control(value));
  }
  protected removeCriterion(i: number) {
    this.acceptance.removeAt(i);
  }
  protected moveCriterion(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= this.acceptance.length) return;
    const a = this.acceptance.at(i).value;
    this.acceptance.at(i).setValue(this.acceptance.at(j).value);
    this.acceptance.at(j).setValue(a);
  }

  private allRefs() {
    return [...this.store.list('requirement')(), ...this.store.trash('requirement')()].filter((r) => r.projectId === this.ctx.id());
  }

  protected openNew() {
    this.editingId.set(null);
    this.editingRef.set(nextRequirementRef(this.allRefs()));
    this.acceptance.clear();
    this.form.reset({ title: '', source: 'Manual', priority: 'should', description: '', reviewStatus: 'draft' });
    this.addCriterion();
    this.dlg()?.nativeElement.showModal();
  }

  openEdit(id: string) {
    const r = this.store.get('requirement', id);
    if (!r) return;
    this.sub.set('register');
    this.editingId.set(r.id);
    this.editingRef.set(r.ref);
    this.acceptance.clear();
    for (const c of r.acceptanceCriteria) this.addCriterion(c);
    this.form.reset({ title: r.title, source: r.source, priority: r.priority, description: r.description, reviewStatus: r.reviewStatus });
    this.dlg()?.nativeElement.showModal();
  }

  protected close() {
    this.dlg()?.nativeElement.close();
  }

  protected save() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    const data = {
      title: v.title.trim(),
      source: v.source.trim(),
      priority: v.priority,
      description: v.description.trim(),
      acceptanceCriteria: v.acceptance.map((c) => c.trim()).filter(Boolean),
    };
    const id = this.editingId();
    if (id) {
      const prev = this.store.get('requirement', id);
      // Status changes are explicit; the store marks an edited approved requirement as "changed".
      const statusPatch = prev && v.reviewStatus !== prev.reviewStatus ? this.statusPatch(v.reviewStatus) : {};
      this.store.update('requirement', id, { ...data, ...statusPatch });
      this.toast.success(`${this.editingRef()} saved.`);
    } else {
      this.store.create('requirement', {
        projectId: this.ctx.id(),
        ref: nextRequirementRef(this.allRefs()),
        ...data,
        reviewStatus: v.reviewStatus,
        origin: 'manual',
        importId: null,
        provenance: null,
        ...(v.reviewStatus === 'approved' ? { approvedAt: nowIso() } : {}),
      });
      this.toast.success('Requirement added.');
    }
    this.close();
  }

  private statusPatch(s: ReqReviewStatus): Partial<Requirement> {
    return s === 'approved' ? { reviewStatus: s, approvedAt: nowIso() } : { reviewStatus: s };
  }

  protected setStatus(r: Requirement, s: ReqReviewStatus) {
    this.store.update('requirement', r.id, this.statusPatch(s));
  }
  protected approve(r: Requirement) {
    if (!r.acceptanceCriteria.length) {
      this.toast.error(`${r.ref} needs acceptance criteria before it can be approved.`);
      return;
    }
    this.store.update('requirement', r.id, this.statusPatch('approved'));
    this.toast.success(`${r.ref} approved.`);
  }

  protected async remove(r: Requirement) {
    if (!(await this.confirm.confirm(`Delete ${r.ref}?`, `“${r.title}” moves to Trash. You can undo right after.`, { danger: true, confirmLabel: 'Move to Trash' }))) return;
    this.store.remove('requirement', r.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('requirement', r.id) });
  }
}
