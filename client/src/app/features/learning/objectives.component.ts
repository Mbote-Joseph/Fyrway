import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { PLATFORM } from '../../core/platform/platform';
import {
  OBJECTIVE_STATUS, dueState, formatMinutes, isObjectiveOpen, learningSummary, levelLabel, objectiveProgress, sortObjectives,
} from '../../core/domain/learning';
import { allowedHref } from '../../core/domain/rich-text';
import type { ChecklistItem, LearningObjective, ObjectiveStatus, Skill } from '../../core/model/types';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { ChecklistEditorComponent } from '../tasks/checklist-editor.component';
import { LEARNING_PROJECT_NAME, LearningService } from './learning.service';

type Filter = 'open' | 'achieved' | 'dropped' | 'all';

/** Learning objectives: "I will be able to …", success criteria, resources, practice tasks, reflection. */
@Component({
  selector: 'fy-objectives',
  imports: [ReactiveFormsModule, FormsModule, RouterLink, EmptyStateComponent, IconComponent, ChecklistEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  @if (objectives().length) {
    <section class="stats" aria-label="Learning summary">
      <div class="stat"><span class="num">{{ summary().openObjectives }}</span><span class="muted small">open objectives</span></div>
      <div class="stat" [class.warn]="summary().overdue > 0"><span class="num">{{ summary().overdue }}</span><span class="muted small">past target date</span></div>
      <div class="stat"><span class="num">{{ summary().dueSoon }}</span><span class="muted small">due in 7 days</span></div>
      <div class="stat"><span class="num">{{ summary().achievedLast30 }}</span><span class="muted small">achieved in 30 days</span></div>
      <div class="stat"><span class="num">{{ fmtMin(summary().minutesThisWeek) }}</span><span class="muted small">practice this week (last week {{ fmtMin(summary().minutesLastWeek) }})</span></div>
    </section>
  }

  <details class="card add" [open]="objectives().length === 0">
    <summary><h2 id="ob-add-h"><fy-icon name="plus" /> Add a learning objective</h2></summary>
    <form class="stack" [formGroup]="form" (ngSubmit)="add()" aria-labelledby="ob-add-h">
      <div class="field"><label for="ob-title">I will be able to…</label>
        <input id="ob-title" class="input" formControlName="title" placeholder="e.g. run and explain a multiple regression on my survey data" /></div>
      <div class="row">
        <div class="field" style="flex:1;min-width:150px"><label for="ob-date">By (optional)</label>
          <input id="ob-date" class="input" type="date" formControlName="targetDate" /></div>
        <div class="field" style="flex:2;min-width:200px"><label for="ob-project">Project (optional)</label>
          <select id="ob-project" class="select" formControlName="projectId">
            <option value="">No project</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select></div>
      </div>
      <fieldset class="skills-pick">
        <legend class="label">Skills it builds</legend>
        @for (s of skills(); track s.id) {
          <label class="checkbox"><input type="checkbox" [checked]="picked().has(s.id)" (change)="togglePick(s.id)" /> {{ s.name }}</label>
        }
        <div class="row new-skill">
          <label class="sr-only" for="ob-newskill">New skill</label>
          <input id="ob-newskill" class="input" [ngModelOptions]="{ standalone: true }" [(ngModel)]="newSkill" placeholder="Add a new skill" (keydown.enter)="$event.preventDefault(); addSkillInline()" />
          <button type="button" class="btn sm" (click)="addSkillInline()" [disabled]="!newSkill.trim()">Add skill</button>
        </div>
      </fieldset>
      <details>
        <summary class="small">More (optional): why it matters, how you'll know</summary>
        <div class="stack" style="margin-top:8px">
          <div class="field"><label for="ob-outcome">Why it matters</label>
            <textarea id="ob-outcome" class="textarea" rows="2" formControlName="outcome" placeholder="e.g. So I can analyse chapter 4 myself"></textarea></div>
          <div class="field"><label for="ob-criteria">How you'll know (one per line)</label>
            <textarea id="ob-criteria" class="textarea" rows="3" formControlName="criteria" placeholder="Interpret every coefficient&#10;Check the assumptions&#10;Explain it to my supervisor"></textarea></div>
        </div>
      </details>
      <div class="row" style="justify-content:flex-end"><button type="submit" class="btn primary" [disabled]="form.invalid">Add objective</button></div>
    </form>
  </details>

  @if (objectives().length) {
    <div class="row filters">
      <div class="field"><label for="ob-f">Show</label>
        <select id="ob-f" class="select" [ngModel]="filter()" (ngModelChange)="filter.set($event)">
          <option value="open">Open</option><option value="achieved">Achieved</option><option value="dropped">Dropped</option><option value="all">All</option>
        </select></div>
      @if (skills().length) {
        <div class="field"><label for="ob-fs">Skill</label>
          <select id="ob-fs" class="select" [ngModel]="skillFilter()" (ngModelChange)="skillFilter.set($event)">
            <option value="">All skills</option>
            @for (s of skills(); track s.id) { <option [value]="s.id">{{ s.name }}</option> }
          </select></div>
      }
    </div>
  }

  @if (objectives().length === 0) {
    <fy-empty icon="lightbulb" title="No learning objectives yet" message="Write what you will be able to do, how you'll know, and practise towards it. Fyrway tracks progress and reminds you through tasks." />
  } @else if (visible().length === 0) {
    <p class="muted">Nothing here. Change the filter to see other objectives.</p>
  }

  @if (raiseObjective(); as ro) {
    <div class="banner info raise" role="status">
      <fy-icon name="award" />
      <span class="grow">Achieved “{{ ro.title }}”. Did it move a skill up?</span>
      @for (s of raisable(ro); track s.id) {
        <button type="button" class="btn sm" (click)="raise(s)">Raise {{ s.name }} to {{ level(s.level + 1) }}</button>
      }
      <button type="button" class="btn sm ghost" (click)="raiseFor.set(null)">Dismiss</button>
    </div>
  }

  <ul class="cards" aria-label="Learning objectives">
    @for (o of visible(); track o.id) {
      <li class="card stack" [attr.aria-labelledby]="'ob-' + o.id">
        <div class="row between">
          <div class="grow">
            <h3 [id]="'ob-' + o.id" style="margin:0">{{ o.title }}</h3>
            <div class="muted small">
              @if (o.targetDate) { By {{ fmtDate(o.targetDate) }} }
              @if (projectName(o.projectId); as pn) { · {{ pn }} }
              @if (o.status === 'achieved' && o.achievedAt) { · achieved {{ fmtDate(o.achievedAt.slice(0, 10)) }} }
            </div>
          </div>
          <div class="row">
            @switch (due(o)) {
              @case ('overdue') { <span class="chip overdue">Past target date</span> }
              @case ('due_soon') { <span class="chip due-soon">Due soon</span> }
            }
            <label class="sr-only" [for]="'ob-st-' + o.id">Status of {{ o.title }}</label>
            <select class="select status" [id]="'ob-st-' + o.id" (change)="setStatus(o, $any($event.target).value)">
              @for (k of statusKeys; track k) { <option [value]="k" [selected]="k === o.status">{{ statusLabel[k].label }}</option> }
            </select>
          </div>
        </div>

        @if (o.outcome) { <p style="margin:0" class="small">{{ o.outcome }}</p> }

        <div class="row chips">
          @for (s of skillsOf(o); track s.id) {
            <span class="chip no-dot planned">{{ s.name }} · {{ level(s.level) }} → {{ level(s.targetLevel) }}</span>
          }
          @if (progress(o) !== null) {
            <span class="small"><span class="mono">{{ doneCount(o) }}/{{ o.criteria.length }}</span> criteria met</span>
          }
        </div>
        @if (progress(o) !== null) {
          <div class="bar" role="progressbar" [attr.aria-label]="'Progress on ' + o.title" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="pct(o)"><span [style.width.%]="pct(o)"></span></div>
        }

        <details class="part" [open]="isOpen(o)">
          <summary class="small"><strong>Success criteria, resources and practice</strong></summary>
          <div class="stack" style="margin-top:12px">
            <section [attr.aria-label]="'Success criteria for ' + o.title">
              <h4 class="h-sm">How you'll know</h4>
              <fy-checklist-editor [items]="o.criteria" label="Success criteria" addLabel="Add criterion" placeholder="e.g. Explain it to someone else" [inputId]="'crit-' + o.id" (changed)="setCriteria(o, $event)" />
            </section>

            <section [attr.aria-label]="'Resources for ' + o.title">
              <h4 class="h-sm">Resources</h4>
              <ul class="list">
                @for (r of o.resources; track r.id) {
                  <li class="row res">
                    <input type="checkbox" [checked]="r.done" (change)="toggleResource(o, r.id)" [attr.aria-label]="(r.done ? 'Mark not done: ' : 'Mark done: ') + r.title" />
                    <span class="grow" [class.done]="r.done">{{ r.title }}</span>
                    @if (safe(r.url); as href) {
                      <button type="button" class="btn sm ghost" (click)="openLink(href)" [attr.aria-label]="'Open ' + r.title"><fy-icon name="link" [size]="14" /> Open</button>
                    }
                    <button type="button" class="btn ghost icon sm" (click)="removeResource(o, r.id)" [attr.aria-label]="'Remove ' + r.title"><fy-icon name="close" [size]="14" /></button>
                  </li>
                } @empty { <li class="muted small">Courses, books, videos, people to ask.</li> }
              </ul>
              <form class="row res-form" (submit)="$event.preventDefault(); addResource(o)" [attr.aria-label]="'Add resource to ' + o.title">
                <div class="field grow"><label [for]="'rt-' + o.id">Resource</label><input class="input" [id]="'rt-' + o.id" name="rt" [(ngModel)]="resTitle[o.id]" placeholder="e.g. Regression course, week 3" /></div>
                <div class="field grow"><label [for]="'ru-' + o.id">Link (optional)</label><input class="input" [id]="'ru-' + o.id" name="ru" inputmode="url" [(ngModel)]="resUrl[o.id]" placeholder="https://…" /></div>
                <button type="submit" class="btn sm align-end">Add resource</button>
              </form>
            </section>

            <section [attr.aria-label]="'Practice tasks for ' + o.title">
              <h4 class="h-sm">Practice tasks</h4>
              <ul class="list">
                @for (t of tasksOf(o); track t.id) {
                  <li class="row res"><a class="grow" [routerLink]="['/tasks', t.id]">{{ t.title }}</a>
                    <span class="chip" [class.done]="t.status === 'done'" [class.planned]="t.status !== 'done'">{{ t.status === 'done' ? 'Done' : 'Open' }}</span></li>
                } @empty { <li class="muted small">Turn practice into tasks so it shows up in Today and your calendar.</li> }
              </ul>
              <form class="row res-form" (submit)="$event.preventDefault(); practiceTask(o)" [attr.aria-label]="'Create practice task for ' + o.title">
                <div class="field grow"><label [for]="'pt-' + o.id">Practice task</label>
                  <input class="input" [id]="'pt-' + o.id" name="pt" [(ngModel)]="taskTitle[o.id]" [placeholder]="'Practise: ' + o.title" /></div>
                @if (!o.projectId) {
                  <div class="field"><label [for]="'pp-' + o.id">In project</label>
                    <select class="select" [id]="'pp-' + o.id" name="pp" [(ngModel)]="taskProject[o.id]">
                      <option value="">{{ learningProjectName }}</option>
                      @for (p of projects(); track p.id) { @if (p.name !== learningProjectName) { <option [value]="p.id">{{ p.name }}</option> } }
                    </select></div>
                }
                <button type="submit" class="btn sm align-end"><fy-icon name="plus" [size]="14" /> Create task</button>
              </form>
            </section>

            <div class="field"><label [for]="'rf-' + o.id">Reflection</label>
              <textarea class="textarea" rows="2" [id]="'rf-' + o.id" [value]="o.reflection" (change)="patch(o, { reflection: $any($event.target).value })"
                        placeholder="What worked, what was hard, what you'd do differently"></textarea></div>

            <div class="row">
              @if (isOpenStatus(o)) {
                <button type="button" class="btn sm primary" (click)="setStatus(o, 'achieved')"><fy-icon name="check" [size]="14" /> Mark achieved</button>
              }
              <button type="button" class="btn sm ghost" (click)="editing.set(editing() === o.id ? null : o.id)" [attr.aria-expanded]="editing() === o.id"><fy-icon name="pen" [size]="14" /> Edit details</button>
              <button type="button" class="btn sm ghost danger" (click)="remove(o)" [attr.aria-label]="'Delete objective ' + o.title"><fy-icon name="trash" [size]="14" /> Delete</button>
            </div>


            @if (editing() === o.id) {
              <div class="grid-2">
                <div class="field" style="grid-column:1 / -1"><label [for]="'oe-t-' + o.id">I will be able to…</label>
                  <input class="input" [id]="'oe-t-' + o.id" [value]="o.title" (change)="rename(o, $any($event.target).value)" /></div>
                <div class="field"><label [for]="'oe-d-' + o.id">Target date</label>
                  <input class="input" type="date" [id]="'oe-d-' + o.id" [value]="o.targetDate ?? ''" (change)="patch(o, { targetDate: $any($event.target).value || null })" /></div>
                <div class="field"><label [for]="'oe-p-' + o.id">Project</label>
                  <select class="select" [id]="'oe-p-' + o.id" (change)="patch(o, { projectId: $any($event.target).value || null })">
                    <option value="" [selected]="!o.projectId">No project</option>
                    @for (p of projects(); track p.id) { <option [value]="p.id" [selected]="p.id === o.projectId">{{ p.name }}</option> }
                  </select></div>
                <div class="field" style="grid-column:1 / -1"><label [for]="'oe-o-' + o.id">Why it matters</label>
                  <textarea class="textarea" rows="2" [id]="'oe-o-' + o.id" [value]="o.outcome" (change)="patch(o, { outcome: $any($event.target).value })"></textarea></div>
                <fieldset class="skills-pick" style="grid-column:1 / -1"><legend class="label">Skills it builds</legend>
                  @for (s of skills(); track s.id) {
                    <label class="checkbox"><input type="checkbox" [checked]="o.skillIds.includes(s.id)" (change)="toggleSkill(o, s.id)" /> {{ s.name }}</label>
                  } @empty { <span class="muted small">Add skills in the Skills tab.</span> }
                </fieldset>
              </div>
            }
          </div>
        </details>
      </li>
    }
  </ul>
  `,
  styles: [`
    :host { display: block; }
    .add > summary { cursor: pointer; list-style: none; }
    .add > summary::-webkit-details-marker { display: none; }
    .add > summary h2 { margin: 0; display: flex; align-items: center; gap: 8px; font-size: 1.0625rem; }
    .add[open] > summary { margin-bottom: 12px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 0 0 16px; }
    .stat { background: var(--fyr-surface); border: 1px solid var(--fyr-border); border-radius: 12px; padding: 12px 16px; display: flex; flex-direction: column; gap: 2px; }
    .stat.warn { border-color: var(--fyr-blocked); }
    .stat .num { font-size: 1.375rem; font-weight: 700; }
    .filters { margin: 16px 0 12px; }
    .cards { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
    .status { width: auto; min-height: 36px; }
    .chips { gap: 6px; align-items: center; }
    .bar { height: 6px; border-radius: 3px; background: var(--fyr-surface-2); overflow: hidden; }
    .bar span { display: block; height: 100%; background: var(--fyr-complete); }
    .part > summary { cursor: pointer; min-height: 32px; display: flex; align-items: center; }
    .h-sm { font-size: 0.875rem; margin: 0 0 4px; }
    .res { padding: 4px 0; flex-wrap: nowrap; }
    .res .done { text-decoration: line-through; color: var(--fyr-text-muted); }
    .res-form { align-items: flex-end; margin-top: 8px; }
    .grow { flex: 1; min-width: 160px; }
    .align-end { align-self: flex-end; }
    .skills-pick { border: 0; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: 4px 16px; }
    .skills-pick legend { margin-bottom: 4px; }
    .raise { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
    .new-skill { flex-wrap: nowrap; width: 100%; max-width: 420px; }
  `],
})
export class ObjectivesComponent {
  readonly projectId = input<string | null>(null);
  private readonly store = inject(StoreService);
  private readonly learning = inject(LearningService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly platform = inject(PLATFORM);
  private readonly fb = inject(FormBuilder);

  protected readonly statusLabel = OBJECTIVE_STATUS;
  protected readonly statusKeys = Object.keys(OBJECTIVE_STATUS) as ObjectiveStatus[];
  protected readonly learningProjectName = LEARNING_PROJECT_NAME;
  protected readonly today = localToday();
  /** `?status=all|achieved|dropped` (e.g. from search) picks the starting filter. */
  protected readonly filter = signal<Filter>(
    ((s) => (s === 'all' || s === 'achieved' || s === 'dropped' ? s : 'open'))(inject(ActivatedRoute).snapshot.queryParamMap.get('status')),
  );
  protected readonly skillFilter = signal('');
  protected readonly editing = signal<string | null>(null);
  protected readonly raiseFor = signal<string | null>(null);
  protected readonly picked = signal<ReadonlySet<string>>(new Set());
  /** Objectives the user opened by hand (others open when they hold content). */
  private readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected newSkill = '';
  protected resTitle: Record<string, string> = {};
  protected resUrl: Record<string, string> = {};
  protected taskTitle: Record<string, string> = {};
  protected taskProject: Record<string, string> = {};

  protected readonly form = this.fb.nonNullable.group({
    title: ['', [Validators.required, Validators.maxLength(300)]],
    targetDate: [''],
    projectId: [''],
    outcome: [''],
    criteria: [''],
  });

  protected readonly skills = computed(() => [...this.learning.skills()].sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly projects = computed(() =>
    this.store.list('project')().filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly objectives = computed(() => {
    const pid = this.projectId();
    return this.learning.objectives().filter((o) => !pid || o.projectId === pid);
  });
  protected readonly summary = computed(() => learningSummary(this.learning.skills(), this.objectives(), this.today));
  protected readonly visible = computed(() => {
    const f = this.filter();
    const sk = this.skillFilter();
    const list = this.objectives().filter(
      (o) => (f === 'all' || (f === 'open' ? isObjectiveOpen(o) : o.status === f)) && (!sk || o.skillIds.includes(sk)),
    );
    return sortObjectives(list, this.today);
  });

  protected fmtMin = formatMinutes;
  protected level = levelLabel;
  protected fmtDate = (d: string | null | undefined) => formatDate(d ?? null);
  protected progress = objectiveProgress;
  protected safe = allowedHref;
  protected isOpenStatus = isObjectiveOpen;
  protected pct(o: LearningObjective) {
    return Math.round((objectiveProgress(o) ?? 0) * 100);
  }
  protected doneCount(o: LearningObjective) {
    return o.criteria.filter((c) => c.done).length;
  }
  protected due(o: LearningObjective) {
    return dueState(o.targetDate, isObjectiveOpen(o), this.today);
  }
  protected isOpen(o: LearningObjective) {
    return this.expanded().has(o.id) || o.criteria.length > 0 || o.resources.length > 0 || o.taskIds.length > 0 || !!o.reflection;
  }
  protected projectName(id: string | null | undefined) {
    return id ? this.store.get('project', id)?.name : null;
  }
  protected skillsOf(o: LearningObjective): Skill[] {
    return o.skillIds.map((id) => this.store.get('skill', id)).filter((s): s is Skill => !!s && !s.deletedAt);
  }
  protected tasksOf(o: LearningObjective) {
    return o.taskIds.map((id) => this.store.get('task', id)).filter((t) => !!t && !t.deletedAt).map((t) => t!);
  }
  protected readonly raiseObjective = computed(() => {
    const id = this.raiseFor();
    const o = id ? this.store.get('learning_objective', id) : null;
    return o && o.status === 'achieved' && this.raisable(o).length ? o : null;
  });
  protected raisable(o: LearningObjective) {
    return this.skillsOf(o).filter((s) => s.level < 5);
  }

  private run<T>(fn: () => T): T | undefined {
    try {
      return fn();
    } catch (e) {
      this.toast.error(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  }
  private expand(id: string) {
    this.expanded.update((s) => new Set([...s, id]));
  }

  protected togglePick(id: string) {
    this.picked.update((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }
  protected addSkillInline() {
    const name = this.newSkill.trim();
    if (!name) return;
    const existing = this.skills().find((s) => s.name.toLowerCase() === name.toLowerCase());
    const s = existing ?? this.run(() => this.learning.addSkill({ name, level: 1, targetLevel: 3 }));
    if (!s) return;
    this.picked.update((p) => new Set([...p, s.id]));
    this.newSkill = '';
  }

  protected add() {
    const v = this.form.getRawValue();
    const o = this.run(() =>
      this.learning.addObjective({
        title: v.title,
        outcome: v.outcome,
        targetDate: v.targetDate || null,
        projectId: v.projectId || this.projectId() || null,
        skillIds: [...this.picked()],
        criteria: v.criteria.split('\n'),
      }),
    );
    if (!o) return;
    this.form.reset({ title: '', targetDate: '', projectId: v.projectId, outcome: '', criteria: '' });
    this.picked.set(new Set());
    this.filter.set('open');
    this.expand(o.id);
    this.toast.success('Objective added. Add how you’ll know, resources and practice tasks below it.');
  }

  protected setStatus(o: LearningObjective, status: ObjectiveStatus) {
    const r = this.run(() => this.learning.setStatus(o.id, status));
    if (!r) return;
    if (status === 'achieved' && o.status !== 'achieved') {
      this.expand(o.id);
      this.raiseFor.set(o.id);
      this.toast.success(`Achieved: ${o.title}.`);
    }
  }
  protected raise(s: Skill) {
    const r = this.run(() => this.learning.setLevel(s.id, s.level + 1));
    if (r) this.toast.success(`${s.name} is now ${levelLabel(r.level)}.`);
    this.raiseFor.set(null);
  }
  protected setCriteria(o: LearningObjective, items: ChecklistItem[]) {
    this.run(() => this.learning.setCriteria(o.id, items));
  }
  protected addResource(o: LearningObjective) {
    const ok = this.run(() => this.learning.addResource(o.id, this.resTitle[o.id] ?? '', this.resUrl[o.id] ?? ''));
    if (ok) {
      this.resTitle[o.id] = '';
      this.resUrl[o.id] = '';
    }
  }
  protected toggleResource(o: LearningObjective, id: string) {
    this.run(() => this.learning.toggleResource(o.id, id));
  }
  protected removeResource(o: LearningObjective, id: string) {
    this.run(() => this.learning.removeResource(o.id, id));
  }
  protected openLink(href: string) {
    void this.platform.openExternal(href);
  }
  protected practiceTask(o: LearningObjective) {
    const t = this.run(() => this.learning.createPracticeTask(o.id, this.taskTitle[o.id] ?? '', this.taskProject[o.id] || null));
    if (!t) return;
    this.taskTitle[o.id] = '';
    const p = this.store.get('project', t.projectId);
    this.toast.success(`Task “${t.title}” added to ${p?.name ?? 'the project'}.`);
  }
  protected patch(o: LearningObjective, p: Partial<LearningObjective>) {
    this.run(() => this.learning.updateObjective(o.id, p));
  }
  protected rename(o: LearningObjective, title: string) {
    if (title.trim()) this.patch(o, { title: title.trim() });
  }
  protected toggleSkill(o: LearningObjective, id: string) {
    this.patch(o, { skillIds: o.skillIds.includes(id) ? o.skillIds.filter((x) => x !== id) : [...o.skillIds, id] });
  }
  protected async remove(o: LearningObjective) {
    const ok = await this.confirm.confirm('Delete this objective?', o.title, { confirmLabel: 'Delete objective', danger: true });
    if (!ok) return;
    this.run(() => this.learning.removeObjective(o.id));
    this.toast.show('Objective moved to Trash.', { action: { label: 'Undo', run: () => this.store.restore('learning_objective', o.id) } });
  }
}
