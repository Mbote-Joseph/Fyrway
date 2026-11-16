/** Adapter from the editor view-model to the domain invoice renderers (core/domain/export.ts). */
import { INVOICE_STATUS_LABEL, invoiceHtml, invoicePdf, isValidDecimal, type InvoiceDocInput } from '../../core/domain/operations';
import type { Client, Invoice, InvoiceLine, InvoiceStatus, InvoiceTotals, IssuerDetails } from '../../core/model/types';

export interface InvoiceDoc {
  invoice: Invoice;
  lines: InvoiceLine[];
  issuer: IssuerDetails;
  client: Pick<Client, 'name' | 'email' | 'address' | 'taxId'>;
  totals: InvoiceTotals;
  status: InvoiceStatus;
  projectName?: string | null;
}

const num = (s: string, fallback = '0') => (isValidDecimal((s ?? '').trim()) ? s.trim() : fallback);

function toInput(d: InvoiceDoc): InvoiceDocInput {
  return {
    invoice: { ...d.invoice, discountPercent: num(d.invoice.discountPercent), taxRate: num(d.invoice.taxRate) },
    // Half-typed draft values render as 0 instead of failing the preview.
    lines: d.lines.map((l) => ({ ...l, quantity: num(l.quantity), unitRate: num(l.unitRate), discountPercent: num(l.discountPercent) })),
    totals: d.totals,
    issuer: d.issuer,
    client: d.client,
    project: d.projectName ? { name: d.projectName } : null,
    statusLabel: INVOICE_STATUS_LABEL[d.status],
  };
}

export function renderInvoiceHtml(d: InvoiceDoc): string {
  return invoiceHtml(toInput(d));
}

export function renderInvoicePdf(d: InvoiceDoc): Uint8Array {
  return invoicePdf(toInput(d));
}
