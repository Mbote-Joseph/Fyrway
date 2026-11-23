import { Injectable, inject } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { effectiveStatus } from '../../core/domain/invoice';
import { renderMessage, whatsappSettings, type MessageKind } from '../../core/domain/messages';
import type { Invoice, InvoiceTotals } from '../../core/model/types';
import { localToday } from '../../shared/util/format';
import { invoiceLabel, safeTotals } from './billing-util';
import { renderInvoicePdf, type InvoiceDoc } from './invoice-render';
import type { WhatsAppRecipient, WhatsAppRequest } from './whatsapp-dialog.component';

/** Builds invoice PDFs and ready-written WhatsApp messages from the local store. */
@Injectable({ providedIn: 'root' })
export class InvoiceMessagesService {
  private readonly store = inject(StoreService);

  totals(inv: Invoice): InvoiceTotals {
    const lines = this.store.list('invoice_line')().filter((l) => l.invoiceId === inv.id && !l.deletedAt);
    const pays = this.store.list('payment')().filter((p) => p.invoiceId === inv.id && !p.deletedAt);
    return safeTotals(inv, lines, pays);
  }

  /** Everything the invoice PDF needs (issued invoices use their locked snapshots). */
  doc(inv: Invoice): InvoiceDoc {
    const ws = this.store.workspace()!;
    const c = this.store.get('client', inv.clientId);
    const totals = this.totals(inv);
    const lines = inv.status !== 'draft' && inv.linesSnapshot?.length
      ? inv.linesSnapshot
      : this.store.list('invoice_line')().filter((l) => l.invoiceId === inv.id && !l.deletedAt).sort((a, b) => a.order - b.order);
    return {
      invoice: inv,
      lines,
      issuer: inv.issuerSnapshot ?? ws.issuer,
      client: inv.clientSnapshot ?? { name: c?.name ?? 'Unknown client', email: c?.email, phone: c?.phone, address: c?.address, taxId: c?.taxId },
      totals,
      status: effectiveStatus(inv, totals, localToday()),
      projectName: inv.projectId ? (this.store.get('project', inv.projectId)?.name ?? null) : null,
    };
  }

  fileBase(inv: Invoice): string {
    return (inv.number ?? `draft-invoice-${inv.id.slice(0, 8)}`).replace(/[^A-Za-z0-9._-]/g, '_');
  }

  /** People who can receive it: the invoice's contact person first, then the client, then its members. */
  recipients(inv: Invoice): WhatsAppRecipient[] {
    const c = this.store.get('client', inv.clientId);
    const out: WhatsAppRecipient[] = [];
    if (inv.attention?.phone) out.push({ name: inv.attention.name, phone: inv.attention.phone, role: 'Contact on invoice' });
    if (c?.phone) out.push({ name: c.name, phone: c.phone, role: 'Client' });
    for (const m of c?.members ?? []) if (m.phone) out.push({ name: m.name, phone: m.phone, role: m.role || 'Member' });
    return out;
  }

  clientName(inv: Invoice): string | undefined {
    const c = this.store.get('client', inv.clientId);
    return c?.kind === 'group' ? c.name : undefined;
  }

  enabled(): boolean {
    return whatsappSettings(this.store.workspace()?.issuer).enabled;
  }

  message(inv: Invoice, kind: MessageKind, extra: { paidAmount?: string; paidDate?: string } = {}, to?: WhatsAppRecipient | null): string {
    const ws = this.store.workspace();
    const s = whatsappSettings(ws?.issuer);
    const t = this.totals(inv);
    const issuer = inv.issuerSnapshot ?? ws?.issuer;
    const template = kind === 'invoice' ? s.invoiceTemplate : kind === 'reminder' ? s.reminderTemplate : kind === 'quote' ? s.quoteTemplate : s.receiptTemplate;
    return renderMessage(template, {
      clientName: inv.clientSnapshot?.name ?? this.store.get('client', inv.clientId)?.name ?? 'there',
      contactName: to?.name ?? inv.attention?.name ?? null,
      recipientPhone: to?.phone ?? inv.attention?.phone ?? this.store.get('client', inv.clientId)?.phone,
      number: invoiceLabel(inv),
      currency: inv.currency,
      total: t.total,
      balance: t.balance,
      dueDate: inv.dueDate,
      today: localToday(),
      business: issuer?.businessName || issuer?.contactName || '',
      paymentMethods: inv.paymentMethods ?? [],
      paidAmount: extra.paidAmount,
      paidDate: extra.paidDate,
    });
  }

  /** "Send invoice" / "Payment reminder" request for the WhatsApp dialog. */
  request(inv: Invoice, kind: 'invoice' | 'reminder'): WhatsAppRequest {
    const label = invoiceLabel(inv);
    return {
      title: kind === 'invoice' ? `Send ${label} on WhatsApp` : `Remind about ${label}`,
      what: kind === 'invoice' ? `Invoice ${label}` : `Payment reminder for ${label}`,
      recipients: this.recipients(inv),
      clientName: this.clientName(inv),
      message: (to) => this.message(inv, kind, {}, to),
      pdf: () => ({ name: `${this.fileBase(inv)}.pdf`, bytes: renderInvoicePdf(this.doc(inv)) }),
      log: { entity: 'invoice', id: inv.id },
    };
  }

  /** Last time a reminder or the invoice was sent on WhatsApp (from the activity log). */
  lastSent(invoiceId: string): string | null {
    const ev = this.store
      .list('event')()
      .filter((e) => e.entityId === invoiceId && e.type === 'message_sent')
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    return ev?.at ?? null;
  }
}
