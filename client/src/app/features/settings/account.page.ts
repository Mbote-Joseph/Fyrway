import { ChangeDetectionStrategy, Component, OnInit, effect, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService } from '../../core/services/auth.service';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { formatDateTime, relativeTime } from '../../shared/util/format';
import { PHONE_PATTERN, USERNAME_PATTERN, normalizePhone } from '../auth/auth-ui';

interface DeviceToken {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  current: boolean;
}

/** Settings → Account: profile, password and signed-in devices. */
@Component({
  selector: 'fy-account-settings',
  imports: [ReactiveFormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (auth.user(); as u) {
      <div class="stack-lg">
        <section class="card profile-head" aria-label="Your account">
          @if (u.avatarUrl) { <img class="avatar" [src]="u.avatarUrl" alt="" referrerpolicy="no-referrer" /> }
          @else { <span class="avatar initials" aria-hidden="true">{{ initials(u.name || u.username || u.email) }}</span> }
          <div class="grow">
            <h2>{{ u.name || u.username || u.email }}</h2>
            <p class="muted">{{ u.username ? '@' + u.username + ' · ' : '' }}{{ u.email }}</p>
            <div class="row">
              @if (u.googleLinked) { <span class="chip no-dot active">Google connected</span> }
              @if (u.hasPassword !== false) { <span class="chip no-dot">Password set</span> }
            </div>
          </div>
        </section>

        <section class="card stack" aria-labelledby="h-profile">
          <h2 id="h-profile">Profile</h2>
          <form class="stack" [formGroup]="profile" (ngSubmit)="saveProfile()" aria-label="Profile" novalidate>
            <div class="grid-2">
              <div class="field"><label for="ac-first">First name</label><input id="ac-first" class="input" formControlName="firstName" autocomplete="given-name" /></div>
              <div class="field"><label for="ac-last">Last name</label><input id="ac-last" class="input" formControlName="lastName" autocomplete="family-name" /></div>
              <div class="field">
                <label for="ac-user">Username</label>
                <input id="ac-user" class="input" formControlName="username" autocomplete="username" autocapitalize="none" [attr.aria-invalid]="!!err('username')" />
                @if (err('username'); as m) { <span class="error">{{ m }}</span> } @else { <span class="hint">Sign in with this or your email.</span> }
              </div>
              <div class="field">
                <label for="ac-phone">Phone number</label>
                <input id="ac-phone" class="input" type="tel" formControlName="phone" autocomplete="tel" placeholder="+254 712 345 678" [attr.aria-invalid]="!!err('phone')" />
                @if (err('phone'); as m) { <span class="error">{{ m }}</span> }
              </div>
              <div class="field"><label for="ac-email">Email</label><input id="ac-email" class="input" [value]="u.email" readonly aria-readonly="true" />
                <span class="hint">Your email identifies your account and can't be changed here.</span></div>
            </div>
            <div class="row"><button class="btn primary" type="submit" [disabled]="saving() || profile.pristine">Save profile</button></div>
          </form>
        </section>

        <section class="card stack" aria-labelledby="h-pass">
          <h2 id="h-pass">{{ u.hasPassword === false ? 'Set a password' : 'Change password' }}</h2>
          @if (u.hasPassword === false) { <p class="muted">You sign in with Google. Add a password to also sign in with your email or username.</p> }
          <form class="stack" [formGroup]="password" (ngSubmit)="savePassword()" aria-label="Password" style="max-width: 420px" novalidate>
            @if (u.hasPassword !== false) {
              <div class="field"><label for="ac-cur">Current password</label><input id="ac-cur" class="input" type="password" formControlName="current" autocomplete="current-password" /></div>
            }
            <div class="field"><label for="ac-new">New password</label><input id="ac-new" class="input" type="password" formControlName="next" autocomplete="new-password" />
              <span class="hint">At least 10 characters. Other devices are signed out when you change it.</span></div>
            @if (passwordError()) { <p class="banner danger" role="alert">{{ passwordError() }}</p> }
            <div class="row"><button class="btn" type="submit" [disabled]="saving() || password.controls.next.value.length < 10">{{ u.hasPassword === false ? 'Set password' : 'Change password' }}</button></div>
          </form>
        </section>

        <section class="card stack" aria-labelledby="h-dev">
          <h2 id="h-dev">Signed-in devices</h2>
          <ul class="list">
            @for (d of devices(); track d.id) {
              <li class="list-item">
                <span class="grow">{{ d.label || 'Unnamed device' }}
                  <span class="muted small">· signed in {{ when(d.created_at) }}@if (d.last_used_at) { · active {{ rel(d.last_used_at) }} }</span></span>
                @if (d.current) { <span class="chip done">This device</span> }
                @else { <button class="btn sm" type="button" (click)="revoke(d)" [attr.aria-label]="'Sign out ' + (d.label || 'device')">Sign out</button> }
              </li>
            } @empty { <li class="muted small">{{ devicesError() || 'Loading…' }}</li> }
          </ul>
        </section>
      </div>
    } @else {
      <section class="card stack">
        <h2>Account</h2>
        <p>Create a free account to keep your work in step on your Mac, iPhone and Android.</p>
        <div class="row">
          <a class="btn primary" routerLink="/welcome">Sign in</a>
          <a class="btn" routerLink="/welcome" [queryParams]="{ mode: 'register' }">Create account</a>
        </div>
      </section>
    }`,
  styles: `
    .profile-head { display: flex; gap: 16px; align-items: center; }
    .profile-head h2 { margin: 0 0 2px; }
    .profile-head p { margin: 0 0 8px; }
    .avatar { width: 64px; height: 64px; border-radius: 50%; object-fit: cover; flex: none; }
    .avatar.initials { display: grid; place-items: center; background: linear-gradient(135deg, var(--fyr-brand-accent), var(--fyr-brand-highlight)); color: #211725; font: 800 1.25rem var(--fyr-font); }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px 16px; }
  `,
})
export class AccountSettingsPage implements OnInit {
  protected readonly auth = inject(AuthService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly saving = signal(false);
  protected readonly serverErrors = signal<Record<string, string>>({});
  protected readonly passwordError = signal<string | null>(null);
  protected readonly devices = signal<DeviceToken[]>([]);
  protected readonly devicesError = signal<string | null>(null);

  protected readonly profile = this.fb.group({
    firstName: ['', [Validators.maxLength(75)]],
    lastName: ['', [Validators.maxLength(75)]],
    username: ['', [Validators.required, Validators.pattern(USERNAME_PATTERN)]],
    phone: [''],
  });
  protected readonly password = this.fb.group({ current: [''], next: [''] });

  constructor() {
    // Fill the form from the account (and again after it refreshes), unless the person is editing.
    effect(() => {
      const u = this.auth.user();
      if (u && this.profile.pristine) {
        this.profile.reset({ firstName: u.firstName ?? '', lastName: u.lastName ?? '', username: u.username ?? '', phone: u.phone ?? '' });
      }
    });
  }

  ngOnInit() {
    if (!this.auth.isSignedIn()) return;
    void this.auth.me().catch(() => undefined);
    void this.loadDevices();
  }

  protected err(name: string): string | null {
    const s = this.serverErrors()[name];
    if (s) return s;
    const c = this.profile.get(name);
    if (name === 'phone' && c?.value && !PHONE_PATTERN.test(normalizePhone(c.value))) return 'Enter 7–15 digits with your country code.';
    if (name === 'username' && c?.invalid && c.dirty) return 'Use 3–30 lowercase letters, numbers, dots or underscores.';
    return null;
  }

  protected async saveProfile() {
    this.serverErrors.set({});
    const v = this.profile.getRawValue();
    const phone = normalizePhone(v.phone);
    if (this.profile.invalid || (phone && !PHONE_PATTERN.test(phone))) return;
    this.saving.set(true);
    try {
      await this.auth.updateProfile({ firstName: v.firstName.trim(), lastName: v.lastName.trim(), username: v.username.trim().toLowerCase(), phone });
      this.profile.markAsPristine();
      const u = this.auth.user();
      if (u) this.profile.reset({ firstName: u.firstName ?? '', lastName: u.lastName ?? '', username: u.username ?? '', phone: u.phone ?? '' });
      this.toast.success('Profile saved.');
    } catch (e) {
      if (e instanceof ApiError && Object.keys(e.fields).length) {
        this.serverErrors.set(Object.fromEntries(Object.entries(e.fields).map(([k, m]) => [k, m.join(' ')])));
      } else this.toast.error((e as Error).message);
    } finally {
      this.saving.set(false);
    }
  }

  protected async savePassword() {
    this.passwordError.set(null);
    const { current, next } = this.password.getRawValue();
    this.saving.set(true);
    try {
      await this.auth.changePassword(current, next);
      this.password.reset();
      this.toast.success('Password saved. Other devices were signed out.');
      void this.loadDevices();
    } catch (e) {
      const f = e instanceof ApiError ? Object.values(e.fields).flat().join(' ') : '';
      this.passwordError.set(f || (e as Error).message);
    } finally {
      this.saving.set(false);
    }
  }

  private async loadDevices() {
    try {
      const r = await this.auth.request<DeviceToken[] | { results: DeviceToken[] }>('GET', '/api/auth/tokens');
      this.devices.set(Array.isArray(r) ? r : r.results);
      this.devicesError.set(null);
    } catch (e) {
      this.devicesError.set((e as Error).message);
    }
  }

  protected async revoke(d: DeviceToken) {
    const ok = await this.confirm.confirm('Sign out this device?', `“${d.label || 'This device'}” will need to sign in again. Its local data stays on it.`, { confirmLabel: 'Sign out device' });
    if (!ok) return;
    try {
      await this.auth.request('DELETE', `/api/auth/tokens/${d.id}`);
      this.devices.update((l) => l.filter((x) => x.id !== d.id));
      this.toast.success('Device signed out.');
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }

  protected initials(n: string): string {
    const p = n.trim().split(/[\s@._]+/).filter(Boolean);
    return ((p[0]?.[0] ?? '') + (p.length > 1 ? p[1][0] : '')).toUpperCase() || '?';
  }
  protected when(iso: string) {
    return formatDateTime(iso);
  }
  protected rel(iso: string) {
    return relativeTime(iso);
  }
}
