import { Injectable, inject } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { newId, nowIso } from '../../core/data/ids';
import { depositLine, depositNet, finalInvoiceLines, quoteNumber, quoteTotals } from '../../core/domain/quote';
import { isValidDecimal, parseDecimal } from '../../core/domain/money';
import type { Invoice, Quote, QuoteLine, QuoteStatus } from '../../core/model/types';
import { addDaysISO, localToday } from '../../shared/util/format';
import { BillingActionError, InvoiceActionsService } from './invoice-actions.service';

/** Quotes: create, edit, send/accept/decline, request a deposit, convert to an invoice. */
@Injectable({ providedIn: 'root' })
export class QuoteActionsService {
  private readonly store = inject(StoreService);
  private readonly invoices = inject(InvoiceActionsService);

  readonly quotes = this.store.list('quote');

  create(opts: { clientId: string; projectId?: string | null }): Quote {
    const ws = this.store.workspace();
    if (!ws) throw new BillingActionError('Workspace is not ready.');
    const client = this.store.get('client', opts.clientId);
    if (!client || client.deletedAt) throw new BillingActionError('Choose a client for this quote.');
    if (client.kind === 'self') throw new BillingActionError('Quotes are for clients, not your own work ("Me").');
    const project = opts.projectId ? this.store.get('project', opts.projectId) : null;
    const id = newId();
    const today = localToday();
    return this.store.create('quote', {
      id,
      number: quoteNumber(id, today),
      clientId: client.id,
      projectId: project?.id ?? null,
      currency: client.defaultCurrency ?? project?.currency ?? ws.issuer.defaultCurrency,
      status: 'draft',
      issueDate: today,
      validUntil: addDaysISO(today, 30),
      lines: [],
      discountPercent: '0',
      taxRate: ws.issuer.defaultTaxRate || '0',
      taxLabel: ws.issuer.defaultTaxLabel || 'Tax',
      notes: '',
      terms: '',
      paymentMethods: (ws.issuer.paymentMethods ?? []).filter((m) => m.isDefault).map(({ id: mid, label, details }) => ({ id: mid, label, details })),
      attention: null,
      depositPercent: '0',
      depositInvoiceId: null,
      invoiceId: null,
    } as Omit<Quote, 'workspaceId' | 'createdAt' | 'updatedAt' | 'version'>);
  }

  editable(q: Quote): boolean {
    return q.status !== 'invoiced' && q.status !== 'accepted';
  }

  update(q: Quote, patch: Partial<Quote>) {
    if (!this.editable(q) && !('notes' in patch && Object.keys(patch).length === 1)) {
      throw new BillingActionError('This quote is accepted. Reopen it to make changes.');
    }
    for (const k of ['discountPercent', 'taxRate', 'depositPercent'] as const) {
      const v = patch[k];
      if (v !== undefined && v.trim() !== '' && (!isValidDecimal(v.trim()) || Number(v) > (k === 'taxRate' ? 1000 : 100))) {
        throw new BillingActionError(k === 'depositPercent' ? 'Deposit must be between 0 and 100%.' : 'Use a percentage like 5 or 7.5.');
      }
    }
    this.store.update('quote', q.id, patch);
  }

  addLine(q: Quote, line: Omit<QuoteLine, 'id'>) {
    if (!line.description.trim()) throw new BillingActionError('Give the item a title.');
    if (!isValidDecimal(line.unitRate.trim())) throw new BillingActionError('Enter the price as a number, e.g. 1500 or 1500.50.');
    if (!/^-?\d+(\.\d+)?$/.test(line.quantity.trim())) throw new BillingActionError('Enter the quantity as a number.');
    this.update(q, { lines: [...q.lines, { ...line, id: newId(), description: line.description.trim(), unitRate: line.unitRate.trim(), quantity: line.quantity.trim() }] });
  }
  updateLine(q: Quote, id: string, patch: Partial<QuoteLine>) {
    this.update(q, { lines: q.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
  }
  removeLine(q: Quote, id: string) {
    this.update(q, { lines: q.lines.filter((l) => l.id !== id) });
  }
  moveLine(q: Quote, id: string, dir: -1 | 1) {
    const lines = [...q.lines];
    const i = lines.findIndex((l) => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= lines.length) return;
    [lines[i], lines[j]] = [lines[j], lines[i]];
    this.update(q, { lines });
  }

  setStatus(q: Quote, status: QuoteStatus) {
    if (q.status === 'invoiced') throw new BillingActionError('This quote is already invoiced.');
    if ((status === 'sent' || status === 'accepted') && !q.lines.length) throw new BillingActionError('Add at least one item first.');
    const now = nowIso();
    this.store.update('quote', q.id, {
      status,
      ...(status === 'sent' ? { sentAt: q.sentAt ?? now } : {}),
      ...(status === 'accepted' ? { acceptedAt: now, declinedAt: null } : {}),
      ...(status === 'declined' ? { declinedAt: now, acceptedAt: null } : {}),
      ...(status === 'draft' ? { acceptedAt: null, declinedAt: null } : {}),
    });
    this.store.logEvent('quote', q.id, 'status_changed', { from: q.status, to: status });
  }

  /** Draft invoice for the deposit (quote's tax rate, no discount). Returns it. */
  requestDeposit(q: Quote): Invoice {
    if (q.depositInvoiceId && this.liveInvoice(q.depositInvoiceId)) throw new BillingActionError('A deposit invoice already exists for this quote.');
    if (parseDecimal(depositNet(q)) <= 0n) throw new BillingActionError('Set a deposit percentage first.');
    let inv!: Invoice;
    this.store.transaction(() => {
      inv = this.invoices.createDraft({ clientId: q.clientId, projectId: this.billableProjectId(q) });
      this.store.update('invoice', inv.id, {
        currency: q.currency,
        taxRate: q.taxRate,
        taxLabel: q.taxLabel,
        discountPercent: '0',
        attention: q.attention ?? null,
        paymentMethods: q.paymentMethods ?? inv.paymentMethods,
        notes: `Deposit for quote ${q.number}.`,
      });
      const l = depositLine(q, this.projectName(q));
      this.store.create('invoice_line', { invoiceId: inv.id, ...l, order: 0, sourceType: 'manual', sourceIds: [] });
      this.store.update('quote', q.id, { depositInvoiceId: inv.id, status: q.status === 'draft' || q.status === 'sent' ? 'accepted' : q.status, acceptedAt: q.acceptedAt ?? nowIso() });
    });
    return this.store.get('invoice', inv.id)!;
  }

  /** Draft final invoice with the quote's items, its discount and (if any) the deposit taken off. */
  convert(q: Quote): Invoice {
    if (q.invoiceId && this.liveInvoice(q.invoiceId)) throw new BillingActionError('This quote already has an invoice.');
    if (!q.lines.length) throw new BillingActionError('Add at least one item first.');
    const dep = q.depositInvoiceId ? this.liveInvoice(q.depositInvoiceId) : null;
    const depLines = dep ? this.store.list('invoice_line')().filter((l) => l.invoiceId === dep.id && !l.deletedAt) : [];
    const depNet = dep ? quoteTotals({ lines: depLines, discountPercent: '0', taxRate: '0' }).subtotal : null;
    let inv!: Invoice;
    this.store.transaction(() => {
      inv = this.invoices.createDraft({ clientId: q.clientId, projectId: this.billableProjectId(q) });
      this.store.update('invoice', inv.id, {
        currency: q.currency,
        taxRate: q.taxRate,
        taxLabel: q.taxLabel,
        discountPercent: '0',
        attention: q.attention ?? null,
        paymentMethods: q.paymentMethods ?? inv.paymentMethods,
        notes: [q.notes.trim(), `From quote ${q.number}.`].filter(Boolean).join('\n'),
      });
      finalInvoiceLines(q, dep && depNet ? { number: dep.number ?? 'deposit invoice', net: depNet } : null).forEach((l, i) =>
        this.store.create('invoice_line', { invoiceId: inv.id, ...l, order: i, sourceType: 'manual', sourceIds: [] }),
      );
      this.store.update('quote', q.id, { invoiceId: inv.id, status: 'invoiced', acceptedAt: q.acceptedAt ?? nowIso() });
    });
    return this.store.get('invoice', inv.id)!;
  }

  duplicate(q: Quote): Quote {
    const copy = this.create({ clientId: q.clientId, projectId: q.projectId });
    this.store.update('quote', copy.id, {
      lines: q.lines.map((l) => ({ ...l, id: newId() })),
      discountPercent: q.discountPercent,
      taxRate: q.taxRate,
      taxLabel: q.taxLabel,
      terms: q.terms,
      notes: q.notes,
      depositPercent: q.depositPercent,
      currency: q.currency,
      attention: q.attention ?? null,
    });
    return this.store.get('quote', copy.id)!;
  }

  remove(q: Quote) {
    if (q.status === 'invoiced') throw new BillingActionError('This quote has an invoice. Keep it for your records.');
    this.store.remove('quote', q.id);
  }

  private liveInvoice(id: string): Invoice | null {
    const inv = this.store.get('invoice', id);
    return inv && !inv.deletedAt && inv.status !== 'void' ? inv : null;
  }
  /** The quote's project when it can be billed; else none (personal projects never are). */
  private billableProjectId(q: Quote): string | null {
    const p = q.projectId ? this.store.get('project', q.projectId) : null;
    return p && !p.deletedAt && p.billingEnabled && p.type !== 'personal' ? p.id : null;
  }
  private projectName(q: Quote): string | null {
    return q.projectId ? (this.store.get('project', q.projectId)?.name ?? null) : null;
  }
}
