import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { PLATFORM, type NotificationCapabilities } from '../../core/platform/platform';
import { buildReminders, computeNextFire } from '../../core/domain/reminders';
import { describeRule, instantToLocal, localToInstant } from '../../core/domain/recurrence';
import type { RecurrenceRule, Reminder } from '../../core/model/types';
import { ToastService } from '../../shared/ui/toast.service';
import { localToday } from '../../shared/util/format';
import { OFFSET_PRESETS, STATE_CHIP, STATE_LABELS, formatInstant, offsetText, resolveTarget, timeZones } from './reminder-util';

type Freq = 'none' | RecurrenceRule['freq'];

/** Reminders for one target: list, add (multiple offsets), edit, delete with Undo. Creates/updates `reminder` records only. */
@Component({
  selector: 'fy-reminder-editor',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <section class="stack" [attr.aria-labelledby]="uid + '-h'">
    <div class="row between">
      <h3 [id]="uid + '-h'" style="margin:0">Reminders</h3>
      @if (!formOpen()) { <button type="button" class="btn sm" (click)="openNew()">Add reminder</button> }
    </div>

    @if (reminders().length === 0 && !formOpen()) {
      <p class="muted">No reminders yet.{{ target().date ? '' : ' Set a due date, or choose a time when adding one.' }}</p>
    } @else {
      <ul class="list" aria-label="Reminders for this item">
        @for (r of reminders(); track r.id) {
          <li class="row" style="padding:8px 0">
            <div class="grow" style="flex:1;min-width:0">
              <div><strong>{{ offset(r.offsetMinutes) }}</strong>
                <span class="chip" [class]="'chip ' + chip[r.state]">{{ stateLabel[r.state] }}</span>
                @if (r.mode === 'alarm') { <span class="tag">Alarm</span> }
                @if (r.sound) { <span class="tag">Sound</span> }
                @if (r.recurrence) { <span class="tag">{{ rule(r.recurrence) }}</span> }
              </div>
              <div class="muted small">Next: <span class="mono">{{ next(r) }}</span> · <span class="mono">{{ r.timezone }}</span></div>
            </div>
            <button type="button" class="btn sm ghost" (click)="edit(r)" [attr.aria-label]="'Edit reminder ' + offset(r.offsetMinutes)">Edit</button>
            <button type="button" class="btn sm ghost danger" (click)="remove(r)" [attr.aria-label]="'Delete reminder ' + offset(r.offsetMinutes)">Delete</button>
          </li>
        }
      </ul>
    }

    @if (formOpen()) {
      <form class="card stack" (submit)="$event.preventDefault(); save()" [attr.aria-label]="editing() ? 'Edit reminder' : 'New reminder'">
        <div class="row">
          <div class="field" style="flex:1;min-width:140px">
            <label [for]="uid + '-date'">Date</label>
            <input [id]="uid + '-date'" type="date" class="input" name="date" [(ngModel)]="date" required />
          </div>
          <div class="field" style="flex:1;min-width:110px">
            <label [for]="uid + '-time'">Time</label>
            <input [id]="uid + '-time'" type="time" class="input" name="time" [(ngModel)]="time" required />
          </div>
          <div class="field" style="flex:2;min-width:180px">
            <label [for]="uid + '-tz'">Time zone</label>
            <select [id]="uid + '-tz'" class="select" name="tz" [(ngModel)]="tz">
              @for (z of zones; track z) { <option [value]="z">{{ z }}</option> }
            </select>
          </div>
        </div>
        <fieldset class="stack" style="border:0;padding:0;margin:0">
          <legend class="label">Remind me</legend>
          <div class="row">
            @for (o of presets; track o.minutes) {
              <label class="checkbox"><input type="checkbox" [checked]="offsets().has(o.minutes)" (change)="toggleOffset(o.minutes)" /> {{ o.label }}</label>
            }
          </div>
          <div class="row">
            <div class="field">
              <label [for]="uid + '-custom'">Custom (minutes before)</label>
              <input [id]="uid + '-custom'" type="number" min="1" step="1" class="input" name="custom" [(ngModel)]="custom" style="width:140px" />
            </div>
            <button type="button" class="btn sm" (click)="addCustom()" [disabled]="!(custom > 0)">Add offset</button>
            @for (m of customOffsets(); track m) {
              <span class="tag">{{ offset(m) }} <button type="button" class="btn sm ghost icon" style="min-height:20px" (click)="toggleOffset(m)" [attr.aria-label]="'Remove ' + offset(m)">×</button></span>
            }
          </div>
          @if (editing()) { <span class="hint muted small">Editing one reminder: choose one offset. Extra offsets are added as new reminders.</span> }
        </fieldset>
        <div class="row">
          <div class="field" style="flex:1;min-width:160px">
            <label [for]="uid + '-mode'">Mode</label>
            <select [id]="uid + '-mode'" class="select" name="mode" [(ngModel)]="mode">
              <option value="notification">Notification</option>
              <option value="alarm">Alarm</option>
            </select>
          </div>
          <div class="field" style="flex:1;min-width:160px">
            <label [for]="uid + '-freq'">Repeat</label>
            <select [id]="uid + '-freq'" class="select" name="freq" [(ngModel)]="freq">
              <option value="none">Does not repeat</option>
              <option value="daily">Daily</option><option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option><option value="yearly">Yearly</option>
            </select>
          </div>
          @if (freq !== 'none') {
            <div class="field" style="width:110px">
              <label [for]="uid + '-int'">Every</label>
              <input [id]="uid + '-int'" type="number" min="1" class="input" name="interval" [(ngModel)]="interval" />
            </div>
          }
          <label class="checkbox" style="align-self:flex-end;min-height:40px"><input type="checkbox" name="sound" [(ngModel)]="sound" /> Play sound</label>
        </div>
        @if (mode === 'alarm') {
          <p class="banner info small" role="note">{{ alarmNote() }}</p>
        }
        @if (error()) { <p class="banner danger" role="alert">{{ error() }}</p> }
        <div class="row" style="justify-content:flex-end">
          <button type="button" class="btn" (click)="close()">Cancel</button>
          <button type="submit" class="btn primary">{{ editing() ? 'Save reminder' : 'Add reminders' }}</button>
        </div>
      </form>
    }
  </section>`,
})
export class ReminderEditorComponent {
  readonly targetType = input.required<'task' | 'milestone' | 'project' | 'invoice'>();
  readonly targetId = input.required<string>();

  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  protected readonly uid = 'rem-' + Math.random().toString(36).slice(2, 8);
  protected readonly presets = OFFSET_PRESETS;
  protected readonly chip = STATE_CHIP;
  protected readonly stateLabel = STATE_LABELS;
  protected readonly zones = timeZones();

  protected readonly target = computed(() => resolveTarget(this.store, this.targetType(), this.targetId()));
  protected readonly reminders = computed(() =>
    this.store
      .list('reminder')()
      .filter((r) => r.targetType === this.targetType() && r.targetId === this.targetId())
      .sort((a, b) => (computeNextFire(a) ?? '9').localeCompare(computeNextFire(b) ?? '9')),
  );

  protected readonly formOpen = signal(false);
  protected readonly editing = signal<Reminder | null>(null);
  protected readonly offsets = signal(new Set<number>([15]));
  protected readonly customOffsets = computed(() => [...this.offsets()].filter((m) => !OFFSET_PRESETS.some((p) => p.minutes === m)));
  protected readonly error = signal('');
  private readonly caps = signal<NotificationCapabilities | null>(null);
  protected readonly alarmNote = computed(() => {
    const c = this.caps();
    if (!c) return 'Checking alarm support on this device…';
    if (c.alarm === 'native') return 'Alarm mode uses this device’s native alarm API. Delivery through Focus or silent mode is not guaranteed.';
    return `This device has no native alarm API, so alarm mode falls back to a regular notification${c.notes.length ? ': ' + c.notes.join(' ') : '.'}`;
  });

  protected date = '';
  protected time = '09:00';
  protected tz = 'UTC';
  protected mode: Reminder['mode'] = 'notification';
  protected sound = true;
  protected freq: Freq = 'none';
  protected interval = 1;
  protected custom = 0;

  constructor() {
    this.platform.notifications
      .capabilities()
      .then((c) => this.caps.set(c))
      .catch(() => this.caps.set({ closedApp: 'none', alarm: 'fallback', exact: 'not_applicable', notes: [] }));
  }

  protected offset(m: number) {
    return offsetText(m);
  }

  protected rule(r: RecurrenceRule) {
    return describeRule(r);
  }

  protected next(r: Reminder) {
    return formatInstant(computeNextFire(r), r.timezone);
  }

  private wsTz() {
    return this.store.workspace()?.settings.timezone || 'UTC';
  }

  protected openNew() {
    const t = this.target();
    this.editing.set(null);
    this.date = t.date ?? localToday();
    this.time = t.time ?? '09:00';
    this.tz = this.wsTz();
    this.mode = 'notification';
    this.sound = true;
    this.freq = 'none';
    this.interval = 1;
    this.offsets.set(new Set([t.time ? 15 : 0]));
    this.error.set('');
    this.formOpen.set(true);
  }

  protected edit(r: Reminder) {
    this.editing.set(r);
    const local = instantToLocal(r.anchorAt, r.timezone);
    this.date = local.date;
    this.time = r.localTime ?? local.time;
    this.tz = r.timezone;
    this.mode = r.mode;
    this.sound = r.sound;
    this.freq = r.recurrence?.freq ?? 'none';
    this.interval = r.recurrence?.interval ?? 1;
    this.offsets.set(new Set([r.offsetMinutes]));
    this.error.set('');
    this.formOpen.set(true);
  }

  protected close() {
    this.formOpen.set(false);
    this.editing.set(null);
  }

  protected toggleOffset(m: number) {
    const s = new Set(this.offsets());
    if (s.has(m)) s.delete(m);
    else s.add(m);
    this.offsets.set(s);
  }

  protected addCustom() {
    const m = Math.round(this.custom);
    if (m > 0) {
      const s = new Set(this.offsets());
      s.add(m);
      this.offsets.set(s);
      this.custom = 0;
    }
  }

  protected save() {
    this.error.set('');
    const offsets = [...this.offsets()];
    if (!offsets.length) return this.error.set('Choose at least one time to be reminded.');
    if (!this.date || !this.time) return this.error.set('Choose a date and time.');
    let anchorAt: string;
    try {
      anchorAt = localToInstant(this.date, this.time, this.tz).toISOString();
    } catch {
      return this.error.set('That date, time or time zone is not valid.');
    }
    const recurrence: RecurrenceRule | null =
      this.freq === 'none' ? null : { freq: this.freq, interval: Math.max(1, Math.round(this.interval || 1)) };
    const now = nowIso();
    const t = this.target();
    let built: Reminder[];
    try {
      built = buildReminders({
        target: { type: this.targetType(), id: this.targetId(), title: t.title, anchorAt, timezone: this.tz },
        offsets,
        mode: this.mode,
        sound: this.sound,
        recurrence,
        localTime: recurrence ? this.time : null,
        workspaceId: this.store.activeWorkspaceId(),
        now,
        newId,
      });
    } catch (e) {
      return this.error.set(e instanceof Error ? e.message : 'Could not build the reminder.');
    }
    const ed = this.editing();
    this.store.transaction(() => {
      let rest = built;
      if (ed) {
        const first = built.find((b) => b.offsetMinutes === ed.offsetMinutes) ?? built[0];
        rest = built.filter((b) => b !== first);
        const { id: _id, osId: _os, createdAt: _c, workspaceId: _w, version: _v, ...patch } = first;
        this.store.update('reminder', ed.id, { ...patch, lastDeliveredAt: null, snoozedUntil: null, scheduledKey: null });
      }
      for (const r of rest) this.store.create('reminder', r);
    });
    const past = built.every((b) => b.nextFireAt && b.nextFireAt < now);
    this.toast.success(ed ? 'Reminder updated.' : `${built.length} reminder${built.length === 1 ? '' : 's'} added.${past ? ' It is already past and will show as missed.' : ''}`);
    this.close();
  }

  protected remove(r: Reminder) {
    this.store.remove('reminder', r.id);
    this.toast.success('Reminder deleted.', { label: 'Undo', run: () => this.store.restore('reminder', r.id) });
  }
}
