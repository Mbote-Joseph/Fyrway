import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { DONE_WINDOW_DAYS, doneSince } from '../../core/domain/productivity';
import { ClockService } from '../../core/services/clock.service';
import { defaultSettings, defaultTaskClientId, taskDefaults } from '../../core/data/defaults';
import { ClientSelectComponent, taskClientOptions } from '../../shared/ui/client-select.component';
import type { Priority, Task, TaskStatus } from '../../core/model/types';
import { StatusChipComponent } from '../../shared/ui/status-chip.component';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { PRIORITY_LABELS, STATUS_LABELS, addDaysISO, formatDue, localToday } from '../../shared/util/format';
import { TaskActionsService } from './task-actions.service';
import {
  BOARD_STATUSES,
  TaskFilter,
  TaskSortKey,
  ageDays,
  emptyFilter,
  filterTasks,
  isAging,
  reorderInColumn,
  sortTasks,
} from './task-util';
import { ComboboxComponent } from '../../shared/ui/combobox.component';
import { clientComboOptions } from '../../shared/ui/client-options';

interface CalDay {
  date: string;
  day: number;
  inMonth: boolean;
  today: boolean;
  tasks: Task[];
}

/**
 * Task list / board / calendar for one project (`projectId`) or all projects (null).
 * Every rearranging action has a non-drag alternative (status select, move left/right/up/down,
 * "Move to date"). Status changes go through TaskActionsService (WIP policy).
 */
@Component({
  selector: 'fy-task-views',
  imports: [FormsModule, RouterLink, StatusChipComponent, EmptyStateComponent, IconComponent, ClientSelectComponent, ComboboxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './task-views.component.html',
  styleUrl: './task-views.component.scss',
})
export class TaskViewsComponent {
  private readonly store = inject(StoreService);
  private readonly actions = inject(TaskActionsService);
  private readonly toast = inject(ToastService);
  private readonly clock = inject(ClockService);

  readonly projectId = input<string | null>(null);
  /** 'list' | 'board' | 'calendar' */
  readonly view = input<'list' | 'board' | 'calendar'>('list');
  /** Optional initial filter (e.g. from URL query params on /tasks). */
  readonly initialFilter = input<Partial<TaskFilter> | null>(null);
  readonly showFilters = input(true);

  protected readonly statuses = BOARD_STATUSES;
  protected readonly allStatuses: TaskStatus[] = [...BOARD_STATUSES, 'cancelled'];
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly priorityLabels = PRIORITY_LABELS;
  protected readonly priorities: Priority[] = ['urgent', 'high', 'medium', 'low'];
  protected readonly today = localToday();

  protected readonly filter = linkedSignal<TaskFilter>(() => ({ ...emptyFilter(), ...(this.initialFilter() ?? {}) }));
  protected readonly sortKey = signal<TaskSortKey>('due');
  protected readonly sortDir = signal<1 | -1>(1);
  protected newTitle = '';
  protected newDue = '';
  protected newPriority: Task['priority'] = 'medium';
  /** Client for the add row: defaults to the project's default client (else "Me" for own-work projects). */
  protected readonly newClient = linkedSignal(() => defaultTaskClientId(this.store.get('project', this.projectId()), this.store.activeWorkspaceId()) ?? '');

  private readonly settings = computed(() => this.store.workspace()?.settings ?? defaultSettings());
  protected readonly projects = computed(() => this.store.list('project')().sort((a, b) => a.name.localeCompare(b.name)));
  private readonly projectMap = computed(() => new Map(this.projects().map((p) => [p.id, p])));
  protected readonly clients = computed(() => taskClientOptions(this.store.list('client')()));
  protected readonly clientOpts = computed(() => clientComboOptions(this.clients(), { currentId: this.filter().clientId }));
  private readonly clientMap = computed(() => new Map(this.store.list('client')().map((c) => [c.id, c])));

  protected readonly scoped = computed(() => {
    const pid = this.projectId();
    return this.store.list('task')().filter((t) => !pid || t.projectId === pid);
  });
  protected readonly assignees = computed(() => [...new Set(this.scoped().map((t) => t.assignee).filter((a): a is string => !!a))].sort());
  protected readonly tags = computed(() => [...new Set(this.scoped().flatMap((t) => t.tags))].sort());
  protected readonly filtered = computed(() => filterTasks(this.scoped(), this.filter()));
  /** Completed tasks in the list and board: days back, or '' for all. Searches and report links look at everything. */
  protected readonly doneDays = signal(String(DONE_WINDOW_DAYS));
  private readonly doneFrom = computed(() => {
    const f = this.filter();
    const n = Number(this.doneDays());
    return n && !f.ids && !f.q.trim() ? addDaysISO(this.clock.today(), 1 - n) : null;
  });
  protected readonly shown = computed(() => {
    const from = this.doneFrom();
    return from ? this.filtered().filter((t) => t.status !== 'done' || doneSince(t, from)) : this.filtered();
  });
  protected readonly olderDone = computed(() => this.filtered().length - this.shown().length);
  protected readonly sorted = computed(() =>
    sortTasks(this.shown(), this.sortKey(), this.sortDir(), (id) => this.projectMap().get(id)?.name ?? '', (id) => this.clientName(id)),
  );
  protected readonly hasFilter = computed(() => {
    const f = this.filter();
    return !!(f.q || f.status || f.priority || f.projectId || f.clientId || f.assignee || f.tag || f.workType || f.blocked || f.ids);
  });

  protected readonly columns = computed(() => {
    const by = new Map<TaskStatus, Task[]>(BOARD_STATUSES.map((s) => [s, []]));
    for (const t of this.shown()) by.get(t.status)?.push(t);
    for (const list of by.values()) list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const limits = this.settings().statusWipLimits;
    return BOARD_STATUSES.map((s) => ({ status: s, tasks: by.get(s) ?? [], limit: limits[s] ?? 0 }));
  });

  // ---------------------------------------------------------------- calendar
  protected readonly month = signal(localToday().slice(0, 7));
  protected readonly weekStart = signal(mondayOf(localToday()));
  private readonly byDue = computed(() => {
    const m = new Map<string, Task[]>();
    for (const t of this.filtered()) {
      if (!t.dueDate) continue;
      const l = m.get(t.dueDate) ?? [];
      l.push(t);
      m.set(t.dueDate, l);
    }
    return m;
  });
  protected readonly monthLabel = computed(() => {
    const [y, m] = this.month().split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  });
  protected readonly calDays = computed<CalDay[]>(() => {
    const first = `${this.month()}-01`;
    const start = mondayOf(first);
    const by = this.byDue();
    const out: CalDay[] = [];
    for (let i = 0; i < 42; i++) {
      const date = addDaysISO(start, i);
      if (i >= 35 && date.slice(0, 7) !== this.month()) break;
      out.push({ date, day: Number(date.slice(8)), inMonth: date.slice(0, 7) === this.month(), today: date === this.today, tasks: by.get(date) ?? [] });
    }
    return out;
  });
  protected readonly weekDays = computed(() => {
    const by = this.byDue();
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDaysISO(this.weekStart(), i);
      return { date, label: formatDue(date, null, this.today), tasks: by.get(date) ?? [] };
    });
  });
  protected readonly undated = computed(() => this.filtered().filter((t) => !t.dueDate && t.status !== 'done' && t.status !== 'cancelled'));

  // ---------------------------------------------------------------- helpers
  protected projectName(id: string) {
    return this.projectMap().get(id)?.name ?? 'Unknown project';
  }
  protected clientName(id: string | null | undefined) {
    return (id && this.clientMap().get(id)?.name) || 'No client';
  }
  protected due(t: Task) {
    return formatDue(t.dueDate, t.dueTime, this.today);
  }
  protected aging(t: Task) {
    return isAging(t, this.today, this.settings().agingThresholdDays);
  }
  protected age(t: Task) {
    return ageDays(t, this.today);
  }

  protected setFilter<K extends keyof TaskFilter>(key: K, value: TaskFilter[K]) {
    this.filter.update((f) => ({ ...f, [key]: value }));
  }
  protected clearFilters() {
    this.filter.set(emptyFilter());
  }
  protected sortBy(key: TaskSortKey) {
    if (this.sortKey() === key) this.sortDir.update((d) => (d === 1 ? -1 : 1));
    else {
      this.sortKey.set(key);
      this.sortDir.set(1);
    }
  }
  protected ariaSort(key: TaskSortKey) {
    return this.sortKey() === key ? (this.sortDir() === 1 ? 'ascending' : 'descending') : 'none';
  }

  protected addTask() {
    const pid = this.projectId();
    const title = this.newTitle.trim();
    if (!pid || !title || !this.newClient()) return;
    this.store.create('task', {
      ...taskDefaults(pid, this.newClient()), title, dueDate: this.newDue || null, priority: this.newPriority,
      status: this.view() === 'board' ? 'backlog' : 'ready',
    });
    this.newTitle = '';
    this.newDue = '';
    this.newPriority = 'medium';
    this.toast.success('Task added.');
  }

  protected setStatus(t: Task, to: string) {
    void this.actions.setStatus(t, to as TaskStatus);
  }

  protected move(t: Task, delta: -1 | 1) {
    const i = BOARD_STATUSES.indexOf(t.status);
    const to = BOARD_STATUSES[i + delta];
    if (i < 0 || !to) return;
    void this.actions.setStatus(t, to, { order: Date.now() });
  }

  protected reorder(t: Task, delta: -1 | 1) {
    const col = this.columns().find((c) => c.status === t.status)?.tasks ?? [];
    const patches = reorderInColumn(col, t.id, delta);
    if (!patches.length) return;
    this.store.transaction(() => {
      for (const p of patches) this.store.update('task', p.id, { order: p.order });
    });
  }

  protected toggleDone(t: Task) {
    if (t.status === 'done') void this.actions.setStatus(t, 'ready');
    else void this.actions.markDone(t);
  }

  // drag and drop (optional enhancement; buttons above are the accessible path)
  private dragId: string | null = null;
  protected onDragStart(e: DragEvent, t: Task) {
    this.dragId = t.id;
    e.dataTransfer?.setData('text/plain', t.id);
  }
  protected onDrop(e: DragEvent, status: TaskStatus) {
    e.preventDefault();
    const id = this.dragId ?? e.dataTransfer?.getData('text/plain');
    this.dragId = null;
    const t = id ? this.store.get('task', id) : undefined;
    if (t && t.status !== status) void this.actions.setStatus(t, status, { order: Date.now() });
  }

  // calendar
  protected shiftMonth(n: number) {
    const [y, m] = this.month().split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    this.month.set(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  protected shiftWeek(n: number) {
    this.weekStart.update((w) => addDaysISO(w, 7 * n));
  }
  protected goToday() {
    this.month.set(this.today.slice(0, 7));
    this.weekStart.set(mondayOf(this.today));
  }
  protected moveToDate(t: Task, date: string) {
    if (!date || date === t.dueDate) return;
    const prev = { startDate: t.startDate ?? null, dueDate: t.dueDate ?? null };
    let startDate = t.startDate ?? null;
    if (t.startDate && t.dueDate) {
      const span = Math.round((Date.parse(t.dueDate) - Date.parse(t.startDate)) / 86_400_000);
      startDate = addDaysISO(date, -span);
    }
    this.store.update('task', t.id, { dueDate: date, startDate });
    this.toast.success(`Moved “${t.title}” to ${formatDue(date, null, this.today)}.`, {
      label: 'Undo',
      run: () => this.store.update('task', t.id, prev),
    });
  }
}

function mondayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  return addDaysISO(date, -((wd + 6) % 7));
}
