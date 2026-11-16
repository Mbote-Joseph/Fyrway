import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import {
  SKILL_LEVELS, dueState, formatMinutes, lastPractised, levelLabel, minutesPractised, practiceStreak, skillProgress, weekStart,
} from '../../core/domain/learning';
import type { Skill, SkillLevel } from '../../core/model/types';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, localToday } from '../../shared/util/format';
import { LearningService } from './learning.service';

type StatusFilter = 'active' | 'achieved' | 'paused' | 'all';

/** Skills you are building: current and target level, practice log, streaks. */
@Component({
  selector: 'fy-skills',
  imports: [ReactiveFormsModule, FormsModule, EmptyStateComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <details class="card add" [open]="skills().length === 0">
    <summary><h2 id="sk-add-h"><fy-icon name="plus" /> Add a skill</h2></summary>
    <form class="stack" [formGroup]="form" (ngSubmit)="add()" aria-labelledby="sk-add-h">
      <div class="row">
        <div class="field" style="flex:2;min-width:200px"><label for="sk-name">Skill</label>
          <input id="sk-name" class="input" formControlName="name" placeholder="e.g. Statistics with R, Public speaking" /></div>
        <div class="field" style="flex:1;min-width:160px"><label for="sk-cat">Category</label>
          <input id="sk-cat" class="input" formControlName="category" list="sk-cats" placeholder="e.g. Research, Design" />
          <datalist id="sk-cats">@for (c of categories(); track c) { <option [value]="c"></option> }</datalist></div>
      </div>
      <div class="row">
        <div class="field" style="flex:1;min-width:160px"><label for="sk-level">Where you are now</label>
          <select id="sk-level" class="select" formControlName="level">
            @for (l of levels; track l.level) { <option [ngValue]="l.level">{{ l.level }} · {{ l.label }}</option> }</select></div>
        <div class="field" style="flex:1;min-width:160px"><label for="sk-target">Where you want to be</label>
          <select id="sk-target" class="select" formControlName="targetLevel">
            @for (l of levels.slice(1); track l.level) { <option [ngValue]="l.level">{{ l.level }} · {{ l.label }}</option> }</select></div>
        <div class="field" style="flex:1;min-width:150px"><label for="sk-date">By (optional)</label>
          <input id="sk-date" class="input" type="date" formControlName="targetDate" /></div>
      </div>
      <p class="muted small" style="margin:0">Levels: 1 novice (follows steps) · 2 advanced beginner · 3 competent (plans routine work) · 4 proficient · 5 expert (teaches others).</p>
      <div class="row" style="justify-content:flex-end"><button type="submit" class="btn primary" [disabled]="form.invalid">Add skill</button></div>
    </form>
  </details>

  @if (skills().length) {
    <section class="stats" aria-label="Practice summary">
      <div class="stat"><span class="num">{{ fmtMin(weekMinutes()) }}</span><span class="muted small">practised this week</span></div>
      <div class="stat"><span class="num">{{ streak() }} {{ streak() === 1 ? 'day' : 'days' }}</span><span class="muted small">practice streak</span></div>
      <div class="stat"><span class="num">{{ atTarget() }} / {{ skills().length }}</span><span class="muted small">skills at target</span></div>
    </section>
    <div class="row filters">
      <div class="field"><label for="sk-f-status">Show</label>
        <select id="sk-f-status" class="select" [ngModel]="statusFilter()" (ngModelChange)="statusFilter.set($event)">
          <option value="all">All skills</option><option value="active">Building</option><option value="achieved">At target</option><option value="paused">Paused</option>
        </select></div>
      @if (categories().length) {
        <div class="field"><label for="sk-f-cat">Category</label>
          <select id="sk-f-cat" class="select" [ngModel]="categoryFilter()" (ngModelChange)="categoryFilter.set($event)">
            <option value="">All categories</option>
            @for (c of categories(); track c) { <option [value]="c">{{ c }}</option> }
          </select></div>
      }
    </div>
  }

  @if (skills().length === 0) {
    <fy-empty icon="lightbulb" title="No skills yet" message="Add a skill you want to grow, say where you are and where you want to be, then log practice as you go." />
  } @else if (visible().length === 0) {
    <p class="muted">No skills match these filters.</p>
  }

  <ul class="cards" aria-label="Skills">
    @for (s of visible(); track s.id) {
      <li class="card stack skill" [attr.aria-labelledby]="'sk-' + s.id">
        <div class="row between">
          <div>
            <h3 [id]="'sk-' + s.id" style="margin:0">{{ s.name }}</h3>
            <div class="muted small">@if (s.category) { {{ s.category }} · } {{ fmtMin(total(s)) }} practised@if (last(s); as d) { · last {{ fmtDate(d) }} }</div>
          </div>
          <div class="row">
            @if (s.status === 'achieved') { <span class="chip done">At target</span> }
            @if (s.status === 'paused') { <span class="chip planned">Paused</span> }
            @switch (due(s)) {
              @case ('overdue') { <span class="chip overdue">Target date passed</span> }
              @case ('due_soon') { <span class="chip due-soon">Target {{ fmtDate(s.targetDate) }}</span> }
              @case ('scheduled') { <span class="chip planned no-dot">By {{ fmtDate(s.targetDate) }}</span> }
            }
          </div>
        </div>

        <div class="level">
          <div class="dots" role="img" [attr.aria-label]="'Level ' + s.level + ' of 5, ' + label(s.level) + '; target ' + s.targetLevel + ', ' + label(s.targetLevel)">
            @for (n of [1, 2, 3, 4, 5]; track n) {
              <span class="dot" [class.on]="n <= s.level" [class.target]="n === s.targetLevel"></span>
            }
          </div>
          <span class="small"><strong>{{ label(s.level) }}</strong> → target {{ label(s.targetLevel) }}</span>
          <div class="bar" aria-hidden="true"><span [style.width.%]="progress(s) * 100"></span></div>
        </div>

        <div class="row">
          <button type="button" class="btn sm primary" (click)="openLog(s.id)" [attr.aria-expanded]="logFor() === s.id"><fy-icon name="clock" /> Log practice</button>
          <button type="button" class="btn sm" (click)="level(s, s.level + 1)" [disabled]="s.level >= 5" [attr.aria-label]="'Level up ' + s.name"><fy-icon name="arrowUp" /> Level up</button>
          <button type="button" class="btn sm ghost" (click)="level(s, s.level - 1)" [disabled]="s.level <= 0" [attr.aria-label]="'Level down ' + s.name"><fy-icon name="arrowDown" /> Down</button>
          <button type="button" class="btn sm ghost" (click)="togglePause(s)">{{ s.status === 'paused' ? 'Resume' : 'Pause' }}</button>
          <button type="button" class="btn sm ghost" (click)="editing.set(editing() === s.id ? null : s.id)" [attr.aria-expanded]="editing() === s.id" [attr.aria-label]="'Edit ' + s.name"><fy-icon name="pen" /> Edit</button>
          <button type="button" class="btn sm ghost danger" (click)="remove(s)" [attr.aria-label]="'Delete skill ' + s.name"><fy-icon name="trash" /></button>
        </div>

        @if (logFor() === s.id) {
          <form class="row log-form" (submit)="$event.preventDefault(); log(s)" [attr.aria-label]="'Log practice for ' + s.name">
            <div class="field"><label [for]="'lp-date-' + s.id">Date</label>
              <input class="input" type="date" [id]="'lp-date-' + s.id" name="date" [max]="today" [(ngModel)]="logDate" /></div>
            <div class="field"><label [for]="'lp-min-' + s.id">Minutes</label>
              <input class="input mono" type="number" min="1" max="1440" step="5" [id]="'lp-min-' + s.id" name="min" [(ngModel)]="logMinutes" /></div>
            <div class="field grow"><label [for]="'lp-note-' + s.id">What you practised</label>
              <input class="input" [id]="'lp-note-' + s.id" name="note" [(ngModel)]="logNote" placeholder="e.g. Ran a regression on the pilot data" /></div>
            @if (objectivesFor(s.id).length) {
              <div class="field"><label [for]="'lp-obj-' + s.id">For objective</label>
                <select class="select" [id]="'lp-obj-' + s.id" name="obj" [(ngModel)]="logObjective">
                  <option value="">None</option>
                  @for (o of objectivesFor(s.id); track o.id) { <option [value]="o.id">{{ o.title }}</option> }
                </select></div>
            }
            <button type="submit" class="btn primary align-end">Save practice</button>
            <button type="button" class="btn align-end" (click)="logFor.set(null)">Cancel</button>
          </form>
        }

        @if (editing() === s.id) {
          <div class="grid-2 edit">
            <div class="field"><label [for]="'se-name-' + s.id">Skill</label>
              <input class="input" [id]="'se-name-' + s.id" [value]="s.name" (change)="rename(s, $any($event.target).value)" /></div>
            <div class="field"><label [for]="'se-cat-' + s.id">Category</label>
              <input class="input" [id]="'se-cat-' + s.id" list="sk-cats" [value]="s.category" (change)="patch(s, { category: $any($event.target).value.trim() })" /></div>
            <div class="field"><label [for]="'se-target-' + s.id">Target level</label>
              <select class="select" [id]="'se-target-' + s.id" (change)="setTarget(s, +$any($event.target).value)">
                @for (l of levels.slice(1); track l.level) { <option [value]="l.level" [selected]="l.level === s.targetLevel">{{ l.level }} · {{ l.label }}</option> }
              </select></div>
            <div class="field"><label [for]="'se-date-' + s.id">Target date</label>
              <input class="input" type="date" [id]="'se-date-' + s.id" [value]="s.targetDate ?? ''" (change)="patch(s, { targetDate: $any($event.target).value || null })" /></div>
            <div class="field" style="grid-column: 1 / -1"><label [for]="'se-desc-' + s.id">Notes</label>
              <textarea class="textarea" rows="2" [id]="'se-desc-' + s.id" [value]="s.description" (change)="patch(s, { description: $any($event.target).value })"
                        placeholder="Why it matters, how you will practise"></textarea></div>
          </div>
        }

        @if (objectivesFor(s.id, true).length) {
          <p class="small" style="margin:0"><span class="eyebrow">Objectives</span><br />
            @for (o of objectivesFor(s.id, true); track o.id; let last = $last) { {{ o.title }}@if (!last) { · } }</p>
        }

        @if (history(s).length) {
          <details class="history">
            <summary class="small">Practice log ({{ s.log.length }})</summary>
            <ul class="list" [attr.aria-label]="'Practice log for ' + s.name">
              @for (e of history(s); track e.id) {
                <li class="row entry">
                  <span class="mono small">{{ fmtDate(e.date) }}</span>
                  <span class="grow small">{{ e.note || (e.minutes ? 'Practice' : '') }}</span>
                  @if (e.minutes) { <span class="mono small">{{ fmtMin(e.minutes) }}</span> }
                  <button type="button" class="btn ghost icon sm" (click)="removeEntry(s, e.id)" [attr.aria-label]="'Remove log entry from ' + fmtDate(e.date)"><fy-icon name="close" [size]="14" /></button>
                </li>
              }
            </ul>
          </details>
        }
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
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin: 16px 0; }
    .stat { background: var(--fyr-surface); border: 1px solid var(--fyr-border); border-radius: 12px; padding: 12px 16px; display: flex; flex-direction: column; gap: 2px; }
    .stat .num { font-size: 1.375rem; font-weight: 700; }
    .filters { margin-bottom: 12px; }
    .cards { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
    .level { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; align-items: center; }
    .dots { display: flex; gap: 6px; }
    .dot { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--fyr-border); }
    .dot.on { background: var(--fyr-action); border-color: var(--fyr-action); }
    .dot.target { outline: 2px solid var(--fyr-active); outline-offset: 2px; }
    .bar { grid-column: 1 / -1; height: 6px; border-radius: 3px; background: var(--fyr-surface-2); overflow: hidden; }
    .bar span { display: block; height: 100%; background: var(--fyr-complete); }
    .log-form { align-items: flex-end; }
    .log-form .input[type=number] { width: 100px; }
    .grow { flex: 1; min-width: 160px; }
    .align-end { align-self: flex-end; }
    .history summary { cursor: pointer; }
    .entry { padding: 4px 0; flex-wrap: nowrap; }
  `],
})
export class SkillsComponent {
  private readonly store = inject(StoreService);
  private readonly learning = inject(LearningService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly fb = inject(FormBuilder);

  protected readonly levels = SKILL_LEVELS;
  protected readonly today = localToday();
  protected readonly statusFilter = signal<StatusFilter>('all');
  protected readonly categoryFilter = signal('');
  protected readonly logFor = signal<string | null>(null);
  protected readonly editing = signal<string | null>(null);
  protected logDate = localToday();
  protected logMinutes: number | null = 30;
  protected logNote = '';
  protected logObjective = '';

  protected readonly form = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    category: [''],
    level: [1 as SkillLevel],
    targetLevel: [3 as SkillLevel],
    targetDate: [''],
  });

  protected readonly skills = computed(() => {
    const rank = { active: 0, achieved: 1, paused: 2 } as const;
    return [...this.learning.skills()].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
  });
  protected readonly categories = computed(() => [...new Set(this.skills().map((s) => s.category).filter(Boolean))].sort());
  protected readonly visible = computed(() => {
    const st = this.statusFilter();
    const cat = this.categoryFilter();
    return this.skills().filter((s) => (st === 'all' || s.status === st) && (!cat || s.category === cat));
  });
  private readonly allLogs = computed(() => this.skills().flatMap((s) => s.log));
  protected readonly weekMinutes = computed(() => minutesPractised(this.allLogs(), weekStart(this.today), this.today));
  protected readonly streak = computed(() => practiceStreak(this.allLogs(), this.today));
  protected readonly atTarget = computed(() => this.skills().filter((s) => s.targetLevel > 0 && s.level >= s.targetLevel).length);

  protected label = levelLabel;
  protected progress = skillProgress;
  protected fmtMin = formatMinutes;
  protected fmtDate = (d: string | null | undefined) => formatDate(d ?? null);
  protected total(s: Skill) {
    return minutesPractised(s.log);
  }
  protected last(s: Skill) {
    return lastPractised(s.log);
  }
  protected due(s: Skill) {
    return dueState(s.targetDate, s.status === 'active', this.today);
  }
  protected history(s: Skill) {
    return [...s.log].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50);
  }
  protected objectivesFor(skillId: string, includeClosed = false) {
    return this.learning
      .objectives()
      .filter((o) => o.skillIds.includes(skillId) && (includeClosed || o.status === 'not_started' || o.status === 'in_progress'));
  }

  private run<T>(fn: () => T): T | undefined {
    try {
      return fn();
    } catch (e) {
      this.toast.error(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  }

  protected add() {
    const v = this.form.getRawValue();
    if (v.targetLevel < v.level) {
      this.toast.error('The target level should be at or above where you are now.');
      return;
    }
    const s = this.run(() => this.learning.addSkill({ ...v, targetDate: v.targetDate || null }));
    if (!s) return;
    this.form.reset({ name: '', category: v.category, level: 1, targetLevel: 3, targetDate: '' });
    if (this.statusFilter() !== 'all' && this.statusFilter() !== s.status) this.statusFilter.set('all');
    this.toast.success(`Added ${s.name}.`);
  }

  protected openLog(id: string) {
    if (this.logFor() === id) return this.logFor.set(null);
    this.logDate = localToday();
    this.logMinutes = 30;
    this.logNote = '';
    this.logObjective = '';
    this.logFor.set(id);
  }

  protected log(s: Skill) {
    const ok = this.run(() =>
      this.learning.logPractice(s.id, { date: this.logDate, minutes: Number(this.logMinutes), note: this.logNote, objectiveId: this.logObjective || null }),
    );
    if (!ok) return;
    this.logFor.set(null);
    this.toast.success(`Logged ${formatMinutes(Number(this.logMinutes))} of ${s.name}.`);
  }

  protected level(s: Skill, to: number) {
    const before = s.level;
    const r = this.run(() => this.learning.setLevel(s.id, to));
    if (!r) return;
    if (r.status === 'achieved' && s.status !== 'achieved') this.toast.success(`${s.name} reached your target: ${levelLabel(r.level)}.`);
    else this.toast.show(`${s.name}: ${levelLabel(before)} → ${levelLabel(r.level)}.`);
  }

  protected togglePause(s: Skill) {
    const status: Skill['status'] = s.status === 'paused' ? (s.targetLevel > 0 && s.level >= s.targetLevel ? 'achieved' : 'active') : 'paused';
    this.run(() => this.learning.updateSkill(s.id, { status }));
  }

  protected rename(s: Skill, name: string) {
    if (name.trim()) this.run(() => this.learning.updateSkill(s.id, { name: name.trim() }));
  }

  protected patch(s: Skill, p: Partial<Skill>) {
    this.run(() => this.learning.updateSkill(s.id, p));
  }
  protected setTarget(s: Skill, level: number) {
    if (level >= 1 && level <= 5) this.patch(s, { targetLevel: level as SkillLevel });
  }

  protected removeEntry(s: Skill, entryId: string) {
    const entry = s.log.find((e) => e.id === entryId);
    this.run(() => this.learning.removePractice(s.id, entryId));
    if (entry) {
      this.toast.show('Log entry removed.', {
        action: { label: 'Undo', run: () => this.store.update('skill', s.id, { log: [...(this.store.get('skill', s.id)?.log ?? []), entry] }) },
      });
    }
  }

  protected async remove(s: Skill) {
    const ok = await this.confirm.confirm(`Delete ${s.name}?`, 'Its practice log goes to Trash with it. Objectives keep their other skills.', {
      confirmLabel: 'Delete skill',
      danger: true,
    });
    if (!ok) return;
    this.run(() => this.learning.removeSkill(s.id));
    this.toast.show(`${s.name} moved to Trash.`, { action: { label: 'Undo', run: () => this.store.restore('skill', s.id) } });
  }
}

