import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AppLockService } from '../../core/services/app-lock.service';
import { ClockService } from '../../core/services/clock.service';

/** Full-screen passcode prompt shown while the app is locked. */
@Component({
  selector: 'fy-lock-screen',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { position: fixed; inset: 0; z-index: 10000; display: grid; place-items: center; background: var(--fyr-bg, #FFF7EF); padding: 24px; }
    form { width: min(340px, 100%); display: grid; gap: 14px; text-align: center; }
    img { margin: 0 auto 8px; }
    .input { text-align: center; font-size: 1.5rem; letter-spacing: .4em; }
    .error { color: var(--fyr-blocked); min-height: 1.25em; margin: 0; }
  `],
  template: `
    <form role="dialog" aria-modal="true" aria-labelledby="lock-h" (submit)="$event.preventDefault(); submit()">
      <img src="brand/Fyrway_Horizontal_Light.svg" alt="" height="32" />
      <h1 id="lock-h" style="margin:0; font-size: 1.25rem">Fyrway is locked</h1>
      <label for="lock-pin" class="muted">Enter your passcode</label>
      <input #pin id="lock-pin" class="input mono" type="password" inputmode="numeric" autocomplete="current-password" maxlength="12" name="pin" [(ngModel)]="pinValue" [disabled]="busy() || waiting() > 0" />
      <p class="error" role="alert">{{ waiting() > 0 ? 'Too many tries. Wait ' + waiting() + ' s.' : error() }}</p>
      <button class="btn primary" type="submit" [disabled]="busy() || waiting() > 0 || pinValue.length < 4">Unlock</button>
      <p class="muted small" style="margin:0">Forgot it? Remove the app's data on this device, then restore a backup or sign in to sync.</p>
    </form>
  `,
})
export class LockScreenComponent {
  private readonly lock = inject(AppLockService);
  private readonly clock = inject(ClockService);
  private readonly pin = viewChild<ElementRef<HTMLInputElement>>('pin');
  protected pinValue = '';
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private readonly tick = signal(0);
  protected readonly waiting = computed(() => {
    this.tick();
    this.clock.now();
    return Math.max(0, Math.ceil((this.lock.waitUntil() - Date.now()) / 1000));
  });

  constructor() {
    afterNextRender(() => this.pin()?.nativeElement.focus());
    const t = setInterval(() => this.tick.update((n) => n + 1), 1000);
    globalThis.addEventListener?.('beforeunload', () => clearInterval(t));
  }

  protected async submit() {
    this.busy.set(true);
    const ok = await this.lock.unlock(this.pinValue);
    this.busy.set(false);
    this.pinValue = '';
    if (!ok) {
      this.error.set('Wrong passcode.');
      setTimeout(() => this.pin()?.nativeElement.focus());
    }
  }
}
