import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StoreService } from '../../core/data/store.service';
import { defaultSettings } from '../../core/data/defaults';
import { COUNT_PRESETS, countFromDate, countFromSetting, taskCounts } from '../../core/domain/productivity';
import { ClockService } from '../../core/services/clock.service';
import { WorkFactsService } from '../../core/services/work-facts.service';
import { formatDate } from '../../shared/util/format';

/** Task totals counted from a day you choose (kept in the workspace, so every device counts the same). */
@Component({
  selector: 'fy-task-count',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <div class="field"><label for="tc-from">Count from</label>
        <select id="tc-from" class="select" [ngModel]="mode()" (ngModelChange)="choose($event)">
          @for (p of presets; track p.value) { <option [value]="p.value">{{ p.label }}</option> }
          <option value="date">A date…</option>
        </select></div>
      @if (mode() === 'date') {
        <div class="field"><label for="tc-date">Start date</label>
          <input id="tc-date" class="input" type="date" [max]="today()" [value]="customDate()" (change)="setDate($any($event.target))" /></div>
      }
    </div>
    <dl class="counts" data-testid="task-counts">
      <div><dt>Completed</dt><dd class="mono">{{ counts().completed }}</dd></div>
      <div><dt>Added</dt><dd class="mono">{{ counts().added }}</dd></div>
      <div><dt>Open now</dt><dd class="mono">{{ facts.open().length }}</dd></div>
    </dl>
    <p class="muted small since">{{ since() }}</p>`,
  styles: [`
    :host { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 32px; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px 12px; }
    .controls .field { flex: 1 1 140px; min-width: 0; max-width: 220px; }
    .controls { flex: 0 1 auto; min-width: 0; }
    .counts { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 0; }
    .counts div { display: flex; flex-direction: column-reverse; }
    dt { color: var(--fyr-text-muted); font-size: 0.75rem; }
    dd { margin: 0; font-size: 1.25rem; font-weight: 700; }
    .since { margin: 0; flex-basis: 100%; }
  `],
})
export class TaskCountComponent {
  private readonly store = inject(StoreService);
  private readonly clock = inject(ClockService);
  protected readonly facts = inject(WorkFactsService);

  protected readonly presets = COUNT_PRESETS;
  protected readonly today = this.clock.today;
  private readonly choice = computed(() => countFromSetting(this.store.workspace()?.settings?.taskCountFrom, this.today()));
  protected readonly mode = linkedSignal<string>(() => (COUNT_PRESETS.some((p) => p.value === this.choice()) ? this.choice() : 'date'));
  private readonly from = computed(() => countFromDate(this.choice(), this.today()));
  protected readonly customDate = computed(() => this.from() ?? this.today());
  protected readonly counts = computed(() => taskCounts(this.store.list('task')(), this.from()));
  protected readonly since = computed(() => {
    const f = this.from();
    return f ? `Completed and added since ${formatDate(f)}.` : 'Completed and added since you started.';
  });

  protected choose(v: string) {
    this.mode.set(v);
    if (v !== 'date') this.save(v);
    // "A date…" starts on the day already being counted from, until you pick another.
    else this.save(this.customDate());
  }
  protected setDate(el: HTMLInputElement) {
    if (countFromSetting(el.value, this.today()) === el.value) this.save(el.value);
    else el.value = this.customDate();
  }
  private save(taskCountFrom: string) {
    const ws = this.store.workspace();
    if (!ws || ws.settings?.taskCountFrom === taskCountFrom) return;
    this.store.update('workspace', ws.id, { settings: { ...(ws.settings ?? defaultSettings()), taskCountFrom } });
  }
}
