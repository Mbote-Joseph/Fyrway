import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { ToastService } from '../../shared/ui/toast.service';
import { STATUS_LABELS, formatDate } from '../../shared/util/format';
import type { TaskStatus, WorkspaceSettings } from '../../core/model/types';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const LIMITED: TaskStatus[] = ['ready', 'in_progress', 'in_review'];

function timeZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
}

/** Settings → Workspace: calendar, capacity, WIP policies, privacy. */
@Component({
  selector: 'fy-workspace-settings',
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack-lg" [formGroup]="form" (ngSubmit)="save()">
      <section class="card stack">
        <h2>Workspace</h2>
        <div class="grid-2">
          <div class="field">
            <label for="ws-name">Workspace name</label>
            <input id="ws-name" class="input" formControlName="name" />
          </div>
          <div class="field">
            <label for="ws-tz">Timezone</label>
            <input id="ws-tz" class="input" formControlName="timezone" list="tz-list" autocomplete="off" />
            <datalist id="tz-list">@for (z of zones; track z) { <option [value]="z"></option> }</datalist>
            <span class="hint">IANA zone used for due dates, reminders and reports.</span>
          </div>
        </div>
      </section>

      <section class="card stack">
        <h2>Calendar and capacity</h2>
        <fieldset class="row" style="border:0;padding:0;margin:0">
          <legend class="label" style="width:100%;margin-bottom:4px">Working days</legend>
          @for (d of days; track $index) {
            <label class="checkbox" style="min-width:130px">
              <input type="checkbox" [checked]="workingDays().includes($index)" (change)="toggleDay($index)" /> {{ d }}
            </label>
          }
        </fieldset>
        <div class="field" style="max-width:260px">
          <label for="ws-cap">Weekly capacity (hours)</label>
          <input id="ws-cap" class="input" type="number" min="0" max="168" formControlName="weeklyCapacityHours" />
        </div>
        <div class="stack">
          <span class="label" id="hol-label">Holidays</span>
          <div class="row">
            <label class="sr-only" for="hol-date">Holiday date</label>
            <input id="hol-date" class="input" type="date" style="max-width:200px" [value]="newHoliday()" (input)="newHoliday.set($any($event.target).value)" />
            <button type="button" class="btn" (click)="addHoliday()" [disabled]="!newHoliday()">Add holiday</button>
          </div>
          @if (holidays().length) {
            <ul class="list" aria-labelledby="hol-label">
              @for (h of holidays(); track h) {
                <li class="row between" style="padding:6px 0">
                  <span class="mono">{{ fmt(h) }}</span>
                  <button type="button" class="btn sm ghost" (click)="removeHoliday(h)" [attr.aria-label]="'Remove holiday ' + fmt(h)">Remove</button>
                </li>
              }
            </ul>
          } @else { <p class="muted">No holidays added.</p> }
        </div>
      </section>

      <section class="card stack">
        <h2>Flow policies</h2>
        <div class="grid-2">
          <div class="field">
            <label for="ws-wip">Workspace WIP limit</label>
            <input id="ws-wip" class="input" type="number" min="0" formControlName="wipLimit" />
            <span class="hint">Maximum items in progress across the workspace. 0 turns it off.</span>
          </div>
          <div class="field">
            <label for="ws-aging">Aging threshold (days)</label>
            <input id="ws-aging" class="input" type="number" min="1" formControlName="agingThresholdDays" />
            <span class="hint">Open work older than this is flagged as aging.</span>
          </div>
          @for (s of limited; track s) {
            <div class="field">
              <label [for]="'wip-' + s">WIP limit: {{ statusLabel(s) }}</label>
              <input [id]="'wip-' + s" class="input" type="number" min="0" [value]="statusLimits()[s] ?? 0"
                     (input)="setStatusLimit(s, $any($event.target).value)" />
            </div>
          }
        </div>
        <label class="checkbox"><input type="checkbox" formControlName="traceabilityExpected" /> Expect every requirement to be traced to work</label>
        <label class="checkbox"><input type="checkbox" formControlName="privacyMode" /> Privacy mode: hide reminder details on the lock screen</label>
      </section>

      <div class="row">
        <button type="submit" class="btn primary" [disabled]="form.invalid">Save workspace settings</button>
        @if (form.invalid) { <span class="muted">Check the highlighted values.</span> }
      </div>
    </form>`,
})
export class WorkspaceSettingsPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder).nonNullable;
  protected readonly days = DAYS;
  protected readonly limited = LIMITED;
  protected readonly zones = timeZones();
  protected readonly workingDays = signal<number[]>([]);
  protected readonly holidays = signal<string[]>([]);
  protected readonly statusLimits = signal<WorkspaceSettings['statusWipLimits']>({});
  protected readonly newHoliday = signal('');
  private readonly ws = computed(() => this.store.workspace());
  private loadedFor = '';

  protected readonly form = this.fb.group({
    name: ['', Validators.required],
    timezone: ['UTC', Validators.required],
    weeklyCapacityHours: [40, [Validators.required, Validators.min(0), Validators.max(168)]],
    wipLimit: [0, [Validators.required, Validators.min(0)]],
    agingThresholdDays: [7, [Validators.required, Validators.min(1)]],
    traceabilityExpected: [true],
    privacyMode: [false],
  });

  constructor() {
    effect(() => {
      const ws = this.ws();
      if (!ws || this.loadedFor === ws.id) return;
      this.loadedFor = ws.id;
      const s = ws.settings;
      this.form.reset({
        name: ws.name,
        timezone: s.timezone,
        weeklyCapacityHours: s.weeklyCapacityHours,
        wipLimit: s.wipLimit,
        agingThresholdDays: s.agingThresholdDays,
        traceabilityExpected: s.traceabilityExpected,
        privacyMode: s.privacyMode,
      });
      this.workingDays.set([...s.workingDays]);
      this.holidays.set([...s.holidays].sort());
      this.statusLimits.set({ ...s.statusWipLimits });
    });
  }

  protected statusLabel(s: TaskStatus) {
    return STATUS_LABELS[s];
  }
  protected fmt(d: string) {
    return formatDate(d);
  }

  protected toggleDay(i: number) {
    this.workingDays.update((l) => (l.includes(i) ? l.filter((x) => x !== i) : [...l, i].sort()));
  }
  protected addHoliday() {
    const d = this.newHoliday();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    this.holidays.update((l) => [...new Set([...l, d])].sort());
    this.newHoliday.set('');
  }
  protected removeHoliday(d: string) {
    this.holidays.update((l) => l.filter((x) => x !== d));
  }
  protected setStatusLimit(s: TaskStatus, v: string) {
    const n = Math.max(0, Math.floor(Number(v) || 0));
    this.statusLimits.update((m) => ({ ...m, [s]: n }));
  }

  protected save() {
    const ws = this.ws();
    if (!ws || this.form.invalid) return;
    if (!this.workingDays().length) {
      this.toast.error('Choose at least one working day.');
      return;
    }
    const v = this.form.getRawValue();
    let tz = v.timezone.trim();
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
    } catch {
      this.toast.error(`"${tz}" is not a known timezone.`);
      return;
    }
    if (!tz) tz = 'UTC';
    const settings: WorkspaceSettings = {
      ...ws.settings,
      timezone: tz,
      weeklyCapacityHours: Number(v.weeklyCapacityHours),
      wipLimit: Number(v.wipLimit),
      agingThresholdDays: Number(v.agingThresholdDays),
      traceabilityExpected: v.traceabilityExpected,
      privacyMode: v.privacyMode,
      workingDays: this.workingDays(),
      holidays: this.holidays(),
      statusWipLimits: this.statusLimits(),
    };
    this.store.update('workspace', ws.id, { name: v.name.trim() || ws.name, settings });
    this.form.markAsPristine();
    this.toast.success('Workspace settings saved.');
  }
}
