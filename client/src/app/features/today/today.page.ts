import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { AuthService } from '../../core/services/auth.service';
import { DemoDataService } from '../../core/services/demo-data.service';
import { CommandsService } from '../../core/services/commands.service';
import { defaultSettings } from '../../core/data/defaults';
import { rankNextWork } from '../../core/domain/flow';
import { computeInvoiceTotals, formatMoney, sumByCurrency } from '../../core/domain/money';
import { effectiveStatus, totalsForInvoice } from '../../core/domain/invoice';
import type { CurrencyCode, InboxItem, Invoice, Priority, ProjectType, Task, TaskStatus } from '../../core/model/types';
import { STALE_DAYS, digestText } from '../../core/domain/automation';
import { salutation, type DayPeriod } from '../../core/domain/salutation';
import { uninvoicedCount, type UninvoicedGroup } from '../../core/domain/uninvoiced';
import { whatsappUrl } from '../../core/domain/phone';
import { PLATFORM } from '../../core/platform/platform';
import { BackupService } from '../../core/services/backup.service';
import { ClockService } from '../../core/services/clock.service';
import { ReminderSchedulerService } from '../../core/services/reminder-scheduler.service';
import { WorkFactsService } from '../../core/services/work-facts.service';
import { openOutside } from '../../shared/util/open-chat';
import { InvoiceActionsService } from '../invoices/invoice-actions.service';
import { SkySceneComponent } from './sky-scene.component';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { PRIORITY_LABELS, PRIORITY_RANK, STATUS_LABELS, TYPE_LABELS, addDaysISO, daysBetween, formatDate, formatDateTime, formatDue, relativeTime } from '../../shared/util/format';
import { noteTitle } from '../notes/notes.service';
import { UpcomingRemindersComponent } from '../reminders/upcoming-reminders.component';
import { ageDays, findMissedHandoffs, isAging } from '../tasks/task-util';
import { TaskActionsService } from '../tasks/task-actions.service';
import { TodayTaskRowComponent } from './today-task-row.component';
import { WhatsAppDialogComponent } from '../invoices/whatsapp-dialog.component';
import { InvoiceMessagesService } from '../invoices/invoice-messages.service';

type SortKey = 'due' | 'priority' | 'project';

const PERIOD_ICON: Record<DayPeriod, string> = { morning: 'sunrise', afternoon: 'sun', evening: 'sunset', night: 'moonStars' };

/** Today: what is due next, in progress, blocked, and what to do now. */
@Component({
  selector: 'fy-today',
  imports: [FormsModule, RouterLink, EmptyStateComponent, IconComponent, UpcomingRemindersComponent, TodayTaskRowComponent, WhatsAppDialogComponent, SkySceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './today.page.html',
  styleUrl: './today.page.scss',
})
export class TodayPage {
  private readonly store = inject(StoreService);
  private readonly toast = inject(ToastService);
  private readonly taskActions = inject(TaskActionsService);
  private readonly auth = inject(AuthService);
  private readonly demo = inject(DemoDataService);
  protected readonly commands = inject(CommandsService);

  private readonly clock = inject(ClockService);
  protected readonly facts = inject(WorkFactsService);
  protected readonly backups = inject(BackupService);
  protected readonly scheduler = inject(ReminderSchedulerService);
  private readonly platform = inject(PLATFORM);
  private readonly invoiceActions = inject(InvoiceActionsService);
  private readonly router = inject(Router);

  /** Changes exactly at 5:00, 12:00, 17:00 and 22:00 on this device's clock. */
  protected readonly period = this.clock.period;
  protected readonly periodIcon = computed(() => PERIOD_ICON[this.period()]);
  protected readonly greeting = computed(() => {
    const name = this.auth.firstName();
    return `${salutation(this.clock.now(), { named: !!name })}${name ? ', ' + name : ''}`;
  });
  protected readonly loadingDemo = signal(false);

  protected readonly today = this.clock.today;
  protected readonly priorities: Priority[] = ['urgent', 'high', 'medium', 'low'];
  protected readonly priorityLabels = PRIORITY_LABELS;
  protected readonly typeLabels = TYPE_LABELS;
  protected readonly types = Object.keys(TYPE_LABELS) as ProjectType[];
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly openStatuses: TaskStatus[] = ['backlog', 'ready', 'in_progress', 'in_review'];

  // filters
  protected readonly fPriority = signal<Priority | ''>('');
  protected readonly fProject = signal('');
  protected readonly fWindow = signal(7);
  protected readonly fType = signal<ProjectType | ''>('');
  protected readonly fStatus = signal<TaskStatus | ''>('');
  protected readonly sort = signal<SortKey>('due');
  protected readonly filtersActive = computed(() => !!(this.fPriority() || this.fProject() || this.fType() || this.fStatus() || this.fWindow() !== 7));

  private readonly settings = computed(() => this.store.workspace()?.settings ?? defaultSettings());
  protected readonly agingDays = computed(() => this.settings().agingThresholdDays);
  protected readonly projects = computed(() => this.store.list('project')().filter((p) => !p.archivedAt && p.status !== 'archived'));
  protected readonly projectOptions = computed(() => [...this.projects()].sort((a, b) => a.name.localeCompare(b.name)));
  private readonly projectMap = computed(() => new Map(this.store.list('project')().map((p) => [p.id, p])));
  private readonly allTasks = this.store.list('task');

  /** Open tasks in live projects matching the filters. */
  private readonly open = computed(() => {
    const pm = this.projectMap();
    const pr = this.fPriority(), pj = this.fProject(), ty = this.fType(), st = this.fStatus();
    return this.allTasks().filter((t) => {
      if (t.archivedAt || t.status === 'done' || t.status === 'cancelled') return false;
      const p = pm.get(t.projectId);
      if (!p || p.deletedAt || p.archivedAt || p.status === 'archived') return false;
      if (pr && t.priority !== pr) return false;
      if (pj && t.projectId !== pj) return false;
      if (ty && p.type !== ty) return false;
      if (st && t.status !== st) return false;
      return true;
    });
  });
  private sorted(list: Task[]): Task[] {
    const key = this.sort();
    return [...list].sort((a, b) => {
      if (key === 'priority') return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || cmp(a.dueDate, b.dueDate);
      if (key === 'project') return this.projectName(a.projectId).localeCompare(this.projectName(b.projectId)) || cmp(a.dueDate, b.dueDate);
      return cmp(a.dueDate, b.dueDate) || (a.dueTime ?? '').localeCompare(b.dueTime ?? '') || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    });
  }

  protected readonly overdue = computed(() => this.sorted(this.open().filter((t) => t.dueDate && t.dueDate < this.today())));
  protected readonly dueToday = computed(() => this.sorted(this.open().filter((t) => t.dueDate === this.today())));
  protected readonly upcoming = computed(() => {
    const end = addDaysISO(this.today(), this.fWindow());
    return this.sorted(this.open().filter((t) => t.dueDate && t.dueDate > this.today() && t.dueDate <= end));
  });
  protected readonly inProgress = computed(() => this.sorted(this.open().filter((t) => t.status === 'in_progress')));
  protected readonly blocked = computed(() =>
    [...this.open().filter((t) => t.blocked)].sort((a, b) => (a.blockedSince ?? '').localeCompare(b.blockedSince ?? '')),
  );
  protected readonly review = computed(() =>
    this.sorted(this.open().filter((t) => t.status === 'in_review' || (t.feedbackRequestedAt && !t.feedbackResolvedAt))),
  );

  protected readonly ranked = computed(() =>
    rankNextWork({
      tasks: this.open(),
      deps: this.store.list('dependency')(),
      projects: [...this.projectMap().values()],
      today: this.today(),
      settings: this.settings(),
    }),
  );
  protected readonly doNext = computed(() => this.ranked().filter((r) => !r.heldBack).slice(0, 5));
  protected readonly heldBack = computed(() => this.ranked().filter((r) => r.heldBack).slice(0, 5));
  protected readonly heldBackCount = computed(() => this.ranked().filter((r) => r.heldBack).length);

  protected readonly milestones = computed(() => {
    const pm = this.projectMap();
    const pj = this.fProject(), ty = this.fType();
    return this.store
      .list('wbs_node')()
      .filter((n) => {
        if (!n.milestone || !n.milestoneDate) return false;
        const p = pm.get(n.projectId);
        if (!p || p.archivedAt || p.status === 'archived' || p.status === 'completed') return false;
        if (pj && n.projectId !== pj) return false;
        if (ty && p.type !== ty) return false;
        return n.milestoneDate >= addDaysISO(this.today(), -14);
      })
      .sort((a, b) => (a.milestoneDate ?? '').localeCompare(b.milestoneDate ?? ''))
      .slice(0, 6);
  });

  protected readonly ongoing = computed(() => {
    const ty = this.fType(), pj = this.fProject();
    const byProject = new Map<string, { total: number; done: number; open: number; blocked: number }>();
    for (const t of this.allTasks()) {
      if (t.archivedAt || t.status === 'cancelled') continue;
      const s = byProject.get(t.projectId) ?? { total: 0, done: 0, open: 0, blocked: 0 };
      s.total++;
      if (t.status === 'done') s.done++;
      else s.open++;
      if (t.blocked && t.status !== 'done') s.blocked++;
      byProject.set(t.projectId, s);
    }
    return this.projects()
      .filter((p) => (p.status === 'active' || p.status === 'planning') && (!ty || p.type === ty) && (!pj || p.id === pj))
      .map((p) => {
        const s = byProject.get(p.id) ?? { total: 0, done: 0, open: 0, blocked: 0 };
        return { p, ...s, pct: s.total ? Math.round((s.done / s.total) * 100) : 0 };
      })
      .sort((a, b) => cmp(a.p.plannedEnd, b.p.plannedEnd) || a.p.name.localeCompare(b.p.name));
  });

  // ---------------------------------------------------------------- needs attention
  /** Open tasks whose handoff was missed (review without feedback, finished predecessor not picked up). */
  protected readonly missedHandoffs = computed(() => {
    const s = this.settings();
    const pm = this.projectMap();
    const tasks = this.allTasks().filter((t) => {
      const p = pm.get(t.projectId);
      return !!p && !p.deletedAt && !p.archivedAt && p.status !== 'archived';
    });
    return findMissedHandoffs(tasks, this.store.list('dependency')(), this.store.list('event')(), this.today(), {
      workingDays: s.workingDays,
      holidays: s.holidays,
    });
  });
  /** Requirements edited after approval that need another review. */
  protected readonly changedRequirements = computed(() => {
    const pm = this.projectMap();
    return this.store
      .list('requirement')()
      .filter((r) => r.reviewStatus === 'changed' && pm.has(r.projectId) && !pm.get(r.projectId)?.archivedAt)
      .sort((a, b) => (b.changedAt ?? b.updatedAt).localeCompare(a.changedAt ?? a.updatedAt));
  });
  protected readonly attentionCount = computed(() => this.missedHandoffs().length + this.changedRequirements().length);

  protected readonly recentNotes = computed(() =>
    [...this.store.list('note')()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5),
  );
  protected readonly inboxOpen = computed(() => this.store.list('inbox_item')().filter((i) => i.state === 'open'));
  protected readonly inboxUnplanned = computed(() => this.inboxOpen().filter((i) => i.workType === 'unplanned').length);

  // ---------------------------------------------------------------- finished work not invoiced
  protected readonly uninvoiced = computed(() => {
    const pj = this.fProject(), ty = this.fType();
    if (!pj && !ty) return this.facts.uninvoiced();
    const pm = this.projectMap();
    return this.facts
      .uninvoiced()
      .map((g) => ({ ...g, tasks: g.tasks.filter((t) => (!pj || t.projectId === pj) && (!ty || pm.get(t.projectId)?.type === ty)) }))
      .filter((g) => g.tasks.length);
  });
  protected readonly uninvoicedTotal = computed(() => uninvoicedCount(this.uninvoiced()));
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected shownTasks(g: UninvoicedGroup): Task[] {
    return this.expanded().has(g.client.id) ? g.tasks : g.tasks.slice(0, 3);
  }
  protected toggleGroup(id: string) {
    this.expanded.update((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  }
  protected groupMoney(g: UninvoicedGroup): string {
    return g.estimate ? `${g.partial ? 'from ' : 'about '}${formatMoney(g.estimate, g.currency)}` : '';
  }
  protected waiting(g: UninvoicedGroup): string {
    const d = g.oldest ? daysBetween(g.oldest, this.today()) : 0;
    return d <= 0 ? 'finished today' : `waiting ${d} ${d === 1 ? 'day' : 'days'}`;
  }
  protected clientLabel(g: UninvoicedGroup): string {
    return g.client.name.replace(/^[~\s]+/, '');
  }
  protected invoiceGroup(g: UninvoicedGroup) {
    try {
      const inv = this.invoiceActions.createFromTasks(g.client.id, g.tasks.map((t) => t.id));
      this.toast.success('Draft invoice created.');
      void this.router.navigate(['/invoices', inv.id]);
    } catch (e) {
      this.toast.error((e as Error).message);
    }
  }
  protected async allowReminders() {
    const p = await this.scheduler.requestPermission();
    if (p === 'granted') this.toast.success('Reminders are on. Change the time in Settings → Reminders.');
    else this.toast.error('Notifications are blocked for Fyrway. Allow them in your system settings.');
  }
  protected notBillable(t: Task) {
    this.store.update('task', t.id, { billable: false });
    this.toast.success(`“${t.title}” won’t be invoiced.`, { label: 'Undo', run: () => this.store.update('task', t.id, { billable: true }) });
  }

  // ---------------------------------------------------------------- keep the list up to date
  protected readonly staleDays = STALE_DAYS;
  protected readonly stale = computed(() => {
    const ids = new Set(this.open().map((t) => t.id));
    return this.facts.stale().filter((t) => ids.has(t.id));
  });
  protected lastTouched(t: Task) {
    return `No update since ${formatDateTime(t.updatedAt)}`;
  }
  /** "Still on it": records that the task is current, without changing anything else. */
  protected stillOnIt(t: Task) {
    this.store.update('task', t.id, {});
    this.toast.show(`“${t.title}” is up to date.`);
  }
  protected moveOverdue(to: 'today' | 'tomorrow') {
    const list = this.overdue();
    const date = to === 'today' ? this.today() : addDaysISO(this.today(), 1);
    const before = list.map((t) => ({ id: t.id, dueDate: t.dueDate }));
    this.store.transaction(() => list.forEach((t) => this.store.update('task', t.id, { dueDate: date })));
    this.toast.success(`Moved ${list.length} ${list.length === 1 ? 'task' : 'tasks'} to ${to}.`, {
      label: 'Undo',
      run: () => this.store.transaction(() => before.forEach((b) => this.store.update('task', b.id, { dueDate: b.dueDate }))),
    });
  }

  /** The day's plan, to your own WhatsApp. */
  protected sendPlan() {
    const url = whatsappUrl(this.backups.myPhone());
    if (!url) {
      this.toast.show('Add your WhatsApp number in Settings → Reminders first.', { action: { label: 'Open', run: () => void this.router.navigateByUrl('/settings/reminders') } });
      return;
    }
    const name = this.auth.firstName();
    const text = digestText({
      greeting: salutation(this.clock.now(), { named: !!name }),
      name,
      date: formatDate(this.today()),
      today: this.today(),
      open: this.facts.open().map((t) => ({ ...t, clientName: this.clientName(t) })),
      groups: this.facts.uninvoiced(),
      owed: this.facts.owed(),
    });
    openOutside(this.platform, `${url}?text=${encodeURIComponent(text)}`);
  }
  private clientName(t: Task): string {
    const c = this.store.get('client', t.clientId);
    return c && c.kind !== 'self' ? c.name.replace(/^[~\s]+/, '') : '';
  }

  // ---------------------------------------------------------------- billing summary
  private readonly messages = inject(InvoiceMessagesService);
  private readonly waDialog = viewChild.required(WhatsAppDialogComponent);
  protected readonly waEnabled = computed(() => {
    this.store.workspace();
    return this.messages.enabled();
  });
  protected remind(inv: Invoice) {
    this.waDialog().show(this.messages.request(inv, 'reminder'));
  }
  protected readonly billingRelevant = computed(
    () => this.store.list('project')().some((p) => p.billingEnabled && p.type !== 'personal') || this.store.list('invoice')().length > 0,
  );
  protected readonly invoiceSummary = computed(() => {
    if (!this.billingRelevant()) return null;
    const lines = this.store.list('invoice_line')();
    const payments = this.store.list('payment')();
    const linesBy = groupBy(lines, (l) => l.invoiceId);
    const payBy = groupBy(payments, (p) => p.invoiceId);
    const unpaid: { currency: CurrencyCode; amount: string }[] = [];
    const overdue: { currency: CurrencyCode; amount: string }[] = [];
    const overdueList: { inv: Invoice; balance: string; client: string }[] = [];
    let unpaidCount = 0;
    const owing = new Set<string>();
    for (const inv of this.store.list('invoice')()) {
      if (inv.status === 'draft' || inv.status === 'void') continue;
      const l = linesBy.get(inv.id) ?? [];
      const p = payBy.get(inv.id) ?? [];
      const totals = inv.totalsSnapshot ? totalsForInvoice(inv, l, p) : computeInvoiceTotals(l, inv, p);
      const st = effectiveStatus(inv, totals, this.today());
      if (st === 'paid') continue;
      unpaidCount++;
      owing.add(inv.clientId);
      unpaid.push({ currency: inv.currency, amount: totals.balance });
      if (st === 'overdue') {
        overdue.push({ currency: inv.currency, amount: totals.balance });
        overdueList.push({ inv, balance: formatMoney(totals.balance, inv.currency), client: inv.clientSnapshot?.name ?? this.store.get('client', inv.clientId)?.name ?? '' });
      }
    }
    const fmt = (m: Partial<Record<CurrencyCode, string>>) =>
      (Object.entries(m) as [CurrencyCode, string][]).sort((a, b) => a[0].localeCompare(b[0])).map(([c, v]) => ({ currency: c, text: formatMoney(v, c) }));
    return {
      unpaidCount,
      clientsOwing: owing.size,
      overdueCount: overdueList.length,
      unpaid: fmt(sumByCurrency(unpaid)),
      overdue: fmt(sumByCurrency(overdue)),
      overdueList: overdueList.sort((a, b) => (a.inv.dueDate ?? '').localeCompare(b.inv.dueDate ?? '')).slice(0, 4),
    };
  });

  /** Headline answers to the four questions. */
  protected readonly headline = computed(() => {
    const next = [...this.overdue(), ...this.dueToday(), ...this.upcoming()][0];
    return {
      dueNext: next ? this.dueSentence(next) : 'Nothing has a due date yet.',
      doNow: this.doNext()[0]?.task ?? null,
    };
  });

  /** Any task card has something to show (otherwise one friendly "all clear" card). */
  protected readonly hasTaskCards = computed(
    () =>
      this.overdue().length + this.dueToday().length + this.upcoming().length + this.inProgress().length +
        this.blocked().length + this.review().length + this.doNext().length + this.heldBack().length >
      0,
  );
  protected readonly hasAnyTasks = computed(() => this.allTasks().some((t) => !t.archivedAt));

  /** One-line summary under the greeting. */
  protected readonly summary = computed(() => {
    const parts: string[] = [];
    const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
    if (this.overdue().length) parts.push(n(this.overdue().length, 'overdue task', 'overdue tasks'));
    if (this.dueToday().length) parts.push(n(this.dueToday().length, 'task due today', 'tasks due today'));
    if (this.upcoming().length) parts.push(`${n(this.upcoming().length, 'task', 'tasks')} coming up in the next ${this.fWindow()} days`);
    if (!parts.length) return this.hasAnyTasks() ? "You're all caught up. Nothing is due soon." : 'Add your first task to plan your day.';
    const last = parts.pop()!;
    return `You have ${parts.length ? parts.join(', ') + ' and ' + last : last}.`;
  });

  constructor() {
    this.clock.refresh();
    // Reminders open Today at the section they are about (?show=uninvoiced | tidy).
    const show = toSignal(inject(ActivatedRoute).queryParamMap);
    effect(() => {
      const id = { uninvoiced: 'h-uninv', tidy: 'h-tidy' }[show()?.get('show') ?? ''];
      if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'center' }), 150);
    });
    // Record each missed handoff once in the activity log (same rule as task detail).
    effect(() => {
      const list = this.missedHandoffs();
      untracked(() => list.forEach((m) => this.taskActions.recordMissedHandoff(m.task, m.handoff)));
    });
  }

  private dueSentence(t: Task): string {
    const f = formatDue(t.dueDate, t.dueTime, this.today());
    if (t.dueDate && t.dueDate < this.today()) return `“${t.title}” is overdue (due ${f}).`;
    const rel = /^(Today|Tomorrow)/.test(f);
    return `“${t.title}” is due ${rel ? f.charAt(0).toLowerCase() + f.slice(1) : 'on ' + f}.`;
  }

  // quick capture
  protected captureText = '';
  protected captureKind: InboxItem['kind'] = 'note';

  protected capture() {
    const text = this.captureText.trim();
    if (!text) return;
    this.store.create('inbox_item', { text, kind: this.captureKind, workType: 'unplanned', capturedAt: new Date().toISOString(), state: 'open' });
    this.captureText = '';
    this.toast.success('Captured to Inbox.');
  }

  protected async loadSample() {
    this.loadingDemo.set(true);
    try {
      const n = await this.demo.load();
      this.toast.success(`Sample projects and tasks added (${n} records). Remove them any time in Settings → Data.`);
    } catch (e) {
      this.toast.error(`Could not add sample data: ${(e as Error).message}`);
    } finally {
      this.loadingDemo.set(false);
    }
  }

  protected clearFilters() {
    this.fPriority.set('');
    this.fProject.set('');
    this.fWindow.set(7);
    this.fType.set('');
    this.fStatus.set('');
  }

  // display helpers
  protected projectName(id: string) {
    return this.projectMap().get(id)?.name ?? '';
  }
  protected overdueBy(t: Task) {
    const d = daysBetween(t.dueDate as string, this.today());
    return `${d} ${d === 1 ? 'day' : 'days'} overdue`;
  }
  protected aging(t: Task) {
    return isAging(t, this.today(), this.agingDays());
  }
  protected age(t: Task) {
    return ageDays(t, this.today());
  }
  protected since(iso?: string | null) {
    return iso ? `${formatDateTime(iso)} (${relativeTime(iso)})` : 'unknown';
  }
  protected date(d?: string | null) {
    return formatDate(d);
  }
  protected due(d?: string | null) {
    return formatDue(d, null, this.today());
  }
  protected noteTitle = noteTitle;
  protected rel(iso: string) {
    return relativeTime(iso);
  }
  protected reviewDetail(t: Task) {
    if (t.feedbackRequestedAt && !t.feedbackResolvedAt) return `Waiting on ${t.feedbackFrom || 'feedback'} since ${formatDateTime(t.feedbackRequestedAt)}`;
    return 'In review';
  }
}

function cmp(a?: string | null, b?: string | null) {
  if (a && b) return a.localeCompare(b);
  return a ? -1 : b ? 1 : 0;
}

function groupBy<T>(list: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const l = m.get(k);
    if (l) l.push(x);
    else m.set(k, [x]);
  }
  return m;
}
