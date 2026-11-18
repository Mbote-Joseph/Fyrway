import { ChangeDetectionStrategy, Component, computed, inject, input, signal, OnInit } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { PROJECT_COLORS, PROJECT_TYPE_LABELS, SELF_PROJECT_TYPES, projectDefaults } from '../../core/data/defaults';
import { taskClientOptions } from '../../shared/ui/client-select.component';
import { CURRENCIES, CurrencyCode, Priority, ProjectTemplate, ProjectType, TemplatePhase } from '../../core/model/types';
import { taskDefaults } from '../../core/data/defaults';
import { FormsModule } from '@angular/forms';
import { IconComponent } from '../../shared/ui/icon.component';

/** A simple task typed in the wizard: just a name, a due date and an urgency. */
export interface SimpleTaskRow {
  key: string;
  title: string;
  dueDate: string;
  priority: Priority;
  /** '' = the project's default client (else "Me" for own-work projects). */
  clientId: string;
  /** Set when picked from a template phase: the task is filed under that phase in the WBS. */
  phaseKey?: string;
}
import { BLANK_TEMPLATE_ID, BUILT_IN_TEMPLATES, instantiateTemplate } from '../../core/domain/templates';
import { parseDecimal, toDecimalString } from '../../core/domain/money';
import { ToastService } from '../../shared/ui/toast.service';
import { PhaseEditorComponent } from './phase-editor.component';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { clientComboOptions } from '../../shared/ui/client-options';

/** New project wizard: template → edit phases → details → create (one transaction). */
@Component({
  selector: 'fy-project-wizard',
  imports: [ReactiveFormsModule, FormsModule, RouterLink, PhaseEditorComponent, IconComponent, ComboboxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './project-wizard.page.html',
  styles: [
    `.tpls { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
     .tpl { display: flex; gap: 10px; align-items: flex-start; padding: 12px; border: 1px solid var(--fyr-border); border-radius: var(--fyr-radius-12); cursor: pointer; background: var(--fyr-surface); }
     .tpl:has(input:checked) { border-color: var(--fyr-brand-accent); box-shadow: 0 0 0 1px var(--fyr-brand-accent); }
     .tpl input { margin-top: 4px; accent-color: var(--fyr-action); } .tpl .meta { color: var(--fyr-text-muted); font-size: 0.8125rem; }
     .step { margin-bottom: 16px; }
     .task-row { display: grid; grid-template-columns: minmax(0, 1fr) 150px 120px 170px auto; gap: 8px; align-items: end; }
     @media (max-width: 700px) { .task-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } .task-row .name { grid-column: 1 / -1; } }
     .suggest { display: flex; flex-wrap: wrap; gap: 6px; }
     details > summary { cursor: pointer; font-weight: 700; } .footer { position: sticky; bottom: 0; background: var(--fyr-background); padding: 12px 0; }`,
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
  /** "Start from scratch" first, then the typed templates, then the user's saved ones. */
  protected readonly allTemplates = computed<ProjectTemplate[]>(() => [
    ...BUILT_IN_TEMPLATES.filter((t) => t.id === BLANK_TEMPLATE_ID),
    ...BUILT_IN_TEMPLATES.filter((t) => t.id !== BLANK_TEMPLATE_ID),
    ...this.userTemplates(),
  ]);
  protected readonly isBlank = computed(() => this.templateId() === BLANK_TEMPLATE_ID);
  /** Default-client choices (the self client is implied for own-work projects, so it is not listed). */
  protected readonly clients = computed(() =>
    this.store.list('client')().filter((c) => !c.archivedAt && c.kind !== 'self').sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly clientOpts = computed(() => clientComboOptions(this.clients()));
  protected readonly taskClientOpts = computed(() => clientComboOptions(this.taskClients()));
  /** Client choices for task rows: "Me (personal)" first, then clients. */
  protected readonly taskClients = computed(() => taskClientOptions(this.store.list('client')()));

  protected readonly templateId = signal<string>('');
  protected readonly phases = signal<TemplatePhase[]>([]);
  protected readonly projectType = signal<ProjectType>('freelance');
  /** The tasks that will be created — only what the user types or picks. */
  protected readonly taskRows = signal<SimpleTaskRow[]>([]);
  protected readonly priorities: { value: Priority; label: string }[] = [
    { value: 'urgent', label: 'Urgent' },
    { value: 'high', label: 'High' },
    { value: 'medium', label: 'Medium' },
    { value: 'low', label: 'Low' },
  ];
  /** Example tasks from the chosen template's phases, offered as one-tap suggestions. */
  protected readonly suggestions = computed(() => {
    const taken = new Set(this.taskRows().map((r) => r.title.trim().toLowerCase()));
    const seen = new Set<string>();
    const out: { title: string; phaseKey: string }[] = [];
    for (const p of this.phases()) {
      for (const t of p.tasks ?? []) {
        const k = t.trim().toLowerCase();
        if (!k || taken.has(k) || seen.has(k)) continue;
        seen.add(k);
        out.push({ title: t, phaseKey: p.key });
      }
    }
    return out;
  });
  private rowSeq = 0;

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
  /** Set once the project exists: blocks a second submit while the new project page loads. */
  protected readonly created = signal(false);
  private readonly formValue = toSignal(this.form.valueChanges, { initialValue: this.form.getRawValue() });
  protected readonly billingOn = computed(() => !!this.formValue().billingEnabled);
  /** Optional details stay folded unless something is filled in. */
  private moreLatched = false;
  protected readonly moreFilled = computed(() => {
    const v = this.formValue();
    if (v.plannedStart || v.objective || v.scope) this.moreLatched = true;
    return this.moreLatched;
  });

  /** What an empty row client resolves to: the default client (or the new one typed), else "Me" for own-work types, else nothing. */
  protected readonly defaultRowClient = computed<{ id: string | null; label: string }>(() => {
    const v = { ...this.form.getRawValue(), ...this.formValue() };
    if (v.clientId) return { id: v.clientId, label: this.store.get('client', v.clientId)?.name ?? 'Client' };
    if (v.newClient?.trim() && v.type !== 'personal') return { id: '__new__', label: v.newClient.trim() };
    if (SELF_PROJECT_TYPES.includes(v.type ?? 'freelance')) return { id: this.store.selfClientId(), label: 'Me (personal)' };
    return { id: null, label: '' };
  });
  /** Rows that would be created without a client. */
  protected readonly rowsMissingClient = computed(() =>
    this.taskRows().filter((r) => r.title.trim() && !r.clientId && !this.defaultRowClient().id),
  );

  ngOnInit() {
    const byId = this.template() ? this.allTemplates().find((t) => t.id === this.template()) : undefined;
    const t = this.type() as ProjectType | undefined;
    const byType = t && t in PROJECT_TYPE_LABELS ? BUILT_IN_TEMPLATES.find((x) => x.type === t && x.id !== BLANK_TEMPLATE_ID) : undefined;
    const tpl = byId ?? byType ?? BUILT_IN_TEMPLATES.find((x) => x.id === BLANK_TEMPLATE_ID) ?? BUILT_IN_TEMPLATES[0];
    if (tpl) this.choose(tpl);
  }

  protected choose(tpl: ProjectTemplate) {
    this.templateId.set(tpl.id);
    this.phases.set(structuredClone(tpl.phases));
    // "Start from scratch" works with any project type: keep the one already chosen.
    if (tpl.id !== BLANK_TEMPLATE_ID) this.form.controls.type.setValue(tpl.type);
    this.typeChanged();
  }

  protected addRow(title = '', phaseKey?: string) {
    this.taskRows.update((rows) => [...rows, { key: `r${++this.rowSeq}`, title, dueDate: '', priority: 'medium', clientId: '', phaseKey }]);
    if (!title) setTimeout(() => (document.getElementById(`wz-task-${this.rowSeq}`) as HTMLInputElement | null)?.focus());
  }

  protected updateRow(key: string, patch: Partial<SimpleTaskRow>) {
    this.taskRows.update((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  protected removeRow(key: string) {
    this.taskRows.update((rows) => rows.filter((r) => r.key !== key));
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
    if (this.created()) return;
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
    const rows = this.taskRows().filter((r) => r.title.trim());
    const missing = this.rowsMissingClient();
    if (missing.length) {
      this.error.set(`Choose a client for “${missing[0].title.trim()}”, or set a default client for the project.`);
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
      // Phases and deliverables only: tasks are what the user typed or picked below.
      { ...base, phases: this.phases().map((p) => ({ ...p, tasks: [] })) },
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
        clientId = this.store.create('client', { name: v.newClient.trim(), kind: 'individual', members: [], defaultCurrency: v.currency }).id;
      }
      const projectClient = type === 'personal' ? null : clientId;
      // Template tasks and empty rows: the project's default client, else "Me" (own work).
      const fallbackClient = projectClient ?? this.store.selfClientId(workspaceId);
      this.store.create('project', {
        ...projectDefaults(type),
        id: projectId,
        name: v.name.trim(),
        status: v.plannedStart && v.plannedStart > now.slice(0, 10) ? 'planning' : 'active',
        clientId: projectClient,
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
      for (const t of tasks) this.store.create('task', { ...t, clientId: fallbackClient, billable: billing });
      const phaseNodes = nodes.filter((n) => !n.parentId).sort((a, b) => a.order - b.order);
      const phaseKeys = this.phases().map((p) => p.key);
      rows.forEach((r, i) =>
        this.store.create('task', {
          ...taskDefaults(projectId, r.clientId || fallbackClient),
          wbsNodeId: r.phaseKey ? phaseNodes[phaseKeys.indexOf(r.phaseKey)]?.id ?? null : null,
          title: r.title.trim(),
          dueDate: r.dueDate || null,
          priority: r.priority,
          status: 'ready',
          billable: billing,
          order: i,
        }),
      );
    });
    const n = rows.length;
    this.created.set(true);
    this.toast.success(`${v.name.trim()} created with ${n} ${n === 1 ? 'task' : 'tasks'}.`);
    void this.router.navigate(['/projects', projectId, 'overview']);
  }
}
