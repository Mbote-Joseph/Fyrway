import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { ApiError, AuthService } from '../../core/services/auth.service';
import { SyncService } from '../../core/services/sync.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';

type Role = 'owner' | 'editor' | 'viewer';
interface Member {
  userId: string;
  email: string;
  name?: string;
  role: Role;
}

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };

/** Settings → People: who shares this workspace (its tasks, files and invoices). */
@Component({
  selector: 'fy-people-settings',
  imports: [FormsModule, RouterLink, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="stack-lg">
    <section class="card stack" aria-labelledby="pp-h">
      <h2 id="pp-h">People in {{ store.workspace()?.name }}</h2>
      @if (!ready()) {
        <p class="muted">To share tasks and files with other people, sign in and <a routerLink="/settings/sync">turn on sync for this workspace</a>.</p>
      } @else {
        <p class="muted">Everyone here sees the whole workspace: tasks, files, clients and invoices.</p>
        @if (error()) { <p class="banner danger" role="alert">{{ error() }}</p> }
        <ul class="list" aria-label="Members">
          @for (m of members(); track m.userId) {
            <li class="list-item">
              <div class="grow"><div class="title">{{ m.name || m.email }}@if (m.userId === me()) { <span class="muted small"> (you)</span> }</div>
                <div class="meta">{{ m.email }}</div></div>
              @if (owner() && m.role !== 'owner') {
                <label class="sr-only" [for]="'role-' + m.userId">Access for {{ m.email }}</label>
                <select class="select role" [id]="'role-' + m.userId" [ngModel]="m.role" (ngModelChange)="setRole(m, $event)">
                  <option value="editor">Can edit</option><option value="viewer">Can view</option>
                </select>
                <button type="button" class="btn sm ghost" (click)="remove(m)" [attr.aria-label]="'Remove ' + m.email">Remove</button>
              } @else { <span class="chip no-dot planned">{{ labels[m.role] }}</span> }
            </li>
          } @empty { @if (!error()) { <li class="muted" aria-busy="true">Loading…</li> } }
        </ul>
      }
    </section>
    @if (ready() && owner()) {
      <section class="card stack" aria-labelledby="pi-h">
        <h2 id="pi-h">Add someone</h2>
        <form class="row add" (submit)="$event.preventDefault(); invite()" aria-label="Add someone">
          <div class="field grow"><label for="pi-email">Their Fyrway email</label>
            <input id="pi-email" class="input" type="email" name="email" [(ngModel)]="email" autocomplete="off" required /></div>
          <div class="field"><label for="pi-role">Access</label>
            <select id="pi-role" class="select" name="role" [(ngModel)]="role"><option value="editor">Can edit</option><option value="viewer">Can view</option></select></div>
          <button class="btn primary" type="submit" [disabled]="busy() || !email.trim()"><fy-icon name="users" /> Add</button>
        </form>
        <p class="muted small" style="margin:0">They need a Fyrway account first. On their device they open this workspace from Settings → Sync &amp; account.</p>
      </section>
    }
  </div>`,
  styles: [`.role { width: auto; } .add { align-items: flex-end; } .add .grow { flex: 1 1 240px; }`],
})
export class PeopleSettingsPage {
  protected readonly store = inject(StoreService);
  private readonly auth = inject(AuthService);
  private readonly sync = inject(SyncService);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);

  protected readonly labels = ROLE_LABEL;
  protected readonly members = signal<Member[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected email = '';
  protected role: Role = 'editor';
  protected readonly ready = computed(() => this.sync.isSynced() && this.auth.isSignedIn());
  protected readonly me = computed(() => this.auth.user()?.id ?? '');
  protected readonly owner = computed(() => this.members().some((m) => m.userId === this.me() && m.role === 'owner'));

  constructor() {
    effect(() => {
      this.store.activeWorkspaceId();
      if (this.ready()) void this.load();
    });
  }

  private path(id = '') {
    return `/api/workspaces/${this.store.activeWorkspaceId()}/members${id ? '/' + id : ''}`;
  }

  private async load() {
    this.error.set(null);
    try {
      this.members.set(await this.auth.request<Member[]>('GET', this.path()));
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  private async run(fn: () => Promise<unknown>, done: string) {
    this.busy.set(true);
    try {
      await fn();
      this.toast.success(done);
      await this.load();
      return true;
    } catch (e) {
      this.toast.error(e instanceof ApiError && e.code === 'user_not_found' ? 'No Fyrway account uses that email yet. Ask them to create one first.' : (e as Error).message);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  protected async invite() {
    const email = this.email.trim();
    if (!email) return;
    if (await this.run(() => this.auth.request('POST', this.path(), { email, role: this.role }), `${email} added.`)) this.email = '';
  }

  protected setRole(m: Member, role: Role) {
    void this.run(() => this.auth.request('PATCH', this.path(m.userId), { role }), `${m.email}: ${ROLE_LABEL[role].toLowerCase()}.`);
  }

  protected async remove(m: Member) {
    const ok = await this.confirm.confirm(`Remove ${m.name || m.email}?`, 'They lose access to this workspace on the server. Copies already on their devices stay there.', { danger: true, confirmLabel: 'Remove' });
    if (ok) void this.run(() => this.auth.request('DELETE', this.path(m.userId)), `${m.email} removed.`);
  }
}
