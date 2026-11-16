import { ChangeDetectionStrategy, Component, computed, inject, input, signal, OnInit } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { PROJECT_COLORS, PROJECT_TYPE_LABELS, projectDefaults } from '../../core/data/defaults';
import { CURRENCIES, CurrencyCode, ProjectTemplate, ProjectType, TemplatePhase } from '../../core/model/types';
import { BUILT_IN_TEMPLATES, instantiateTemplate } from '../../core/domain/templates';
import { parseDecimal, toDecimalString } from '../../core/domain/money';
import { ToastService } from '../../shared/ui/toast.service';
import { PhaseEditorComponent } from './phase-editor.component';

/** New project wizard: template → edit phases → details → create (one transaction). */
@Component({
  selector: 'fy-project-wizard',
  imports: [ReactiveFormsModule, RouterLink, PhaseEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './project-wizard.page.html',
  styles: [
    `.tpls { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
     .tpl { display: flex; gap: 10px; align-items: flex-start; padding: 12px; border: 1px solid var(--fyr-border); border-radius: var(--fyr-radius-12); cursor: pointer; background: var(--fyr-surface); }
     .tpl:has(input:checked) { border-color: var(--fyr-brand-accent); box-shadow: 0 0 0 1px var(--fyr-brand-accent); }
     .tpl input { margin-top: 4px; accent-color: var(--fyr-action); } .tpl .meta { color: var(--fyr-text-muted); font-size: 0.8125rem; }
     .step { margin-bottom: 16px; } .footer { position: sticky; bottom: 0; background: var(--fyr-background); padding: 12px 0; }`,
  ],
})
export class ProjectWizardPage implements OnInit {
  private readonly store = inject(StoreService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder).nonNullable;
  /** Optional ?type= / ?template= query params. */
  readonly type = input<string | undefined>();
  readonly template = input<string | undefined>();

  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly types = Object.keys(PROJECT_TYPE_LABELS) as ProjectType[];
  protected readonly currencies = CURRENCIES;

  protected readonly userTemplates = computed(() =>
    this.store
      .list('project_template')()
      .filter((t) => !t.builtIn)
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly allTemplates = computed<ProjectTemplate[]>(() => [...BUILT_IN_TEMPLATES, ...this.userTemplates()]);
  protected readonly clients = computed(() => this.store.list('client')().filter((c) => !c.archivedAt).sort((a, b) => a.name.localeCompare(b.name)));

  protected readonly templateId = signal<string>('');
  protected readonly phases = signal<TemplatePhase[]>([]);
  protected readonly projectType = signal<ProjectType>('freelance');

  protected readonly form = this.fb.group({
    name: this.fb.control('', [Validators.required, Validators.maxLength(200)]),
    type: this.fb.control<ProjectType>('freelance'),
    clientId: this.fb.control(''),
    newClient: this.fb.control(''),
    billingEnabled: this.fb.control(true),
    currency: this.fb.control<CurrencyCode>(this.store.workspace()?.issuer.defaultCurrency ?? 'USD'),
    hourlyRate: this.fb.control('', [Validators.pattern(/^\d{0,9}(\.\d{1,2})?$/)]),
    plannedStart: this.fb.control(''),
    plannedEnd: this.fb.control(''),
    objective: this.fb.control(''),
    scope: this.fb.control(''),
  });
  protected readonly error = signal<string | null>(null);

  ngOnInit() {
    const byId = this.template() ? this.allTemplates().find((t) => t.id === this.template()) : undefined;
    const t = this.type() as ProjectType | undefined;
    const tpl = byId ?? BUILT_IN_TEMPLATES.find((x) => x.type === (t && t in PROJECT_TYPE_LABELS ? t : 'freelance')) ?? BUILT_IN_TEMPLATES[0];
    if (tpl) this.choose(tpl);
  }

  protected choose(tpl: ProjectTemplate) {
    this.templateId.set(tpl.id);
    this.phases.set(structuredClone(tpl.phases));
    this.form.controls.type.setValue(tpl.type);
    this.typeChanged();
  }

  protected typeChanged() {
    const t = this.form.controls.type.value;
    this.projectType.set(t);
    const b = this.form.controls.billingEnabled;
    if (t === 'personal') {
      b.setValue(false);
      b.disable();
    } else {
      b.enable();
      b.setValue(t === 'freelance');
    }
  }

  protected create() {
    this.error.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.error.set('Fix the highlighted fields to create the project.');
      return;
    }
    const v = this.form.getRawValue();
    if (v.plannedStart && v.plannedEnd && v.plannedEnd < v.plannedStart) {
      this.error.set('Planned end is before planned start.');
      return;
    }
    const base = this.allTemplates().find((t) => t.id === this.templateId());
    if (!base) return;
    const type = v.type;
    const billing = type === 'personal' ? false : v.billingEnabled;
    const settings = this.store.workspace()?.settings;
    const projectId = newId();
    const workspaceId = this.store.activeWorkspaceId();
    const now = nowIso();
    const { nodes, tasks } = instantiateTemplate(
      { ...base, phases: this.phases() },
      {
        projectId,
        workspaceId,
        now,
        newId: () => newId(),
        startDate: v.plannedStart || undefined,
        calendar: settings ? { workingDays: settings.workingDays, holidays: settings.holidays } : undefined,
      },
    );
    const count = this.store.list('project')().length;
    this.store.transaction(() => {
      let clientId: string | null = v.clientId || null;
      if (!clientId && v.newClient.trim() && type !== 'personal') {
        clientId = this.store.create('client', { name: v.newClient.trim(), defaultCurrency: v.currency }).id;
      }
      this.store.create('project', {
        ...projectDefaults(type),
        id: projectId,
        name: v.name.trim(),
        status: v.plannedStart && v.plannedStart > now.slice(0, 10) ? 'planning' : 'active',
        clientId: type === 'personal' ? null : clientId,
        billingEnabled: billing,
        currency: v.currency,
        hourlyRate: v.hourlyRate ? toDecimalString(parseDecimal(v.hourlyRate)) : null,
        color: PROJECT_COLORS[count % PROJECT_COLORS.length] as string,
        plannedStart: v.plannedStart || null,
        plannedEnd: v.plannedEnd || null,
        objective: v.objective.trim(),
        scope: v.scope.trim(),
        templateId: base.id,
      });
      for (const n of nodes) this.store.create('wbs_node', n);
      for (const t of tasks) this.store.create('task', { ...t, billable: billing });
    });
    this.toast.success(`${v.name.trim()} created with ${nodes.filter((n) => !n.parentId).length} phases and ${tasks.length} tasks.`);
    void this.router.navigate(['/projects', projectId, 'overview']);
  }
}
