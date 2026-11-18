import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService, firstNameOf } from '../../core/services/auth.service';
import { SyncService } from '../../core/services/sync.service';
import { ToastService } from '../../shared/ui/toast.service';

/** Shared "after sign-in" step for the welcome and Google callback pages. */
@Injectable({ providedIn: 'root' })
export class AuthFlow {
  private readonly auth = inject(AuthService);
  private readonly sync = inject(SyncService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  /** Connect this device to the account's workspaces, greet, and open Today. */
  async finish(created: boolean): Promise<void> {
    const name = firstNameOf(this.auth.user());
    try {
      const r = await this.sync.connectAccount();
      if (created) this.toast.success(`Welcome to Fyrway${name ? ', ' + name : ''}! Your workspace now syncs to your account.`);
      else if (r.action === 'opened') this.toast.success(`Welcome back${name ? ', ' + name : ''}. ${r.workspace ?? 'Your workspace'} is on this device now.`);
      else this.toast.success(`Welcome back${name ? ', ' + name : ''}. Everything is up to date.`);
    } catch (e) {
      // Signed in, but the first sync failed (e.g. went offline). Sync retries automatically.
      this.toast.error(`Signed in. Sync will finish when the server is reachable (${(e as Error).message}).`);
    }
    await this.router.navigateByUrl('/today', { replaceUrl: true });
  }
}

/** Client-side checks that mirror the server's rules (the server stays the authority). */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._]{2,29}$/;
export const PHONE_PATTERN = /^\+?[0-9]{7,15}$/;

export function normalizePhone(v: string): string {
  let s = (v ?? '').replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  return s;
}

/** 0–4 rough strength score for the meter (length + character variety). */
export function passwordScore(p: string): number {
  if (!p) return 0;
  let s = 0;
  if (p.length >= 10) s++;
  if (p.length >= 14) s++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
  if (/\d/.test(p) && /[^A-Za-z0-9]/.test(p)) s++;
  return p.length < 10 ? Math.min(s, 1) : Math.max(1, s);
}
