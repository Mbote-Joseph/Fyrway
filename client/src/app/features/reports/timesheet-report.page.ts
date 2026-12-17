import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { addDays, todayISO } from '../../core/domain/dates';
import { hhmm, weeklyTimesheet } from '../../core/domain/timesheet';
import { ClockService } from '../../core/services/clock.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatMinutes } from '../../shared/util/format';
import { ReportCsvService } from './report-csv.service';

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Weekly timesheet: hours per project and task per day, with a quick "log time" row. */
@Component({
  selector: 'fy-timesheet-report',
  imports: [FormsModule, RouterLink, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './reports.scss',
  styles: [`
    .ts td, .ts th { white-space: nowrap; }
    .ts .today { background: var(--fyr-active-bg); }
    .log { display: grid; grid-template-columns: 1.6fr 1.6fr 150px 90px auto auto; gap: 10px; align-items: end; }
    .log .field { margin: 0; }
    @media (max-width: 820px) { .log { grid-template-columns: 1fr 1fr; } }
    .running { color: var(--fyr-active); font-weight: 700; }
  `],
  template: `
    <section class="stack-lg" aria-labelledby="ts-h">
      <div class="row between">
        <h2 id="ts-h" style="margin:0">Timesheet</h2>
        <div class="row">
          <button type="button" class="btn sm" (click)="shift(-7)" aria-label="Previous week"><fy-icon name="chevronLeft" /></button>
          <span class="mono">{{ rangeLabel() }}</span>
          <button type="button" class="btn sm" (click)="shift(7)" aria-label="Next week"><fy-icon name="chevronRight" /></button>
          <button type="button" class="btn sm ghost" (click)="day.set(today())">This week</button>
          <button type="button" class="btn sm" (click)="exportCsv()" [disabled]="!sheet().rows.length">CSV</button>
        </div>
      </div>

      <form class="card log" (submit)="$event.preventDefault(); log()" aria-label="Log time">
        <div class="field"><label for="ts-p">Project</label>
          <select id="ts-p" class="select" name="p" [ngModel]="projectId()" (ngModelChange)="projectId.set($event); taskId.set('')">
            <option value="">Choose a project</option>
            @for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }
          </select></div>
        <div class="field"><label for="ts-t">Task <span class="muted">(optional)</span></label>
          <select id="ts-t" class="select" name="t" [ngModel]="taskId()" (ngModelChange)="taskId.set($event)" [disabled]="!projectId()">
            <option value="">No task</option>
            @for (t of tasks(); track t.id) { <option [value]="t.id">{{ t.title }}</option> }
          </select></div>
        <div class="field"><label for="ts-d">Day</label><input id="ts-d" class="input mono" type="date" name="d" [(ngModel)]="logDate" /></div>
        <div class="field"><label for="ts-h2">Hours</label><input id="ts-h2" class="input mono" inputmode="decimal" name="h" [(ngModel)]="logHours" placeholder="1.5" /></div>
        <label class="row" style="gap:6px; padding-bottom: 10px"><input type="checkbox" name="b" [(ngModel)]="logBillable" /> Billable</label>
        <button class="btn primary" type="submit" [disabled]="!projectId()"><fy-icon name="plus" /> Log</button>
      </form>

      @if (!sheet().rows.length) {
        <div class="card"><p class="muted">No time logged this week. Start a timer on a task, or log time above.</p></div>
      } @else {
        <section class="card">
          <div class="table-wrap">
            <table class="table ts" aria-label="Hours per day">
              <thead><tr><th scope="col">Project / task</th>
                @for (d of sheet().days; track d; let i = $index) { <th scope="col" class="num" [class.today]="d === today()">{{ dayName[i] }}<br /><span class="muted small">{{ d.slice(8) }}</span></th> }
                <th scope="col" class="num">Total</th></tr></thead>
              <tbody>
                @for (r of sheet().rows; track r.projectId + (r.taskId ?? '')) {
                  <tr>
                    <th scope="row"><a [routerLink]="['/projects', r.projectId]">{{ projectName(r.projectId) }}</a>@if (r.taskId) { <span class="muted small"> · <a [routerLink]="['/tasks', r.taskId]">{{ taskName(r.taskId) }}</a></span> }
                      @if (r.running) { <span class="running small"> · running</span> }</th>
                    @for (mins of r.minutes; track $index; let i = $index) { <td class="num mono" [class.today]="sheet().days[i] === today()">{{ h(mins) }}</td> }
                    <td class="num mono"><strong>{{ h(r.total) }}</strong></td>
                  </tr>
                }
                <tr><th scope="row">Total</th>
                  @for (mins of sheet().dayTotals; track $index) { <td class="num mono"><strong>{{ h(mins) }}</strong></td> }
                  <td class="num mono"><strong>{{ h(sheet().total) }}</strong></td></tr>
              </tbody>
            </table>
          </div>
          <p class="muted small">{{ fm(sheet().total) }} logged · {{ fm(sheet().billable) }} billable. Fix an entry from its task's time log.</p>
        </section>
      }
    </section>
  `,
})
export class TimesheetReportPage {
  private readonly store = inject(StoreService);
  private readonly csv = inject(ReportCsvService);
  private readonly toast = inject(ToastService);
  private readonly clock = inject(ClockService);
  protected readonly dayName = DAY;
  private readonly tz = computed(() => this.store.workspace()?.settings.timezone ?? 'UTC');
  protected readonly today = computed(() => todayISO(this.tz()));
  protected readonly day = signal(todayISO());
  protected readonly projectId = signal('');
  protected readonly taskId = signal('');
  protected logDate = todayISO();
  protected logHours = '';
  protected logBillable = true;

  protected readonly projects = computed(() => this.store.list('project')().filter((p) => !p.archivedAt).sort((a, b) => a.name.localeCompare(b.name)));
  protected readonly tasks = computed(() => this.store.list('task')().filter((t) => t.projectId === this.projectId() && t.status !== 'cancelled').sort((a, b) => a.title.localeCompare(b.title)));
  protected readonly sheet = computed(() => {
    // Re-evaluates every minute, so running timers count up.
    const now = this.clock.now();
    return weeklyTimesheet(this.store.list('time_entry')(), this.day(), this.tz(), now);
  });
  protected readonly rangeLabel = computed(() => {
    const d = this.sheet().days;
    return `${d[0]} – ${d[6]}`;
  });

  protected shift(n: number) {
    this.day.set(addDays(this.day(), n));
  }
  protected h(m: number) {
    return hhmm(m);
  }
  protected fm(m: number) {
    return formatMinutes(m);
  }
  protected projectName(id: string) {
    return this.store.get('project', id)?.name ?? 'Unknown project';
  }
  protected taskName(id: string) {
    return this.store.get('task', id)?.title ?? 'Task';
  }

  protected log() {
    const hours = Number(this.logHours.replace(',', '.'));
    if (!this.projectId() || !this.logDate || !(hours > 0) || hours > 24) {
      this.toast.error('Choose a project, a day and the hours (like 1.5).');
      return;
    }
    const minutes = Math.round(hours * 60);
    const [y, m, d] = this.logDate.split('-').map(Number);
    const start = new Date(y!, m! - 1, d!, 9, 0, 0);
    this.store.create('time_entry', {
      projectId: this.projectId(), taskId: this.taskId() || null, startedAt: start.toISOString(), endedAt: new Date(start.getTime() + minutes * 60_000).toISOString(),
      minutes, billable: this.logBillable, source: 'manual',
    });
    this.toast.success(`Logged ${formatMinutes(minutes)}.`);
    this.logHours = '';
    this.day.set(this.logDate);
  }

  protected exportCsv() {
    const s = this.sheet();
    void this.csv.save(`timesheet-${s.days[0]}.csv`, ['Project', 'Task', ...s.days, 'Total hours', 'Billable hours'],
      s.rows.map((r) => [this.projectName(r.projectId), r.taskId ? this.taskName(r.taskId) : '', ...r.minutes.map((m) => (m / 60).toFixed(2)), (r.total / 60).toFixed(2), (r.billable / 60).toFixed(2)]));
  }
}
