/**
 * Income report: what was invoiced, received and is still pending/overdue, per month and
 * per client, each currency on its own (amounts are never added across currencies).
 *
 * - Invoiced: issued invoices (not draft/void) by issue date.
 * - Received: payments by payment date (cash basis), including payments on invoices
 *   issued before the period.
 * - Pending: what is still unpaid today on invoices issued in the period.
 * - Overdue: the part of pending that is past its due date.
 */
import type { CurrencyCode, Invoice, Payment } from '../model/types';

export interface IncomeInvoice {
  invoice: Pick<Invoice, 'id' | 'clientId' | 'currency' | 'status' | 'issueDate' | 'dueDate'>;
  /** Minor units. */
  total: bigint;
  balance: bigint;
  overdue: boolean;
}

export interface IncomeTotals {
  invoiced: bigint;
  received: bigint;
  pending: bigint;
  overdue: bigint;
  invoices: number;
}

export interface MonthRow extends IncomeTotals {
  /** "2026-11" */
  month: string;
  currency: CurrencyCode;
}

export interface ClientRow extends IncomeTotals {
  clientId: string;
  currency: CurrencyCode;
}

const empty = (): IncomeTotals => ({ invoiced: 0n, received: 0n, pending: 0n, overdue: 0n, invoices: 0 });
const inRange = (d: string | null | undefined, from: string, to: string) => !!d && d.slice(0, 10) >= from && d.slice(0, 10) <= to;
const counted = (i: IncomeInvoice) => i.invoice.status !== 'draft' && i.invoice.status !== 'void' && !!i.invoice.issueDate;

/** Every month from `from` to `to` ("2026-01" … "2026-12"). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let y = +from.slice(0, 4);
  let m = +from.slice(5, 7);
  const end = to.slice(0, 7);
  for (let guard = 0; guard < 600; guard++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > end) break;
    out.push(key);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

export function incomeByMonth(invoices: readonly IncomeInvoice[], payments: readonly Pick<Payment, 'invoiceId' | 'amount' | 'date' | 'deletedAt'>[], from: string, to: string): MonthRow[] {
  const byId = new Map(invoices.map((i) => [i.invoice.id, i]));
  const rows = new Map<string, MonthRow>();
  const row = (month: string, currency: CurrencyCode) => {
    const k = `${month}|${currency}`;
    let r = rows.get(k);
    if (!r) rows.set(k, (r = { month, currency, ...empty() }));
    return r;
  };
  for (const i of invoices) {
    if (!counted(i) || !inRange(i.invoice.issueDate, from, to)) continue;
    const r = row(i.invoice.issueDate!.slice(0, 7), i.invoice.currency);
    r.invoiced += i.total;
    r.pending += i.balance;
    if (i.overdue) r.overdue += i.balance;
    r.invoices++;
  }
  for (const p of payments) {
    if (p.deletedAt || !inRange(p.date, from, to)) continue;
    const i = byId.get(p.invoiceId);
    if (!i || i.invoice.status === 'void') continue;
    row(p.date.slice(0, 7), i.invoice.currency).received += toMinor(p.amount);
  }
  return [...rows.values()].sort((a, b) => a.month.localeCompare(b.month) || a.currency.localeCompare(b.currency));
}

export function incomeByClient(invoices: readonly IncomeInvoice[], payments: readonly Pick<Payment, 'invoiceId' | 'amount' | 'date' | 'deletedAt'>[], from: string, to: string): ClientRow[] {
  const byId = new Map(invoices.map((i) => [i.invoice.id, i]));
  const rows = new Map<string, ClientRow>();
  const row = (clientId: string, currency: CurrencyCode) => {
    const k = `${clientId}|${currency}`;
    let r = rows.get(k);
    if (!r) rows.set(k, (r = { clientId, currency, ...empty() }));
    return r;
  };
  for (const i of invoices) {
    if (!counted(i) || !inRange(i.invoice.issueDate, from, to)) continue;
    const r = row(i.invoice.clientId, i.invoice.currency);
    r.invoiced += i.total;
    r.pending += i.balance;
    if (i.overdue) r.overdue += i.balance;
    r.invoices++;
  }
  for (const p of payments) {
    if (p.deletedAt || !inRange(p.date, from, to)) continue;
    const i = byId.get(p.invoiceId);
    if (!i || i.invoice.status === 'void') continue;
    row(i.invoice.clientId, i.invoice.currency).received += toMinor(p.amount);
  }
  return [...rows.values()].sort((a, b) => (b.received === a.received ? Number(b.invoiced - a.invoiced) : Number(b.received - a.received)));
}

/** Per-currency totals of rows. */
export function totalsByCurrency<T extends IncomeTotals & { currency: CurrencyCode }>(rows: readonly T[]): (IncomeTotals & { currency: CurrencyCode })[] {
  const m = new Map<CurrencyCode, IncomeTotals>();
  for (const r of rows) {
    const t = m.get(r.currency) ?? empty();
    t.invoiced += r.invoiced;
    t.received += r.received;
    t.pending += r.pending;
    t.overdue += r.overdue;
    t.invoices += r.invoices;
    m.set(r.currency, t);
  }
  return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([currency, t]) => ({ currency, ...t }));
}

function toMinor(amount: string): bigint {
  const [i, f = ''] = amount.trim().split('.');
  return BigInt(i || '0') * 100n + BigInt((f + '00').slice(0, 2));
}

/** Preset periods for the report. */
export function periodRange(kind: 'this_month' | 'last_month' | 'this_year' | 'last_year' | 'last_12', today: string): { from: string; to: string } {
  const y = +today.slice(0, 4);
  const m = +today.slice(5, 7);
  const pad = (n: number) => String(n).padStart(2, '0');
  const lastDay = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  switch (kind) {
    case 'this_month':
      return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
    case 'last_month': {
      const yy = m === 1 ? y - 1 : y;
      const mm = m === 1 ? 12 : m - 1;
      return { from: `${yy}-${pad(mm)}-01`, to: `${yy}-${pad(mm)}-${pad(lastDay(yy, mm))}` };
    }
    case 'this_year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'last_year':
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'last_12': {
      const start = m === 12 ? `${y}-01-01` : `${y - 1}-${pad(m + 1)}-01`;
      return { from: start, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
    }
  }
}
