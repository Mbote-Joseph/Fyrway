/**
 * Money insights (framework free): project budgets, combined totals in one
 * currency, the tax summary and how each client pays.
 */
import type { CurrencyCode, ISODate, Invoice, Payment, Project, TimeEntry } from '../model/types';
import { diffDays } from './dates';
import { minorDigits, parseDecimal, roundShift } from './money';

// ------------------------------------------------------------------ budgets

export type BudgetLevel = 'none' | 'ok' | 'warn' | 'over';

export interface BudgetUse {
  hoursUsed: number;
  hoursBudget: number | null;
  /** 0–∞ (1 = all of it). Null without a budget. */
  hoursShare: number | null;
  /** Time at the hourly rate plus expenses in the project currency (minor units). */
  amountUsed: bigint;
  amountBudget: bigint | null;
  amountShare: number | null;
  level: BudgetLevel;
}

/** Warn from this share of a budget on. */
export const BUDGET_WARN_AT = 0.8;

/**
 * How much of a project's budget is used: logged hours (running timers count up to `now`)
 * and cost = hours × hourly rate + expenses in the project currency.
 */
export function budgetUse(
  project: Pick<Project, 'id' | 'budgetHours' | 'budgetAmount' | 'hourlyRate' | 'currency'>,
  entries: readonly Pick<TimeEntry, 'projectId' | 'minutes' | 'startedAt' | 'endedAt' | 'deletedAt'>[],
  expenses: readonly { projectId?: string | null; currency: CurrencyCode; amount: string; deletedAt?: string | null }[],
  now: Date = new Date(),
): BudgetUse {
  let minutes = 0;
  for (const e of entries) {
    if (e.deletedAt || e.projectId !== project.id) continue;
    if (e.endedAt) minutes += e.minutes;
    else minutes += Math.max(0, (now.getTime() - new Date(e.startedAt).getTime()) / 60000);
  }
  const hoursUsed = Math.round((minutes / 60) * 100) / 100;
  const safe = (s: string | null | undefined) => {
    try {
      return s ? parseDecimal(s) : null;
    } catch {
      return null;
    }
  };
  const rate = safe(project.hourlyRate);
  let amountUsed = rate ? roundShift(rate * BigInt(Math.round(minutes * 100)), 2) / 60n : 0n;
  for (const x of expenses) if (!x.deletedAt && x.projectId === project.id && x.currency === project.currency) amountUsed += safe(x.amount) ?? 0n;

  const hoursBudget = project.budgetHours && project.budgetHours > 0 ? project.budgetHours : null;
  const amountBudget = safe(project.budgetAmount ?? null);
  const hoursShare = hoursBudget ? hoursUsed / hoursBudget : null;
  const amountShare = amountBudget && amountBudget > 0n ? Number((amountUsed * 10000n) / amountBudget) / 10000 : null;
  const top = Math.max(hoursShare ?? -1, amountShare ?? -1);
  const level: BudgetLevel = top < 0 ? 'none' : top >= 1 ? 'over' : top >= BUDGET_WARN_AT ? 'warn' : 'ok';
  return { hoursUsed, hoursBudget, hoursShare, amountUsed, amountBudget: amountBudget && amountBudget > 0n ? amountBudget : null, amountShare, level };
}

// ------------------------------------------------------------------ exchange rates

export type Rates = Partial<Record<CurrencyCode, string>>;

/**
 * `amount` (minor units of `from`) in `base`, using `rates[from]` = value of one
 * `from` in `base`. Null when no usable rate is saved. Rounded half up.
 */
export function convertMinor(amount: bigint, from: CurrencyCode, base: CurrencyCode, rates: Rates | null | undefined): bigint | null {
  if (from === base) return amount;
  const raw = rates?.[from];
  if (!raw) return null;
  let r: bigint;
  try {
    r = parseDecimal(raw, 6);
  } catch {
    return null;
  }
  if (r <= 0n) return null;
  // amount has minorDigits(from) decimals, r has 6; result wants minorDigits(base).
  return roundShift(amount * r, 6 + minorDigits(from) - minorDigits(base));
}

/** Sum of per-currency amounts in the base currency; lists currencies that have no rate. */
export function combinedTotal(
  amounts: ReadonlyMap<CurrencyCode, bigint> | readonly { currency: CurrencyCode; amount: bigint }[],
  base: CurrencyCode,
  rates: Rates | null | undefined,
): { total: bigint; missing: CurrencyCode[] } {
  const list = amounts instanceof Map ? [...amounts].map(([currency, amount]) => ({ currency, amount })) : (amounts as { currency: CurrencyCode; amount: bigint }[]);
  let total = 0n;
  const missing: CurrencyCode[] = [];
  for (const { currency, amount } of list) {
    if (amount === 0n) continue;
    const v = convertMinor(amount, currency, base, rates);
    if (v === null) {
      if (!missing.includes(currency)) missing.push(currency);
    } else total += v;
  }
  return { total, missing };
}

// ------------------------------------------------------------------ tax summary

export interface TaxView {
  invoice: Pick<Invoice, 'currency' | 'status' | 'issueDate' | 'taxLabel' | 'taxRate'>;
  status: string;
  total: bigint;
  paid: bigint;
  tax?: bigint;
  taxable?: bigint;
}

export interface TaxRow {
  currency: CurrencyCode;
  label: string;
  rate: string;
  invoices: number;
  /** Sales before tax (after discount). */
  taxable: bigint;
  tax: bigint;
  total: bigint;
  /** Tax on what has been paid so far (paid share of each invoice). */
  taxReceived: bigint;
}

/** Tax charged on invoices issued in [from, to], per currency and tax label/rate. */
export function taxSummary(views: readonly TaxView[], from: ISODate, to: ISODate): TaxRow[] {
  const rows = new Map<string, TaxRow>();
  for (const v of views) {
    const d = v.invoice.issueDate;
    if (v.status === 'draft' || v.status === 'void' || !d || d < from || d > to) continue;
    const label = v.invoice.taxLabel?.trim() || 'Tax';
    const rate = v.invoice.taxRate || '0';
    const k = `${v.invoice.currency}|${label}|${rate}`;
    const r = rows.get(k) ?? { currency: v.invoice.currency, label, rate, invoices: 0, taxable: 0n, tax: 0n, total: 0n, taxReceived: 0n };
    const tax = v.tax ?? 0n;
    r.invoices++;
    r.taxable += v.taxable ?? v.total - tax;
    r.tax += tax;
    r.total += v.total;
    r.taxReceived += v.total > 0n ? (tax * (v.paid > v.total ? v.total : v.paid)) / v.total : 0n;
    rows.set(k, r);
  }
  return [...rows.values()].sort((a, b) => a.currency.localeCompare(b.currency) || a.label.localeCompare(b.label) || Number(a.rate) - Number(b.rate));
}

// ------------------------------------------------------------------ client payment habits

export interface ClientPayStats {
  /** Paid in full, per currency (lifetime, minor units). */
  lifetime: Map<CurrencyCode, bigint>;
  /** Still owed, per currency. */
  owed: Map<CurrencyCode, bigint>;
  invoices: number;
  paidInvoices: number;
  /** Average days from issue to the payment that cleared it. Null until one is paid. */
  avgDaysToPay: number | null;
  /** Share of paid invoices that were cleared after their due date. */
  lateShare: number | null;
  /** Average days late, over the late ones. */
  avgDaysLate: number | null;
  overdueNow: number;
  /** Usually pays late (≥ half of paid invoices late, or 2+ overdue now). */
  slowPayer: boolean;
}

export interface PayView {
  invoice: Pick<Invoice, 'id' | 'clientId' | 'currency' | 'status' | 'issueDate' | 'dueDate'>;
  status: string;
  total: bigint;
  paid: bigint;
  balance: bigint;
}

export function clientPayStats(clientId: string, views: readonly PayView[], payments: readonly Pick<Payment, 'invoiceId' | 'date' | 'amount' | 'deletedAt'>[]): ClientPayStats {
  const mine = views.filter((v) => v.invoice.clientId === clientId && v.status !== 'draft' && v.status !== 'void');
  const lifetime = new Map<CurrencyCode, bigint>();
  const owed = new Map<CurrencyCode, bigint>();
  const pays = new Map<string, { date: string; amount: bigint }[]>();
  for (const p of payments) {
    if (p.deletedAt) continue;
    let a = 0n;
    try {
      a = parseDecimal(p.amount);
    } catch {
      continue;
    }
    const l = pays.get(p.invoiceId) ?? [];
    l.push({ date: p.date, amount: a });
    pays.set(p.invoiceId, l);
  }
  let paidInvoices = 0;
  let daysSum = 0;
  let late = 0;
  let lateDays = 0;
  let overdueNow = 0;
  for (const v of mine) {
    const c = v.invoice.currency;
    lifetime.set(c, (lifetime.get(c) ?? 0n) + v.paid);
    if (v.balance > 0n) owed.set(c, (owed.get(c) ?? 0n) + v.balance);
    if (v.status === 'overdue') overdueNow++;
    if (v.status !== 'paid' || !v.invoice.issueDate) continue;
    // The payment that brought the paid sum to the total.
    const list = (pays.get(v.invoice.id) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    let sum = 0n;
    let cleared: string | null = null;
    for (const p of list) {
      sum += p.amount;
      if (sum >= v.total) {
        cleared = p.date;
        break;
      }
    }
    if (!cleared) continue;
    paidInvoices++;
    daysSum += Math.max(0, diffDays(cleared, v.invoice.issueDate));
    if (v.invoice.dueDate && cleared > v.invoice.dueDate) {
      late++;
      lateDays += diffDays(cleared, v.invoice.dueDate);
    }
  }
  const lateShare = paidInvoices ? late / paidInvoices : null;
  return {
    lifetime,
    owed,
    invoices: mine.length,
    paidInvoices,
    avgDaysToPay: paidInvoices ? Math.round((daysSum / paidInvoices) * 10) / 10 : null,
    lateShare,
    avgDaysLate: late ? Math.round((lateDays / late) * 10) / 10 : null,
    overdueNow,
    slowPayer: (paidInvoices >= 2 && (lateShare ?? 0) >= 0.5) || overdueNow >= 2,
  };
}
