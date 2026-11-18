import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { PROJECT_COLORS, PROJECT_TYPE_LABELS } from '../../core/data/defaults';
import { CURRENCIES, CurrencyCode, Project, ProjectStatus, ProjectType } from '../../core/model/types';
import { templateFromProject } from '../../core/domain/templates';
import { parseDecimal, toDecimalString } from '../../core/domain/money';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ProjectContext } from './project-context';
import { HEALTH_UI, PROJECT_STATUSES, PROJECT_STATUS_LABELS, healthFor } from './project-ui';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { clientComboOptions } from '../../shared/ui/client-options';

/** Project detail shell: header, edit dialog and tab routes. Provides ProjectContext to the tabs. */
@Component({
  selector: 'fy-project-detail',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ReactiveFormsModule, FormsModule, EmptyStateComponent, IconComponent, ComboboxComponent],
  providers: [ProjectContext],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './project-detail.page.html',
  styles: [
    `.head { align-items: flex-start; } .title-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
     .title-row h1 { margin: 0; } .swatch { width: 14px; height: 14px; border-radius: 4px; flex: none; }
     .actions { gap: 8px; } .status .select { min-height: 36px; }
     dialog.wide { width: min(760px, calc(100vw - 32px)); }
     .colors { display: flex; gap: 8px; flex-wrap: wrap; } .colors label { display: inline-flex; align-items: center; gap: 4px; }`,
  ],
})
export class ProjectDetailPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly ctx = inject(ProjectContext);
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly statusLabels = PROJECT_STATUS_LABELS;
  protected readonly statuses = PROJECT_STATUSES;
  protected readonly types = Object.keys(PROJECT_TYPE_LABELS) as ProjectType[];
  protected readonly currencies = CURRENCIES;
  protected readonly colors = PROJECT_COLORS;
  protected readonly healthUi = HEALTH_UI;

  protected readonly client = computed(() => this.store.get('client', this.ctx.project()?.clientId));
  protected readonly clients = computed(() => this.store.list('client')().filter((c) => !c.archivedAt && c.kind !== 'self'));
  protected readonly clientOpts = computed(() => clientComboOptions(this.clients()));
  protected readonly showBilling = computed(() => {
    const p = this.ctx.project();
    return !!p && p.type !== 'personal' && p.billingEnabled;
  });
  protected readonly invoiceCount = computed(() => this.store.list('invoice')().filter((i) => i.projectId === this.ctx.id()).length);
  protected readonly health = computed(() => {
    const p = this.ctx.project();
    if (!p) return null;
    return healthFor(
      p,
      this.ctx.tasks(),
      this.ctx.deps(),
      this.store.list('risk')().filter((r) => r.projectId === p.id),
      this.store.list('issue')().filter((r) => r.projectId === p.id),
      this.ctx.settings(),
      this.ctx.today(),
    );
  });

  protected readonly tabs = computed(() => [
    { path: 'overview', label: 'Overview' },
    { path: 'requirements', label: 'Requirements' },
    { path: 'tasks', label: 'Tasks' },
    { path: 'wbs', label: 'WBS' },
    { path: 'gantt', label: 'Gantt' },
    { path: 'calendar', label: 'Calendar' },
    { path: 'notes', label: 'Notes' },
    { path: 'risks', label: 'Risks & issues' },
    { path: 'activity', label: 'Activity' },
    ...(this.showBilling() ? [{ path: 'billing', label: 'Billing' }] : []),
  ]);

  protected setStatus(s: ProjectStatus) {
    const p = this.ctx.project();
    if (!p || s === p.status) return;
    if (s === 'archived') {
      void this.archive();
      return;
    }
    const patch: Partial<Project> = { status: s, archivedAt: null };
    if (s === 'active' && !p.actualStart) patch.actualStart = this.ctx.today();
    if (s === 'completed' && !p.actualEnd) patch.actualEnd = this.ctx.today();
    this.store.update('project', p.id, patch);
    this.store.logEvent('project', p.id, 'status_changed', { from: p.status, to: s, message: p.name });
    this.toast.success(`${p.name} is now ${PROJECT_STATUS_LABELS[s].toLowerCase()}.`);
  }

  protected async archive() {
    const p = this.ctx.project();
    if (!p) return;
    const ok = await this.confirm.confirm(
      `Archive ${p.name}?`,
      'Archived projects are hidden from daily views. Linked invoices stay available and auditable in Invoices. You can restore it any time.',
      { confirmLabel: 'Archive' },
    );
    if (!ok) return;
    this.store.update('project', p.id, { status: 'archived', archivedAt: nowIso(), statusBeforeArchive: p.status === 'archived' ? 'active' : p.status });
    this.store.logEvent('project', p.id, 'archived', { message: p.name });
    this.toast.success(`${p.name} archived.`, { label: 'Undo', run: () => this.restore() });
  }

  protected restore() {
    const p = this.store.get('project', this.ctx.id());
    if (!p) return;
    this.store.update('project', p.id, { status: p.statusBeforeArchive ?? 'active', archivedAt: null, statusBeforeArchive: null });
    this.store.logEvent('project', p.id, 'restored', { message: p.name });
    this.toast.success(`${p.name} restored.`);
  }

  protected async saveAsTemplate() {
    const p = this.ctx.project();
    if (!p) return;
    const name = await this.confirm.prompt('Save as template', 'Template name', { value: `${p.name} template`, confirmLabel: 'Save template' });
    if (!name?.trim()) return;
    const tpl = templateFromProject(p, this.ctx.nodes(), this.ctx.tasks(), name.trim(), { id: newId(), now: nowIso() });
    this.store.create('project_template', { ...tpl, workspaceId: this.store.activeWorkspaceId() });
    this.toast.success(`Template “${tpl.name}” saved with ${tpl.phases.length} phases.`, {
      label: 'Open templates',
      run: () => void this.router.navigateByUrl('/projects/templates'),
    });
  }

  // ------------------------------------------------------------------ edit dialog

  private readonly editDlg = viewChild<ElementRef<HTMLDialogElement>>('editDlg');
  protected readonly form = this.fb.group({
    name: this.fb.control('', [Validators.required, Validators.maxLength(200)]),
    type: this.fb.control<ProjectType>('freelance'),
    clientId: this.fb.control(''),
    billingEnabled: this.fb.control(false),
    currency: this.fb.control<CurrencyCode>('USD'),
    hourlyRate: this.fb.control('', [Validators.pattern(/^\d{0,9}(\.\d{1,2})?$/)]),
    color: this.fb.control(PROJECT_COLORS[0] as string),
    plannedStart: this.fb.control(''),
    plannedEnd: this.fb.control(''),
    actualStart: this.fb.control(''),
    actualEnd: this.fb.control(''),
    objective: this.fb.control(''),
    scope: this.fb.control(''),
    outOfScope: this.fb.control(''),
    reviewCriteria: this.fb.control(''),
    owners: this.fb.control(''),
    tags: this.fb.control(''),
  });
  protected readonly formType = signal<ProjectType>('freelance');
  protected readonly wasBilling = signal(false);
  protected readonly dateError = signal<string | null>(null);

  protected openEdit() {
    const p = this.ctx.project();
    if (!p) return;
    this.form.reset({
      name: p.name,
      type: p.type,
      clientId: p.clientId ?? '',
      billingEnabled: p.billingEnabled,
      currency: p.currency,
      hourlyRate: p.hourlyRate ?? '',
      color: p.color,
      plannedStart: p.plannedStart ?? '',
      plannedEnd: p.plannedEnd ?? '',
      actualStart: p.actualStart ?? '',
      actualEnd: p.actualEnd ?? '',
      objective: p.objective,
      scope: p.scope,
      outOfScope: p.outOfScope ?? '',
      reviewCriteria: p.reviewCriteria,
      owners: p.owners.join(', '),
      tags: p.tags.join(', '),
    });
    this.formType.set(p.type);
    this.wasBilling.set(p.billingEnabled);
    this.syncBillingControl(p.type);
    this.dateError.set(null);
    this.editDlg()?.nativeElement.showModal();
  }

  protected typeChanged() {
    const t = this.form.controls.type.value;
    this.formType.set(t);
    this.syncBillingControl(t);
  }
  private syncBillingControl(t: ProjectType) {
    const c = this.form.controls.billingEnabled;
    if (t === 'personal') {
      c.setValue(false);
      c.disable();
    } else c.enable();
  }

  protected closeEdit() {
    this.editDlg()?.nativeElement.close();
  }

  protected saveEdit() {
    const p = this.ctx.project();
    if (!p) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    if (v.plannedStart && v.plannedEnd && v.plannedEnd < v.plannedStart) {
      this.dateError.set('Planned end is before planned start.');
      return;
    }
    const personal = v.type === 'personal';
    const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
    this.store.update('project', p.id, {
      name: v.name.trim(),
      type: v.type,
      clientId: v.clientId || null,
      billingEnabled: personal ? false : v.billingEnabled,
      currency: v.currency,
      hourlyRate: v.hourlyRate ? toDecimalString(parseDecimal(v.hourlyRate)) : null,
      color: v.color,
      plannedStart: v.plannedStart || null,
      plannedEnd: v.plannedEnd || null,
      actualStart: v.actualStart || null,
      actualEnd: v.actualEnd || null,
      objective: v.objective.trim(),
      scope: v.scope.trim(),
      outOfScope: v.outOfScope.trim(),
      reviewCriteria: v.reviewCriteria.trim(),
      owners: list(v.owners),
      tags: list(v.tags),
    });
    this.closeEdit();
    if (personal && p.type !== 'personal' && this.invoiceCount() > 0) {
      this.toast.show(`Billing is now off. ${this.invoiceCount()} existing invoices stay in Invoices for your records.`);
    } else this.toast.success('Project saved.');
    if (!(personal ? false : v.billingEnabled) && this.router.url.endsWith('/billing')) void this.router.navigate(['/projects', p.id, 'overview']);
  }
}
