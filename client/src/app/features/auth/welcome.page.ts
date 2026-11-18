import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiError, AuthService, GOOGLE_ERRORS } from '../../core/services/auth.service';
import { ThemeService } from '../../core/services/theme.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { AuthFlow, PHONE_PATTERN, USERNAME_PATTERN, normalizePhone, passwordScore } from './auth-ui';

type Mode = 'login' | 'register';
type UsernameState = 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'unknown';

const STRENGTH = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'];

/** Welcome: sign in or create an account (email/username + password, or Google), or continue on this device. */
@Component({
  selector: 'fy-welcome',
  imports: [ReactiveFormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './welcome.page.html',
  styleUrl: './welcome.page.scss',
})
export class WelcomePage implements OnInit, OnDestroy {
  protected readonly auth = inject(AuthService);
  protected readonly theme = inject(ThemeService);
  private readonly flow = inject(AuthFlow);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly mode = signal<Mode>('login');
  protected readonly error = signal<string | null>(null);
  protected readonly fieldErrors = signal<Record<string, string>>({});
  protected readonly working = signal<'form' | 'google' | 'connecting' | null>(null);
  protected readonly googleEnabled = signal(false);
  protected readonly showPassword = signal(false);
  protected readonly submitted = signal(false);
  protected readonly usernameState = signal<UsernameState>('idle');
  protected readonly serverReady = this.auth.serverConfigured();
  protected readonly year = new Date().getFullYear();

  protected readonly loginForm = this.fb.group({
    identifier: ['', [Validators.required]],
    password: ['', [Validators.required]],
  });

  protected readonly registerForm = this.fb.group({
    firstName: ['', [Validators.required, Validators.maxLength(75)]],
    lastName: ['', [Validators.required, Validators.maxLength(75)]],
    username: ['', [Validators.required, Validators.pattern(USERNAME_PATTERN)]],
    email: ['', [Validators.required, Validators.email]],
    phone: ['', [Validators.required]],
    password: ['', [Validators.required, Validators.minLength(10)]],
  });

  private readonly pwValue = signal('');
  protected readonly strength = computed(() => passwordScore(this.pwValue()));
  protected readonly strengthLabel = computed(() => STRENGTH[this.strength()]);

  private usernameTimer: ReturnType<typeof setTimeout> | null = null;
  private usernameSeq = 0;
  private subs: { unsubscribe(): void }[] = [];

  ngOnInit() {
    if (this.route.snapshot.queryParamMap.get('mode') === 'register') this.mode.set('register');
    void this.auth.config().then((c) => this.googleEnabled.set(c.google));
    const r = this.registerForm.controls;
    this.subs.push(
      r.password.valueChanges.subscribe((v) => this.pwValue.set(v)),
      r.username.valueChanges.subscribe((v) => {
        const lower = v.toLowerCase().replace(/^@/, '');
        if (lower !== v) r.username.setValue(lower, { emitEvent: false });
        this.checkUsername(lower);
      }),
      r.email.valueChanges.subscribe((email) => {
        // Suggest a username from the email until the person types their own.
        if (r.username.dirty) return;
        const local = email.split('@')[0].toLowerCase().replace(/[^a-z0-9._]/g, '').replace(/^[._]+/, '').slice(0, 30);
        if (local.length >= 3) r.username.setValue(local);
      }),
    );
  }

  ngOnDestroy() {
    this.subs.forEach((s) => s.unsubscribe());
    if (this.usernameTimer) clearTimeout(this.usernameTimer);
  }

  protected setMode(m: Mode) {
    this.mode.set(m);
    this.error.set(null);
    this.fieldErrors.set({});
    this.submitted.set(false);
    this.showPassword.set(false);
  }

  /** Field-level message shown under an input (client validation after submit, or the server's). */
  protected fieldError(form: 'login' | 'register', name: string): string | null {
    const server = this.fieldErrors()[name];
    if (server) return server;
    if (!this.submitted()) return null;
    const c = form === 'login' ? this.loginForm.get(name) : this.registerForm.get(name);
    if (!c || c.valid) {
      if (name === 'phone' && form === 'register' && c?.value && !PHONE_PATTERN.test(normalizePhone(c.value))) return 'Enter 7–15 digits, with your country code, e.g. +254 712 345 678.';
      return null;
    }
    const e = c.errors ?? {};
    if (e['required']) return LABELS[name] + ' is required.';
    if (e['email']) return 'Enter a valid email address.';
    if (e['minlength']) return 'Use at least 10 characters.';
    if (e['pattern']) return 'Use 3–30 lowercase letters, numbers, dots or underscores.';
    return 'Check this field.';
  }

  private checkUsername(v: string) {
    if (this.usernameTimer) clearTimeout(this.usernameTimer);
    const seq = ++this.usernameSeq;
    if (!v) return this.usernameState.set('idle');
    if (!USERNAME_PATTERN.test(v)) return this.usernameState.set('invalid');
    if (!this.serverReady) return this.usernameState.set('unknown');
    this.usernameState.set('checking');
    this.usernameTimer = setTimeout(async () => {
      try {
        const r = await this.auth.usernameAvailable(v);
        if (seq === this.usernameSeq) this.usernameState.set(r.available ? 'available' : 'taken');
      } catch {
        if (seq === this.usernameSeq) this.usernameState.set('unknown');
      }
    }, 400);
  }

  protected async submitLogin() {
    this.submitted.set(true);
    this.error.set(null);
    this.fieldErrors.set({});
    if (this.loginForm.invalid) return;
    const { identifier, password } = this.loginForm.getRawValue();
    await this.run('form', async () => {
      await this.auth.login(identifier.trim(), password);
      return false;
    });
  }

  protected async submitRegister() {
    this.submitted.set(true);
    this.error.set(null);
    this.fieldErrors.set({});
    const v = this.registerForm.getRawValue();
    const phone = normalizePhone(v.phone);
    if (this.registerForm.invalid || !PHONE_PATTERN.test(phone)) {
      this.error.set('Please fix the highlighted fields.');
      return;
    }
    if (this.usernameState() === 'taken') {
      this.fieldErrors.set({ username: 'This username is taken.' });
      return;
    }
    await this.run('form', async () => {
      await this.auth.register({
        firstName: v.firstName.trim(),
        lastName: v.lastName.trim(),
        username: v.username.trim(),
        email: v.email.trim(),
        phone,
        password: v.password,
      });
      return true;
    });
  }

  protected async google() {
    this.error.set(null);
    if (!this.googleEnabled()) {
      const c = await this.auth.config();
      this.googleEnabled.set(c.google);
      if (!c.google) {
        this.error.set(GOOGLE_ERRORS['not_configured']);
        return;
      }
    }
    this.working.set('google');
    try {
      await this.auth.startGoogle();
      // Web navigates away; apps continue in the system browser and return via fyrway://auth/callback.
      if (this.auth.platformKind !== 'web') setTimeout(() => this.working.set(null), 4000);
    } catch (e) {
      this.working.set(null);
      this.error.set((e as Error).message);
    }
  }

  protected continueOffline() {
    this.auth.chooseOffline();
    void this.router.navigateByUrl('/today', { replaceUrl: true });
  }

  private async run(kind: 'form', fn: () => Promise<boolean>) {
    this.working.set(kind);
    try {
      const created = await fn();
      this.working.set('connecting');
      await this.flow.finish(created);
    } catch (e) {
      this.working.set(null);
      if (e instanceof ApiError) {
        const f: Record<string, string> = {};
        for (const [k, msgs] of Object.entries(e.fields)) f[k === 'non_field_errors' ? '_' : k] = msgs.join(' ');
        this.fieldErrors.set(f);
        this.error.set(
          e.network
            ? 'Could not reach the Fyrway server. Check your connection, or continue on this device for now.'
            : Object.keys(f).length
              ? 'Please fix the highlighted fields.'
              : e.message,
        );
      } else this.error.set((e as Error).message);
    }
  }
}

const LABELS: Record<string, string> = {
  identifier: 'Email or username',
  password: 'Password',
  firstName: 'First name',
  lastName: 'Last name',
  username: 'Username',
  email: 'Email',
  phone: 'Phone number',
};
