import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { AuthService } from '../../core/services/auth.service';
import { SyncService } from '../../core/services/sync.service';
import { PLATFORM } from '../../core/platform/platform';
import type { SyncConflict } from '../../core/model/types';
import { REJECTED_PREFIX } from '../../core/domain/sync';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { formatDateTime, relativeTime } from '../../shared/util/format';

interface FieldDiff {
  key: string;
  local: string;
  server: string;
}

const HIDDEN = new Set(['version', 'updatedAt', 'createdAt', 'workspaceId', 'id']);

function show(v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (typeof v === 'string') return v.length > 140 ? v.slice(0, 140) + '…' : v;
  const s = JSON.stringify(v);
  return s.length > 140 ? s.slice(0, 140) + '…' : s;
}

/** Field-level side-by-side diff for a conflict (local vs server). */
export function conflictDiff(c: Pick<SyncConflict, 'local' | 'server'>): FieldDiff[] {
  const l = (c.local ?? {}) as Record<string, unknown>;
  const s = (c.server ?? {}) as Record<string, unknown>;
  if (c.local === null) return [{ key: '(record)', local: 'Deleted on this device', server: 'Kept on the server' }];
  if (c.server === null) return [{ key: '(record)', local: 'Kept on this device', server: 'Deleted on the server' }];
  const keys = [...new Set([...Object.keys(l), ...Object.keys(s)])].filter((k) => !HIDDEN.has(k)).sort();
  return keys
    .filter((k) => JSON.stringify(l[k] ?? null) !== JSON.stringify(s[k] ?? null))
    .map((k) => ({ key: k, local: show(l[k]), server: show(s[k]) }));
}

/** Settings → Sync & account. */
@Component({
  selector: 'fy-sync-settings',
  imports: [ReactiveFormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Long button labels wrap instead of widening the page at large text sizes.
  styles: `.btn { white-space: normal; text-align: center; padding-block: 6px; max-width: 100%; }`,
  template: `
    <div class="stack-lg">
      <section class="card stack">
        <h2>Account</h2>
        <p class="muted">Sync server: <span class="mono">{{ auth.baseUrl() }}</span></p>
        @if (auth.user(); as u) {
          <p>Signed in as <strong>{{ u.email }}</strong>.</p>
          <div class="row">
            <a class="btn" routerLink="/settings/account">Edit profile</a>
            <button class="btn" type="button" (click)="signOut()">Sign out</button>
          </div>
          <p class="muted small">Signing out keeps every workspace and all unsynced changes on this device. They upload when you sign in again.</p>
          <details class="danger-zone">
            <summary>Delete account</summary>
            <form class="stack" [formGroup]="deleteForm" (ngSubmit)="deleteAccount()" style="max-width: 420px" aria-label="Delete account">
              <p class="small">This permanently deletes <strong>{{ u.email }}</strong> on the sync server, every workspace you own there (records, invoices, attachments) and your memberships in other workspaces. It can't be undone.</p>
              <p class="small">Everything on this device stays: your workspaces keep working locally and you can still export them from Settings → Data.</p>
              @if (u.hasPassword !== false) {
                <div class="field"><label for="del-pass">Password</label>
                  <input id="del-pass" class="input" type="password" formControlName="password" autocomplete="current-password" required /></div>
              }
              <div class="field"><label for="del-confirm">Type DELETE to confirm</label>
                <input id="del-confirm" class="input mono" formControlName="confirm" autocomplete="off" required /></div>
              @if (deleteError()) { <p class="banner danger" role="alert">{{ deleteError() }}</p> }
              <div class="row">
                <button class="btn danger" type="submit" [disabled]="auth.busy() || deleteForm.controls.confirm.value !== 'DELETE' || (u.hasPassword !== false && !deleteForm.controls.password.value)">Delete account permanently</button>
              </div>
            </form>
          </details>
        } @else {
          <p>Sign in to see your projects, tasks and invoices on every device. Changes made on one device show up on the others.</p>
          <div class="row">
            <a class="btn primary" routerLink="/welcome">Sign in</a>
            <a class="btn" routerLink="/welcome" [queryParams]="{ mode: 'register' }">Create account</a>
          </div>
          <p class="muted small">Your sign-in token is stored in {{ secureDescription }}.</p>
        }
      </section>

      <section class="card stack">
        <h2>Workspace sync</h2>
        @if (sync.isSynced()) {
          <p class="banner success"><span>Sync is on for <strong>{{ store.workspace()?.name }}</strong>.</span></p>
        } @else {
          <p>This workspace is <strong>local only</strong>. Everything stays on this device until you enable sync.</p>
          <div class="row">
            <button class="btn primary" type="button" [disabled]="!auth.isSignedIn() || enabling()" (click)="enable()">Enable sync for this workspace</button>
            @if (!auth.isSignedIn()) { <span class="muted small">Sign in first.</span> }
          </div>
        }
        @if (store.workspaces().length > 1) {
          <div class="stack" role="group" aria-labelledby="ws-list-h">
            <h3 id="ws-list-h">Workspaces on this device</h3>
            <ul class="list">
              @for (w of store.workspaces(); track w.id) {
                <li class="list-item">
                  <span class="grow">{{ w.name }} <span class="muted small">({{ w.mode === 'synced' ? 'synced' : 'this device only' }})</span></span>
                  @if (w.id === store.activeWorkspaceId()) { <span class="chip done">Open</span> }
                  @else { <button class="btn sm" type="button" (click)="switchTo(w.id)" [attr.aria-label]="'Switch to ' + w.name">Switch</button> }
                </li>
              }
            </ul>
          </div>
        }
        @if (auth.isSignedIn()) {
          <details (toggle)="loadRemote()">
            <summary>Open a workspace from your account on this device</summary>
            @if (remote().length === 0) { <p class="muted">No other workspaces on your account.</p> }
            <ul class="list">
              @for (w of remote(); track w.id) {
                <li class="list-item">
                  <span class="grow">{{ w.name }} <span class="muted small">({{ w.role }})</span></span>
                  @if (w.id === store.activeWorkspaceId()) { <span class="chip done">Open</span> }
                  @else { <button class="btn sm" type="button" (click)="open(w.id)" [attr.aria-label]="'Open ' + w.name + ' on this device'">Open on this device</button> }
                </li>
              }
            </ul>
          </details>
        }
        <div class="stack">
          <h3>What stays local and what is uploaded</h3>
          <ul>
            <li>Local-only workspaces never leave this device.</li>
            <li>In a synced workspace, every record (projects, tasks, notes and sketches, reminders, time, clients, invoices) is uploaded to your sync server over HTTPS, and attachments upload separately when you are online.</li>
            <li>Theme, the sign-in token and device preferences stay on this device.</li>
            <li>Invoice numbers and payments in a synced workspace are assigned by the server, so two devices can never reuse a number.</li>
            <li>Signing out, switching accounts or a failed upload never deletes local work.</li>
          </ul>
        </div>
      </section>

      @if (sync.isSynced() || pendingCount() > 0) {
        <section class="card stack" aria-labelledby="sync-status-h">
          <div class="card-header">
            <h2 id="sync-status-h">Status</h2>
            <button class="btn" type="button" (click)="syncNow()" [disabled]="sync.state() === 'syncing'">Sync now</button>
          </div>
          <div class="grid-3">
            <div class="kpi"><span class="value" data-testid="sync-state">{{ stateLabel() }}</span><span class="label">State</span></div>
            <div class="kpi"><span class="value mono">{{ pendingCount() }}</span><span class="label">Unsynced changes</span></div>
            <div class="kpi"><span class="value mono">{{ sync.lastSyncAt() ? when(sync.lastSyncAt()!) : 'Never' }}</span><span class="label">Last sync</span></div>
          </div>
          @if (sync.lastError()) { <p class="banner danger" role="status">Last attempt failed: {{ sync.lastError() }}. Changes are kept and retried automatically.</p> }

          @if (sync.failedOps().length) {
            <h3>Failed changes</h3>
            <div class="table-wrap">
              <table class="table">
                <caption class="sr-only">Changes that failed to upload</caption>
                <thead><tr><th scope="col">Type</th><th scope="col">Record</th><th scope="col">Attempts</th><th scope="col">Error</th></tr></thead>
                <tbody>
                  @for (o of sync.failedOps(); track o.opId) {
                    <tr>
                      <td>{{ o.entity }}</td>
                      <td>{{ title(o.data) }}</td>
                      <td class="num mono">{{ o.attempts }}</td>
                      <td>{{ errorOf(o.lastError) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="row"><button class="btn" type="button" (click)="retry()">Retry failed changes</button></div>
          }
        </section>
      }

      <section class="card stack" aria-labelledby="conflicts-h">
        <h2 id="conflicts-h">Conflicts</h2>
        @if (sync.conflicts().length === 0) {
          <p class="muted">No conflicts. When the same item is changed on two devices, it appears here so you can choose.</p>
        }
        @for (c of sync.conflicts(); track c.entity + c.id) {
          <article class="card stack" [attr.aria-label]="'Conflict: ' + title(c.local ?? c.server)">
            <div class="row between">
              <strong>{{ c.entity.replace('_', ' ') }} · {{ title(c.local ?? c.server) }}</strong>
              <span class="muted small mono">{{ when(c.detectedAt) }}</span>
            </div>
            <div class="table-wrap">
              <table class="table">
                <caption class="sr-only">Differences between this device and the server</caption>
                <thead><tr><th scope="col">Field</th><th scope="col">This device</th><th scope="col">Server</th></tr></thead>
                <tbody>
                  @for (d of diff(c); track d.key) {
                    <tr><td class="mono">{{ d.key }}</td><td>{{ d.local }}</td><td>{{ d.server }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
            @if (c.entity === 'note' && c.local && c.server) {
              <p class="muted small">Notes never lose data: the server version is kept and your version is saved as a “conflict copy” note.</p>
              <div class="row"><button class="btn primary" type="button" (click)="resolve(c, 'mine')">Keep both</button></div>
            } @else {
              <div class="row">
                <button class="btn primary" type="button" (click)="resolve(c, 'mine')">Keep mine</button>
                <button class="btn" type="button" (click)="resolve(c, 'theirs')">Use server</button>
              </div>
            }
          </article>
        }
      </section>
    </div>`,
})
export class SyncSettingsPage implements OnInit {
  protected readonly store = inject(StoreService);
  protected readonly auth = inject(AuthService);
  protected readonly sync = inject(SyncService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly confirm = inject(ConfirmService);
  protected readonly secureDescription = inject(PLATFORM).secure.description;

  protected readonly enabling = signal(false);
  protected readonly remote = signal<{ id: string; name: string; role: string | null }[]>([]);
  protected readonly pendingCount = computed(() => this.store.pendingOps());
  protected readonly stateLabel = computed(() => {
    switch (this.sync.state()) {
      case 'disabled':
        return this.auth.isSignedIn() ? 'Not syncing' : 'Signed out';
      case 'idle':
        return this.pendingCount() ? 'Waiting' : 'Up to date';
      case 'syncing':
        return 'Syncing…';
      case 'offline':
        return 'Offline';
      case 'error':
        return 'Error';
    }
  });

  protected readonly deleteError = signal<string | null>(null);
  protected readonly deleteForm = inject(FormBuilder).nonNullable.group({
    password: ['', [Validators.required]],
    confirm: ['', [Validators.required]],
  });

  protected async deleteAccount() {
    this.deleteError.set(null);
    const { password, confirm } = this.deleteForm.getRawValue();
    if (confirm !== 'DELETE' || (this.auth.user()?.hasPassword !== false && !password)) return;
    try {
      await this.auth.deleteAccount(password);
      this.deleteForm.reset();
      this.auth.chooseOffline();
      this.toast.success('Account deleted. Your data stays on this device.');
    } catch (e) {
      this.deleteError.set((e as Error).message);
    }
  }

  ngOnInit() {
    void this.sync.refreshStatus();
  }

  protected async signOut() {
    const n = this.store.pendingOps();
    if (n > 0) {
      const ok = await this.confirm.confirm('Sign out?', `${n} changes have not uploaded yet. They stay on this device and upload after you sign in again.`, { confirmLabel: 'Sign out' });
      if (!ok) return;
    }
    await this.auth.logout();
    this.toast.success('Signed out. Your data stays on this device.');
    await this.router.navigateByUrl('/welcome');
  }

  protected async switchTo(id: string) {
    await this.store.setActiveWorkspace(id);
    this.toast.success(`Switched to ${this.store.workspace()?.name ?? 'workspace'}.`);
  }

  protected async enable() {
    this.enabling.set(true);
    try {
      const n = await this.sync.enableSync();
      this.toast.success(`Sync enabled. Uploading ${n} records.`);
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.enabling.set(false);
    }
  }

  protected async loadRemote() {
    try {
      this.remote.set(await this.sync.remoteWorkspaces());
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }

  protected async open(id: string) {
    try {
      await this.sync.openRemoteWorkspace(id);
      this.toast.success(`Opened ${this.store.workspace()?.name ?? 'workspace'} on this device.`);
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }

  protected syncNow() {
    void this.sync.syncNow().then(() => this.toast.show(this.sync.lastError() ? 'Sync failed; will retry.' : 'Sync complete.'));
  }

  protected retry() {
    void this.sync.retryFailed();
  }

  protected async resolve(c: SyncConflict, choice: 'mine' | 'theirs') {
    await this.sync.resolve(c, choice);
    this.toast.success(choice === 'mine' ? 'Kept your version.' : 'Using the server version.');
  }

  protected diff(c: SyncConflict) {
    return conflictDiff(c);
  }

  protected title(d: unknown): string {
    const r = (d ?? {}) as { title?: string; name?: string; number?: string; ref?: string; id?: string };
    return r.title || r.name || r.number || r.ref || r.id?.slice(0, 8) || '(deleted)';
  }

  protected errorOf(e: string | null | undefined) {
    if (!e) return '—';
    return e.startsWith(REJECTED_PREFIX) ? `Rejected by server: ${e.slice(REJECTED_PREFIX.length)}` : `Network: ${e}`;
  }

  protected when(iso: string) {
    return `${formatDateTime(iso)} (${relativeTime(iso)})`;
  }
}
