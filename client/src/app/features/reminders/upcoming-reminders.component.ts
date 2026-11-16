import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { upcomingReminders } from '../../core/domain/reminders';
import { formatInstant, offsetText, reminderLink } from './reminder-util';

/** Next scheduled reminders across the workspace (used on Today). */
@Component({
  selector: 'fy-upcoming-reminders',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (items().length === 0) {
      <p class="muted">No upcoming reminders.</p>
    } @else {
      <ul class="list" aria-label="Upcoming reminders">
        @for (i of items(); track i.reminder.id) {
          <li>
            <a class="list-item" [routerLink]="i.link">
              <div class="grow">
                <div class="title truncate">{{ i.reminder.title }}</div>
                <div class="meta"><span class="mono">{{ i.when }}</span> · {{ i.offset }}{{ i.reminder.mode === 'alarm' ? ' · Alarm' : '' }}</div>
              </div>
            </a>
          </li>
        }
      </ul>
    }`,
})
export class UpcomingRemindersComponent {
  private readonly store = inject(StoreService);
  readonly limit = input(5);
  /** Re-evaluated each minute so past reminders drop off. */
  private readonly tick = signal(Date.now());

  constructor() {
    const h = setInterval(() => this.tick.set(Date.now()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(h));
  }

  protected readonly items = computed(() =>
    upcomingReminders(this.store.list('reminder')(), new Date(this.tick()), this.limit()).map((u) => ({
      ...u,
      when: formatInstant(u.at, u.reminder.timezone),
      offset: offsetText(u.reminder.offsetMinutes),
      link: reminderLink(this.store, u.reminder),
    })),
  );
}
