import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../../core/data/store.service';
import { PLATFORM } from '../../../core/platform/platform';
import type { Baseline, Dependency, DependencyType, ISODate, ScheduleConstraint, Task, WbsNode } from '../../../core/model/types';
import {
  DEPENDENCY_LABELS,
  DEPENDENCY_TYPES,
  RescheduleChange,
  TaskSchedule,
  dependencyLabel,
  proposeReschedule,
  rescheduleToPatches,
  scheduleProject,
  validateDependency,
} from '../../../core/domain/schedule';
import { addDays, addWorkingDays, diffDays, fromDayNumber, toDayNumber, workingDaysBetween } from '../../../core/domain/dates';
import { toCsv } from '../../../core/domain/csv';
import { allWbsIds, buildWbsTree, flattenWbs } from '../../../core/domain/wbs';
import { ganttPdf } from '../../../core/domain/export';
import { captureBaseline, compareToBaseline, summarizeBaseline } from '../../../core/domain/baseline';
import { ToastService } from '../../../shared/ui/toast.service';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { formatDate } from '../../../shared/util/format';
import { ProjectContext } from '../project-context';
import { slug } from '../project-ui';

type Zoom = 'day' | 'week' | 'month';
const PX: Record<Zoom, number> = { day: 32, week: 12, month: 4 };
const ROW_H = 36;
const LABEL_W = globalThis.matchMedia?.('(max-width: 600px)').matches ? 170 : 280;
const OVERSCAN = 8;

interface Row {
  key: string;
  kind: 'group' | 'task';
  depth: number;
  code: string;
  title: string;
  task?: Task;
  node?: WbsNode;
  /** Displayed range (current dates, else computed early dates). */
  start: ISODate | null;
  finish: ISODate | null;
  computed: boolean;
  milestone: boolean;
  progress: number;
}

/**
 * Gantt chart built from the project's tasks + dependency records via `scheduleProject`.
 * Rows are virtualized (only the visible window is rendered) so 1,000+ tasks stay smooth.
 */
@Component({
  selector: 'fy-project-gantt',
  imports: [FormsModule, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './gantt.tab.html',
  styleUrl: './gantt.tab.scss',
})
export class ProjectGanttTab {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  protected readonly ctx = inject(ProjectContext);
  protected readonly formatDate = formatDate;
  protected readonly depTypes = DEPENDENCY_TYPES;
  protected readonly depLabels = DEPENDENCY_LABELS;
  protected readonly ROW_H = ROW_H;
  protected readonly LABEL_W = LABEL_W;

  protected readonly zoom = signal<Zoom>('week');
  protected readonly tableView = signal(false);
  protected readonly baselineId = signal<string>('');
  protected readonly showConflicts = signal(false);

  private readonly scroller = viewChild<ElementRef<HTMLDivElement>>('scroller');
  private readonly editDlg = viewChild<ElementRef<HTMLDialogElement>>('editDlg');
  private readonly reschedDlg = viewChild<ElementRef<HTMLDialogElement>>('reschedDlg');
  private readonly scrollTop = signal(0);
  private readonly viewportH = signal(600);

  // ------------------------------------------------------------------ schedule

  protected readonly schedule = computed(() => {
    const tasks = this.ctx.tasks();
    const p = this.ctx.project();
    const today = this.ctx.today();
    const dated = tasks.flatMap((t) => [t.startDate, t.dueDate]).filter((d): d is string => !!d);
    const earliest = [p?.plannedStart, ...dated].filter((d): d is string => !!d).sort()[0];
    return scheduleProject(tasks, this.ctx.deps(), this.ctx.calendar(), {
      projectStart: earliest ?? today,
      today,
      deadline: p?.plannedEnd ?? null,
    });
  });

  protected readonly rows = computed<Row[]>(() => {
    const sched = this.schedule().byId;
    const tree = buildWbsTree(this.ctx.id(), this.ctx.nodes(), this.ctx.tasks());
    const out: Row[] = [];
    for (const { node: n, depth } of flattenWbs(tree, allWbsIds(tree))) {
      if (n.kind === 'task') {
        const t = n.ref as Task;
        const s = sched[t.id] as TaskSchedule | undefined;
        const start = t.startDate ?? (t.milestone ? t.dueDate : null) ?? s?.earlyStart ?? null;
        const finish = t.dueDate ?? s?.earlyFinish ?? start;
        out.push({
          key: t.id,
          kind: 'task',
          depth,
          code: n.code,
          title: t.title,
          task: t,
          start,
          finish,
          computed: !t.startDate && !t.dueDate,
          milestone: t.milestone,
          progress: n.progress,
        });
      } else {
        const node = n.ref as WbsNode;
        out.push({
          key: n.id,
          kind: 'group',
          depth,
          code: n.code,
          title: n.title,
          node,
          start: n.start ?? null,
          finish: n.finish ?? null,
          computed: false,
          milestone: node.milestone && !!node.milestoneDate,
          progress: n.progress,
        });
      }
    }
    return out;
  });
  protected readonly taskRows = computed(() => this.rows().filter((r) => r.kind === 'task'));
  private readonly rowIndex = computed(() => new Map(this.rows().map((r, i) => [r.key, i])));

  // ------------------------------------------------------------------ time axis

  protected readonly range = computed(() => {
    const dates: string[] = [this.ctx.today()];
    for (const r of this.rows()) {
      if (r.start) dates.push(r.start);
      if (r.finish) dates.push(r.finish);
      if (r.node?.milestoneDate) dates.push(r.node.milestoneDate);
    }
    const b = this.baseline();
    if (b) for (const e of b.entries) for (const d of [e.start, e.finish]) if (d) dates.push(d);
    dates.sort();
    const z = this.zoom();
    const pad = z === 'day' ? 3 : z === 'week' ? 7 : 30;
    const from = toDayNumber(addDays(dates[0] as string, -pad));
    const to = toDayNumber(addDays(dates[dates.length - 1] as string, pad * 2));
    return { from, to, days: to - from + 1 };
  });
  protected readonly px = computed(() => PX[this.zoom()]);
  protected readonly chartW = computed(() => this.range().days * this.px());
  protected readonly totalH = computed(() => this.rows().length * ROW_H);

  protected x(d: ISODate): number {
    return (toDayNumber(d) - this.range().from) * this.px();
  }
  protected barW(r: { start: ISODate | null; finish: ISODate | null }): number {
    if (!r.start || !r.finish) return 0;
    return Math.max(this.px(), (toDayNumber(r.finish) - toDayNumber(r.start) + 1) * this.px());
  }

  protected readonly ticks = computed(() => {
    const { from, to } = this.range();
    const z = this.zoom();
    const out: { x: number; label: string; major: boolean }[] = [];
    const px = this.px();
    for (let n = from; n <= to; n++) {
      const d = fromDayNumber(n);
      const [, m, day] = d.split('-').map(Number) as [number, number, number];
      const wd = new Date(n * 86_400_000).getUTCDay();
      const x = (n - from) * px;
      if (z === 'day') out.push({ x, label: String(day), major: wd === 1 });
      else if (z === 'week' && wd === 1) out.push({ x, label: shortDate(d), major: day <= 7 });
      else if (z === 'month' && day === 1) out.push({ x, label: MONTHS[m - 1] + ' ' + d.slice(2, 4), major: m === 1 });
    }
    return out;
  });
  protected readonly todayX = computed(() => this.x(this.ctx.today()));
  protected readonly weekendBands = computed(() => {
    if (this.zoom() !== 'day') return [];
    const { from, to } = this.range();
    const cal = this.ctx.calendar();
    const out: number[] = [];
    for (let n = from; n <= to; n++) {
      const d = fromDayNumber(n);
      const wd = new Date(n * 86_400_000).getUTCDay();
      if ((cal.workingDays.length && !cal.workingDays.includes(wd)) || cal.holidays.includes(d)) out.push((n - from) * PX.day);
    }
    return out;
  });

  // ------------------------------------------------------------------ virtualization

  protected readonly window = computed(() => {
    const rows = this.rows();
    const first = Math.max(0, Math.floor(this.scrollTop() / ROW_H) - OVERSCAN);
    const last = Math.min(rows.length, Math.ceil((this.scrollTop() + this.viewportH()) / ROW_H) + OVERSCAN);
    return rows.slice(first, last).map((r, i) => ({ r, i: first + i }));
  });

  protected onScroll(e: Event) {
    const el = e.target as HTMLDivElement;
    this.scrollTop.set(el.scrollTop);
    this.viewportH.set(el.clientHeight);
  }

  /** SVG arrows for dependencies touching the visible window. */
  protected readonly arrows = computed(() => {
    const idx = this.rowIndex();
    const rows = this.rows();
    const first = Math.floor(this.scrollTop() / ROW_H) - OVERSCAN;
    const last = Math.ceil((this.scrollTop() + this.viewportH()) / ROW_H) + OVERSCAN;
    const out: { id: string; d: string; critical: boolean }[] = [];
    const crit = this.criticalSet();
    for (const dep of this.ctx.deps()) {
      const a = idx.get(dep.predecessorId);
      const b = idx.get(dep.successorId);
      if (a == null || b == null) continue;
      if (Math.max(a, b) < first || Math.min(a, b) > last) continue;
      const pa = rows[a] as Row;
      const pb = rows[b] as Row;
      if (!pa.start || !pb.start) continue;
      const fromEnd = dep.type === 'FS' || dep.type === 'FF';
      const toEnd = dep.type === 'FF' || dep.type === 'SF';
      const x1 = fromEnd ? this.x(pa.start) + this.barW(pa) : this.x(pa.start);
      const x2 = toEnd ? this.x(pb.start) + this.barW(pb) : this.x(pb.start);
      const y1 = a * ROW_H + ROW_H / 2;
      const y2 = b * ROW_H + ROW_H / 2;
      const bend = fromEnd ? x1 + 8 : x1 - 8;
      const ent = toEnd ? x2 + 8 : x2 - 8;
      const ym = y1 + (y2 > y1 ? ROW_H / 2 : -ROW_H / 2);
      const d = `M${x1},${y1} H${bend} V${ym} H${ent} V${y2} H${x2}`;
      out.push({ id: dep.id, d, critical: crit.has(dep.predecessorId) && crit.has(dep.successorId) });
    }
    return out;
  });

  // ------------------------------------------------------------------ derived

  protected readonly criticalSet = computed(() =>
    this.schedule().sufficient ? new Set(this.schedule().criticalPath) : new Set<string>(),
  );
  protected readonly baseline = computed<Baseline | undefined>(() =>
    this.ctx.baselines().find((b) => b.id === this.baselineId()),
  );
  protected readonly baselineMap = computed(() => new Map((this.baseline()?.entries ?? []).map((e) => [e.taskId, e])));
  protected readonly predLabels = computed(() => {
    const byId = this.ctx.taskById();
    const codes = new Map(this.taskRows().map((r) => [r.key, r.code]));
    const m = new Map<string, string>();
    for (const d of this.ctx.deps()) {
      if (!byId.has(d.predecessorId)) continue;
      const s = `${codes.get(d.predecessorId) ?? '?'} ${dependencyLabel(d)}`;
      m.set(d.successorId, m.has(d.successorId) ? `${m.get(d.successorId)}, ${s}` : s);
    }
    return m;
  });
  protected readonly conflicts = computed(() => {
    const byId = this.ctx.taskById();
    return this.schedule().conflicts.map((c) => ({ ...c, title: byId.get(c.taskId)?.title ?? '' }));
  });

  protected barClass(r: Row): string {
    const t = r.task;
    const cls = ['bar'];
    if (t?.commitment === 'committed') cls.push('committed');
    else cls.push('tentative');
    if (r.computed) cls.push('computed');
    if (t && this.criticalSet().has(t.id)) cls.push('critical');
    if (t?.status === 'done') cls.push('done');
    return cls.join(' ');
  }
  protected barLabel(r: Row): string {
    const t = r.task as Task;
    const parts = [
      t.title,
      r.milestone ? `milestone ${formatDate(r.finish)}` : `${formatDate(r.start)} to ${formatDate(r.finish)}`,
      t.commitment === 'committed' ? 'committed' : 'tentative',
      `${r.progress}% complete`,
    ];
    if (r.computed) parts.push('dates computed from schedule');
    if (this.criticalSet().has(t.id)) parts.push('on the critical path');
    return parts.join(', ');
  }

  // ------------------------------------------------------------------ edit panel

  protected readonly editing = signal<Task | null>(null);
  protected readonly editTask = computed(() => {
    const e = this.editing();
    return e ? this.ctx.taskById().get(e.id) ?? null : null;
  });
  protected form = {
    startDate: '',
    dueDate: '',
    durationDays: null as number | null,
    constraint: 'asap' as ScheduleConstraint,
    constraintDate: '',
    commitment: 'tentative' as Task['commitment'],
    milestone: false,
  };
  protected depForm = { dir: 'pred' as 'pred' | 'succ', otherId: '', type: 'FS' as DependencyType, lag: 0 };
  protected readonly depError = signal<string | null>(null);
  protected readonly editLinks = computed(() => {
    const t = this.editTask();
    if (!t) return { predecessors: [], successors: [] };
    const byId = this.ctx.taskById();
    const deps = this.ctx.deps();
    const map = (d: Dependency, other: string) => ({ id: d.id, dep: d, title: byId.get(other)?.title ?? 'Deleted task', label: dependencyLabel(d) });
    return {
      predecessors: deps.filter((d) => d.successorId === t.id).map((d) => map(d, d.predecessorId)),
      successors: deps.filter((d) => d.predecessorId === t.id).map((d) => map(d, d.successorId)),
    };
  });
  protected readonly otherTasks = computed(() => {
    const t = this.editTask();
    return this.taskRows().filter((r) => r.key !== t?.id);
  });

  protected open(t: Task) {
    this.editing.set(t);
    this.form = {
      startDate: t.startDate ?? '',
      dueDate: t.dueDate ?? '',
      durationDays: t.durationDays ?? null,
      constraint: t.constraint,
      constraintDate: t.constraintDate ?? '',
      commitment: t.commitment,
      milestone: t.milestone,
    };
    this.depForm = { dir: 'pred', otherId: '', type: 'FS', lag: 0 };
    this.depError.set(null);
    this.editDlg()?.nativeElement.showModal();
  }
  protected close() {
    this.editDlg()?.nativeElement.close();
    this.editing.set(null);
  }
  protected durationChanged() {
    const d = this.form.durationDays;
    if (this.form.startDate && d != null && d >= 1) {
      this.form.dueDate = addWorkingDays(this.form.startDate, d - 1, this.ctx.calendar());
    }
  }
  protected datesChanged() {
    if (this.form.startDate && this.form.dueDate && this.form.dueDate >= this.form.startDate) {
      this.form.durationDays = workingDaysBetween(this.form.startDate, this.form.dueDate, this.ctx.calendar());
    }
  }
  protected readonly dateError = signal<string | null>(null);
  protected saveDates() {
    const t = this.editTask();
    if (!t) return;
    const f = this.form;
    if (f.startDate && f.dueDate && f.dueDate < f.startDate) {
      this.dateError.set('The due date is before the start date.');
      return;
    }
    if ((f.constraint === 'start_no_earlier_than' || f.constraint === 'finish_no_later_than') && !f.constraintDate) {
      this.dateError.set('Pick a constraint date for this constraint type.');
      return;
    }
    this.dateError.set(null);
    this.store.update('task', t.id, {
      startDate: f.startDate || null,
      dueDate: f.dueDate || null,
      durationDays: f.durationDays != null && f.durationDays >= 0 ? Math.round(f.durationDays) : null,
      constraint: f.constraint,
      constraintDate: f.constraint === 'asap' ? null : f.constraintDate || null,
      commitment: f.commitment,
      milestone: f.milestone,
    });
    this.toast.success(`Dates saved for “${t.title}”.`);
    this.close();
  }

  protected addDep() {
    const t = this.editTask();
    const f = this.depForm;
    if (!t || !f.otherId) return;
    const dep = {
      predecessorId: f.dir === 'pred' ? f.otherId : t.id,
      successorId: f.dir === 'pred' ? t.id : f.otherId,
      type: f.type,
      lagDays: Math.trunc(Number(f.lag) || 0),
    };
    const v = validateDependency(dep, this.store.list('task')(), this.ctx.deps());
    if (!v.ok) {
      this.depError.set(v.error);
      return;
    }
    this.depError.set(null);
    this.store.create('dependency', { projectId: this.ctx.id(), ...dep });
    this.depForm = { ...f, otherId: '', lag: 0 };
    this.toast.success('Dependency added.');
  }
  /** Edit type/lag of an existing link, validated against the others (the link itself is excluded from duplicates). */
  protected editDep(d: Dependency, patch: { type?: DependencyType; lagDays?: number | string }, ev: Event) {
    const next = { ...d, type: patch.type ?? d.type, lagDays: patch.lagDays !== undefined ? Number(patch.lagDays) : d.lagDays };
    if (next.type === d.type && next.lagDays === d.lagDays) return;
    const v = validateDependency({ ...next, id: d.id }, this.store.list('task')(), this.ctx.deps());
    if (!v.ok) {
      this.depError.set(v.error);
      (ev.target as HTMLInputElement | HTMLSelectElement).value = String(patch.type !== undefined ? d.type : d.lagDays);
      return;
    }
    this.depError.set(null);
    this.store.update('dependency', d.id, { type: next.type, lagDays: next.lagDays });
    this.toast.success(`Dependency updated to ${dependencyLabel(next)}.`);
  }
  protected removeDep(id: string) {
    this.store.remove('dependency', id);
    this.toast.success('Dependency removed.', { label: 'Undo', run: () => this.store.restore('dependency', id) });
  }

  // ------------------------------------------------------------------ bulk reschedule

  protected readonly proposal = signal<RescheduleChange[]>([]);
  protected readonly applicable = computed(() => this.proposal().filter((c) => !c.blocked));
  protected readonly blockedChanges = computed(() => this.proposal().filter((c) => c.blocked));
  protected propose() {
    this.proposal.set(proposeReschedule(this.ctx.tasks(), this.ctx.deps(), this.ctx.calendar(), { today: this.ctx.today() }));
    this.reschedDlg()?.nativeElement.showModal();
  }
  protected applyReschedule() {
    const patches = rescheduleToPatches(this.proposal());
    this.store.transaction(() => {
      for (const p of patches) this.store.update('task', p.taskId, p.patch);
    });
    this.reschedDlg()?.nativeElement.close();
    this.toast.success(`Rescheduled ${patches.length} ${patches.length === 1 ? 'task' : 'tasks'}.`);
  }
  protected closeResched() {
    this.reschedDlg()?.nativeElement.close();
  }

  // ------------------------------------------------------------------ baselines

  protected readonly compareOpen = signal(false);
  protected readonly comparison = computed(() => {
    const b = this.baseline();
    if (!b) return null;
    const rows = compareToBaseline(b, this.ctx.tasks(), this.schedule()).filter((r) => r.status !== 'unchanged');
    return {
      summary: summarizeBaseline(compareToBaseline(b, this.ctx.tasks(), this.schedule())).text,
      rows: rows.map((r) => ({
        taskId: r.taskId,
        title: r.title,
        change: r.status,
        changeLabel: CHANGE_LABEL[r.status],
        baselineFinish: r.baseline?.finish ?? null,
        currentFinish: r.current?.finish ?? null,
        finishDelta: r.finishDelta,
        startDelta: r.startDelta,
      })),
    };
  });
  protected capture() {
    const p = this.ctx.project();
    if (!p) return;
    const number = this.ctx.baselines().reduce((m, b) => Math.max(m, b.number), 0) + 1;
    const entries = captureBaseline(this.ctx.tasks(), this.schedule());
    const rec = this.store.transaction(() => {
      const b = this.store.create('baseline', {
        projectId: p.id,
        number,
        name: `Baseline ${number} · ${formatDate(this.ctx.today())}`,
        capturedAt: new Date().toISOString(),
        entries,
      });
      this.store.logEvent('baseline', b.id, 'baseline_captured', { projectId: p.id, message: b.name });
      return b;
    });
    this.baselineId.set(rec.id);
    this.toast.success(`Baseline ${rec.number} captured with ${entries.length} tasks.`);
  }

  // ------------------------------------------------------------------ exports

  protected tableRows = computed(() => {
    const sched = this.schedule().byId;
    const crit = this.criticalSet();
    const preds = this.predLabels();
    return this.taskRows().map((r) => {
      const t = r.task as Task;
      const s = sched[t.id] as TaskSchedule | undefined;
      return {
        id: t.id,
        code: r.code,
        title: t.title,
        start: r.start,
        finish: r.finish,
        duration: s?.durationDays ?? null,
        float: s ? s.totalFloat : null,
        critical: crit.has(t.id),
        preds: preds.get(t.id) ?? '',
        commitment: t.commitment,
        task: t,
      };
    });
  });

  protected async exportCsv() {
    const csv = toCsv(
      ['Code', 'Task', 'Start', 'Finish', 'Duration (working days)', 'Total float', 'Critical', 'Commitment', 'Predecessors'],
      this.tableRows().map((r) => [r.code, r.title, r.start ?? '', r.finish ?? '', r.duration ?? '', r.float ?? '', r.critical ? 'yes' : 'no', r.commitment, r.preds]),
    );
    await this.platform.files.save(`${slug(this.ctx.project()?.name)}-gantt.csv`, 'text/csv', csv);
    this.toast.success('Gantt CSV exported.');
  }
  protected async exportPdf() {
    const p = this.ctx.project();
    if (!p) return;
    const base = this.baselineMap();
    const range = this.range();
    const bytes = ganttPdf({
      title: `${p.name} — schedule`,
      subtitle: `Generated ${formatDate(this.ctx.today())}. ${this.schedule().sufficient ? 'Critical path highlighted.' : 'Critical path not available.'}`,
      rows: this.tableRows().map((r) => ({
        code: r.code,
        title: r.title,
        start: r.start,
        finish: r.finish,
        progress: r.task.status === 'done' ? 100 : r.task.progress,
        critical: r.critical,
        milestone: r.task.milestone,
        baselineStart: base.get(r.id)?.start ?? null,
        baselineFinish: base.get(r.id)?.finish ?? null,
      })),
      from: fromDayNumber(range.from),
      to: fromDayNumber(range.to),
      today: this.ctx.today(),
    });
    await this.platform.files.save(`${slug(p.name)}-gantt.pdf`, 'application/pdf', bytes);
    this.toast.success('Gantt PDF exported.');
  }

  protected scrollToToday() {
    const el = this.scroller()?.nativeElement;
    if (el) el.scrollLeft = Math.max(0, this.todayX() - 200);
  }

  protected delta(a: ISODate | null | undefined, b: ISODate | null | undefined) {
    return a && b ? diffDays(a, b) : null;
  }
}

const CHANGE_LABEL = { unchanged: 'Unchanged', slipped: 'Slipped', pulled_in: 'Pulled in', added: 'Added', removed: 'Removed' } as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function shortDate(d: ISODate) {
  const [, m, day] = d.split('-').map(Number) as [number, number, number];
  return `${day} ${MONTHS[m - 1]}`;
}
