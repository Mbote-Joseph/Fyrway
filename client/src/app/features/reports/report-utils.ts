/**
 * Pure view-model helpers for Reports (no Angular). Domain rules stay in
 * core/domain; this file only groups and formats their outputs.
 */
import type {
  CurrencyCode,
  DecimalString,
  ISODate,
  Invoice,
  InvoiceLine,
  InvoiceStatus,
  Payment,
} from '../../core/model/types';
import { CURRENCIES } from '../../core/model/types';
import { effectiveStatus, totalsForInvoice } from '../../core/domain/invoice';
import { parseDecimal, toDecimalString } from '../../core/domain/money';
import { addDays, diffDays } from '../../core/domain/dates';

export const WINDOW_OPTIONS = [7, 14, 30, 90] as const;
export type WindowDays = (typeof WINDOW_OPTIONS)[number];

export interface Bucket {
  label: string;
  /** Inclusive local dates. */
  from: ISODate;
  to: ISODate;
}

/**
 * Sub-windows for the throughput trend: daily for 7/14 days, 7-day buckets
 * (ending today) for longer windows. Ordered oldest → newest.
 */
export function trendBuckets(today: ISODate, days: number): Bucket[] {
  const size = days <= 14 ? 1 : 7;
  const out: Bucket[] = [];
  const start = addDays(today, -(days - 1));
  let end = today;
  while (end >= start) {
    let from = addDays(end, -(size - 1));
    if (from < start) from = start;
    out.unshift({ from, to: end, label: size === 1 ? shortDate(end) : `${shortDate(from)}–${shortDate(end)}` });
    end = addDays(from, -1);
  }
  return out;
}

/** Name every nth column so that neighbouring names never touch (11px mono, about 6.7 units a character). */
export function labelEvery(categories: readonly string[], slot: number): number {
  const widest = Math.max(0, ...categories.map((c) => c.length)) * 6.7 + 8;
  return Math.max(1, Math.ceil(widest / slot));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "16 Nov" */
export function shortDate(d: ISODate): string {
  const [, m, day] = d.split('-').map(Number);
  return `${day} ${MONTHS[(m ?? 1) - 1]}`;
}

export function hours(minutes: number): number {
  return Math.round((minutes / 60) * 10) / 10;
}

export function fmtDays(d: number | null): string {
  return d === null ? '—' : `${d} d`;
}

// ------------------------------------------------------------------ billing

export interface CurrencyBillingRow {
  currency: CurrencyCode;
  invoiceCount: number;
  invoiced: DecimalString;
  paid: DecimalString;
  outstanding: DecimalString;
  overdueCount: number;
  overdue: DecimalString;
  invoiceIds: string[];
}

export const AGING_BUCKETS = ['Not yet due', '1–30 days', '31–60 days', '61–90 days', 'Over 90 days'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export interface CurrencyAgingRow {
  currency: CurrencyCode;
  buckets: { bucket: AgingBucket; amount: DecimalString; count: number; invoiceIds: string[] }[];
  total: DecimalString;
}

export interface InvoiceView {
  invoice: Invoice;
  status: InvoiceStatus;
  total: bigint;
  paid: bigint;
  balance: bigint;
  /** Tax charged and the amount it was charged on (after discount), minor units. */
  tax?: bigint;
  taxable?: bigint;
}

export function invoiceViews(
  invoices: readonly Invoice[],
  lines: readonly InvoiceLine[],
  payments: readonly Payment[],
  today: ISODate,
): InvoiceView[] {
  const linesBy = groupBy(lines.filter((l) => !l.deletedAt), (l) => l.invoiceId);
  const paysBy = groupBy(payments.filter((p) => !p.deletedAt), (p) => p.invoiceId);
  return invoices
    .filter((i) => !i.deletedAt)
    .map((invoice) => {
      const totals = totalsForInvoice(invoice, linesBy.get(invoice.id) ?? [], paysBy.get(invoice.id) ?? []);
      return {
        invoice,
        status: effectiveStatus(invoice, totals, today),
        total: parseDecimal(totals.total),
        paid: parseDecimal(totals.paid),
        balance: parseDecimal(totals.balance),
        tax: parseDecimal(totals.tax),
        taxable: parseDecimal(totals.taxableAmount),
      };
    });
}

/** Invoiced/paid/outstanding subtotalled per currency — never summed across currencies. */
export function billingByCurrency(views: readonly InvoiceView[]): CurrencyBillingRow[] {
  const rows: CurrencyBillingRow[] = [];
  for (const currency of CURRENCIES) {
    const mine = views.filter((v) => v.invoice.currency === currency && v.status !== 'draft' && v.status !== 'void');
    if (!mine.length) continue;
    let invoiced = 0n;
    let paid = 0n;
    let outstanding = 0n;
    let overdue = 0n;
    let overdueCount = 0;
    for (const v of mine) {
      invoiced += v.total;
      paid += v.paid;
      if (v.balance > 0n) outstanding += v.balance;
      if (v.status === 'overdue') {
        overdueCount++;
        overdue += v.balance;
      }
    }
    rows.push({
      currency,
      invoiceCount: mine.length,
      invoiced: toDecimalString(invoiced),
      paid: toDecimalString(paid),
      outstanding: toDecimalString(outstanding),
      overdueCount,
      overdue: toDecimalString(overdue),
      invoiceIds: mine.map((v) => v.invoice.id),
    });
  }
  return rows;
}

export function agingBucketFor(dueDate: ISODate | null | undefined, today: ISODate): AgingBucket {
  if (!dueDate || dueDate >= today) return 'Not yet due';
  const late = diffDays(today, dueDate);
  if (late <= 30) return '1–30 days';
  if (late <= 60) return '31–60 days';
  if (late <= 90) return '61–90 days';
  return 'Over 90 days';
}

/** Outstanding balances by days past due, per currency. */
export function agingByCurrency(views: readonly InvoiceView[], today: ISODate): CurrencyAgingRow[] {
  const out: CurrencyAgingRow[] = [];
  for (const currency of CURRENCIES) {
    const open = views.filter(
      (v) => v.invoice.currency === currency && v.status !== 'draft' && v.status !== 'void' && v.balance > 0n,
    );
    if (!open.length) continue;
    const acc = new Map<AgingBucket, { amount: bigint; ids: string[] }>(AGING_BUCKETS.map((b) => [b, { amount: 0n, ids: [] }]));
    let total = 0n;
    for (const v of open) {
      const b = acc.get(agingBucketFor(v.invoice.dueDate, today))!;
      b.amount += v.balance;
      b.ids.push(v.invoice.id);
      total += v.balance;
    }
    out.push({
      currency,
      total: toDecimalString(total),
      buckets: AGING_BUCKETS.map((bucket) => {
        const b = acc.get(bucket)!;
        return { bucket, amount: toDecimalString(b.amount), count: b.ids.length, invoiceIds: b.ids };
      }),
    });
  }
  return out;
}

export function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const l = m.get(k);
    if (l) l.push(it);
    else m.set(k, [it]);
  }
  return m;
}

/** Query params for a filtered task list link. */
export function taskLinkParams(ids: readonly string[]): { ids: string } {
  return { ids: ids.join(',') };
}
