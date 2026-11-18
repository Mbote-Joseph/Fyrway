import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService, GOOGLE_ERRORS } from '../../core/services/auth.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { AuthFlow } from './auth-ui';

/** Lands here after Google: `#/auth/callback?code=…&state=…` (web) or the fyrway://auth/callback deep link (apps). */
@Component({
  selector: 'fy-auth-callback',
  imports: [RouterLink, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cb">
      <div class="card stack" role="status" aria-live="polite">
        @if (error()) {
          <span class="icon bad"><fy-icon name="warning" [size]="28" /></span>
          <h1>Couldn't sign you in</h1>
          <p class="muted">{{ error() }}</p>
          <a class="btn primary" routerLink="/welcome" [replaceUrl]="true">Back to sign in</a>
        } @else {
          <span class="spinner" aria-hidden="true"></span>
          <h1>{{ step() }}</h1>
          <p class="muted">This only takes a moment.</p>
        }
      </div>
    </div>
  `,
  styles: `
    .cb { min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: var(--fyr-background); }
    .card { max-width: 400px; width: 100%; text-align: center; align-items: center; padding: 36px 28px; }
    h1 { font-size: 1.375rem; margin: 8px 0 0; }
    p { margin: 0; }
    .icon.bad { color: var(--fyr-blocked); }
    .btn { margin-top: 8px; }
    .spinner { width: 32px; height: 32px; border-radius: 50%; border: 3px solid var(--fyr-border); border-top-color: var(--fyr-brand-accent); animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class AuthCallbackPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly flow = inject(AuthFlow);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly error = signal<string | null>(null);
  protected readonly step = signal('Signing you in…');

  ngOnInit() {
    // React to every callback link (a second sign-in can land while this page is open).
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((q) => {
      const code = q.get('code');
      const err = q.get('error');
      if (!code && !err) {
        // Our own clean-up navigation below, or a bare visit.
        if (!this.handled) this.error.set('Google sign-in did not complete. Please try again.');
        return;
      }
      this.handled = true;
      void this.handle(code, q.get('state') ?? '', err);
    });
  }

  private handled = false;

  private async handle(code: string | null, state: string, err: string | null) {
    this.error.set(null);
    this.step.set('Signing you in…');
    if (err || !code) {
      this.error.set(GOOGLE_ERRORS[err ?? ''] ?? 'Google sign-in did not complete. Please try again.');
      return;
    }
    // Drop the one-time code from the address bar / history right away.
    void this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    try {
      const { created } = await this.auth.completeGoogle(code, state);
      this.step.set(created ? 'Setting up your workspace…' : 'Syncing your workspace…');
      await this.flow.finish(created);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }
}
