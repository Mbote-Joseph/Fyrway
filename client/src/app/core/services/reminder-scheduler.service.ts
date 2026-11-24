import { DestroyRef, Injectable, Injector, effect, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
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
  ringOsIds,
  ringingSince,
  snoozeReminder,
  type InAppReminder,
} from '../domain/reminders';
import { localToInstant } from '../domain/recurrence';
import { NUDGE_LINKS, automationSettings, nudgeDay, nudgeKindOf, planNudges, type NudgeRecord } from '../domain/automation';
import { defaultSettings } from '../data/defaults';
import { BackupService } from './backup.service';
import { WorkFactsService } from './work-facts.service';
import { totalsForInvoice, statusAfterPayment } from '../domain/invoice';
import { playChime, stopChime } from '../../shared/util/chime';
import { ToastService } from '../../shared/ui/toast.service';

export const DEFAULT_SNOOZE_MINUTES = 10;
export const TEST_KEY_PREFIX = 'test@';
/** Raised when queued alerts must be replaced, e.g. because their sound changed. */
const QUEUE_REVISION = '2';
const REVISION_KEY = 'fyrway.reminders.revision';
const NUDGE_RECORDS_KEY = 'fyrway.nudges';

/** Reminder that went off at `at` and is still unanswered. */
export interface RingingReminder {
  reminder: Reminder;
  at: string;
}

export interface ReminderRunInput {
  reminders: readonly Reminder[];
  now: string;
  privacyMode: boolean;
  deepLinkFor: (r: Reminder) => string;
  /** Ring unanswered reminders again every N minutes (0 = once). */
  repeatMinutes?: number;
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
  ringing: RingingReminder[];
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
      return { permission, patches, scheduled: 0, cancelled: pending.length, missed: [], inApp: remindersDueForInApp(live, input.now), ringing: ringingOf(live, input.now) };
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
      repeatMinutes: input.repeatMinutes,
      maxPending: this.bridge.maxPending,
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
      ringing: ringingOf(after, input.now),
    };
  }
}

function ringingOf(reminders: readonly Reminder[], now: string): RingingReminder[] {
  return reminders
    .map((reminder) => ({ reminder, at: ringingSince(reminder, now) }))
    .filter((x): x is RingingReminder => !!x.at)
    .sort((a, b) => b.at.localeCompare(a.at));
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
  /** Went off and not opened, snoozed or stopped yet (newest first). */
  readonly ringing = signal<RingingReminder[]>([]);
  readonly lastRunAt = signal<string | null>(null);

  private started = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private announced = new Set<string>();
  /** Last time each unanswered reminder sounded in the app (when the system can't). */
  private sounded = new Map<string, number>();
  private nudgeRecords: Record<string, NudgeRecord> = loadNudgeRecords();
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

    // Going to what a reminder is about answers it.
    const nav = this.router.events.subscribe((e) => {
      if (!(e instanceof NavigationEnd)) return;
      const path = e.urlAfterRedirects.split('?')[0];
      for (const x of this.ringing()) if (this.deepLinkFor(x.reminder).split('?')[0] === path) this.answer(x.reminder);
    });
    this.destroyRef.onDestroy(() => nav.unsubscribe());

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
      const plan = planNudges({
        settings: automationSettings(s),
        workingDays: s.workingDays,
        holidays: s.holidays,
        timezone: currentTz(),
        now,
        workspaceId: ws.id,
        records: this.nudgeRecords,
        facts: {
          groups: this.facts.uninvoiced(),
          open: this.facts.open(),
          stale: this.facts.stale().length,
          inbox: this.facts.inboxOpen(),
          lastBackupAt: this.backups.lastAt(),
          hasData: this.facts.hasData(),
          serverBackups: this.backups.automatic(),
          week: (date) => this.facts.weekOn(date),
        },
      });
      for (const n of plan) if (n.nextFireAt) this.recordNudge(n.id, { planned: true });
      return plan;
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

  private repeatMinutes(): number {
    return automationSettings(this.store.workspace()?.settings).repeatMinutes;
  }

  private recordNudge(id: string, patch: NudgeRecord) {
    const day = nudgeDay(id);
    if (!day) return;
    const cur = this.nudgeRecords[day];
    if (cur && Object.entries(patch).every(([k, v]) => cur[k as keyof NudgeRecord] === v)) return;
    this.nudgeRecords = { ...this.nudgeRecords, [day]: { ...cur, ...patch } };
    saveNudgeRecords(this.nudgeRecords);
  }

  /** Alerts queued by an older version keep their old (or no) sound: queue them again once. */
  private async upgradeQueue() {
    try {
      if (localStorage.getItem(REVISION_KEY) === QUEUE_REVISION) return;
      const old = (await this.platform.notifications.pending()).filter((p) => !p.key?.startsWith(TEST_KEY_PREFIX));
      if (old.length) await this.platform.notifications.cancel(old.map((p) => p.osId));
      localStorage.setItem(REVISION_KEY, QUEUE_REVISION);
    } catch {
      /* try again on the next run */
    }
  }

  /** Stop the repeats and clear what is on screen. */
  private silence(r: Reminder, at: string) {
    stopChime();
    const [first, ...again] = ringOsIds(r.id, at, this.repeatMinutes());
    void this.platform.notifications.cancel(again).catch(() => undefined);
    void this.platform.notifications.clearShown?.([first, ...again]).catch(() => undefined);
    this.ringing.update((l) => l.filter((x) => x.reminder.id !== r.id));
  }

  /** Opened: no more repeats. */
  private answer(r: Reminder) {
    const at = ringingSince(r, nowIso()) ?? this.ringing().find((x) => x.reminder.id === r.id)?.at;
    if (!at) return;
    if (nudgeKindOf(r.id)) this.recordNudge(r.id, { ackAt: nowIso() });
    else if (this.store.get('reminder', r.id)) this.store.update('reminder', r.id, { ackAt: nowIso() });
    this.silence(r, at);
    this.schedule(300);
  }

  /** In-memory nudges aren't in the store. */
  private find(id: string): Reminder | undefined {
    return this.store.get('reminder', id) ?? this.ringing().find((x) => x.reminder.id === id)?.reminder;
  }

  async open(r: Reminder) {
    this.answer(r);
    await this.router.navigateByUrl(this.deepLinkFor(r));
  }

  /** Stop ringing: the reminder is finished (a repeating one waits for its next day). */
  stop(id: string) {
    const r = this.find(id);
    if (!r) return;
    const at = ringingSince(r, nowIso());
    if (nudgeKindOf(id)) this.recordNudge(id, { ackAt: nowIso() });
    else this.dismiss(id);
    if (at) this.silence(r, at);
    this.schedule(300);
  }

  private async run() {
    if (!this.store.ready()) return;
    const ws = this.store.workspace();
    try {
      await this.upgradeQueue();
      const res = await this.engine.run({
        reminders: [...this.store.list('reminder')(), ...untracked(() => this.nudges(new Date()))],
        now: nowIso(),
        privacyMode: !!ws?.settings.privacyMode,
        deepLinkFor: this.deepLinkFor,
        eligible: this.eligible,
        repeatMinutes: this.repeatMinutes(),
      });
      this.permission.set(res.permission);
      if (res.patches.length) this.applyPatches(res.patches);
      this.inAppDue.set(res.inApp);
      this.ringing.set(res.ringing);
      if (res.permission !== 'granted') this.soundInApp(res.ringing);
      this.lastRunAt.set(nowIso());
      for (const item of res.inApp) {
        const k = `${item.reminder.id}@${item.at}`;
        if (this.announced.has(k)) continue;
        this.announced.add(k);
        const title = ws?.settings.privacyMode ? 'Fyrway reminder' : item.reminder.title;
        this.toast.show(`${item.missed ? 'Missed reminder' : 'Reminder'}: ${title}`, {
          action: { label: 'Open', run: () => void this.open(item.reminder) },
          timeoutMs: 15_000,
        });
      }
    } catch (e) {
      console.error('[reminders] reconcile failed', e);
    }
  }

  /** Without system notifications the app itself plays the sound, and again while unanswered. */
  private soundInApp(list: RingingReminder[]) {
    const every = this.repeatMinutes() * 60_000;
    let play = false;
    for (const { reminder, at } of list) {
      if (!reminder.sound) continue;
      const key = `${reminder.id}@${at}`;
      const turn = every ? Math.floor((Date.now() - Date.parse(at)) / every) : 0;
      if (this.sounded.get(key) === turn) continue;
      this.sounded.set(key, turn);
      play = true;
    }
    if (play) playChime();
  }

  async requestPermission(): Promise<PermissionState> {
    const p = await this.platform.notifications.requestPermission();
    this.permission.set(p);
    this.schedule(0);
    return p;
  }

  snooze(id: UUID, minutes = DEFAULT_SNOOZE_MINUTES) {
    const r = this.find(id);
    if (!r) return;
    const at = ringingSince(r, nowIso());
    if (nudgeKindOf(id)) this.recordNudge(id, { ackAt: nowIso(), snoozedUntil: new Date(Date.now() + minutes * 60_000).toISOString() });
    else this.store.update('reminder', id, snoozeReminder(r, minutes, nowIso()));
    if (at) this.silence(r, at);
    this.schedule(300);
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

  private snoozeFromNotification(id: string, key: { at: string; repeat?: number } | null) {
    if (this.find(id)) return this.snooze(id);
    this.answerById(id, key);
    if (nudgeKindOf(id)) this.recordNudge(id, { snoozedUntil: new Date(Date.now() + DEFAULT_SNOOZE_MINUTES * 60_000).toISOString() });
  }

  /** Answered from a notification, possibly before this run knew it went off. */
  private answerById(id: string, key: { at: string; repeat?: number } | null) {
    const r = this.find(id);
    if (r) return this.answer(r);
    if (!nudgeKindOf(id)) return;
    this.recordNudge(id, { ackAt: nowIso() });
    if (key) {
      const base = new Date(Date.parse(key.at) - (key.repeat ?? 0) * this.repeatMinutes() * 60_000).toISOString();
      void this.platform.notifications.cancel(ringOsIds(id, base, this.repeatMinutes()).slice(1)).catch(() => undefined);
    }
    this.schedule(300);
  }

  private async handleAction(a: NotificationAction) {
    if (a.reminderId === 'test') {
      if (a.action === 'delivered' && a.playSound) playChime();
      if (a.action === 'open') void this.router.navigateByUrl('/settings/reminders');
      return;
    }
    const r = this.store.get('reminder', a.reminderId);
    const parsed = a.key ? parseReminderKey(a.key) : null;
    switch (a.action) {
      case 'open':
        this.answerById(a.reminderId, parsed);
        await this.router.navigateByUrl(a.deepLink ?? (r ? this.deepLinkFor(r) : '/today'));
        break;
      case 'snooze':
        this.snoozeFromNotification(a.reminderId, parsed);
        break;
      case 'dismiss':
        if (this.find(a.reminderId)) this.stop(a.reminderId);
        else this.answerById(a.reminderId, parsed);
        break;
      case 'delivered': {
        if (a.playSound) playChime();
        if (parsed?.repeat) break;
        if (!r || r.recurrence) {
          this.schedule(500); // recurring: reconcile advances the series
          break;
        }
        const at = parsed?.at;
        this.store.update('reminder', r.id, { state: 'delivered', lastDeliveredAt: at ?? nowIso(), nextFireAt: null, snoozedUntil: null });
        break;
      }
    }
  }
}

function loadNudgeRecords(): Record<string, NudgeRecord> {
  try {
    const v = JSON.parse(localStorage.getItem(NUDGE_RECORDS_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, NudgeRecord>) : {};
  } catch {
    return {};
  }
}

/** Only recent and coming days are kept. */
function saveNudgeRecords(all: Record<string, NudgeRecord>) {
  const from = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  try {
    localStorage.setItem(NUDGE_RECORDS_KEY, JSON.stringify(Object.fromEntries(Object.entries(all).filter(([k]) => k.slice(k.indexOf(':') + 1) >= from))));
  } catch {
    /* storage unavailable */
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
