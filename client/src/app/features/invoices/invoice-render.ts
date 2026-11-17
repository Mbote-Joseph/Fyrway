/** Adapter from the editor view-model to the domain invoice renderers (core/domain/export.ts). */
import { INVOICE_STATUS_LABEL, invoiceHtml, invoicePdf, isValidDecimal, type InvoiceDocInput } from '../../core/domain/operations';
import { FYRWAY_INVOICE_LOGO } from '../../core/domain/brand-logo';
import type { Client, Invoice, InvoiceLine, InvoiceStatus, InvoiceTotals, IssuerDetails } from '../../core/model/types';

export interface InvoiceDoc {
  invoice: Invoice;
  lines: InvoiceLine[];
  issuer: IssuerDetails;
  client: Pick<Client, 'name' | 'email' | 'address' | 'taxId'> & Partial<Pick<Client, 'phone'>>;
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
    // Every invoice carries a logo: the business logo from Settings → Invoicing, else the Fyrway logo.
    issuer: { ...d.issuer, logoDataUrl: d.issuer.logoDataUrl || FYRWAY_INVOICE_LOGO },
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
