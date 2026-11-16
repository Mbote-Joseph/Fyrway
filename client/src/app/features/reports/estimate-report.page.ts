import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { estimateVsActual, type EstimateAccuracy } from '../../core/domain/capacity';
import { formatMinutes } from '../../shared/util/format';
import { BarChartComponent, VIZ, type ChartSeries } from './bar-chart.component';
import { ReportCsvService } from './report-csv.service';
import { taskLinkParams } from './report-utils';

const ACCURACY: Record<EstimateAccuracy, { label: string; chip: string }> = {
  over: { label: 'Took longer', chip: 'due-soon' },
  under: { label: 'Took less', chip: 'planned' },
  on_target: { label: 'On target', chip: 'done' },
  no_estimate: { label: 'No estimate', chip: 'planned' },
};

@Component({
  selector: 'fy-estimate-report',
  imports: [FormsModule, RouterLink, BarChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack-lg" aria-labelledby="ev-h">
      <div class="row between">
        <h2 id="ev-h" style="margin:0">Estimate vs actual</h2>
        <button type="button" class="btn sm" (click)="export()" [disabled]="!rows().length">Export CSV</button>
      </div>
      <p class="muted" style="margin:0">Compare estimates with logged time to calibrate future plans. "On target" means within 10% of the estimate.</p>
      <div class="filters">
        <div class="field">
          <label for="ev-project">Project</label>
          <select id="ev-project" class="select" [ngModel]="projectId()" (ngModelChange)="projectId.set($event)">
            <option value="">All projects</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select>
        </div>
      </div>

      @let t = report().totals;
      <div class="kpis">
        <div class="card kpi"><span class="label">Estimated</span><span class="value mono">{{ fmt(t.estimateMinutes) }}</span></div>
        <div class="card kpi"><span class="label">Logged on estimated tasks</span><span class="value mono">{{ fmt(t.actualMinutes) }}</span></div>
        <div class="card kpi"><span class="label">Variance</span><span class="value mono">{{ t.varianceMinutes > 0 ? '+' : '' }}{{ fmt(t.varianceMinutes) }}</span>
          <span class="muted small">{{ t.variancePct === null ? '—' : t.variancePct + '%' }}</span></div>
        <div class="card kpi"><span class="label">Logged without estimate</span><span class="value mono">{{ fmt(t.unestimatedActualMinutes) }}</span>
          <span class="muted small">{{ fmt(t.unlinkedMinutes) }} not linked to a task</span></div>
      </div>

      <section class="card">
        <fy-bar-chart title="Items by estimate accuracy" unit="items" categoryLabel="Accuracy" [categories]="chart().categories" [series]="chart().series" />
      </section>

      <section class="card" aria-labelledby="ev-table-h">
        <h3 id="ev-table-h">Items</h3>
        @if (rows().length) {
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th scope="col">Item</th><th scope="col">Project</th><th scope="col" class="num">Estimate</th><th scope="col" class="num">Logged</th><th scope="col" class="num">Variance</th><th scope="col">Accuracy</th></tr></thead>
              <tbody>
                @for (r of rows(); track r.taskId) {
                  <tr>
                    <td><a routerLink="/tasks" [queryParams]="link([r.taskId])">{{ r.title }}</a></td>
                    <td>{{ projectName(r.projectId) }}</td>
                    <td class="num mono">{{ r.estimateMinutes === null ? '—' : fmt(r.estimateMinutes) }}</td>
                    <td class="num mono">{{ fmt(r.actualMinutes) }}</td>
                    <td class="num mono">{{ r.varianceMinutes === null ? '—' : (r.varianceMinutes > 0 ? '+' : '') + fmt(r.varianceMinutes) }}@if (r.variancePct !== null) { ({{ r.variancePct }}%) }</td>
                    <td><span class="chip" [class]="'chip ' + acc(r.accuracy).chip">{{ acc(r.accuracy).label }}</span></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <p class="muted">Add estimates to tasks and log time to compare them here.</p>
        }
      </section>
    </section>
  `,
  styleUrl: './reports.scss',
})
export class EstimateReportPage {
  private readonly store = inject(StoreService);
  private readonly csv = inject(ReportCsvService);
  protected readonly link = taskLinkParams;
  protected readonly projectId = signal('');
  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));
  private readonly names = computed(() => new Map(this.store.list('project')().map((p) => [p.id, p.name])));

  protected readonly report = computed(() => {
    const pid = this.projectId();
    const tasks = this.store.list('task')().filter((t) => !pid || t.projectId === pid);
    const entries = this.store.list('time_entry')().filter((e) => !pid || e.projectId === pid);
    return estimateVsActual(tasks, entries);
  });
  protected readonly rows = computed(() => this.report().rows);

  protected readonly chart = computed(() => {
    const keys: EstimateAccuracy[] = ['on_target', 'over', 'under', 'no_estimate'];
    const counts = keys.map((k) => this.rows().filter((r) => r.accuracy === k).length);
    return {
      categories: keys.map((k) => ACCURACY[k].label),
      series: [{ name: 'Items', color: VIZ.ember, values: counts }] as ChartSeries[],
    };
  });

  protected fmt(m: number): string {
    return (m < 0 ? '-' : '') + formatMinutes(Math.abs(m));
  }
  protected acc(a: EstimateAccuracy) {
    return ACCURACY[a];
  }
  protected projectName(id: string) {
    return this.names().get(id) ?? 'Deleted project';
  }

  protected export() {
    void this.csv.save('estimate-vs-actual.csv', ['Task', 'Project', 'Estimate (min)', 'Logged (min)', 'Variance (min)', 'Variance %', 'Accuracy'],
      this.rows().map((r) => [r.title, this.projectName(r.projectId), r.estimateMinutes, r.actualMinutes, r.varianceMinutes, r.variancePct, ACCURACY[r.accuracy].label]));
  }
}
