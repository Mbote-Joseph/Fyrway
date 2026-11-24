import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { PROJECT_TYPE_LABELS } from '../../core/data/defaults';
import type { ProjectType, Task } from '../../core/model/types';
import { computeFlowMetrics, detectConstraints } from '../../core/domain/flow';
import { addDays, todayISO } from '../../core/domain/dates';
import { STATUS_LABELS, formatMinutes } from '../../shared/util/format';
import { BarChartComponent, VIZ, type ChartSeries } from './bar-chart.component';
import { RowChartComponent, type ChartRow } from './row-chart.component';
import { ReportCsvService } from './report-csv.service';
import { WINDOW_OPTIONS, fmtDays, hours, taskLinkParams, trendBuckets } from './report-utils';

@Component({
  selector: 'fy-flow-report',
  imports: [FormsModule, RouterLink, BarChartComponent, RowChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './flow-report.page.html',
  styleUrl: './reports.scss',
})
export class FlowReportPage {
  private readonly store = inject(StoreService);
  private readonly csv = inject(ReportCsvService);

  protected readonly windows = WINDOW_OPTIONS;
  protected readonly typeLabels = PROJECT_TYPE_LABELS;
  protected readonly types = Object.keys(PROJECT_TYPE_LABELS) as ProjectType[];
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly fmtDays = fmtDays;
  protected readonly fmtMin = formatMinutes;
  protected readonly link = taskLinkParams;

  protected readonly days = signal<number>(14);
  protected readonly projectId = signal<string>('');
  protected readonly type = signal<string>('');

  protected readonly projects = computed(() =>
    [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)),
  );
  private readonly settings = computed(() => this.store.workspace()?.settings);
  private readonly tz = computed(() => this.settings()?.timezone || 'UTC');

  protected readonly tasks = computed<Task[]>(() => {
    const pid = this.projectId();
    const type = this.type();
    const projType = new Map(this.store.list('project')().map((p) => [p.id, p.type]));
    return this.store
      .list('task')()
      .filter((t) => (!pid || t.projectId === pid) && (!type || projType.get(t.projectId) === type));
  });

  private readonly taskById = computed(() => new Map(this.store.list('task')().map((t) => [t.id, t])));
  protected title(id: string): string {
    return this.taskById().get(id)?.title ?? 'Deleted task';
  }

  private readonly today = computed(() => todayISO(this.tz()));

  protected readonly metrics = computed(() => {
    const today = this.today();
    return computeFlowMetrics({
      events: this.store.list('event')(),
      tasks: this.tasks(),
      timeEntries: this.store.list('time_entry')(),
      from: addDays(today, -(this.days() - 1)),
      to: today,
      now: new Date().toISOString(),
      timezone: this.tz(),
      agingThresholdDays: this.settings()?.agingThresholdDays ?? 7,
    });
  });

  protected readonly constraints = computed(() => {
    const s = this.settings();
    if (!s) return [];
    return detectConstraints({
      tasks: this.tasks(),
      settings: s,
      events: this.store.list('event')(),
      deps: this.store.list('dependency')(),
      now: new Date().toISOString(),
    });
  });

  /** Throughput trend: re-runs the same domain metric for each sub-window. */
  protected readonly trend = computed(() => {
    const buckets = trendBuckets(this.today(), this.days());
    const events = this.store.list('event')();
    const tasks = this.tasks();
    const now = new Date().toISOString();
    const values = buckets.map(
      (b) => computeFlowMetrics({ events, tasks, from: b.from, to: b.to, now, timezone: this.tz() }).throughput.count,
    );
    return {
      categories: buckets.map((b) => b.label),
      series: [{ name: 'Completed items', color: VIZ.ember, values }] as ChartSeries[],
    };
  });

  protected readonly cycleRows = computed<ChartRow[]>(() =>
    [...this.metrics().cycleTime.items]
      .sort((a, b) => b.days - a.days)
      .map((i) => ({
        id: i.taskId,
        label: this.title(i.taskId),
        value: i.days,
        // Days are rounded to a tenth, so 0 means under about an hour.
        text: i.days === 0 ? '<0.1 days' : `${i.days} ${i.days === 1 ? 'day' : 'days'}`,
        link: ['/tasks'],
        queryParams: taskLinkParams([i.taskId]),
      })),
  );

  protected readonly pvuChart = computed(() => {
    const p = this.metrics().plannedVsUnplanned;
    return {
      categories: ['Planned', 'Unplanned'],
      series: [
        { name: 'Items', color: VIZ.active, values: [p.planned.count, p.unplanned.count] },
        { name: 'Estimated hours', color: VIZ.glow, values: [hours(p.planned.estimateMinutes), hours(p.unplanned.estimateMinutes)] },
        { name: 'Logged hours', color: VIZ.ember, values: [hours(p.planned.actualMinutes), hours(p.unplanned.actualMinutes)] },
      ] as ChartSeries[],
    };
  });

  protected statusOf(id: string): string {
    const t = this.taskById().get(id);
    return t ? STATUS_LABELS[t.status] : '';
  }

  protected hrs(min: number): string {
    return `${hours(min)} h`;
  }

  protected exportSummary() {
    const m = this.metrics();
    const pvu = m.plannedVsUnplanned;
    void this.csv.save(`flow-summary-${this.days()}d.csv`, ['Metric', 'Value', 'Detail', 'Items'], [
      ['Current WIP', m.wip.count, `In progress ${m.wip.byStatus.in_progress}; in review ${m.wip.byStatus.in_review}`, m.wip.taskIds.length],
      ['Throughput', m.throughput.count, `${m.throughput.perWeek} per week`, m.throughput.taskIds.length],
      ['Lead time median (days)', m.leadTime.medianDays, `p85 ${m.leadTime.p85Days ?? ''}`, m.leadTime.count],
      ['Cycle time median (days)', m.cycleTime.medianDays, `p85 ${m.cycleTime.p85Days ?? ''}; excluded ${m.cycleTime.excludedTaskIds.length}`, m.cycleTime.count],
      ['Blocked time (hours)', m.blockedTime.totalHours, `Currently blocked ${m.blockedTime.currentlyBlockedTaskIds.length}`, m.blockedTime.taskIds.length],
      ['Aging WIP', m.agingWip.agingTaskIds.length, `Older than ${m.agingWip.thresholdDays} days`, m.agingWip.taskIds.length],
      ['Planned items', pvu.planned.count, `Estimate ${pvu.planned.estimateMinutes} min; logged ${pvu.planned.actualMinutes} min`, pvu.planned.taskIds.length],
      ['Unplanned items', pvu.unplanned.count, `Estimate ${pvu.unplanned.estimateMinutes} min; logged ${pvu.unplanned.actualMinutes} min; share ${pvu.unplannedShare ?? ''}%`, pvu.unplanned.taskIds.length],
      ['Reopened', m.reopened.count, '', m.reopened.taskIds.length],
    ]);
  }

  protected exportAging() {
    void this.csv.save('aging-wip.csv', ['Task', 'Status', 'Age (days)', 'Aging'], this.metrics().agingWip.items.map((i) => [
      this.title(i.taskId), this.statusOf(i.taskId), i.ageDays, i.aging ? 'yes' : 'no',
    ]));
  }

  protected exportCycle() {
    const m = this.metrics();
    const lead = new Map(m.leadTime.items.map((i) => [i.taskId, i.days]));
    void this.csv.save('cycle-time.csv', ['Task', 'Cycle time (days)', 'Lead time (days)'], m.cycleTime.items.map((i) => [
      this.title(i.taskId), i.days, lead.get(i.taskId) ?? '',
    ]));
  }

  protected exportBlocked() {
    void this.csv.save('blocked-time.csv', ['Task', 'Blocked hours', 'Still blocked'], this.metrics().blockedTime.items.map((i) => [
      this.title(i.taskId), i.hours, i.open ? 'yes' : 'no',
    ]));
  }

  protected exportTrend() {
    const t = this.trend();
    void this.csv.save('throughput-trend.csv', ['Period', 'Completed items'], t.categories.map((c, i) => [c, t.series[0]?.values[i] ?? 0]));
  }
}
