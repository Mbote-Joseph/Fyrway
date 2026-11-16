import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { PROJECT_TYPE_LABELS } from '../../core/data/defaults';
import type { ProjectTemplate, TemplatePhase } from '../../core/model/types';
import { BUILT_IN_TEMPLATES } from '../../core/domain/templates';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { PhaseEditorComponent } from './phase-editor.component';

/** Manage user-saved project templates (rename, edit phases, delete). Built-ins are read-only. */
@Component({
  selector: 'fy-project-templates',
  imports: [RouterLink, EmptyStateComponent, PhaseEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-header">
        <div><a class="muted small" routerLink="/projects">← Projects</a><h1>Project templates</h1></div>
        <a class="btn primary" routerLink="/projects/new">New project</a>
      </header>

      <section class="stack-lg" aria-labelledby="tp-mine">
        <h2 id="tp-mine">Your templates</h2>
        @if (mine().length === 0) {
          <fy-empty icon="projects" title="No saved templates yet" message="Open a project and choose Save as template to reuse what worked." />
        }
        @for (t of mine(); track t.id) {
          <article class="card stack" [attr.aria-label]="'Template ' + t.name">
            <div class="row">
              <label class="sr-only" [attr.for]="'tn-' + t.id">Template name</label>
              <input class="input grow name" [id]="'tn-' + t.id" [value]="t.name" (change)="rename(t, $event)" />
              <span class="chip planned no-dot">{{ typeLabels[t.type] }}</span>
              <span class="muted small">{{ t.phases.length }} phases</span>
              <span class="spacer"></span>
              <a class="btn sm" routerLink="/projects/new" [queryParams]="{ template: t.id }">Use</a>
              <button class="btn sm" type="button" (click)="toggleEdit(t)" [attr.aria-expanded]="editing() === t.id">{{ editing() === t.id ? 'Close phases' : 'Edit phases' }}</button>
              <button class="btn ghost sm danger" type="button" (click)="remove(t)" [attr.aria-label]="'Delete template ' + t.name">Delete</button>
            </div>
            <label class="sr-only" [attr.for]="'td-' + t.id">Description</label>
            <input class="input" [id]="'td-' + t.id" [value]="t.description" placeholder="Description" (change)="describe(t, $event)" />
            @if (editing() === t.id) {
              <fy-phase-editor [(phases)]="draft" />
              <div class="row"><button class="btn primary" type="button" (click)="savePhases(t)">Save phases</button><button class="btn" type="button" (click)="editing.set(null)">Cancel</button></div>
            }
          </article>
        }
      </section>

      <section class="stack" aria-labelledby="tp-built" style="margin-top: 32px">
        <h2 id="tp-built">Built-in templates</h2>
        <div class="grid-auto">
          @for (t of builtIn; track t.id) {
            <article class="card stack">
              <h3>{{ t.name }}</h3>
              <p class="muted small">{{ t.description }}</p>
              <p class="small">{{ phaseNames(t) }}</p>
              <a class="btn sm" routerLink="/projects/new" [queryParams]="{ template: t.id }">Use</a>
            </article>
          }
        </div>
      </section>
    </div>`,
  styles: [`.name { font-weight: 700; flex: 1; min-width: 180px; }`],
})
export class ProjectTemplatesPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly builtIn = BUILT_IN_TEMPLATES;
  protected readonly mine = computed(() =>
    this.store
      .list('project_template')()
      .filter((t) => !t.builtIn)
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly editing = signal<string | null>(null);
  protected readonly draft = signal<TemplatePhase[]>([]);

  protected phaseNames(t: ProjectTemplate) {
    return t.phases.map((p) => p.title).join(' → ');
  }
  protected rename(t: ProjectTemplate, e: Event) {
    const name = (e.target as HTMLInputElement).value.trim();
    if (!name) {
      (e.target as HTMLInputElement).value = t.name;
      return;
    }
    this.store.update('project_template', t.id, { name });
    this.toast.success('Template renamed.');
  }
  protected describe(t: ProjectTemplate, e: Event) {
    this.store.update('project_template', t.id, { description: (e.target as HTMLInputElement).value.trim() });
  }
  protected toggleEdit(t: ProjectTemplate) {
    if (this.editing() === t.id) {
      this.editing.set(null);
      return;
    }
    this.draft.set(structuredClone(t.phases));
    this.editing.set(t.id);
  }
  protected savePhases(t: ProjectTemplate) {
    this.store.update('project_template', t.id, { phases: this.draft() });
    this.editing.set(null);
    this.toast.success(`Saved ${this.draft().length} phases.`);
  }
  protected async remove(t: ProjectTemplate) {
    if (!(await this.confirm.confirm(`Delete “${t.name}”?`, 'Projects already created from it are not affected.', { danger: true, confirmLabel: 'Move to Trash' }))) return;
    this.store.remove('project_template', t.id);
    this.toast.success('Template moved to Trash.', { label: 'Undo', run: () => this.store.restore('project_template', t.id) });
  }
}
