import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { PLATFORM, type NotificationCapabilities } from '../../core/platform/platform';
import { ReminderSchedulerService } from '../../core/services/reminder-scheduler.service';
import { offsetLabel, parseReminderKey, upcomingReminders } from '../../core/domain/reminders';
import { AutomationSettingsComponent } from './automation-settings.component';
import { ToastService } from '../../shared/ui/toast.service';
import { formatDateTime } from '../../shared/util/format';

interface UpcomingRow {
  id: string;
  title: string;
  at: string;
  detail: string;
  link: string;
  osScheduled: boolean;
}

/** Settings → Reminders: permission, platform capabilities, upcoming alerts, test notification. */
@Component({
  selector: 'fy-reminders-settings',
  imports: [RouterLink, AutomationSettingsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stack-lg">
      <fy-automation-settings />
      <section class="card stack" aria-labelledby="perm-h">
        <h2 id="perm-h">Notification permission</h2>
        <p>Permission: <strong data-testid="notif-permission">{{ permissionLabel() }}</strong></p>
        @switch (scheduler.permission()) {
          @case ('granted') { <p class="muted">Fyrway can show reminders on this device.</p> }
          @case ('denied') {
            <p class="banner danger" role="status">Notifications are blocked for Fyrway. Due reminders appear inside the app instead (a notice and the “Due now” list below). To get system alerts, allow notifications in your browser or system settings.</p>
          }
          @case ('unsupported') {
            <p class="banner" role="status">This platform cannot show system notifications. Due reminders appear inside the app instead.</p>
          }
          @default {
            <p class="muted">Allow notifications so reminders can alert you. Until then, due reminders appear inside the app.</p>
            <div class="row"><button class="btn primary" type="button" (click)="request()">Allow notifications</button></div>
          }
        }
        @if (caps(); as c) {
          <h3>What this platform supports</h3>
          <ul>
            <li>Reminders with the app closed: <strong>{{ c.closedApp === 'os' ? 'Yes (scheduled by the system)' : c.closedApp === 'helper' ? 'Yes (native helper)' : 'No — only while Fyrway is open' }}</strong></li>
            <li>Alarm mode: <strong>{{ c.alarm === 'native' ? 'Native alarms' : 'Shown as a regular notification (fallback)' }}</strong></li>
            @if (c.exact !== 'not_applicable') {
              <li>Exact timing: <strong>{{ c.exact === 'granted' ? 'Allowed' : 'Not allowed' }}</strong>
                @if (c.exact === 'denied') {
                  — reminders may arrive a few minutes late (inexact delivery chosen by the system).
                  @if (canOpenExact) { <button class="btn sm" type="button" (click)="openExact()">Open settings</button> }
                }
              </li>
            }
            @for (n of c.notes; track n) { <li>{{ n }}</li> }
          </ul>
          <p class="muted small">Delivery through Focus, Do Not Disturb or silent mode is controlled by your device and is not guaranteed.</p>
        }
        <div class="row">
          <button class="btn" type="button" (click)="test()">Send a test notification</button>
          @if (testAt()) { <span class="muted small" role="status">Test notification scheduled for <span class="mono">{{ fmt(testAt()!) }}</span>.</span> }
        </div>
      </section>

      @if (scheduler.inAppDue().length) {
        <section class="card stack" aria-labelledby="due-h">
          <h2 id="due-h">Due now</h2>
          <ul class="list">
            @for (d of scheduler.inAppDue(); track d.reminder.id) {
              <li class="list-item">
                <span class="grow"><strong>{{ d.reminder.title }}</strong> <span class="muted small">{{ d.missed ? 'Missed' : 'Due' }} at <span class="mono">{{ fmt(d.at) }}</span></span></span>
                <button class="btn sm" type="button" (click)="scheduler.open(d.reminder)" [attr.aria-label]="'Open ' + d.reminder.title">Open</button>
                <button class="btn sm" type="button" (click)="scheduler.snooze(d.reminder.id)" [attr.aria-label]="'Snooze ' + d.reminder.title + ' for 10 minutes'">Snooze 10 min</button>
                <button class="btn sm ghost" type="button" (click)="scheduler.dismiss(d.reminder.id)" [attr.aria-label]="'Dismiss ' + d.reminder.title">Dismiss</button>
              </li>
            }
          </ul>
        </section>
      }

      <section class="card stack" aria-labelledby="up-h">
        <div class="card-header">
          <h2 id="up-h">Upcoming alerts</h2>
          <button class="btn sm" type="button" (click)="refresh()">Refresh</button>
        </div>
        @if (rows().length === 0) {
          <p class="muted">No upcoming alerts. Add reminders from a task, milestone, project or issued invoice.</p>
        } @else {
          <div class="table-wrap">
            <table class="table" aria-label="Upcoming alerts">
              <thead><tr><th scope="col">Reminder</th><th scope="col">Fires at</th><th scope="col">When</th><th scope="col">System</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
              <tbody>
                @for (r of rows(); track r.id) {
                  <tr>
                    <td><a [routerLink]="r.link">{{ r.title }}</a></td>
                    <td class="mono">{{ fmt(r.at) }}</td>
                    <td>{{ r.detail }}</td>
                    <td>{{ r.osScheduled ? 'Scheduled' : 'Not yet handed to the system' }}</td>
                    <td><button class="btn sm ghost" type="button" (click)="scheduler.snooze(r.id)" [attr.aria-label]="'Snooze ' + r.title">Snooze</button></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        <p class="muted small">Only the next 30 days are handed to the system scheduler; later alerts are scheduled automatically as they get closer.
          @if (privacy()) { Privacy mode is on: notifications show “Fyrway reminder” without details. }</p>
      </section>
    </div>`,
})
export class RemindersSettingsPage implements OnInit, OnDestroy {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly toast = inject(ToastService);
  protected readonly scheduler = inject(ReminderSchedulerService);
  protected readonly caps = signal<NotificationCapabilities | null>(null);
  protected readonly testAt = signal<string | null>(null);
  protected readonly canOpenExact = !!this.platform.notifications.requestExactAlarm;
  private readonly pendingKeys = signal<Set<string>>(new Set());
  private readonly tick = signal(Date.now());
  private timer: ReturnType<typeof setInterval> | null = null;

  protected readonly privacy = computed(() => !!this.store.workspace()?.settings.privacyMode);
  protected readonly permissionLabel = computed(() => {
    switch (this.scheduler.permission()) {
      case 'granted':
        return 'Allowed';
      case 'denied':
        return 'Blocked';
      case 'unsupported':
        return 'Not available';
      default:
        return 'Not decided yet';
    }
  });

  protected readonly rows = computed<UpcomingRow[]>(() => {
    const keys = this.pendingKeys();
    const pendingIds = new Set([...keys].map((k) => parseReminderKey(k)?.reminderId).filter(Boolean));
    return upcomingReminders(this.store.list('reminder')(), new Date(this.tick()), 50).map(({ reminder, at }) => ({
      id: reminder.id,
      title: this.privacy() ? reminder.title : reminder.title,
      at,
      detail: reminder.state === 'snoozed' ? 'Snoozed' : offsetLabel(reminder.offsetMinutes),
      link: this.scheduler.deepLinkFor(reminder),
      osScheduled: pendingIds.has(reminder.id),
    }));
  });

  async ngOnInit() {
    this.caps.set(await this.platform.notifications.capabilities());
    this.scheduler.permission.set(await this.platform.notifications.permission());
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), 5000);
  }

  ngOnDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  protected async refresh() {
    await this.scheduler.reconcileNow();
    const pending = await this.platform.notifications.pending();
    this.pendingKeys.set(new Set(pending.map((p) => p.key ?? '').filter(Boolean)));
    this.tick.set(Date.now());
  }

  protected async request() {
    const p = await this.scheduler.requestPermission();
    if (p === 'denied') this.toast.error('Notifications are blocked. Due reminders will appear inside Fyrway.');
    this.caps.set(await this.platform.notifications.capabilities());
  }

  protected async openExact() {
    await this.platform.notifications.requestExactAlarm?.();
  }

  protected async test() {
    if (this.scheduler.permission() !== 'granted') {
      this.toast.show('Notifications are not allowed, so the test will appear inside Fyrway in 10 seconds.');
      setTimeout(() => this.toast.show('Reminder: Fyrway test reminder'), 10_000);
      this.testAt.set(new Date(Date.now() + 10_000).toISOString());
      return;
    }
    await this.scheduler.testNotification();
    this.testAt.set(new Date(Date.now() + 10_000).toISOString());
  }

  protected fmt(iso: string) {
    return formatDateTime(iso);
  }
}
