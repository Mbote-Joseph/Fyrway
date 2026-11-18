/** Payment receipts: numbering, running totals and editable wording. */
import type { Invoice, IssuerDetails, Payment, ReceiptOverride } from '../model/types';
import type { ReceiptDocInput } from './export';
import { parseDecimal, toDecimalString } from './money';

/** Payments of one invoice in the order they were received. */
export function orderedPayments(payments: readonly Payment[], invoiceId: string): Payment[] {
  return payments
    .filter((p) => p.invoiceId === invoiceId && !p.deletedAt)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** "FYR-0007-R1" for the first payment of FYR-0007 (drafts never have receipts). */
export function receiptNumber(invoiceNumber: string, ordered: readonly Payment[], paymentId: string): string {
  const i = ordered.findIndex((p) => p.id === paymentId);
  return `${invoiceNumber}-R${i >= 0 ? i + 1 : ordered.length + 1}`;
}

export interface ReceiptDefaults {
  receivedFrom: string;
  project: string;
}

export function receiptDefaults(inv: Pick<Invoice, 'attention' | 'clientSnapshot'>, clientName: string | null | undefined, projectName: string | null | undefined): ReceiptDefaults {
  return { receivedFrom: inv.attention?.name?.trim() || inv.clientSnapshot?.name || clientName || '', project: projectName ?? '' };
}

export function buildReceipt(input: {
  invoice: Invoice;
  issuer: IssuerDetails;
  payment: Payment;
  payments: readonly Payment[];
  invoiceTotal: string;
  defaults: ReceiptDefaults;
  override?: ReceiptOverride | null;
}): ReceiptDocInput {
  const ordered = orderedPayments(input.payments, input.invoice.id);
  const upTo = ordered.slice(0, Math.max(0, ordered.findIndex((p) => p.id === input.payment.id)) + 1);
  const paid = upTo.reduce((s, p) => s + parseDecimal(p.amount), 0n);
  const total = parseDecimal(input.invoiceTotal);
  const o = input.override ?? {};
  const number = input.invoice.number ?? 'DRAFT';
  return {
    number: receiptNumber(number, ordered, input.payment.id),
    issuer: input.issuer,
    receivedFrom: (o.receivedFrom ?? '').trim() || input.defaults.receivedFrom,
    project: o.project !== undefined ? o.project : input.defaults.project,
    invoiceNumber: number,
    currency: input.invoice.currency,
    amount: input.payment.amount,
    paidDate: input.payment.date,
    reference: input.payment.reference,
    invoiceTotal: input.invoiceTotal,
    paidToDate: toDecimalString(paid),
    balance: toDecimalString(total > paid ? total - paid : 0n),
    note: o.note ?? null,
  };
}
