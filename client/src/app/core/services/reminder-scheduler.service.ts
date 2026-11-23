import { DestroyRef, Injectable, Injector, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { StoreService } from '../data/store.service';
import { nowIso } from '../data/ids';
import type { Invoice, Project, Reminder, Task, UUID, WbsNode } from '../model/types';
import { PLATFORM, type NotificationAction, type NotificationBridge, type PermissionState } from '../platform/platform';
import {
  applyReminderPatches,
  dismissReminder,
  onTargetChanged,
  parseReminderKey,
  reconcileReminders,
  remindersDueForInApp,
  snoozeReminder,
  type InAppReminder,
} from '../domain/reminders';
import { localToInstant } from '../domain/recurrence';
import { NUDGE_LINKS, automationSettings, nudgeKindOf, planNudges } from '../domain/automation';
import { defaultSettings } from '../data/defaults';
import { BackupService } from './backup.service';
import { WorkFactsService } from './work-facts.service';
import { totalsForInvoice, statusAfterPayment } from '../domain/invoice';
import { ToastService } from '../../shared/ui/toast.service';

export const DEFAULT_SNOOZE_MINUTES = 10;
export const TEST_KEY_PREFIX = 'test@';

export interface ReminderRunInput {
  reminders: readonly Reminder[];
  now: string;
  privacyMode: boolean;
  deepLinkFor: (r: Reminder) => string;
  /** False → the reminder's target can no longer be reminded about (e.g. paid invoice). */
  eligible?: (r: Reminder) => boolean;
}

export interface ReminderRunResult {
  permission: PermissionState;
  patches: { id: UUID; patch: Partial<Reminder> }[];
  scheduled: number;
  cancelled: number;
  missed: { reminderId: UUID; at: string; title: string }[];
  /** Due/missed reminders to show inside the app (fallback when OS notifications are unavailable). */
  inApp: InAppReminder[];
}

const isActive = (r: Reminder) => !r.deletedAt && (r.state === 'scheduled' || r.state === 'snoozed' || r.state === 'missed');

/**
 * Framework-free scheduling core: permission handling, eligibility, idempotent
 * reconciliation against the OS queue (cancel before schedule) and forced
 * replacement when the visible text changed (title edit / privacy toggle).
 */
export class ReminderEngine {
  private readonly sigs = new Map<UUID, string>();

  constructor(private readonly bridge: NotificationBridge) {}

  async run(input: ReminderRunInput): Promise<ReminderRunResult> {
    const patches: ReminderRunResult['patches'] = [];
    const live: Reminder[] = [];
    for (const r of input.reminders) {
      if (r.deletedAt) continue;
      if (input.eligible && isActive(r) && !input.eligible(r)) {
        patches.push({ id: r.id, patch: { state: 'cancelled', nextFireAt: null, snoozedUntil: null } });
        live.push({ ...r, state: 'cancelled', nextFireAt: null });
        continue;
      }
      live.push(r);
    }
    const permission = await this.bridge.permission();
    if (permission !== 'granted') {
      // Nothing reaches the OS: keep records untouched so due items surface in-app.
      const pending = await this.bridge.pending().catch(() => []);
      if (pending.length) await this.bridge.cancel(pending.map((p) => p.osId));
      return { permission, patches, scheduled: 0, cancelled: pending.length, missed: [], inApp: remindersDueForInApp(live, input.now) };
    }
    // The Settings test notification is not a reminder record: leave it alone.
    const pending = (await this.bridge.pending()).filter((p) => !p.key?.startsWith(TEST_KEY_PREFIX));
    const force: UUID[] = [];
    for (const r of live) {
      const sig = `${r.title}\u0000${r.body}\u0000${input.privacyMode}\u0000${r.sound}\u0000${r.mode}`;
      const prev = this.sigs.get(r.id);
      if (prev !== undefined && prev !== sig) force.push(r.id);
      this.sigs.set(r.id, sig);
    }
    const res = reconcileReminders({
      reminders: live,
      pending,
      now: input.now,
      privacyMode: input.privacyMode,
      deepLinkFor: input.deepLinkFor,
      forceReschedule: force,
    });
    if (res.cancel.length) await this.bridge.cancel(res.cancel);
    if (res.schedule.length) await this.bridge.schedule(res.schedule);
    const merged = new Map<UUID, Partial<Reminder>>();
    for (const p of [...patches, ...res.patches]) merged.set(p.id, { ...(merged.get(p.id) ?? {}), ...p.patch });
    const after = applyReminderPatches(live, res.patches);
    return {
      permission,
      patches: [...merged].map(([id, patch]) => ({ id, patch })),
      scheduled: res.schedule.length,
      cancelled: res.cancel.length,
      missed: res.missed,
      inApp: remindersDueForInApp(after, input.now).filter((x) => x.missed),
    };
  }
}

/** Invoice follow-ups only for non-personal, issued, unpaid invoices. */
export function invoiceReminderEligible(inv: Invoice | undefined, project: Project | undefined, paidTotals: { balance: string; paid: string; total: string } | null): boolean {
  if (!inv || inv.deletedAt) return false;
  if (project?.type === 'personal') return false;
  if (inv.status === 'draft' || inv.status === 'void' || inv.status === 'paid') return false;
  if (paidTotals && Number(paidTotals.balance) <= 0) return false;
  return true;
}

/**
 * Keeps OS-scheduled reminders in step with reminder records and their targets.
 * Re-runs on data changes (debounced), visibility/resume, timezone changes and clock jumps.
 */
@Injectable({ providedIn: 'root' })
export class ReminderSchedulerService {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly facts = inject(WorkFactsService);
  private readonly backups = inject(BackupService);
  private readonly engine = new ReminderEngine(this.platform.notifications);

  readonly permission = signal<PermissionState>('prompt');
  /** Due reminders shown in-app (fallback banner / Settings → Reminders). */
  readonly inAppDue = signal<InAppReminder[]>([]);
  readonly lastRunAt = signal<string | null>(null);

  private started = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private announced = new Set<string>();
  private taskSnap = new Map<UUID, { due: string; done: boolean; title: string; deleted: boolean }>();
  private tz = currentTz();

  start(): void {
    if (this.started) return;
    this.started = true;
    this.platform.notifications.onAction((a) => void this.handleAction(a));

    effect(() => {
      // Dependencies: anything that changes what should fire or what it says.
      this.store.list('reminder')();
      const tasks = this.store.list('task')();
      this.store.list('project')();
      this.store.list('invoice')();
      this.store.list('payment')();
      void this.store.workspace()?.settings;
      // Nudges: uninvoiced work, stale tasks, Inbox, backups.
      this.facts.uninvoiced();
      this.facts.inboxOpen();
      this.backups.lastAt();
      this.backups.automatic();
      untracked(() => {
        this.trackTargets(tasks);
        this.schedule(800);
      });
    }, { injector: this.injector });

    const onVis = () => {
      if (document.visibilityState === 'visible') this.schedule(0);
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    const tzTimer = setInterval(() => {
      const tz = currentTz();
      if (tz !== this.tz) {
        this.tz = tz;
        this.schedule(0);
      } else this.schedule(0); // minute tick also surfaces newly due in-app reminders
    }, 60_000);
    let last = Date.now();
    const driftTimer = setInterval(() => {
      const now = Date.now();
      if (Math.abs(now - last - 30_000) > 60_000) this.schedule(0); // clock jump / sleep-wake
      last = now;
    }, 30_000);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
      clearInterval(tzTimer);
      clearInterval(driftTimer);
    });
    this.schedule(0);
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.reconcileNow();
    }, ms);
  }

  /** Task due/completion/deletion → reminder patches (onTargetChanged). */
  private trackTargets(tasks: Task[]) {
    const all = this.store.snapshot('task');
    const reminders = this.store.list('reminder')();
    if (!reminders.length) {
      for (const t of all) this.taskSnap.set(t.id, snapOf(t));
      return;
    }
    const tz = this.store.workspace()?.settings.timezone || currentTz();
    const now = nowIso();
    const updates: { id: UUID; patch: Partial<Reminder> }[] = [];
    void tasks;
    for (const t of all) {
      const s = snapOf(t);
      const prev = this.taskSnap.get(t.id);
      this.taskSnap.set(t.id, s);
      if (!prev) continue;
      if (prev.due === s.due && prev.done === s.done && prev.title === s.title && prev.deleted === s.deleted) continue;
      const mine = reminders.filter((r) => r.targetId === t.id);
      if (!mine.length) continue;
      let anchorAt: string | null | undefined;
      if (prev.due !== s.due) {
        anchorAt = t.dueDate ? safeInstant(t.dueDate, t.dueTime || '09:00', tz) : null;
      }
      updates.push(
        ...onTargetChanged({
          reminders: mine,
          target: { id: t.id, anchorAt, title: t.title, done: s.done, deleted: s.deleted },
          now,
        }),
      );
    }
    if (updates.length) this.applyPatches(updates);
  }

  private applyPatches(patches: { id: UUID; patch: Partial<Reminder> }[]) {
    this.store.transaction(() => {
      for (const p of patches) if (this.store.get('reminder', p.id)) this.store.update('reminder', p.id, p.patch);
    });
  }

  deepLinkFor = (r: Pick<Reminder, 'targetType' | 'targetId'>): string => {
    const nudge = nudgeKindOf(r.targetId);
    if (nudge) return NUDGE_LINKS[nudge];
    switch (r.targetType) {
      case 'task':
        return `/tasks/${r.targetId}`;
      case 'project':
        return `/projects/${r.targetId}`;
      case 'invoice':
        return `/invoices/${r.targetId}`;
      case 'milestone': {
        const n = this.store.get('wbs_node', r.targetId) as WbsNode | undefined;
        const t = n ? undefined : this.store.get('task', r.targetId);
        const pid = n?.projectId ?? t?.projectId;
        return pid ? `/projects/${pid}/wbs` : '/today';
      }
    }
  };

  private eligible = (r: Reminder): boolean => {
    if (r.targetType !== 'invoice') return true;
    const inv = this.store.get('invoice', r.targetId);
    if (!inv) return false;
    const project = inv.projectId ? this.store.get('project', inv.projectId) : undefined;
    const lines = this.store.list('invoice_line')().filter((l) => l.invoiceId === inv.id);
    const payments = this.store.list('payment')().filter((p) => p.invoiceId === inv.id);
    let totals = null;
    try {
      totals = totalsForInvoice(inv, lines, payments);
      if (statusAfterPayment(totals) === 'paid') return false;
    } catch {
      totals = null;
    }
    return invoiceReminderEligible(inv, project, totals);
  };

  /** Automatic nudges for the coming days (never stored; rebuilt from the data on every run). */
  private nudges(now: Date): Reminder[] {
    const ws = this.store.workspace();
    if (!ws || ws.demo) return [];
    const s = ws.settings ?? defaultSettings();
    try {
      return planNudges({
        settings: automationSettings(s),
        workingDays: s.workingDays,
        holidays: s.holidays,
        timezone: currentTz(),
        now,
        workspaceId: ws.id,
        facts: {
          groups: this.facts.uninvoiced(),
          open: this.facts.open(),
          stale: this.facts.stale().length,
          inbox: this.facts.inboxOpen(),
          lastBackupAt: this.backups.lastAt(),
          hasData: this.facts.hasData(),
          serverBackups: this.backups.automatic(),
        },
      });
    } catch (e) {
      console.error('[reminders] nudges failed', e);
      return [];
    }
  }

  /** Run reconciliation now (serialized). */
  reconcileNow(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.rerun) {
        this.rerun = false;
        this.schedule(200);
      }
    });
    return this.running;
  }

  private async run() {
    if (!this.store.ready()) return;
    const ws = this.store.workspace();
    try {
      const res = await this.engine.run({
        reminders: [...this.store.list('reminder')(), ...untracked(() => this.nudges(new Date()))],
        now: nowIso(),
        privacyMode: !!ws?.settings.privacyMode,
        deepLinkFor: this.deepLinkFor,
        eligible: this.eligible,
      });
      this.permission.set(res.permission);
      if (res.patches.length) this.applyPatches(res.patches);
      this.inAppDue.set(res.inApp);
      this.lastRunAt.set(nowIso());
      for (const item of res.inApp) {
        const k = `${item.reminder.id}@${item.at}`;
        if (this.announced.has(k)) continue;
        this.announced.add(k);
        const title = ws?.settings.privacyMode ? 'Fyrway reminder' : item.reminder.title;
        this.toast.show(`${item.missed ? 'Missed reminder' : 'Reminder'}: ${title}`, {
          action: { label: 'Open', run: () => void this.router.navigateByUrl(this.deepLinkFor(item.reminder)) },
          timeoutMs: 15_000,
        });
      }
    } catch (e) {
      console.error('[reminders] reconcile failed', e);
    }
  }

  async requestPermission(): Promise<PermissionState> {
    const p = await this.platform.notifications.requestPermission();
    this.permission.set(p);
    this.schedule(0);
    return p;
  }

  snooze(id: UUID, minutes = DEFAULT_SNOOZE_MINUTES) {
    const r = this.store.get('reminder', id);
    if (!r) return;
    this.store.update('reminder', id, snoozeReminder(r, minutes, nowIso()));
    this.inAppDue.update((l) => l.filter((x) => x.reminder.id !== id));
  }

  dismiss(id: UUID) {
    const r = this.store.get('reminder', id);
    if (!r) return;
    this.store.update('reminder', id, dismissReminder(r, nowIso()));
    this.inAppDue.update((l) => l.filter((x) => x.reminder.id !== id));
  }

  /** Fire a test notification in 10 seconds (bypasses reminder records). */
  async testNotification(): Promise<void> {
    const at = new Date(Date.now() + 10_000).toISOString();
    const key = `${TEST_KEY_PREFIX}${at}`;
    await this.platform.notifications.schedule([
      { osId: 2_147_000_001, reminderId: 'test', key, title: 'Fyrway test reminder', body: 'Notifications are working on this device.', at, sound: true, mode: 'notification', deepLink: '/settings/reminders' },
    ]);
  }

  private async handleAction(a: NotificationAction) {
    if (a.reminderId === 'test') {
      if (a.action === 'open') void this.router.navigateByUrl('/settings/reminders');
      return;
    }
    const r = this.store.get('reminder', a.reminderId);
    switch (a.action) {
      case 'open':
        await this.router.navigateByUrl(a.deepLink ?? (r ? this.deepLinkFor(r) : '/today'));
        break;
      case 'snooze':
        this.snooze(a.reminderId);
        break;
      case 'dismiss':
        this.dismiss(a.reminderId);
        break;
      case 'delivered': {
        if (!r || r.recurrence) {
          this.schedule(500); // recurring: reconcile advances the series
          break;
        }
        const at = a.key ? parseReminderKey(a.key)?.at : null;
        this.store.update('reminder', r.id, { state: 'delivered', lastDeliveredAt: at ?? nowIso(), nextFireAt: null, snoozedUntil: null });
        break;
      }
    }
  }
}

function snapOf(t: Task) {
  return {
    due: `${t.dueDate ?? ''}T${t.dueTime ?? ''}`,
    done: t.status === 'done' || t.status === 'cancelled',
    title: t.title,
    deleted: !!t.deletedAt,
  };
}

function safeInstant(date: string, time: string, tz: string): string | null {
  try {
    return localToInstant(date, time, tz).toISOString();
  } catch {
    return null;
  }
}

function currentTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
