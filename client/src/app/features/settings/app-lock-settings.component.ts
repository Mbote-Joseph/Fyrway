import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { validPasscode } from '../../core/domain/passcode';
import { AppLockService } from '../../core/services/app-lock.service';
import { ToastService } from '../../shared/ui/toast.service';

/** Settings → General → App lock. */
@Component({
  selector: 'fy-app-lock-settings',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="lock-h">
      <h2 id="lock-h">App lock</h2>
      <p class="muted small" style="margin:0">Ask for a passcode when Fyrway opens and when you come back to it, so client and money details stay private on a shared or lost device. The passcode stays on this device only.</p>
      @if (lock.enabled()) {
        <div class="row">
          <div class="field"><label for="lk-after">Lock again after</label>
            <select id="lk-after" class="select" [ngModel]="lock.afterMinutes()" (ngModelChange)="lock.setAfter(+$event)">
              <option [value]="0">Leaving the app</option><option [value]="1">1 minute away</option><option [value]="5">5 minutes away</option><option [value]="15">15 minutes away</option><option [value]="60">1 hour away</option>
            </select></div>
          <button type="button" class="btn" style="align-self:flex-end" (click)="lock.lockNow()">Lock now</button>
        </div>
        <form class="row" (submit)="$event.preventDefault(); change()" aria-label="Change or turn off the passcode">
          <div class="field"><label for="lk-cur">Current passcode</label><input id="lk-cur" class="input mono" type="password" inputmode="numeric" autocomplete="current-password" name="cur" [(ngModel)]="current" /></div>
          <div class="field"><label for="lk-new">New passcode <span class="muted">(to change)</span></label><input id="lk-new" class="input mono" type="password" inputmode="numeric" autocomplete="new-password" name="new" [(ngModel)]="next" /></div>
          <button type="submit" class="btn" style="align-self:flex-end" [disabled]="!current || !next">Change</button>
          <button type="button" class="btn danger" style="align-self:flex-end" (click)="off()" [disabled]="!current">Turn off</button>
        </form>
      } @else {
        <form class="row" (submit)="$event.preventDefault(); on()" aria-label="Set a passcode">
          <div class="field"><label for="lk-p1">Passcode (4–12 digits)</label><input id="lk-p1" class="input mono" type="password" inputmode="numeric" autocomplete="new-password" name="p1" [(ngModel)]="next" /></div>
          <div class="field"><label for="lk-p2">Type it again</label><input id="lk-p2" class="input mono" type="password" inputmode="numeric" autocomplete="new-password" name="p2" [(ngModel)]="again" /></div>
          <button type="submit" class="btn primary" style="align-self:flex-end" [disabled]="busy()">Turn on app lock</button>
        </form>
        <p class="muted small" style="margin:0">If you forget it, you'll need to remove the app's data on this device and restore a backup or sync again. Keep a backup.</p>
      }
    </section>
  `,
})
export class AppLockSettingsComponent {
  protected readonly lock = inject(AppLockService);
  private readonly toast = inject(ToastService);
  protected current = '';
  protected next = '';
  protected again = '';
  protected readonly busy = signal(false);

  protected async on() {
    if (!validPasscode(this.next)) {
      this.toast.error('Use 4 to 12 digits.');
      return;
    }
    if (this.next !== this.again) {
      this.toast.error('The two passcodes are different.');
      return;
    }
    this.busy.set(true);
    await this.lock.setPasscode(this.next, 1);
    this.busy.set(false);
    this.next = this.again = '';
    this.toast.success('App lock is on.');
  }

  protected async change() {
    if (!validPasscode(this.next)) {
      this.toast.error('Use 4 to 12 digits for the new passcode.');
      return;
    }
    if (!(await this.lock.disable(this.current))) {
      this.toast.error('The current passcode is wrong.');
      return;
    }
    await this.lock.setPasscode(this.next);
    this.current = this.next = '';
    this.toast.success('Passcode changed.');
  }

  protected async off() {
    if (!(await this.lock.disable(this.current))) {
      this.toast.error('The current passcode is wrong.');
      return;
    }
    this.current = '';
    this.toast.success('App lock is off.');
  }
}
