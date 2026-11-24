import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { isInternationalPhone } from '../../core/domain/phone';
import { REPEAT_CHOICES } from '../../core/domain/automation';
import { playChime } from '../../shared/util/chime';
import type { AutomationSettings, NudgeFrequency } from '../../core/model/types';
import { BackupService, type SendChannel } from '../../core/services/backup.service';
import { AuthService } from '../../core/services/auth.service';
import { SyncService } from '../../core/services/sync.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { PhoneInputComponent } from '../../shared/ui/phone-input.component';
import { ToastService } from '../../shared/ui/toast.service';

type Key = 'uninvoiced' | 'morning' | 'evening';
const ROWS: { key: Key; title: string; text: string }[] = [
  { key: 'uninvoiced', title: 'Work not invoiced', text: 'Finished tasks that aren’t on an invoice. Repeats until they are invoiced.' },
  { key: 'morning', title: 'Plan your day', text: 'What’s overdue and due today.' },
  { key: 'evening', title: 'Update your task list', text: 'Tasks left over, without an update, or waiting in your Inbox.' },
];

/** Settings → Reminders: automatic reminders and the daily summary by WhatsApp and email. Saved immediately. */
@Component({
  selector: 'fy-automation-settings',
  imports: [FormsModule, RouterLink, IconComponent, PhoneInputComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <section class="card stack" aria-labelledby="au-h">
    <h2 id="au-h"><fy-icon name="bell" /> Automatic reminders</h2>
    <p class="muted small" style="margin:0">Sent only when there is something to act on.</p>
    @for (r of rows; track r.key) {
      <div class="rule" role="group" [attr.aria-label]="r.title">
        <label class="checkbox grow"><input type="checkbox" [checked]="s()[r.key].enabled" (change)="set(r.key, { enabled: !s()[r.key].enabled })" />
          <span><strong>{{ r.title }}</strong><br /><span class="muted small">{{ r.text }}</span></span></label>
        @if (s()[r.key].enabled) {
          <div class="row when">
            <label class="sr-only" [for]="'au-f-' + r.key">How often: {{ r.title }}</label>
            <select class="select" [id]="'au-f-' + r.key" [ngModel]="s()[r.key].frequency" (ngModelChange)="set(r.key, { frequency: $event })">
              <option value="daily">Every day</option><option value="working_days">Working days</option><option value="weekly">Once a week</option>
            </select>
            <label class="sr-only" [for]="'au-t-' + r.key">Time: {{ r.title }}</label>
            <input class="input time" type="time" [id]="'au-t-' + r.key" [value]="s()[r.key].time" (change)="setTime(r.key, $any($event.target).value)" />
          </div>
        }
      </div>
    }
  </section>

  <section class="card stack" aria-labelledby="snd-h">
    <h2 id="snd-h"><fy-icon name="bell" /> Sound and repeats</h2>
    <div class="rule" style="border-top:0">
      <span class="grow"><strong>Ring again until answered</strong><br />
        <span class="muted small">Reminders with sound repeat until you open, snooze or stop them, for up to 3 hours.</span></span>
      <div class="row when">
        <label class="sr-only" for="au-rep">Ring again every</label>
        <select id="au-rep" class="select" [ngModel]="s().repeatMinutes" (ngModelChange)="backups.update({ repeatMinutes: +$event })">
          @for (m of repeatChoices; track m) { <option [ngValue]="m">{{ m ? 'Every ' + m + ' minutes' : 'Don’t repeat' }}</option> }
        </select>
        <button type="button" class="btn" (click)="play()"><fy-icon name="play" [size]="16" /> Play sound</button>
      </div>
    </div>
  </section>

  <section class="card stack" aria-labelledby="dg-h">
    <h2 id="dg-h"><fy-icon name="whatsapp" /> Your day on WhatsApp and email</h2>
    <div class="field phone"><label for="au-phone">Your WhatsApp number</label>
      <fy-phone-input inputId="au-phone" label="your WhatsApp number" [(ngModel)]="phoneDraft" (focusout)="savePhone()" [required]="false" />
      <span class="hint">For the plan, task reminders and backups you send to yourself.</span></div>
    @if (!automatic()) {
      <p class="muted small" style="margin:0">“Plan to my WhatsApp” on Today sends it in one tap.
        For automatic messages, <a routerLink="/settings/sync">sign in and turn on sync</a>.</p>
    } @else {
      <label class="checkbox"><input type="checkbox" [checked]="s().digestEmail" [disabled]="!backups.server()!.email.available" (change)="backups.update({ digestEmail: !s().digestEmail })" />
        <span>Email my plan at {{ s().morning.time }}@if (backups.server()!.email.available) { to <strong>{{ backups.server()!.email.to }}</strong> } @else { <span class="muted small"> · email isn’t set up on your server yet</span> }</span></label>
      <label class="checkbox"><input type="checkbox" [checked]="s().digestWhatsapp" [disabled]="!backups.server()!.whatsapp.available" (change)="backups.update({ digestWhatsapp: !s().digestWhatsapp })" />
        <span>WhatsApp my plan at {{ s().morning.time }}@if (backups.server()!.whatsapp.available) { to <strong class="mono">{{ backups.server()!.whatsapp.to }}</strong> } @else { <span class="muted small"> · {{ backups.server()!.whatsapp.reason }}</span> }</span></label>
      <div class="row">
        @if (backups.server()!.email.available) { <button type="button" class="btn sm" (click)="test('email')"><fy-icon name="mail" [size]="16" /> Email it now</button> }
        @if (backups.server()!.whatsapp.available) { <button type="button" class="btn sm" (click)="test('whatsapp')"><fy-icon name="whatsapp" [size]="16" /> WhatsApp it now</button> }
      </div>
    }
  </section>`,
  styles: [`
    :host { display: grid; gap: var(--fyr-space-24); }
    h2 { display: flex; align-items: center; gap: 8px; }
    .rule { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; padding: 10px 0; border-top: 1px solid var(--fyr-border); }
    .rule .grow { flex: 1 1 280px; }
    .when { flex-wrap: wrap; } .when .select { width: auto; } .time { width: 130px; }
    .phone { max-width: 460px; }
  `],
})
export class AutomationSettingsComponent {
  protected readonly backups = inject(BackupService);
  private readonly auth = inject(AuthService);
  private readonly sync = inject(SyncService);
  private readonly toast = inject(ToastService);
  protected readonly rows = ROWS;
  protected readonly repeatChoices = REPEAT_CHOICES;
  protected play = playChime;
  protected readonly s = this.backups.settings;
  protected phoneDraft = this.backups.myPhone();
  protected readonly automatic = computed(() => this.sync.isSynced() && this.auth.isSignedIn() && !!this.backups.server());

  constructor() {
    void this.backups.refresh();
  }

  protected set(key: Key, patch: { enabled?: boolean; frequency?: NudgeFrequency; time?: string }) {
    this.backups.update({ [key]: { ...this.s()[key], ...patch } } as Partial<AutomationSettings>);
  }
  protected setTime(key: Key, v: string) {
    if (/^\d{2}:\d{2}$/.test(v)) this.set(key, { time: v });
  }
  /** Saved when leaving the field, so half-typed numbers are never stored. */
  protected savePhone() {
    const v = this.phoneDraft ?? '';
    if (v === this.s().phone || (v && !isInternationalPhone(v))) return;
    this.backups.update({ phone: v });
    this.toast.show(v ? 'Your WhatsApp number is saved.' : 'Number removed.');
  }
  protected async test(channel: SendChannel) {
    try {
      await this.backups.sendNow('digest', channel);
      this.toast.success(channel === 'email' ? 'Plan emailed.' : 'Plan sent on WhatsApp.');
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }
}
