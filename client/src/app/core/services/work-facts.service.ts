import { Injectable, computed, inject } from '@angular/core';
import { StoreService } from '../data/store.service';
import { STALE_DAYS, staleTasks } from '../domain/automation';
import { completedByDay, weekStats } from '../domain/productivity';
import { defaultSettings } from '../data/defaults';
import { uninvoicedCount, uninvoicedWork } from '../domain/uninvoiced';
import { isClientBillable } from '../domain/task-billing';
import { totalsForInvoice } from '../domain/invoice';
import { computeInvoiceTotals, formatMoney, sumByCurrency } from '../domain/money';
import type { CurrencyCode } from '../model/types';
import { ClockService } from './clock.service';

/** What needs doing, shared by Today, the navigation badge, reminders and the summary to yourself. */
@Injectable({ providedIn: 'root' })
export class WorkFactsService {
  private readonly store = inject(StoreService);
  private readonly clock = inject(ClockService);

  private readonly projectMap = computed(() => new Map(this.store.list('project')().map((p) => [p.id, p])));

  /** Open tasks in live projects. */
  readonly open = computed(() => {
    const pm = this.projectMap();
    return this.store.list('task')().filter((t) => {
      if (t.archivedAt || t.status === 'done' || t.status === 'cancelled') return false;
      const p = pm.get(t.projectId);
      return !!p && !p.archivedAt && p.status !== 'archived';
    });
  });

  readonly uninvoiced = computed(() =>
    uninvoicedWork({
      tasks: this.store.list('task')(),
      clients: this.store.list('client')(),
      projects: this.store.list('project')(),
      entries: this.store.list('time_entry')(),
      lines: this.store.list('invoice_line')(),
      invoices: this.store.list('invoice')(),
      fallbackCurrency: this.store.workspace()?.issuer.defaultCurrency ?? 'USD',
    }),
  );
  readonly uninvoicedCount = computed(() => uninvoicedCount(this.uninvoiced()));

  /**
   * Projects with finished client work that can't be invoiced only because billing is off
   * for the project, so nothing slips through unnoticed.
   */
  readonly billingOff = computed(() => {
    const clients = new Map(this.store.list('client')().map((c) => [c.id, c]));
    const pm = this.projectMap();
    const out = new Map<string, number>();
    for (const t of this.store.list('task')()) {
      if (t.status !== 'done' || !t.billable || t.archivedAt || t.invoiceLineId) continue;
      const p = pm.get(t.projectId);
      if (!p || p.type === 'personal' || p.billingEnabled || !isClientBillable(clients.get(t.clientId ?? ''))) continue;
      out.set(p.id, (out.get(p.id) ?? 0) + 1);
    }
    return [...out].map(([id, count]) => ({ project: pm.get(id)!, count })).sort((a, b) => b.count - a.count);
  });

  readonly stale = computed(() => staleTasks(this.open(), this.clock.now(), STALE_DAYS));
  private readonly doneByDay = computed(() => completedByDay(this.store.list('task')()));
  /** This week against the one before, as of `date`. */
  weekOn(date: string) {
    return weekStats(this.doneByDay(), date, this.store.workspace()?.settings ?? defaultSettings());
  }
  readonly week = computed(() => this.weekOn(this.clock.today()));
  readonly inboxOpen = computed(() => this.store.list('inbox_item')().filter((i) => i.state === 'open').length);

  /** "KES 12,000.00" per currency still owed on issued invoices. */
  readonly owed = computed(() => {
    const rows: { currency: CurrencyCode; amount: string }[] = [];
    for (const inv of this.store.list('invoice')()) {
      if (inv.status === 'draft' || inv.status === 'void' || inv.status === 'paid') continue;
      const lines = this.store.list('invoice_line')().filter((l) => l.invoiceId === inv.id);
      const pays = this.store.list('payment')().filter((p) => p.invoiceId === inv.id);
      const totals = inv.totalsSnapshot ? totalsForInvoice(inv, lines, pays) : computeInvoiceTotals(lines, inv, pays);
      if (Number(totals.balance) > 0) rows.push({ currency: inv.currency, amount: totals.balance });
    }
    return (Object.entries(sumByCurrency(rows)) as [CurrencyCode, string][]).map(([c, v]) => formatMoney(v, c));
  });

  readonly hasData = computed(() => this.store.list('task')().length > 0 || this.store.list('invoice')().length > 0);
}
