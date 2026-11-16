import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { estimateVsActual } from '../../core/domain/capacity';
import type { TimeEntry } from '../../core/model/types';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDate, formatMinutes, localToday } from '../../shared/util/format';

/** Start/stop timer (one running timer app-wide), manual entries, corrections and totals. */
@Component({
  selector: 'fy-time-log',
  imports: [FormsModule, IconComponent, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="stack">
    <div class="timer row" role="group" aria-label="Timer">
      @if (runningHere(); as r) {
        <span class="chip in-progress">Timer running</span>
        <span class="mono elapsed" aria-live="off" data-testid="timer-elapsed">{{ elapsed(r) }}</span>
        <button type="button" class="btn primary" (click)="stop(r)"><fy-icon name="stop" /> Stop timer</button>
      } @else {
        <button type="button" class="btn primary" (click)="start()" [disabled]="!resolvedProjectId()"><fy-icon name="play" /> Start timer</button>
        @if (runningElsewhere(); as o) {
          <span class="small muted">Another timer is running
            @if (o.taskId) { on <a [routerLink]="['/tasks', o.taskId]">{{ taskTitle(o.taskId) }}</a> }.
            Starting here stops it.</span>
        }
      }
    </div>

    <details class="manual">
      <summary>Add time manually</summary>
      <form class="row manual-form" (submit)="$event.preventDefault(); addManual()">
        <div class="field"><label for="tl-date">Date</label><input id="tl-date" type="date" class="input" name="d" [(ngModel)]="mDate" required /></div>
        <div class="field"><label for="tl-h">Hours</label><input id="tl-h" type="number" min="0" max="24" class="input num-in" name="h" [(ngModel)]="mHours" /></div>
        <div class="field"><label for="tl-m">Minutes</label><input id="tl-m" type="number" min="0" max="59" class="input num-in" name="m" [(ngModel)]="mMinutes" /></div>
        <div class="field grow"><label for="tl-note">Note</label><input id="tl-note" class="input" name="n" [(ngModel)]="mNote" /></div>
        <label class="checkbox"><input type="checkbox" name="b" [(ngModel)]="mBillable" /> Billable</label>
        <button type="submit" class="btn" [disabled]="!resolvedProjectId()">Add time</button>
      </form>
    </details>

    @if (entries().length === 0) {
      <p class="muted">No time logged yet.</p>
    } @else {
      <div class="table-wrap">
        <table class="table" aria-label="Time entries">
          <thead><tr><th scope="col">Date</th><th scope="col" class="num">Time</th><th scope="col">Note</th><th scope="col">Source</th><th scope="col">Billable</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>
            @for (e of entries(); track e.id) {
              <tr>
                <td class="mono">{{ fmtDate(e.startedAt) }}</td>
                <td class="num mono">
                  @if (editing() === e.id) {
                    <label class="sr-only" [for]="'ed-' + e.id">Corrected minutes</label>
                    <input class="input num-in" type="number" min="0" [id]="'ed-' + e.id" [(ngModel)]="editMinutes" (keydown.enter)="saveCorrection(e)" />
                  } @else if (!e.endedAt) {
                    {{ elapsed(e) }}
                  } @else { {{ fmt(e.minutes) }} }
                </td>
                <td>{{ e.note || '—' }}</td>
                <td><span class="tag">{{ sourceLabel(e) }}</span></td>
                <td>{{ e.billable ? 'Yes' : 'No' }}</td>
                <td class="nowrap">
                  @if (e.invoiceLineId) {
                    <span class="chip done" title="Billed time can't be edited">Billed · locked</span>
                  } @else if (e.endedAt) {
                    @if (editing() === e.id) {
                      <button type="button" class="btn sm primary" (click)="saveCorrection(e)">Save</button>
                      <button type="button" class="btn sm ghost" (click)="editing.set(null)">Cancel</button>
                    } @else {
                      <button type="button" class="btn sm ghost" (click)="beginEdit(e)" [attr.aria-label]="'Correct entry from ' + fmtDate(e.startedAt)">Correct</button>
                      <button type="button" class="btn sm ghost icon" (click)="remove(e)" [attr.aria-label]="'Delete entry from ' + fmtDate(e.startedAt)"><fy-icon name="trash" /></button>
                    }
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
    <div class="row totals">
      <div class="kpi"><span class="value" data-testid="time-total">{{ fmt(totals().all) }}</span><span class="label">Logged</span></div>
      <div class="kpi"><span class="value">{{ fmt(totals().billable) }}</span><span class="label">Billable</span></div>
      <div class="kpi"><span class="value">{{ fmt(totals().unbilled) }}</span><span class="label">Billable, not yet invoiced</span></div>
      @if (eva(); as v) {
        <div class="kpi"><span class="value">{{ v.estimate ? fmt(v.estimate) : '—' }}</span><span class="label">Estimate</span></div>
        <div class="kpi"><span class="value" [class.over]="v.variance > 0">{{ v.estimate ? (v.variance > 0 ? '+' : '') + fmt(Math.abs(v.variance)) + (v.variance < 0 ? ' under' : v.variance > 0 ? ' over' : '') : 'No estimate' }}</span><span class="label">Estimate vs actual</span></div>
      }
    </div>
  </div>`,
  styles: [`
    .elapsed { font-size: 1.25rem; font-weight: 700; }
    .manual-form { align-items: flex-end; margin-top: var(--fyr-space-8); }
    .manual-form .grow { flex: 1 1 180px; }
    .num-in { width: 84px; }
    .totals { gap: var(--fyr-space-24); }
    .over { color: var(--fyr-blocked); }
    .nowrap { white-space: nowrap; }
    summary { cursor: pointer; font-weight: 600; min-height: 32px; }
  `],
})
export class TimeLogComponent {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  readonly projectId = input<string | null>(null);
  readonly taskId = input<string | null>(null);
  protected readonly Math = Math;

  private readonly now = signal(Date.now());
  protected readonly editing = signal<string | null>(null);
  protected editMinutes = 0;
  protected mDate = localToday();
  protected mHours = 0;
  protected mMinutes = 30;
  protected mNote = '';
  protected mBillable = true;

  constructor() {
    const h = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(h));
  }

  private readonly task = computed(() => this.store.get('task', this.taskId()));
  protected readonly resolvedProjectId = computed(() => this.task()?.projectId ?? this.projectId());
  private readonly running = computed(() => this.store.list('time_entry')().filter((e) => !e.endedAt));
  protected readonly runningHere = computed(() => {
    const tid = this.taskId();
    const pid = this.resolvedProjectId();
    return this.running().find((e) => (tid ? e.taskId === tid : e.projectId === pid && !e.taskId)) ?? null;
  });
  protected readonly runningElsewhere = computed(() => (this.runningHere() ? null : this.running()[0] ?? null));

  protected readonly entries = computed(() => {
    const tid = this.taskId();
    const pid = this.resolvedProjectId();
    return this.store
      .list('time_entry')()
      .filter((e) => (tid ? e.taskId === tid : pid ? e.projectId === pid : false))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  });
  protected readonly totals = computed(() => {
    let all = 0, billable = 0, unbilled = 0;
    for (const e of this.entries()) {
      const m = e.endedAt ? e.minutes : 0;
      all += m;
      if (e.billable) {
        billable += m;
        if (!e.invoiceLineId) unbilled += m;
      }
    }
    return { all, billable, unbilled };
  });
  protected readonly eva = computed(() => {
    const t = this.task();
    if (!t) return null;
    const r = estimateVsActual([t], this.entries().filter((e) => e.endedAt));
    const row = r.rows[0];
    const estimate = t.estimateMinutes ?? 0;
    return { estimate, variance: row?.varianceMinutes ?? 0 };
  });

  protected elapsed(e: TimeEntry) {
    const s = Math.max(0, Math.floor((this.now() - Date.parse(e.startedAt)) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  protected fmt(m: number) {
    return formatMinutes(m);
  }
  protected fmtDate(iso: string) {
    const d = new Date(iso);
    return formatDate(localToday(d));
  }
  protected taskTitle(id: string) {
    return this.store.get('task', id)?.title ?? 'a task';
  }
  protected sourceLabel(e: TimeEntry) {
    return e.source === 'timer' ? 'Timer' : e.source === 'manual' ? 'Manual' : 'Corrected';
  }

  protected start() {
    const pid = this.resolvedProjectId();
    if (!pid) return;
    const now = new Date().toISOString();
    const t = this.task();
    this.store.transaction(() => {
      for (const r of this.running()) this.finish(r, now);
      this.store.create('time_entry', {
        projectId: pid, taskId: this.taskId(), startedAt: now, endedAt: null, minutes: 0, billable: t?.billable ?? true, source: 'timer',
      });
    });
    this.toast.show('Timer started.');
  }

  protected stop(e: TimeEntry) {
    const mins = this.finish(e, new Date().toISOString());
    this.toast.success(`Logged ${formatMinutes(mins)}.`);
  }

  private finish(e: TimeEntry, endIso: string): number {
    const minutes = Math.max(1, Math.round((Date.parse(endIso) - Date.parse(e.startedAt)) / 60_000));
    this.store.update('time_entry', e.id, { endedAt: endIso, minutes });
    return minutes;
  }

  protected addManual() {
    const pid = this.resolvedProjectId();
    const minutes = Math.max(0, Math.round((Number(this.mHours) || 0) * 60 + (Number(this.mMinutes) || 0)));
    if (!pid || !minutes || !this.mDate) {
      this.toast.error('Enter a date and a duration.');
      return;
    }
    const [y, m, d] = this.mDate.split('-').map(Number);
    const start = new Date(y, m - 1, d, 9, 0, 0);
    const end = new Date(start.getTime() + minutes * 60_000);
    this.store.create('time_entry', {
      projectId: pid, taskId: this.taskId(), startedAt: start.toISOString(), endedAt: end.toISOString(), minutes,
      note: this.mNote.trim() || undefined, billable: this.mBillable, source: 'manual',
    });
    this.mNote = '';
    this.toast.success(`Added ${formatMinutes(minutes)}.`);
  }

  protected beginEdit(e: TimeEntry) {
    this.editMinutes = e.minutes;
    this.editing.set(e.id);
  }

  /** Corrections keep an audit trail: source becomes 'correction', the note records the change, and an event is logged. */
  protected saveCorrection(e: TimeEntry) {
    const cur = this.store.get('time_entry', e.id);
    if (!cur || cur.invoiceLineId) {
      this.toast.error('Billed time is locked.');
      this.editing.set(null);
      return;
    }
    const next = Math.max(0, Math.round(Number(this.editMinutes) || 0));
    this.editing.set(null);
    if (next === cur.minutes) return;
    const audit = `Corrected ${formatMinutes(cur.minutes)} → ${formatMinutes(next)}`;
    this.store.transaction(() => {
      this.store.update('time_entry', cur.id, {
        minutes: next, source: 'correction', note: cur.note ? `${cur.note} (${audit})` : audit,
        endedAt: new Date(Date.parse(cur.startedAt) + next * 60_000).toISOString(),
      });
      this.store.logEvent(cur.taskId ? 'task' : 'project', cur.taskId ?? cur.projectId, 'updated', { message: `Time entry: ${audit}`, projectId: cur.projectId });
    });
    this.toast.success(audit + '.');
  }

  protected remove(e: TimeEntry) {
    if (e.invoiceLineId) return;
    this.store.remove('time_entry', e.id);
    this.toast.success('Time entry moved to Trash.', { label: 'Undo', run: () => this.store.restore('time_entry', e.id) });
  }
}
