import { OnInit, ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import type { Experiment } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { addDaysISO, daysBetween, formatDate, localToday } from '../../shared/util/format';
import { createLearningTask } from './learning-util';

const OUTCOMES: Record<NonNullable<Experiment['outcome']>, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'planned' },
  validated: { label: 'Validated', cls: 'done' },
  invalidated: { label: 'Invalidated', cls: 'blocked' },
  inconclusive: { label: 'Inconclusive', cls: 'due-soon' },
};

@Component({
  selector: 'fy-experiments',
  imports: [ReactiveFormsModule, FormsModule, RouterLink, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <form class="card stack" [formGroup]="form" (ngSubmit)="add()" aria-labelledby="exp-h">
    <h2 id="exp-h" style="margin:0">Start a time-boxed experiment</h2>
    <div class="row">
      <div class="field" style="flex:2;min-width:200px"><label for="exp-title">Experiment title</label>
        <input id="exp-title" class="input" formControlName="title" placeholder="e.g. Two focus blocks per day" /></div>
      <div class="field" style="flex:1;min-width:140px"><label for="exp-start">Start</label><input id="exp-start" type="date" class="input" formControlName="startDate" /></div>
      <div class="field" style="flex:1;min-width:140px"><label for="exp-end">End</label><input id="exp-end" type="date" class="input" formControlName="endDate" /></div>
      <div class="field" style="flex:2;min-width:180px"><label for="exp-project">Project</label>
        <select id="exp-project" class="select" formControlName="projectId">
          <option value="">No project</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select></div>
    </div>
    <div class="grid-2">
      <div class="field"><label for="exp-hyp">Hypothesis</label><textarea id="exp-hyp" class="textarea" rows="2" formControlName="hypothesis" placeholder="If I …, then … because …"></textarea></div>
      <div class="field"><label for="exp-measure">How you will measure it</label><textarea id="exp-measure" class="textarea" rows="2" formControlName="measure" placeholder="e.g. Cycle time of writing tasks (Reports → Flow)"></textarea></div>
    </div>
    @if (form.errors?.['range']) { <p class="field error" role="alert">The end date must be on or after the start date.</p> }
    <div class="row" style="justify-content:flex-end"><button type="submit" class="btn primary" [disabled]="form.invalid">Start experiment</button></div>
  </form>

  @if (experiments().length === 0) {
    <fy-empty icon="lightbulb" title="No experiments yet" message="Try one process change for a fixed time, measure it, then decide whether to keep it." />
  }
  @for (e of experiments(); track e.id) {
    <article class="card stack" [attr.aria-labelledby]="'exp-' + e.id">
      <div class="row between">
        <div>
          <h3 [id]="'exp-' + e.id" style="margin:0">{{ e.title }}</h3>
          <div class="muted small"><span class="mono">{{ fmt(e.startDate) }} – {{ fmt(e.endDate) }}</span> · {{ timebox(e) }}@if (projectName(e.projectId); as pn) { · {{ pn }} }</div>
        </div>
        <div class="row">
          <span class="chip" [class]="'chip ' + outcomes[e.outcome ?? 'pending'].cls">{{ outcomes[e.outcome ?? 'pending'].label }}</span>
          <button type="button" class="btn sm ghost danger" (click)="remove(e)" [attr.aria-label]="'Delete experiment ' + e.title">Delete</button>
        </div>
      </div>
      @if (e.hypothesis) { <p style="margin:0"><span class="eyebrow">Hypothesis</span><br />{{ e.hypothesis }}</p> }
      @if (e.measure) { <p style="margin:0"><span class="eyebrow">Measure</span><br />{{ e.measure }}</p> }
      <div class="grid-2">
        <div class="field"><label [for]="'res-' + e.id">Result</label>
          <textarea [id]="'res-' + e.id" class="textarea" rows="2" [ngModel]="e.result ?? ''" (change)="patch(e, { result: $any($event.target).value })"></textarea></div>
        <div class="field"><label [for]="'out-' + e.id">Outcome</label>
          <select [id]="'out-' + e.id" class="select" [ngModel]="e.outcome ?? 'pending'" (ngModelChange)="patch(e, { outcome: $event })">
            @for (o of outcomeKeys; track o) { <option [value]="o">{{ outcomes[o].label }}</option> }
          </select></div>
      </div>
      <div class="field"><label [for]="'fu-' + e.id">Follow-up</label>
        <input [id]="'fu-' + e.id" class="input" [ngModel]="e.followUp ?? ''" (change)="patch(e, { followUp: $any($event.target).value })"
               placeholder="e.g. Keep focus blocks and add them to the thesis template" /></div>
      <div class="row">
        @if (e.followUpTaskId && taskExists(e.followUpTaskId)) {
          <a class="btn sm" [routerLink]="['/tasks', e.followUpTaskId]">Open follow-up task</a>
        } @else {
          @if (!e.projectId) {
            <label class="sr-only" [for]="'fp-' + e.id">Project for follow-up task</label>
            <select class="select" [id]="'fp-' + e.id" style="max-width:240px" [ngModel]="taskProject()[e.id] || ''" (ngModelChange)="setTaskProject(e.id, $event)">
              <option value="">Choose a project</option>
              @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
            </select>
          }
          <button type="button" class="btn sm primary" (click)="followUpTask(e)" [disabled]="!(e.followUp ?? '').trim() || !(e.projectId || taskProject()[e.id])">Create follow-up task</button>
        }
      </div>
    </article>
  }`,
  styles: [`:host { display: flex; flex-direction: column; gap: 16px; }`],
})
export class ExperimentsComponent implements OnInit {
  readonly projectId = input<string | null>(null);
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly outcomes = OUTCOMES;
  protected readonly outcomeKeys = Object.keys(OUTCOMES) as NonNullable<Experiment['outcome']>[];
  protected readonly today = localToday();
  protected readonly taskProject = signal<Record<string, string>>({});

  protected readonly form = this.fb.group(
    {
      title: ['', Validators.required],
      hypothesis: [''],
      measure: [''],
      startDate: [localToday(), Validators.required],
      endDate: [addDaysISO(localToday(), 14), Validators.required],
      projectId: [''],
    },
    { validators: (g) => (g.value.endDate && g.value.startDate && g.value.endDate < g.value.startDate ? { range: true } : null) },
  );

  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly experiments = computed(() => {
    const pid = this.projectId();
    return this.store.list('experiment')().filter((e) => !pid || e.projectId === pid).sort((a, b) => b.startDate.localeCompare(a.startDate));
  });

  ngOnInit() {
    this.form.controls.projectId.setValue(this.projectId() ?? '');
  }

  protected fmt(d: string) {
    return formatDate(d);
  }

  protected timebox(e: Experiment) {
    if (this.today < e.startDate) return `Starts in ${daysBetween(this.today, e.startDate)} days`;
    const left = daysBetween(this.today, e.endDate);
    if (left < 0) return (e.outcome ?? 'pending') === 'pending' ? 'Time box ended — record the result' : 'Finished';
    return left === 0 ? 'Ends today' : `${left} day${left === 1 ? '' : 's'} left`;
  }

  protected projectName(id?: string | null) {
    return id ? this.store.get('project', id)?.name ?? null : null;
  }

  protected taskExists(id: string) {
    const t = this.store.get('task', id);
    return !!t && !t.deletedAt;
  }

  protected setTaskProject(id: string, v: string) {
    this.taskProject.update((m) => ({ ...m, [id]: v }));
  }

  protected add() {
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    this.store.create('experiment', { ...v, title: v.title.trim(), projectId: v.projectId || null, outcome: 'pending', result: '', followUp: '', followUpTaskId: null });
    this.form.reset({ title: '', hypothesis: '', measure: '', startDate: localToday(), endDate: addDaysISO(localToday(), 14), projectId: this.projectId() ?? '' });
    this.toast.success('Experiment started.');
  }

  protected patch(e: Experiment, p: Partial<Experiment>) {
    this.store.update('experiment', e.id, p);
  }

  protected followUpTask(e: Experiment) {
    const cur = this.store.get('experiment', e.id) ?? e;
    const pid = cur.projectId || this.taskProject()[e.id];
    const text = (cur.followUp ?? '').trim();
    if (!pid || !text) return;
    this.store.transaction(() => {
      const t = createLearningTask(this.store, pid, text, `Follow-up from experiment “${cur.title}” (${OUTCOMES[cur.outcome ?? 'pending'].label.toLowerCase()}).`);
      this.store.update('experiment', e.id, { followUpTaskId: t.id });
    });
    this.toast.success('Follow-up task created.');
  }

  protected remove(e: Experiment) {
    this.store.remove('experiment', e.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('experiment', e.id) });
  }
}
