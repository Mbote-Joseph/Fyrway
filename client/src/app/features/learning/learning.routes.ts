import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, Routes } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { RetrosComponent } from './retros.component';
import { DecisionsComponent } from './decisions.component';
import { LessonsComponent } from './lessons.component';
import { ExperimentsComponent } from './experiments.component';
import { ObjectivesComponent } from './objectives.component';
import { SkillsComponent } from './skills.component';

type Tab = 'objectives' | 'skills' | 'retros' | 'decisions' | 'lessons' | 'experiments';
const TABS: { key: Tab; label: string }[] = [
  { key: 'objectives', label: 'Objectives' },
  { key: 'skills', label: 'Skills' },
  { key: 'retros', label: 'Retrospectives' },
  { key: 'decisions', label: 'Decision log' },
  { key: 'lessons', label: 'Lessons learned' },
  { key: 'experiments', label: 'Experiments' },
];

/** Learning: personal growth (objectives, skills) and continual improvement (retrospectives, decisions, lessons, experiments). */
@Component({
  selector: 'fy-learning',
  imports: [ObjectivesComponent, SkillsComponent, RetrosComponent, DecisionsComponent, LessonsComponent, ExperimentsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="page">
    <header class="page-header">
      <div>
        <p class="eyebrow">Learning and growth</p>
        <h1>Learning</h1>
        <p class="muted" style="margin:4px 0 0;max-width:640px">Set learning objectives, build skills with deliberate practice, and improve how the work flows: capture what to repeat, decide deliberately, and turn practices into tasks and templates.</p>
      </div>
      <div class="field" style="min-width:200px">
        <label for="learn-project">Filter by project</label>
        <select id="learn-project" class="select" [value]="projectId() ?? ''" (change)="setProject($any($event.target).value)">
          <option value="">All projects</option>
          @for (p of projects(); track p.id) { <option [value]="p.id" [selected]="p.id === projectId()">{{ p.name }}</option> }
        </select>
      </div>
    </header>
    <div class="tabs" role="tablist" aria-label="Learning sections">
      @for (t of tabs; track t.key) {
        <button type="button" role="tab" [id]="'lt-' + t.key" [attr.aria-selected]="tab() === t.key" [attr.aria-controls]="'lp-' + t.key"
                (click)="setTab(t.key)">{{ t.label }}</button>
      }
    </div>
    <div role="tabpanel" [id]="'lp-' + tab()" [attr.aria-labelledby]="'lt-' + tab()">
      @switch (tab()) {
        @case ('objectives') { <fy-objectives [projectId]="projectId()" /> }
        @case ('skills') { <fy-skills /> }
        @case ('retros') { <fy-retros [projectId]="projectId()" /> }
        @case ('decisions') { <fy-decisions [projectId]="projectId()" /> }
        @case ('lessons') { <fy-lessons [projectId]="projectId()" /> }
        @case ('experiments') { <fy-experiments [projectId]="projectId()" /> }
      }
    </div>
  </div>`,
})
export class LearningPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly store = inject(StoreService);
  protected readonly tabs = TABS;
  private readonly params = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  protected readonly projectId = computed(() => this.params().get('project') || null);
  protected readonly tab = computed<Tab>(() => {
    const t = this.params().get('tab') as Tab | null;
    return t && TABS.some((x) => x.key === t) ? t : 'objectives';
  });
  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));

  protected setProject(id: string) {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { project: id || null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  protected setTab(t: Tab) {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: t }, queryParamsHandling: 'merge', replaceUrl: true });
  }
}


export const LEARNING_ROUTES: Routes = [{ path: '', title: 'Learning · Fyrway', component: LearningPage }];
