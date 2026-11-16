import { OnInit, ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { newId } from '../../core/data/ids';
import type { Retrospective } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { formatDate, localToday } from '../../shared/util/format';
import { REPEAT_SECTION, RETRO_TEMPLATES, createLearningTask } from './learning-util';

@Component({
  selector: 'fy-retros',
  imports: [FormsModule, RouterLink, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <form class="card stack" (submit)="$event.preventDefault(); create()" aria-labelledby="retro-new-h">
    <h2 id="retro-new-h" style="margin:0">New retrospective</h2>
    <div class="row">
      <div class="field" style="flex:2;min-width:200px">
        <label for="retro-title">Retrospective title</label>
        <input id="retro-title" class="input" name="title" [(ngModel)]="title" placeholder="e.g. Proposal phase retro" />
      </div>
      <div class="field" style="flex:2;min-width:200px">
        <label for="retro-template">Template</label>
        <select id="retro-template" class="select" name="template" [(ngModel)]="template">
          @for (t of templateKeys; track t) { <option [value]="t">{{ templates[t].label }}</option> }
        </select>
      </div>
      <div class="field" style="flex:1;min-width:140px">
        <label for="retro-date">Date</label>
        <input id="retro-date" type="date" class="input" name="date" [(ngModel)]="date" />
      </div>
      <div class="field" style="flex:2;min-width:180px">
        <label for="retro-project">Project</label>
        <select id="retro-project" class="select" name="project" [(ngModel)]="projectSel">
          <option value="">No project</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select>
      </div>
    </div>
    <div class="row" style="justify-content:flex-end">
      <button type="submit" class="btn primary" [disabled]="!title.trim()">Start retrospective</button>
    </div>
  </form>

  @if (retros().length === 0) {
    <fy-empty icon="lightbulb" title="No retrospectives yet" message="Look back on a phase or project: what helped the work flow, and what should change next time." />
  }
  @for (r of retros(); track r.id) {
    <article class="card stack" [attr.aria-labelledby]="'retro-' + r.id">
      <div class="row between">
        <div>
          <h3 [id]="'retro-' + r.id" style="margin:0">{{ r.title }}</h3>
          <div class="muted small"><span class="mono">{{ fmt(r.date) }}</span> · {{ templates[r.template].label }}@if (projectName(r.projectId); as pn) { · {{ pn }} }</div>
        </div>
        <button type="button" class="btn sm ghost danger" (click)="remove(r)" [attr.aria-label]="'Delete retrospective ' + r.title">Delete</button>
      </div>
      <div class="grid-auto">
        @for (s of sectionsOf(r); track s.key) {
          <section class="sec" [attr.aria-labelledby]="'sec-' + r.id + s.key">
            <h4 [id]="'sec-' + r.id + s.key" style="margin:0">{{ s.label }}</h4>
            <p class="muted small" style="margin:0 0 4px">{{ s.hint }}</p>
            <ul class="list">
              @for (e of r.sections[s.key] || []; track $index) {
                <li class="row" style="padding:4px 0;flex-wrap:nowrap">
                  <span style="flex:1">{{ e }}</span>
                  <button type="button" class="btn sm ghost icon" (click)="removeEntry(r, s.key, $index)" [attr.aria-label]="'Remove ' + e">×</button>
                  <button type="button" class="btn sm ghost" (click)="entryToAction(r, e)" [attr.aria-label]="'Make action: ' + e">→ Action</button>
                </li>
              }
            </ul>
            <form class="row" style="flex-wrap:nowrap" (submit)="$event.preventDefault(); addEntry(r, s.key, entryInput)">
              <label class="sr-only" [for]="'in-' + r.id + s.key">Add to {{ s.label }}</label>
              <input #entryInput [id]="'in-' + r.id + s.key" class="input" style="flex:1" [placeholder]="'Add to ' + s.label" />
              <button type="submit" class="btn sm">Add</button>
            </form>
          </section>
        }
      </div>

      <section class="stack" [attr.aria-labelledby]="'act-' + r.id">
        <h4 [id]="'act-' + r.id" style="margin:0">Action items</h4>
        @if (!r.projectId) {
          <div class="field" style="max-width:320px">
            <label [for]="'tp-' + r.id">Project for new tasks</label>
            <select [id]="'tp-' + r.id" class="select" [ngModel]="taskProject()[r.id] || ''" (ngModelChange)="setTaskProject(r.id, $event)">
              <option value="">Choose a project</option>
              @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
            </select>
          </div>
        }
        <ul class="list">
          @for (a of r.actions; track a.id) {
            <li class="row" style="padding:6px 0">
              <span style="flex:1;min-width:160px">{{ a.text }}</span>
              @if (a.taskId && taskExists(a.taskId)) {
                <a class="btn sm" [routerLink]="['/tasks', a.taskId]">Open task</a>
              } @else {
                <button type="button" class="btn sm primary" (click)="createTask(r, a.id)" [disabled]="!projectFor(r)"
                        [attr.aria-label]="'Create task: ' + a.text">Create task</button>
              }
              <button type="button" class="btn sm ghost icon" (click)="removeAction(r, a.id)" [attr.aria-label]="'Remove action ' + a.text">×</button>
            </li>
          } @empty {
            <li class="muted small" style="padding:4px 0">Turn what you learned into small, concrete actions.</li>
          }
        </ul>
        <form class="row" style="flex-wrap:nowrap" (submit)="$event.preventDefault(); addAction(r, actionInput)">
          <label class="sr-only" [for]="'na-' + r.id">New action item</label>
          <input #actionInput [id]="'na-' + r.id" class="input" style="flex:1" placeholder="e.g. Book supervisor feedback slots two weeks ahead" />
          <button type="submit" class="btn sm">Add action</button>
        </form>
      </section>
    </article>
  }`,
  styles: [`.sec { border: 1px solid var(--fyr-border); border-radius: 12px; padding: 12px; } :host { display: flex; flex-direction: column; gap: 16px; }`],
})
export class RetrosComponent implements OnInit {
  readonly projectId = input<string | null>(null);
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  protected readonly templates = RETRO_TEMPLATES;
  protected readonly templateKeys = Object.keys(RETRO_TEMPLATES) as Retrospective['template'][];

  protected title = '';
  protected template: Retrospective['template'] = 'start_stop_continue';
  protected date = localToday();
  protected projectSel = '';
  protected readonly taskProject = signal<Record<string, string>>({});

  protected readonly projects = computed(() => [...this.store.list('project')()].filter((p) => !p.archivedAt).sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly retros = computed(() => {
    const pid = this.projectId();
    return this.store
      .list('retrospective')()
      .filter((r) => !pid || r.projectId === pid)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  });

  ngOnInit() {
    this.projectSel = this.projectId() ?? '';
  }

  protected sectionsOf(r: Retrospective) {
    return [...RETRO_TEMPLATES[r.template].sections, REPEAT_SECTION];
  }

  protected fmt(d: string) {
    return formatDate(d);
  }

  protected projectName(id?: string | null) {
    return id ? this.store.get('project', id)?.name ?? null : null;
  }

  protected taskExists(id: string) {
    const t = this.store.get('task', id);
    return !!t && !t.deletedAt;
  }

  protected projectFor(r: Retrospective) {
    return r.projectId || this.taskProject()[r.id] || '';
  }

  protected setTaskProject(id: string, v: string) {
    this.taskProject.update((m) => ({ ...m, [id]: v }));
  }

  protected create() {
    const title = this.title.trim();
    if (!title) return;
    const sections: Record<string, string[]> = {};
    for (const s of [...RETRO_TEMPLATES[this.template].sections, REPEAT_SECTION]) sections[s.key] = [];
    this.store.create('retrospective', { title, template: this.template, date: this.date || localToday(), projectId: this.projectSel || null, sections, actions: [] });
    this.title = '';
    this.toast.success('Retrospective started.');
  }

  private cur(r: Retrospective) {
    return this.store.get('retrospective', r.id) ?? r;
  }

  protected addEntry(r: Retrospective, key: string, el: HTMLInputElement) {
    const v = el.value.trim();
    if (!v) return;
    const c = this.cur(r);
    this.store.update('retrospective', r.id, { sections: { ...c.sections, [key]: [...(c.sections[key] ?? []), v] } });
    el.value = '';
  }

  protected removeEntry(r: Retrospective, key: string, i: number) {
    const c = this.cur(r);
    const list = [...(c.sections[key] ?? [])];
    list.splice(i, 1);
    this.store.update('retrospective', r.id, { sections: { ...c.sections, [key]: list } });
  }

  protected entryToAction(r: Retrospective, text: string) {
    const c = this.cur(r);
    if (c.actions.some((a) => a.text === text)) return;
    this.store.update('retrospective', r.id, { actions: [...c.actions, { id: newId(), text, taskId: null }] });
  }

  protected addAction(r: Retrospective, el: HTMLInputElement) {
    const v = el.value.trim();
    if (!v) return;
    const c = this.cur(r);
    this.store.update('retrospective', r.id, { actions: [...c.actions, { id: newId(), text: v, taskId: null }] });
    el.value = '';
  }

  protected removeAction(r: Retrospective, id: string) {
    const c = this.cur(r);
    this.store.update('retrospective', r.id, { actions: c.actions.filter((a) => a.id !== id) });
  }

  protected createTask(r: Retrospective, actionId: string) {
    const c = this.cur(r);
    const pid = this.projectFor(c);
    const a = c.actions.find((x) => x.id === actionId);
    if (!pid || !a) return;
    this.store.transaction(() => {
      const t = createLearningTask(this.store, pid, a.text, `Action from retrospective “${c.title}” on ${formatDate(c.date)}.`);
      this.store.update('retrospective', c.id, { actions: c.actions.map((x) => (x.id === actionId ? { ...x, taskId: t.id } : x)) });
    });
    this.toast.success('Task created from action item.');
  }

  protected remove(r: Retrospective) {
    this.store.remove('retrospective', r.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('retrospective', r.id) });
  }
}
