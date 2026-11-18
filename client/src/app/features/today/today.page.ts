import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { StoreService } from '../../core/data/store.service';
import { AuthService } from '../../core/services/auth.service';
import { DemoDataService } from '../../core/services/demo-data.service';
import { CommandsService } from '../../core/services/commands.service';
import { defaultSettings } from '../../core/data/defaults';
import { rankNextWork } from '../../core/domain/flow';
import { computeInvoiceTotals, formatMoney, sumByCurrency } from '../../core/domain/money';
import { effectiveStatus, totalsForInvoice } from '../../core/domain/invoice';
import type { CurrencyCode, InboxItem, Invoice, Priority, ProjectType, Task, TaskStatus } from '../../core/model/types';
import { EmptyStateComponent } from '../../shared/ui/empty-state.component';
import { IconComponent } from '../../shared/ui/icon.component';
import { ToastService } from '../../shared/ui/toast.service';
import { PRIORITY_LABELS, PRIORITY_RANK, STATUS_LABELS, TYPE_LABELS, addDaysISO, daysBetween, formatDate, formatDateTime, formatDue, localToday, relativeTime } from '../../shared/util/format';
import { noteTitle } from '../notes/notes.service';
import { UpcomingRemindersComponent } from '../reminders/upcoming-reminders.component';
import { ageDays, findMissedHandoffs, isAging } from '../tasks/task-util';
import { TaskActionsService } from '../tasks/task-actions.service';
import { TodayTaskRowComponent } from './today-task-row.component';
import { WhatsAppDialogComponent } from '../invoices/whatsapp-dialog.component';
import { InvoiceMessagesService } from '../invoices/invoice-messages.service';

type SortKey = 'due' | 'priority' | 'project';

/** "Good morning" before noon, "Good afternoon" until 5 pm, "Good evening" after. */
export function greetingFor(d: Date): string {
  const h = d.getHours();
  if (h >= 5 && h < 12) return 'Good morning';
  if (h >= 12 && h < 17) return 'Good afternoon';
  return 'Good evening';
}

/** Today: what is due next, in progress, blocked, and what to do now. */
@Component({
  selector: 'fy-today',
  imports: [FormsModule, RouterLink, EmptyStateComponent, IconComponent, UpcomingRemindersComponent, TodayTaskRowComponent, WhatsAppDialogComponent],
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

  /** Clock for the greeting; ticks every minute so it changes at noon and 5 pm. */
  private readonly now = signal(new Date());
  protected readonly greeting = computed(() => {
    const name = this.auth.firstName();
    return `${greetingFor(this.now())}${name ? ', ' + name : ''}`;
  });
  protected readonly loadingDemo = signal(false);

  protected readonly today = localToday();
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

  protected readonly overdue = computed(() => this.sorted(this.open().filter((t) => t.dueDate && t.dueDate < this.today)));
  protected readonly dueToday = computed(() => this.sorted(this.open().filter((t) => t.dueDate === this.today)));
  protected readonly upcoming = computed(() => {
    const end = addDaysISO(this.today, this.fWindow());
    return this.sorted(this.open().filter((t) => t.dueDate && t.dueDate > this.today && t.dueDate <= end));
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
      today: this.today,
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
        return n.milestoneDate >= addDaysISO(this.today, -14);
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
    return findMissedHandoffs(tasks, this.store.list('dependency')(), this.store.list('event')(), this.today, {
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
      const st = effectiveStatus(inv, totals, this.today);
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
    const timer = setInterval(() => this.now.set(new Date()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
    // Record each missed handoff once in the activity log (same rule as task detail).
    effect(() => {
      const list = this.missedHandoffs();
      untracked(() => list.forEach((m) => this.taskActions.recordMissedHandoff(m.task, m.handoff)));
    });
  }

  private dueSentence(t: Task): string {
    const f = formatDue(t.dueDate, t.dueTime, this.today);
    if (t.dueDate && t.dueDate < this.today) return `“${t.title}” is overdue (due ${f}).`;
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
    const d = daysBetween(t.dueDate as string, this.today);
    return `${d} ${d === 1 ? 'day' : 'days'} overdue`;
  }
  protected aging(t: Task) {
    return isAging(t, this.today, this.agingDays());
  }
  protected age(t: Task) {
    return ageDays(t, this.today);
  }
  protected since(iso?: string | null) {
    return iso ? `${formatDateTime(iso)} (${relativeTime(iso)})` : 'unknown';
  }
  protected date(d?: string | null) {
    return formatDate(d);
  }
  protected due(d?: string | null) {
    return formatDue(d, null, this.today);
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
