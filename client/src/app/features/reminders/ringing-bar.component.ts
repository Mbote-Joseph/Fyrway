import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ReminderSchedulerService } from '../../core/services/reminder-scheduler.service';
import { IconComponent } from '../../shared/ui/icon.component';

/** Reminders that went off and nobody has answered yet. They ring again until opened, snoozed or stopped. */
@Component({
  selector: 'fy-ringing-bar',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (scheduler.ringing(); as list) {
      @if (list.length) {
        <section class="ringing" aria-label="Unanswered reminders" role="status">
          @for (r of list.slice(0, 3); track r.reminder.id) {
            <div class="row item">
              <span class="bell"><fy-icon name="bell" [size]="18" /></span>
              <span class="grow"><strong>{{ r.reminder.title }}</strong> <span class="small">{{ r.reminder.body }}</span></span>
              <button type="button" class="btn sm primary" (click)="scheduler.open(r.reminder)" [attr.aria-label]="'Open ' + r.reminder.title">Open</button>
              <button type="button" class="btn sm" (click)="scheduler.snooze(r.reminder.id)" [attr.aria-label]="'Snooze ' + r.reminder.title + ' for 10 minutes'">Snooze 10 min</button>
              <button type="button" class="btn sm" (click)="scheduler.stop(r.reminder.id)" [attr.aria-label]="'Stop ' + r.reminder.title">Stop</button>
            </div>
          }
          @if (list.length > 3) {
            <div class="row item"><span class="grow small">{{ list.length - 3 }} more</span>
              <button type="button" class="btn sm" (click)="stopAll()">Stop all {{ list.length }}</button></div>
          }
        </section>
      }
    }`,
  styles: [`
    .ringing { margin: var(--fyr-space-8) var(--fyr-space-16) 0; padding: 4px 12px; border-radius: var(--fyr-radius-12); background: var(--fyr-due-soon-bg); border: 1px solid var(--fyr-due-soon); color: var(--fyr-text); }
    .item { padding: 6px 0; gap: 8px; flex-wrap: wrap; }
    .item + .item { border-top: 1px solid var(--fyr-border); }
    .grow { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; }
    .bell { color: var(--fyr-due-soon); display: inline-flex; }
  `],
})
export class RingingBarComponent {
  protected readonly scheduler = inject(ReminderSchedulerService);
  protected stopAll() {
    for (const r of this.scheduler.ringing()) this.scheduler.stop(r.reminder.id);
  }
}
