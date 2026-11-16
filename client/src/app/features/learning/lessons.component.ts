import { OnInit, ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { templateFromProject } from '../../core/domain/templates';
import type { Lesson, ProjectTemplate, TemplatePhase } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';

const PRACTICES_KEY = 'practices';

@Component({
  selector: 'fy-lessons',
  imports: [FormsModule, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <form class="card stack" (submit)="$event.preventDefault(); add()" aria-labelledby="les-h">
    <h2 id="les-h" style="margin:0">Capture a lesson</h2>
    <div class="field"><label for="les-text">Lesson learned</label>
      <textarea id="les-text" class="textarea" name="text" [(ngModel)]="text" rows="2" placeholder="e.g. Ask for dataset access in week one — approval takes ten working days."></textarea></div>
    <div class="row">
      <div class="field" style="flex:2;min-width:200px"><label for="les-tags">Tags (comma separated)</label>
        <input id="les-tags" class="input" name="tags" [(ngModel)]="tags" placeholder="planning, feedback" /></div>
      <div class="field" style="flex:2;min-width:180px"><label for="les-project">Project</label>
        <select id="les-project" class="select" name="project" [(ngModel)]="projectSel">
          <option value="">No project</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select></div>
      <button type="submit" class="btn primary" style="align-self:flex-end" [disabled]="!text.trim()">Add lesson</button>
    </div>
  </form>

  @if (lessons().length === 0) {
    <fy-empty icon="lightbulb" title="No lessons yet" message="Write down what you would do differently. Promote the good practices into a template so the next project starts with them." />
  } @else {
    <ul class="list card" aria-label="Lessons learned">
      @for (l of lessons(); track l.id) {
        <li class="stack" style="padding:12px 0;gap:6px">
          <p style="margin:0;white-space:pre-line">{{ l.text }}</p>
          <div class="row">
            @for (t of l.tags; track t) { <span class="tag">{{ t }}</span> }
            @if (projectName(l.projectId); as pn) { <span class="muted small">{{ pn }}</span> }
            @if (l.templateId && templateName(l.templateId); as tn) { <span class="chip done">In template: {{ tn }}</span> }
          </div>
          <div class="row">
            <label class="sr-only" [for]="'pt-' + l.id">Template for this practice</label>
            <select class="select" [id]="'pt-' + l.id" style="max-width:260px" [ngModel]="target()[l.id] || ''" (ngModelChange)="setTarget(l.id, $event)">
              <option value="">New template</option>
              @for (t of userTemplates(); track t.id) { <option [value]="t.id">{{ t.name }}</option> }
            </select>
            <button type="button" class="btn sm" (click)="promote(l)" [attr.aria-label]="'Promote to template: ' + l.text">Promote to template</button>
            <span class="spacer"></span>
            <button type="button" class="btn sm ghost danger" (click)="remove(l)" [attr.aria-label]="'Delete lesson ' + l.text">Delete</button>
          </div>
        </li>
      }
    </ul>
  }`,
  styles: [`:host { display: flex; flex-direction: column; gap: 16px; }`],
})
export class LessonsComponent implements OnInit {
  readonly projectId = input<string | null>(null);
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected text = '';
  protected tags = '';
  protected projectSel = '';
  protected readonly target = signal<Record<string, string>>({});

  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly userTemplates = computed(() => this.store.list('project_template')().filter((t) => !t.builtIn).sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly lessons = computed(() => {
    const pid = this.projectId();
    return this.store.list('lesson')().filter((l) => !pid || l.projectId === pid).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });

  ngOnInit() {
    this.projectSel = this.projectId() ?? '';
  }

  protected projectName(id?: string | null) {
    return id ? this.store.get('project', id)?.name ?? null : null;
  }

  protected templateName(id: string) {
    const t = this.store.get('project_template', id);
    return t && !t.deletedAt ? t.name : null;
  }

  protected setTarget(id: string, v: string) {
    this.target.update((m) => ({ ...m, [id]: v }));
  }

  protected add() {
    const text = this.text.trim();
    if (!text) return;
    const tags = this.tags.split(',').map((t) => t.trim()).filter(Boolean);
    this.store.create('lesson', { text, tags, projectId: this.projectSel || null, templateId: null });
    this.text = '';
    this.tags = '';
    this.toast.success('Lesson saved.');
  }

  /** Append the practice as a checklist task in a "Practices" phase of a user template (created when needed). */
  protected promote(l: Lesson) {
    const practice = l.text.trim().split('\n')[0].slice(0, 200);
    const chosen = this.target()[l.id];
    const project = l.projectId ? this.store.get('project', l.projectId) : undefined;
    let tpl: ProjectTemplate | undefined = chosen ? this.store.get('project_template', chosen) : undefined;
    this.store.transaction(() => {
      if (!tpl) {
        const phase: TemplatePhase = { key: PRACTICES_KEY, title: 'Practices from lessons learned', kind: 'phase', milestone: false, deliverables: [], tasks: [practice] };
        // With a related project, capture its structure (templateFromProject) and add the practice to it.
        const base = project
          ? templateFromProject(project, this.store.list('wbs_node')(), this.store.list('task')(), `${project.name} template`, {
              description: `Structure of ${project.name} plus practices promoted from lessons learned.`,
            })
          : null;
        tpl = this.store.create('project_template', {
          name: base?.name ?? 'My practices',
          type: project?.type ?? 'personal',
          description: base?.description ?? 'Practices promoted from lessons learned. Start a project from this template to begin with them.',
          phases: [...(base?.phases ?? []), phase],
          builtIn: false,
        });
      } else {
        const phases = [...tpl.phases];
        const i = phases.findIndex((p) => p.key === PRACTICES_KEY);
        if (i < 0) phases.push({ key: PRACTICES_KEY, title: 'Practices from lessons learned', kind: 'phase', milestone: false, deliverables: [], tasks: [practice] });
        else if (!phases[i].tasks.includes(practice)) phases[i] = { ...phases[i], tasks: [...phases[i].tasks, practice] };
        tpl = this.store.update('project_template', tpl.id, { phases });
      }
      this.store.update('lesson', l.id, { templateId: tpl.id });
    });
    this.toast.success(`Added to template “${tpl!.name}”.`);
  }

  protected remove(l: Lesson) {
    this.store.remove('lesson', l.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('lesson', l.id) });
  }
}
