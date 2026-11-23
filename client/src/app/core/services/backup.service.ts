import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { StoreService } from '../data/store.service';
import { automationSettings, backupDue } from '../domain/automation';
import { isInternationalPhone, whatsappUrl } from '../domain/phone';
import type { AutomationSettings } from '../model/types';
import { PLATFORM } from '../platform/platform';
import { openOutside } from '../../shared/util/open-chat';
import { AuthService } from './auth.service';
import { DataExportService } from './data-export.service';
import { SyncService } from './sync.service';

/** What the server can send for this workspace (`GET /api/workspaces/:id/automation`). */
export interface ServerAutomation {
  email: { available: boolean; to: string };
  whatsapp: { available: boolean; to: string; reason: string };
  owner: boolean;
  lastBackupAt: string | null;
  lastError: string | null;
}

export type SendChannel = 'email' | 'whatsapp';

/** Database backups: sent by the server on a schedule, or by hand to your own WhatsApp or email. */
@Injectable({ providedIn: 'root' })
export class BackupService {
  private readonly store = inject(StoreService);
  private readonly auth = inject(AuthService);
  private readonly sync = inject(SyncService);
  private readonly platform = inject(PLATFORM);
  private readonly data = inject(DataExportService);

  readonly server = signal<ServerAutomation | null>(null);
  /** Last time a backup left this device. */
  private readonly localAt = signal<string | null>(null);
  readonly mobile = (this.platform.kind === 'ios' || this.platform.kind === 'android') && !!this.platform.files.share;

  readonly settings = computed(() => automationSettings(this.store.workspace()?.settings));
  readonly lastAt = computed(() => {
    const all = [this.localAt(), this.server()?.lastBackupAt ?? null].filter((x): x is string => !!x).sort();
    return all[all.length - 1] ?? null;
  });
  /** The server sends scheduled backups for this workspace (and the last one didn't fail). */
  readonly automatic = computed(() => {
    const s = this.server();
    const b = this.settings().backup;
    if (!s || !this.sync.isSynced() || !b.enabled || s.lastError) return false;
    return (b.email && s.email.available) || (b.whatsapp && s.whatsapp.available);
  });
  readonly overdue = computed(() => {
    const b = this.settings().backup;
    return b.enabled && !this.automatic() && backupDue(this.lastAt(), b.frequency, new Date());
  });
  /** Your own number: the one set in Settings, else the one on your account. */
  readonly myPhone = computed(() => {
    const own = this.settings().phone;
    const account = (this.auth.user()?.phone ?? '').replace(/[\s()-]/g, '');
    return own || (isInternationalPhone(account) ? account : '');
  });

  constructor() {
    effect(() => {
      const ws = this.store.activeWorkspaceId();
      if (!ws || !this.store.ready()) return;
      this.server.set(null);
      void this.store.kvGet(`backup:lastAt:${ws}`).then((v) => this.localAt.set(v));
      if (this.sync.isSynced() && this.auth.isSignedIn()) void this.refresh();
    });
  }

  async refresh(): Promise<void> {
    const ws = this.store.activeWorkspaceId();
    if (!this.sync.isSynced() || !this.auth.isSignedIn()) {
      this.server.set(null);
      return;
    }
    try {
      const s = await this.auth.request<ServerAutomation>('GET', `/api/workspaces/${ws}/automation`);
      if (ws === this.store.activeWorkspaceId() && s?.email && s?.whatsapp) this.server.set(s);
    } catch {
      /* offline, or a server without this feature: send by hand */
    }
  }

  update(patch: Partial<AutomationSettings>) {
    const ws = this.store.workspace();
    if (!ws) return;
    this.store.update('workspace', ws.id, { settings: { ...ws.settings, automation: { ...automationSettings(ws.settings), ...patch } } });
  }

  async markDone(): Promise<void> {
    const at = new Date().toISOString();
    this.localAt.set(at);
    await this.store.kvSet(`backup:lastAt:${this.store.activeWorkspaceId()}`, at);
  }

  /** Save a backup file (download, save dialog, or the share sheet on phones). */
  async save(includeFiles: boolean): Promise<string> {
    const f = await this.data.backupFile(includeFiles);
    await this.platform.files.save(f.name, 'application/json', f.text);
    await this.markDone();
    return f.name;
  }

  /**
   * To your own WhatsApp. Phones: the share sheet with the file. Computers: saves the file
   * and opens your own chat, ready to drop it in.
   */
  async toWhatsApp(): Promise<void> {
    const f = await this.data.backupFile(false);
    const caption = `Fyrway backup, ${new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. To recover: Settings → Data → Restore from backup.`;
    if (this.mobile) {
      // WhatsApp doesn't accept .json files from the share sheet on every phone; text files always work.
      await this.platform.files.share!(f.name.replace(/\.json$/, '.txt'), 'text/plain', f.text, { text: caption });
    } else {
      const url = whatsappUrl(this.myPhone());
      // Open first: browsers only allow a new window straight from the click.
      if (url) openOutside(this.platform, `${url}?text=${encodeURIComponent(caption)}`);
      await this.platform.files.save(f.name, 'application/json', f.text);
    }
    await this.markDone();
  }

  /** Ask the server to send one now. */
  async sendNow(kind: 'backup' | 'digest', channel: SendChannel): Promise<void> {
    await this.sync.syncNow();
    await this.auth.request('POST', `/api/workspaces/${this.store.activeWorkspaceId()}/automation/send`, { kind, channel });
    await this.refresh();
  }
}
