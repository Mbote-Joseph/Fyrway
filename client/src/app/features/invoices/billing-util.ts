import type {
  CurrencyCode,
  Invoice,
  InvoiceLine,
  InvoiceStatus,
  InvoiceTotals,
  Payment,
} from '../../core/model/types';
import { CURRENCIES } from '../../core/model/types';
import { effectiveStatus, totalsForInvoice } from '../../core/domain/invoice';
import { formatMoney, parseDecimal, toDecimalString } from '../../core/domain/money';

export interface InvoiceRow {
  invoice: Invoice;
  totals: InvoiceTotals;
  status: InvoiceStatus;
}

/** Index lines and payments by invoice id once (avoid O(n²) in templates). */
export function groupBy<T, K extends string>(items: readonly T[], key: (t: T) => K | null | undefined): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const it of items) {
    const k = key(it);
    if (!k) continue;
    const arr = m.get(k);
    if (arr) arr.push(it);
    else m.set(k, [it]);
  }
  return m;
}

export function invoiceRows(
  invoices: readonly Invoice[],
  lines: readonly InvoiceLine[],
  payments: readonly Payment[],
  today: string,
): InvoiceRow[] {
  const linesBy = groupBy(lines, (l) => l.invoiceId);
  const paysBy = groupBy(payments, (p) => p.invoiceId);
  return invoices.map((invoice) => {
    const totals = safeTotals(invoice, linesBy.get(invoice.id) ?? [], paysBy.get(invoice.id) ?? []);
    return { invoice, totals, status: effectiveStatus(invoice, totals, today) };
  });
}

const ZERO: InvoiceTotals = { subtotal: '0.00', discount: '0.00', taxableAmount: '0.00', tax: '0.00', total: '0.00', paid: '0.00', balance: '0.00' };

/** Totals that never throw on a half-typed draft (invalid input → zeros). */
export function safeTotals(invoice: Invoice, lines: readonly InvoiceLine[], payments: readonly Payment[]): InvoiceTotals {
  try {
    return totalsForInvoice(invoice, lines.filter((l) => !l.deletedAt), payments.filter((p) => !p.deletedAt));
  } catch {
    return ZERO;
  }
}

export interface CurrencySubtotal {
  currency: CurrencyCode;
  count: number;
  total: string;
  paid: string;
  balance: string;
  overdue: string;
}

/** Per-currency subtotals. Never sums across currencies. Void and draft invoices are excluded from money columns. */
export function subtotalsByCurrency(rows: readonly InvoiceRow[]): CurrencySubtotal[] {
  const acc = new Map<CurrencyCode, { count: number; total: bigint; paid: bigint; balance: bigint; overdue: bigint }>();
  for (const r of rows) {
    const cur = acc.get(r.invoice.currency) ?? { count: 0, total: 0n, paid: 0n, balance: 0n, overdue: 0n };
    cur.count++;
    if (r.status !== 'draft' && r.status !== 'void') {
      cur.total += parseDecimal(r.totals.total);
      cur.paid += parseDecimal(r.totals.paid);
      cur.balance += parseDecimal(r.totals.balance);
      if (r.status === 'overdue') cur.overdue += parseDecimal(r.totals.balance);
    }
    acc.set(r.invoice.currency, cur);
  }
  return CURRENCIES.filter((c) => acc.has(c)).map((c) => {
    const v = acc.get(c)!;
    return {
      currency: c,
      count: v.count,
      total: toDecimalString(v.total),
      paid: toDecimalString(v.paid),
      balance: toDecimalString(v.balance),
      overdue: toDecimalString(v.overdue),
    };
  });
}

export function money(amount: string | null | undefined, currency: CurrencyCode): string {
  try {
    return formatMoney(amount ?? '0', currency);
  } catch {
    return `${currency} —`;
  }
}

export function statusChipClass(s: InvoiceStatus): string {
  switch (s) {
    case 'paid':
      return 'done';
    case 'overdue':
      return 'overdue';
    case 'partially_paid':
      return 'due-soon';
    case 'issued':
      return 'in-progress';
    default:
      return 'planned';
  }
}

export function invoiceLabel(inv: Pick<Invoice, 'number' | 'id'>): string {
  return inv.number ?? 'Draft';
}
