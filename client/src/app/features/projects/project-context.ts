import { Injectable, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';
import { StoreService } from '../../core/data/store.service';
import type { WorkCalendar } from '../../core/domain/dates';
import { todayISO } from '../../core/domain/dates';
import { defaultSettings } from '../../core/data/defaults';

/**
 * Per-project reactive view of the store, provided by the project detail page and
 * shared with its tab routes. Everything is derived from `StoreService` signals —
 * no copies — so an edit anywhere (WBS, Gantt, task views, dashboard) shows up everywhere.
 */
@Injectable()
export class ProjectContext {
  private readonly store = inject(StoreService);
  private readonly route = inject(ActivatedRoute);

  readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id') ?? '')), {
    initialValue: this.route.snapshot.paramMap.get('id') ?? '',
  });

  readonly project = computed(() => {
    const p = this.store.get('project', this.id());
    return p && !p.deletedAt ? p : undefined;
  });
  readonly settings = computed(() => this.store.workspace()?.settings ?? defaultSettings());
  readonly calendar = computed<WorkCalendar>(() => {
    const s = this.settings();
    return { workingDays: s.workingDays, holidays: s.holidays };
  });
  readonly today = computed(() => todayISO(this.settings().timezone));

  /** All live tasks of the project (including archived; filter where needed). */
  readonly allTasks = computed(() => this.store.list('task')().filter((t) => t.projectId === this.id()));
  readonly tasks = computed(() => this.allTasks().filter((t) => !t.archivedAt));
  readonly taskById = computed(() => new Map(this.tasks().map((t) => [t.id, t])));
  readonly nodes = computed(() => this.store.list('wbs_node')().filter((n) => n.projectId === this.id()));
  readonly deps = computed(() => this.store.list('dependency')().filter((d) => d.projectId === this.id()));
  readonly requirements = computed(() =>
    this.store
      .list('requirement')()
      .filter((r) => r.projectId === this.id())
      .sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true })),
  );
  readonly links = computed(() => this.store.list('trace_link')().filter((l) => l.projectId === this.id()));
  readonly baselines = computed(() =>
    this.store
      .list('baseline')()
      .filter((b) => b.projectId === this.id())
      .sort((a, b) => a.number - b.number),
  );
  readonly imports = computed(() => this.store.list('import_source')().filter((i) => i.projectId === this.id()));
  readonly events = computed(() => this.store.list('event')().filter((e) => e.projectId === this.id()));
}
