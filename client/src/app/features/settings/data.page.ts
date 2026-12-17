import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { PLATFORM } from '../../core/platform/platform';
import { ToastService } from '../../shared/ui/toast.service';
import { ConfirmService } from '../../shared/ui/confirm.service';
import { BackupService } from '../../core/services/backup.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { BackupError, DataExportService, parseBackup, readBackupBytes, type Backup, type ImportPlan } from '../../core/services/data-export.service';
import { DemoDataService } from '../../core/services/demo-data.service';
import { ENTITY_TYPES, type AutomationSettings, type EntityType } from '../../core/model/types';
import { formatDateTime } from '../../shared/util/format';
import { buildIcs, type CalendarItem } from '../../core/domain/ics';

export function entityLabel(e: EntityType): string {
  const s = e.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Settings → Data: backup, restore, CSV, demo data, deletion, storage. */
@Component({
  selector: 'fy-data-settings',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`.auto { border: 1px solid var(--fyr-border); border-radius: 12px; padding: 8px 16px 14px; margin: 0; display: grid; gap: 8px; min-width: 0; }`],
  template: `
    <div class="stack-lg">
      <section class="card stack">
        <h2>Back up and export</h2>
        <p class="muted">A backup holds every record in this workspace, including Trash, and can be restored on any device.
          <strong data-testid="last-backup">{{ backups.lastAt() ? 'Last backup: ' + when(backups.lastAt()!) + '.' : 'No backup yet.' }}</strong></p>
        <div class="row">
          <button class="btn primary" (click)="exportJson()">Export JSON backup</button>
          <button class="btn" (click)="toWhatsApp()"><fy-icon name="whatsapp" [size]="16" /> To my WhatsApp</button>
          @if (backups.server()?.email?.available) { <button class="btn" (click)="send('email')" [disabled]="sending()"><fy-icon name="mail" [size]="16" /> Email it to me</button> }
          @if (backups.server()?.whatsapp?.available) { <button class="btn" (click)="send('whatsapp')" [disabled]="sending()"><fy-icon name="whatsapp" [size]="16" /> Send it for me</button> }
        </div>
        <label class="checkbox"><input type="checkbox" [checked]="includeFiles()" (change)="includeFiles.set(!includeFiles())" /> Include attached files in the exported backup</label>
        @if (!backups.mobile) { <p class="muted small" style="margin:0">On a computer, “To my WhatsApp” saves the file and opens your own chat. Drop the file in to keep it there.</p> }
        <fieldset class="auto">
          <legend class="label">Regular backups</legend>
          <label class="checkbox"><input type="checkbox" [checked]="b().enabled" (change)="setBackup({ enabled: !b().enabled })" /> Back up regularly</label>
          @if (b().enabled) {
            <div class="row">
              <label class="sr-only" for="bk-f">How often to back up</label>
              <select id="bk-f" class="select" style="width:auto" [value]="b().frequency" (change)="setBackup({ frequency: $any($event.target).value })"><option value="daily" [selected]="b().frequency === 'daily'">Every day</option><option value="weekly" [selected]="b().frequency === 'weekly'">Every week</option></select>
              <label class="sr-only" for="bk-t">Backup time</label>
              <input id="bk-t" class="input" type="time" style="width:130px" [value]="b().time" (change)="setBackup({ time: $any($event.target).value })" />
            </div>
            @if (backups.server(); as sv) {
              <label class="checkbox"><input type="checkbox" [checked]="b().email" [disabled]="!sv.email.available" (change)="setBackup({ email: !b().email })" />
                <span>Email it to {{ sv.email.to }}@if (!sv.email.available) { <span class="muted small"> · email isn’t set up on your server yet</span> }</span></label>
              <label class="checkbox"><input type="checkbox" [checked]="b().whatsapp" [disabled]="!sv.whatsapp.available" (change)="setBackup({ whatsapp: !b().whatsapp })" />
                <span>Send it to my WhatsApp@if (sv.whatsapp.available) { <span class="mono"> {{ sv.whatsapp.to }}</span> } @else { <span class="muted small"> · {{ sv.whatsapp.reason }}</span> }</span></label>
              @if (sv.lastError) { <p class="banner danger" role="status">The last automatic backup failed: {{ sv.lastError }}</p> }
            }
            <p class="muted small" style="margin:0">{{ backups.automatic() ? 'Sent by the server, even when Fyrway is closed.' : 'Fyrway reminds you when a backup is due. Automatic sending needs sync, and email or WhatsApp set up on your server.' }}
              Backups hold client and billing details, so keep them private.</p>
          }
        </fieldset>
        <div class="row">
          <label for="csv-entity" class="label">CSV export</label>
          <select id="csv-entity" class="select" style="max-width:240px" [value]="csvEntity()" (change)="csvEntity.set($any($event.target).value)">
            @for (e of entities; track e) { <option [value]="e">{{ label(e) }}</option> }
          </select>
          <button class="btn" (click)="exportCsv()">Export CSV</button>
        </div>
        <div class="row">
          <button class="btn" (click)="exportCalendar()"><fy-icon name="calendar" /> Export calendar (.ics)</button>
          <span class="muted small">Task due dates, milestones, quote and invoice due dates as all-day events. Import the file into Google, Apple or Outlook Calendar; importing again later updates them.</span>
        </div>
      </section>

      <section class="card stack">
        <h2>Restore from backup</h2>
        <p class="muted">Records are merged by id: the newer version of each record wins, and nothing newer on this device is overwritten.</p>
        <div class="row"><button class="btn" (click)="pickBackup()">Choose backup file…</button></div>
        @if (importError()) { <div class="banner danger" role="alert">{{ importError() }}</div> }
        @if (plan(); as p) {
          <div class="stack" aria-live="polite">
            <p><strong>{{ backupName() }}</strong> · exported <span class="mono">{{ exportedAt() }}</span></p>
            <p>Restore preview: {{ p.totals.create }} new, {{ p.totals.update }} updated, {{ p.totals.restore }} restored from Trash, {{ p.totals.skip }} unchanged.</p>
            <div class="table-wrap">
              <table class="table">
                <caption class="sr-only">Restore preview by record type</caption>
                <thead><tr><th scope="col">Type</th><th scope="col" class="num">New</th><th scope="col" class="num">Updated</th><th scope="col" class="num">Restored</th><th scope="col" class="num">Unchanged</th></tr></thead>
                <tbody>
                  @for (r of planRows(); track r.entity) {
                    <tr><td>{{ label(r.entity) }}</td><td class="num mono">{{ r.c.create }}</td><td class="num mono">{{ r.c.update }}</td><td class="num mono">{{ r.c.restore }}</td><td class="num mono">{{ r.c.skip }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
            <div class="row">
              <button class="btn primary" (click)="applyImport()" [disabled]="p.totals.create + p.totals.update + p.totals.restore === 0 && !backupFile()?.files?.length">Restore backup</button>
              <button class="btn ghost" (click)="cancelImport()">Cancel</button>
            </div>
          </div>
        }
      </section>

      <section class="card stack">
        <h2>Demo data</h2>
        <p class="muted">Adds synthetic freelance, thesis, senior, side and personal projects with tasks, dependencies, requirements, notes,
          reminders, clients and USD, AED and KES invoices. Demo records are marked and can be removed at any time.</p>
        @if (demo.count() > 0) { <p>{{ demo.count() }} demo records in this workspace.</p> }
        <div class="row">
          <button class="btn" (click)="loadDemo()" [disabled]="busy()">Load demo data</button>
          <button class="btn danger" (click)="removeDemo()" [disabled]="busy() || demo.count() === 0">Remove demo data</button>
        </div>
      </section>

      <section class="card stack">
        <h2>Storage</h2>
        <p class="muted">Stored on this device in {{ storageKind }}.@if (estimate(); as e) { Using <span class="mono">{{ e }}</span>. }</p>
        @if (counts().length) {
          <div class="table-wrap">
            <table class="table">
              <caption class="sr-only">Records on this device</caption>
              <thead><tr><th scope="col">Type</th><th scope="col" class="num">Active</th><th scope="col" class="num">In Trash</th></tr></thead>
              <tbody>
                @for (c of counts(); track c.entity) {
                  <tr><td>{{ label(c.entity) }}</td><td class="num mono">{{ c.live }}</td><td class="num mono">{{ c.trash }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>

      <section class="card stack">
        <h2>Delete workspace data</h2>
        <p class="muted">Permanently removes every record in “{{ wsName() }}” from this device. Export a backup first.
          In a synced workspace the server copy is not deleted.</p>
        <div class="row"><button class="btn danger" (click)="deleteAll()">Delete workspace data…</button></div>
      </section>
    </div>`,
})
export class DataSettingsPage {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly data = inject(DataExportService);
  protected readonly demo = inject(DemoDataService);
  protected readonly backups = inject(BackupService);
  protected readonly b = computed(() => this.backups.settings().backup);
  protected readonly includeFiles = signal(false);
  protected readonly sending = signal(false);
  private readonly toast = inject(ToastService);
  private readonly confirm = inject(ConfirmService);

  protected readonly entities = ENTITY_TYPES.filter((e) => e !== 'workspace');
  protected readonly csvEntity = signal<EntityType>('task');
  protected readonly plan = signal<ImportPlan | null>(null);
  protected readonly backupFile = signal<Backup | null>(null);
  protected readonly backupName = signal('');
  protected readonly importError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly estimate = signal<string | null>(null);
  protected readonly wsName = computed(() => this.store.workspace()?.name ?? '');
  protected readonly storageKind = this.platform.kind === 'web' ? 'browser storage (IndexedDB)' : 'an on-device SQLite database';
  protected readonly counts = computed(() => this.data.counts());
  protected readonly exportedAt = computed(() => formatDateTime(this.backupFile()?.exportedAt ?? null));
  protected readonly planRows = computed(() => {
    const p = this.plan();
    return p ? (Object.entries(p.byEntity) as [EntityType, ImportPlan['totals']][]).map(([entity, c]) => ({ entity, c })) : [];
  });

  constructor() {
    void this.demo.refresh();
    void this.data.storageEstimate().then((e) => this.estimate.set(e && e.usage ? `${bytes(e.usage)} of ${bytes(e.quota)}` : null));
  }

  protected label(e: EntityType) {
    return entityLabel(e);
  }

  protected async exportJson() {
    const name = await this.backups.save(this.includeFiles());
    this.toast.success(`Backup saved as ${name}.`);
  }
  protected async toWhatsApp() {
    try {
      await this.backups.toWhatsApp();
      if (!this.backups.mobile) this.toast.show(this.backups.myPhone() ? 'Backup saved. Drop it into your WhatsApp chat.' : 'Backup saved. Add your WhatsApp number in Settings → Reminders to open your chat too.', { timeoutMs: 8000 });
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }
  protected async send(channel: 'email' | 'whatsapp') {
    this.sending.set(true);
    try {
      await this.backups.sendNow('backup', channel);
      this.toast.success(channel === 'email' ? 'Backup emailed.' : 'Backup sent on WhatsApp.');
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.sending.set(false);
    }
  }
  protected setBackup(patch: Partial<AutomationSettings['backup']>) {
    if (patch.time !== undefined && !/^\d{2}:\d{2}$/.test(patch.time)) return;
    this.backups.update({ backup: { ...this.b(), ...patch } });
  }
  protected when(iso: string) {
    return formatDateTime(iso);
  }

  protected async exportCalendar() {
    const items: CalendarItem[] = [];
    const clientName = (id: string | null | undefined) => (id ? this.store.get('client', id)?.name ?? '' : '');
    for (const t of this.store.list('task')()) {
      if (!t.dueDate || t.status === 'done' || t.status === 'cancelled') continue;
      const p = this.store.get('project', t.projectId);
      items.push({ uid: `task-${t.id}`, date: t.dueDate, title: `Due: ${t.title}`, description: [p?.name, clientName(t.clientId)].filter(Boolean).join(' · '), category: 'Task' });
    }
    for (const n of this.store.list('wbs_node')()) {
      if (!n.milestone || !n.milestoneDate) continue;
      const p = this.store.get('project', n.projectId);
      items.push({ uid: `milestone-${n.id}`, date: n.milestoneDate, title: `Milestone: ${n.title}`, description: p?.name ?? '', category: 'Milestone' });
    }
    for (const i of this.store.list('invoice')()) {
      if (!i.dueDate || i.status === 'draft' || i.status === 'void' || i.status === 'paid') continue;
      items.push({ uid: `invoice-${i.id}`, date: i.dueDate, title: `Payment due: ${i.number ?? 'invoice'} (${clientName(i.clientId)})`, category: 'Invoice' });
    }
    for (const q of this.store.list('quote')()) {
      if (!q.validUntil || (q.status !== 'draft' && q.status !== 'sent')) continue;
      items.push({ uid: `quote-${q.id}`, date: q.validUntil, title: `Quote ${q.number} expires (${clientName(q.clientId)})`, category: 'Quote' });
    }
    if (!items.length) {
      this.toast.show('Nothing with a date to export yet.');
      return;
    }
    const name = this.store.workspace()?.name || 'Fyrway';
    try {
      await this.platform.files.save('fyrway-calendar.ics', 'text/calendar', new TextEncoder().encode(buildIcs(items, name)));
      this.toast.success(`Exported ${items.length} calendar ${items.length === 1 ? 'event' : 'events'}.`);
    } catch (e) {
      this.toast.error(`Could not export: ${(e as Error).message}`);
    }
  }

  protected async exportCsv() {
    const name = await this.data.exportCsv(this.csvEntity());
    this.toast.success(`Exported ${name}.`);
  }

  protected async pickBackup() {
    this.importError.set(null);
    const f = await this.platform.files.pick(['application/json', '.json', 'text/plain', '.txt', 'application/gzip', '.gz']);
    if (!f) return;
    try {
      const b = parseBackup(await readBackupBytes(f.data));
      this.backupFile.set(b);
      this.backupName.set(f.name);
      this.plan.set(this.data.plan(b));
    } catch (e) {
      this.plan.set(null);
      this.importError.set(e instanceof BackupError ? e.message : 'The backup could not be read.');
    }
  }

  protected cancelImport() {
    this.plan.set(null);
    this.backupFile.set(null);
  }

  protected async applyImport() {
    const b = this.backupFile();
    if (!b) return;
    const done = this.data.apply(this.data.plan(b));
    const files = await this.data.restoreFiles(b);
    await this.store.flush();
    this.plan.set(null);
    this.backupFile.set(null);
    this.toast.success(`Backup restored: ${done.create} new, ${done.update} updated, ${done.restore} restored${files ? `, ${files} ${files === 1 ? 'file' : 'files'}` : ''}.`);
  }

  protected async loadDemo() {
    this.busy.set(true);
    try {
      const n = await this.demo.load();
      this.toast.success(`Demo data loaded (${n} records).`);
    } catch (e) {
      this.toast.error(`Could not load demo data: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.busy.set(false);
    }
  }

  protected async removeDemo() {
    if (!(await this.confirm.confirm('Remove demo data?', 'All demo projects, tasks, clients and invoices are permanently removed. Your own data stays.', { danger: true, confirmLabel: 'Remove demo data' })))
      return;
    this.busy.set(true);
    try {
      const n = await this.demo.remove();
      this.toast.success(`Demo data removed (${n} records).`);
    } finally {
      this.busy.set(false);
    }
  }

  protected async deleteAll() {
    const name = this.wsName();
    const typed = await this.confirm.prompt('Delete workspace data?', `Type the workspace name “${name}” to confirm`, {
      message: 'This permanently removes every project, task, note, client and invoice in this workspace from this device. It cannot be undone.',
      confirmLabel: 'Delete permanently',
    });
    if (typed === null) return;
    if (typed.trim() !== name) {
      this.toast.error('The name did not match. Nothing was deleted.');
      return;
    }
    const n = this.data.deleteWorkspaceData();
    await this.store.kvSet(`demo:ids:${this.store.activeWorkspaceId()}`, '{}');
    await this.store.flush();
    void this.demo.refresh();
    this.toast.success(`Deleted ${n} records from this device.`);
  }
}
