import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { describeRule } from '../../core/domain/recurrence';
import type { RecurrenceRule } from '../../core/model/types';

const WEEKDAYS = [
  { v: 1, l: 'Mon' }, { v: 2, l: 'Tue' }, { v: 3, l: 'Wed' }, { v: 4, l: 'Thu' }, { v: 5, l: 'Fri' }, { v: 6, l: 'Sat' }, { v: 0, l: 'Sun' },
];

/** Daily / weekly (weekdays) / monthly / yearly, interval, until or count. */
@Component({
  selector: 'fy-recurrence-editor',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="stack">
    <div class="row">
      <div class="field">
        <label for="rr-freq">Repeat</label>
        <select id="rr-freq" class="select" [ngModel]="rule()?.freq ?? ''" (ngModelChange)="setFreq($event)">
          <option value="">Does not repeat</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
          <option value="yearly">Yearly</option>
        </select>
      </div>
      @if (rule(); as r) {
        <div class="field">
          <label for="rr-int">Every</label>
          <input id="rr-int" type="number" min="1" max="99" class="input small-in" [ngModel]="r.interval" (change)="patch({ interval: clampInt($any($event.target).value) })" />
        </div>
        @if (r.freq === 'monthly') {
          <div class="field">
            <label for="rr-dom">Day of month</label>
            <input id="rr-dom" type="number" min="1" max="31" class="input small-in" [ngModel]="r.byMonthDay ?? ''" (change)="patch({ byMonthDay: dom($any($event.target).value) })" />
          </div>
        }
        <div class="field">
          <label for="rr-until">Until</label>
          <input id="rr-until" type="date" class="input" [ngModel]="r.until ?? ''" (change)="patch({ until: $any($event.target).value || null })" />
        </div>
        <div class="field">
          <label for="rr-count">Or after (times)</label>
          <input id="rr-count" type="number" min="1" class="input small-in" [ngModel]="r.count ?? ''" (change)="patch({ count: count($any($event.target).value) })" />
        </div>
      }
    </div>
    @if (rule()?.freq === 'weekly') {
      <fieldset class="row days">
        <legend class="label">On</legend>
        @for (d of weekdays; track d.v) {
          <label class="checkbox"><input type="checkbox" [checked]="hasDay(d.v)" (change)="toggleDay(d.v)" /> {{ d.l }}</label>
        }
      </fieldset>
    }
    @if (summary()) { <p class="small muted" style="margin:0">{{ summary() }}. The next instance is created when this one is done.</p> }
  </div>`,
  styles: [`.small-in { width: 90px; } .days { border: 0; padding: 0; margin: 0; } legend { margin-right: 8px; }`],
})
export class RecurrenceEditorComponent {
  readonly rule = input<RecurrenceRule | null | undefined>(null);
  readonly changed = output<RecurrenceRule | null>();
  protected readonly weekdays = WEEKDAYS;
  protected readonly summary = computed(() => {
    const r = this.rule();
    if (!r) return '';
    try {
      return describeRule(r);
    } catch {
      return '';
    }
  });

  protected setFreq(f: string) {
    if (!f) return this.changed.emit(null);
    const cur = this.rule();
    this.changed.emit({ freq: f as RecurrenceRule['freq'], interval: cur?.interval ?? 1, until: cur?.until ?? null, count: cur?.count ?? null, byWeekday: f === 'weekly' ? cur?.byWeekday ?? [] : undefined });
  }
  protected patch(p: Partial<RecurrenceRule>) {
    const cur = this.rule();
    if (cur) this.changed.emit({ ...cur, ...p });
  }
  protected hasDay(d: number) {
    return this.rule()?.byWeekday?.includes(d) ?? false;
  }
  protected toggleDay(d: number) {
    const cur = this.rule()?.byWeekday ?? [];
    this.patch({ byWeekday: cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort() });
  }
  protected clampInt(v: string) {
    return Math.max(1, Math.min(99, Math.trunc(Number(v) || 1)));
  }
  protected dom(v: string) {
    const n = Math.trunc(Number(v));
    return n >= 1 && n <= 31 ? n : undefined;
  }
  protected count(v: string) {
    const n = Math.trunc(Number(v));
    return n >= 1 ? n : null;
  }
}
