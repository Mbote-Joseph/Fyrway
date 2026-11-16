import { OnInit, ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import type { Decision } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { formatDate, localToday } from '../../shared/util/format';

@Component({
  selector: 'fy-decisions',
  imports: [ReactiveFormsModule, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <form class="card stack" [formGroup]="form" (ngSubmit)="save()" aria-labelledby="dec-h">
    <h2 id="dec-h" style="margin:0">{{ editing() ? 'Edit decision' : 'Record a decision' }}</h2>
    <div class="row">
      <div class="field" style="flex:3;min-width:200px"><label for="dec-title">Decision title</label>
        <input id="dec-title" class="input" formControlName="title" placeholder="e.g. Use survey data instead of interviews" /></div>
      <div class="field" style="flex:1;min-width:140px"><label for="dec-date">Date</label>
        <input id="dec-date" type="date" class="input" formControlName="date" /></div>
      <div class="field" style="flex:2;min-width:180px"><label for="dec-project">Project</label>
        <select id="dec-project" class="select" formControlName="projectId">
          <option value="">No project</option>
          @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
        </select></div>
    </div>
    <div class="grid-3">
      <div class="field"><label for="dec-context">Context</label><textarea id="dec-context" class="textarea" formControlName="context" placeholder="What situation or constraint led to this?"></textarea></div>
      <div class="field"><label for="dec-decision">Decision</label><textarea id="dec-decision" class="textarea" formControlName="decision" placeholder="What did you decide?"></textarea></div>
      <div class="field"><label for="dec-cons">Consequences</label><textarea id="dec-cons" class="textarea" formControlName="consequences" placeholder="What changes because of it? What to watch?"></textarea></div>
    </div>
    <div class="row" style="justify-content:flex-end">
      @if (editing()) { <button type="button" class="btn" (click)="reset()">Cancel</button> }
      <button type="submit" class="btn primary" [disabled]="form.invalid">{{ editing() ? 'Save decision' : 'Add decision' }}</button>
    </div>
  </form>

  @if (decisions().length === 0) {
    <fy-empty icon="flag" title="No decisions logged" message="Record why choices were made so future you (and collaborators) can revisit them with context." />
  } @else {
    <ol class="list card" aria-label="Decision log">
      @for (d of decisions(); track d.id) {
        <li class="stack" style="padding:12px 0;gap:4px">
          <div class="row between">
            <strong>{{ d.title }}</strong>
            <div class="row">
              <span class="mono small muted">{{ fmt(d.date) }}</span>
              <button type="button" class="btn sm ghost" (click)="edit(d)" [attr.aria-label]="'Edit decision ' + d.title">Edit</button>
              <button type="button" class="btn sm ghost danger" (click)="remove(d)" [attr.aria-label]="'Delete decision ' + d.title">Delete</button>
            </div>
          </div>
          @if (projectName(d.projectId); as pn) { <span class="muted small">{{ pn }}</span> }
          @if (d.context) { <div><span class="eyebrow">Context</span> <p style="margin:0;white-space:pre-line">{{ d.context }}</p></div> }
          @if (d.decision) { <div><span class="eyebrow">Decision</span> <p style="margin:0;white-space:pre-line">{{ d.decision }}</p></div> }
          @if (d.consequences) { <div><span class="eyebrow">Consequences</span> <p style="margin:0;white-space:pre-line">{{ d.consequences }}</p></div> }
        </li>
      }
    </ol>
  }`,
  styles: [`:host { display: flex; flex-direction: column; gap: 16px; }`],
})
export class DecisionsComponent implements OnInit {
  readonly projectId = input<string | null>(null);
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly editing = signal<string | null>(null);
  protected readonly form = this.fb.group({
    title: ['', Validators.required],
    date: [localToday()],
    projectId: [''],
    context: [''],
    decision: [''],
    consequences: [''],
  });

  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly decisions = computed(() => {
    const pid = this.projectId();
    return this.store.list('decision')().filter((d) => !pid || d.projectId === pid).sort((a, b) => b.date.localeCompare(a.date));
  });

  ngOnInit() {
    this.form.controls.projectId.setValue(this.projectId() ?? '');
  }

  protected fmt(d: string) {
    return formatDate(d);
  }

  protected projectName(id?: string | null) {
    return id ? this.store.get('project', id)?.name ?? null : null;
  }

  protected save() {
    const v = this.form.getRawValue();
    if (!v.title.trim()) return;
    const data = { ...v, title: v.title.trim(), date: v.date || localToday(), projectId: v.projectId || null };
    const id = this.editing();
    if (id) this.store.update('decision', id, data);
    else this.store.create('decision', data);
    this.toast.success(id ? 'Decision updated.' : 'Decision logged.');
    this.reset();
  }

  protected edit(d: Decision) {
    this.editing.set(d.id);
    this.form.setValue({ title: d.title, date: d.date, projectId: d.projectId ?? '', context: d.context, decision: d.decision, consequences: d.consequences });
  }

  protected reset() {
    this.editing.set(null);
    this.form.reset({ title: '', date: localToday(), projectId: this.projectId() ?? '', context: '', decision: '', consequences: '' });
  }

  protected remove(d: Decision) {
    this.store.remove('decision', d.id);
    this.toast.success('Moved to Trash.', { label: 'Undo', run: () => this.store.restore('decision', d.id) });
  }
}
