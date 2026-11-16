import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { weeklyWorkload, type WeeklyWorkload } from '../../core/domain/capacity';
import { addDays, startOfWeek, todayISO } from '../../core/domain/dates';
import { BarChartComponent, VIZ, type ChartSeries } from './bar-chart.component';
import { ReportCsvService } from './report-csv.service';
import { hours, shortDate, taskLinkParams } from './report-utils';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

@Component({
  selector: 'fy-workload-report',
  imports: [FormsModule, RouterLink, BarChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack-lg" aria-labelledby="wl-h">
      <div class="row between">
        <h2 id="wl-h" style="margin:0">Workload &amp; capacity</h2>
        <button type="button" class="btn sm" (click)="exportWeeks()">Export weeks CSV</button>
      </div>
      <p class="muted" style="margin:0">
        Capacity is {{ capacityHours() }} hours a week over your working days. Planned work comes from task estimates spread over their dates;
        actual comes from logged time. Use it to hold work back before the week overflows.
      </p>
      <div class="filters">
        <div class="field">
          <label for="wl-project">Project</label>
          <select id="wl-project" class="select" [ngModel]="projectId()" (ngModelChange)="projectId.set($event)">
            <option value="">All projects</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select>
        </div>
      </div>

      @for (w of overloadedWeeks(); track w.weekStart) {
        <div class="banner danger" role="status">
          <strong>Week of {{ short(w.weekStart) }} is over capacity:</strong>
          {{ h(w.plannedMinutes) }} h planned for {{ h(w.capacityMinutes) }} h available.
          <a routerLink="/tasks" [queryParams]="link(w.taskIds)">Review {{ w.taskIds.length }} planned items</a>
        </div>
      }

      <section class="card">
        <fy-bar-chart title="Capacity vs planned vs actual per week" unit="hours" categoryLabel="Week" [categories]="chart().categories" [series]="chart().series" />
      </section>

      <section class="card" aria-labelledby="wl-weeks-h">
        <h3 id="wl-weeks-h">Weeks</h3>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th scope="col">Week</th><th scope="col" class="num">Capacity</th><th scope="col" class="num">Planned</th><th scope="col" class="num">Actual</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Details</span></th></tr></thead>
            <tbody>
              @for (w of weeks(); track w.weekStart) {
                <tr [attr.aria-current]="w.weekStart === selected() ? 'true' : null">
                  <th scope="row"><span class="mono">{{ short(w.weekStart) }}–{{ short(w.weekEnd) }}</span></th>
                  <td class="num mono">{{ h(w.capacityMinutes) }} h</td>
                  <td class="num mono">{{ h(w.plannedMinutes) }} h</td>
                  <td class="num mono">{{ h(w.actualMinutes) }} h</td>
                  <td>@if (w.overloaded) { <span class="chip overdue">Over capacity</span> } @else { <span class="chip done">Within capacity</span> }</td>
                  <td><button type="button" class="btn ghost sm" (click)="selected.set(w.weekStart)" [attr.aria-pressed]="w.weekStart === selected()">Details</button></td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (unscheduled().minutes > 0) {
          <p class="muted small">{{ h(unscheduled().minutes) }} h of estimates have no dates and are not placed in any week.
            <a routerLink="/tasks" [queryParams]="link(unscheduled().ids)">Schedule {{ unscheduled().ids.length }} items</a></p>
        }
      </section>

      @if (selectedWeek(); as w) {
        <div class="grid-2">
          <section class="card" aria-labelledby="wl-days-h">
            <div class="card-header"><h3 id="wl-days-h">Week of {{ short(w.weekStart) }} by day</h3><button type="button" class="btn ghost sm" (click)="exportDays(w)">Export CSV</button></div>
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th scope="col">Day</th><th scope="col" class="num">Capacity</th><th scope="col" class="num">Planned</th><th scope="col" class="num">Actual</th></tr></thead>
                <tbody>
                  @for (d of w.byDay; track d.date) {
                    <tr>
                      <th scope="row">{{ weekday(d.date) }} <span class="mono">{{ short(d.date) }}</span></th>
                      <td class="num mono">{{ h(d.capacityMinutes) }} h</td>
                      <td class="num mono">{{ h(d.plannedMinutes) }} h @if (d.overloaded) { <span class="chip overdue">Over</span> }</td>
                      <td class="num mono">{{ h(d.actualMinutes) }} h</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </section>
          <section class="card" aria-labelledby="wl-proj-h">
            <div class="card-header"><h3 id="wl-proj-h">By project</h3><button type="button" class="btn ghost sm" (click)="exportProjects(w)">Export CSV</button></div>
            @if (w.byProject.length) {
              <div class="table-wrap">
                <table class="table">
                  <thead><tr><th scope="col">Project</th><th scope="col" class="num">Planned</th><th scope="col" class="num">Actual</th></tr></thead>
                  <tbody>
                    @for (p of w.byProject; track p.projectId) {
                      <tr>
                        <th scope="row">@if (p.taskIds.length) { <a routerLink="/tasks" [queryParams]="link(p.taskIds)">{{ projectName(p.projectId) }}</a> } @else { {{ projectName(p.projectId) }} }</th>
                        <td class="num mono">{{ h(p.plannedMinutes) }} h</td>
                        <td class="num mono">{{ h(p.actualMinutes) }} h</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            } @else { <p class="muted">Nothing planned or logged this week.</p> }
          </section>
        </div>
      }
    </section>
  `,
  styleUrl: './reports.scss',
})
export class WorkloadReportPage {
  private readonly store = inject(StoreService);
  private readonly csv = inject(ReportCsvService);
  protected readonly link = taskLinkParams;
  protected readonly short = shortDate;
  protected readonly h = hours;

  protected readonly projectId = signal('');
  protected readonly projects = computed(() => [...this.store.list('project')()].sort((a, b) => a.name.localeCompare(b.name)));
  private readonly projectNames = computed(() => new Map(this.store.list('project')().map((p) => [p.id, p.name])));
  protected projectName(id: string) {
    return this.projectNames().get(id) ?? 'Deleted project';
  }

  protected readonly capacityHours = computed(() => this.store.workspace()?.settings.weeklyCapacityHours ?? 0);
  private readonly thisWeek = computed(() => startOfWeek(todayISO(this.store.workspace()?.settings.timezone)));
  protected readonly selected = signal<string>('');

  protected readonly weeks = computed<WeeklyWorkload[]>(() => {
    const settings = this.store.workspace()?.settings;
    if (!settings) return [];
    const pid = this.projectId();
    const tasks = this.store.list('task')().filter((t) => !pid || t.projectId === pid);
    const entries = this.store.list('time_entry')().filter((e) => !pid || e.projectId === pid);
    const start = this.thisWeek();
    return [-2, -1, 0, 1, 2, 3].map((i) =>
      weeklyWorkload({ tasks, timeEntries: entries, settings, weekStart: addDays(start, i * 7) }),
    );
  });

  protected readonly selectedWeek = computed(() => {
    const sel = this.selected() || this.thisWeek();
    return this.weeks().find((w) => w.weekStart === sel) ?? null;
  });

  protected readonly overloadedWeeks = computed(() => this.weeks().filter((w) => w.overloaded && w.weekStart >= this.thisWeek()));
  protected readonly unscheduled = computed(() => {
    const w = this.weeks()[0];
    return { minutes: w?.unscheduledMinutes ?? 0, ids: w?.unscheduledTaskIds ?? [] };
  });

  protected readonly chart = computed(() => {
    const ws = this.weeks();
    return {
      categories: ws.map((w) => shortDate(w.weekStart)),
      series: [
        { name: 'Planned', color: VIZ.ember, values: ws.map((w) => hours(w.plannedMinutes)) },
        { name: 'Actual', color: VIZ.aubergine, values: ws.map((w) => hours(w.actualMinutes)) },
        { name: 'Capacity', color: VIZ.brick, values: ws.map((w) => hours(w.capacityMinutes)), line: true },
      ] as ChartSeries[],
    };
  });

  protected weekday(d: string): string {
    return WEEKDAY[new Date(`${d}T00:00:00Z`).getUTCDay()] ?? '';
  }

  protected exportWeeks() {
    void this.csv.save('workload-weeks.csv', ['Week start', 'Week end', 'Capacity (h)', 'Planned (h)', 'Actual (h)', 'Over capacity', 'Unscheduled (h)'],
      this.weeks().map((w) => [w.weekStart, w.weekEnd, hours(w.capacityMinutes), hours(w.plannedMinutes), hours(w.actualMinutes), w.overloaded ? 'yes' : 'no', hours(w.unscheduledMinutes)]));
  }

  protected exportDays(w: WeeklyWorkload) {
    void this.csv.save(`workload-${w.weekStart}-days.csv`, ['Date', 'Capacity (h)', 'Planned (h)', 'Actual (h)', 'Over capacity'],
      w.byDay.map((d) => [d.date, hours(d.capacityMinutes), hours(d.plannedMinutes), hours(d.actualMinutes), d.overloaded ? 'yes' : 'no']));
  }

  protected exportProjects(w: WeeklyWorkload) {
    void this.csv.save(`workload-${w.weekStart}-projects.csv`, ['Project', 'Planned (h)', 'Actual (h)'],
      w.byProject.map((p) => [this.projectName(p.projectId), hours(p.plannedMinutes), hours(p.actualMinutes)]));
  }
}
