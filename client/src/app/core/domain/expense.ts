/**
 * Expenses and profit (framework free).
 *
 * Money stays in integer minor units per currency, so a currency is never added
 * to another one here (use fx.ts for an approximate combined figure).
 * - Billable expenses can be added to the client's invoice once. The line
 *   records the expense ids and each expense records the line (the same
 *   anti double-billing rule used for time entries).
 * - Profit = money received - expenses, per currency, on a cash basis.
 */
import type { CurrencyCode, Expense, InvoiceLine, UUID } from '../model/types';
import { parseDecimal, toDecimalString } from './money';

export const EXPENSE_CATEGORIES = [
  'Software & subscriptions',
  'Internet & airtime',
  'Transport',
  'Equipment',
  'Subcontractor',
  'Printing',
  'Hosting & domains',
  'Fees & bank charges',
  'Meals',
  'Other',
] as const;

const minor = (amount: string): bigint => {
  try {
    return parseDecimal(amount);
  } catch {
    return 0n;
  }
};
const live = (x: Pick<Expense, 'deletedAt'>) => !x.deletedAt;
const inRange = (d: string, from?: string | null, to?: string | null) => (!from || d >= from) && (!to || d <= to);

/** Total spent per currency (minor units), optionally within [from, to]. */
export function expenseTotals(
  expenses: readonly Pick<Expense, 'amount' | 'currency' | 'date' | 'deletedAt'>[],
  from?: string | null,
  to?: string | null,
): Map<CurrencyCode, bigint> {
  const m = new Map<CurrencyCode, bigint>();
  for (const x of expenses) {
    if (!live(x) || !inRange(x.date, from, to)) continue;
    m.set(x.currency, (m.get(x.currency) ?? 0n) + minor(x.amount));
  }
  return m;
}

/** Spent per category, grouped by currency, biggest first within each currency. */
export function expensesByCategory(
  expenses: readonly Pick<Expense, 'amount' | 'currency' | 'date' | 'category' | 'deletedAt'>[],
  from?: string | null,
  to?: string | null,
): { category: string; currency: CurrencyCode; amount: bigint; count: number }[] {
  const m = new Map<string, { category: string; currency: CurrencyCode; amount: bigint; count: number }>();
  for (const x of expenses) {
    if (!live(x) || !inRange(x.date, from, to)) continue;
    const category = x.category.trim() || 'Other';
    const k = `${category}|${x.currency}`;
    const r = m.get(k) ?? { category, currency: x.currency, amount: 0n, count: 0 };
    r.amount += minor(x.amount);
    r.count++;
    m.set(k, r);
  }
  return [...m.values()].sort(
    (a, b) => a.currency.localeCompare(b.currency) || (a.amount === b.amount ? a.category.localeCompare(b.category) : a.amount > b.amount ? -1 : 1),
  );
}

/** Billable expenses not on any invoice yet, for a client (and optionally one project), in one currency. */
export function unbilledExpenses<T extends Pick<Expense, 'billable' | 'invoiceLineId' | 'clientId' | 'projectId' | 'currency' | 'deletedAt'>>(
  expenses: readonly T[],
  opts: { clientId?: string | null; projectId?: string | null; currency?: CurrencyCode },
): T[] {
  return expenses.filter(
    (x) =>
      live(x) &&
      x.billable &&
      !x.invoiceLineId &&
      (!opts.currency || x.currency === opts.currency) &&
      // An expense on another project never matches; one without a project matches by client.
      (!opts.projectId || !x.projectId || x.projectId === opts.projectId) &&
      (!opts.clientId || x.clientId === opts.clientId || (!x.clientId && !!opts.projectId && x.projectId === opts.projectId)),
  );
}

export interface ExpenseLinesInput {
  expenses: readonly Expense[];
  invoiceId: UUID;
  workspaceId: UUID;
  currency: CurrencyCode;
  /** Every line in the workspace: an expense already on a live line is skipped. */
  existingLines: readonly Pick<InvoiceLine, 'sourceType' | 'sourceIds' | 'deletedAt'>[];
  startOrder: number;
  now: string;
  newId: () => string;
}

/** One invoice line per billable expense (1 × amount), and the patches marking each expense billed. */
export function buildLinesFromExpenses(input: ExpenseLinesInput): { lines: InvoiceLine[]; patches: { id: UUID; patch: Partial<Expense> }[] } {
  const billed = new Set<string>();
  for (const l of input.existingLines) if (!l.deletedAt && l.sourceType === 'expense') for (const s of l.sourceIds) billed.add(s);
  const lines: InvoiceLine[] = [];
  const patches: { id: UUID; patch: Partial<Expense> }[] = [];
  const sorted = [...input.expenses].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  for (const x of sorted) {
    if (!live(x) || !x.billable || x.invoiceLineId || billed.has(x.id) || x.currency !== input.currency) continue;
    if (minor(x.amount) <= 0n) continue;
    const id = input.newId();
    const what = [x.category.trim(), x.vendor.trim()].filter(Boolean).join(': ') || 'Expense';
    lines.push({
      id,
      workspaceId: input.workspaceId,
      createdAt: input.now,
      updatedAt: input.now,
      version: 0,
      invoiceId: input.invoiceId,
      description: `${what}${x.note.trim() ? ` (${x.note.trim()})` : ''}, ${x.date}`,
      quantity: '1',
      unitRate: toDecimalString(minor(x.amount)),
      discountPercent: '0',
      order: input.startOrder + lines.length,
      sourceType: 'expense',
      sourceIds: [x.id],
    });
    patches.push({ id: x.id, patch: { invoiceLineId: id } });
  }
  return { lines, patches };
}

export interface ProfitRow {
  currency: CurrencyCode;
  received: bigint;
  spent: bigint;
  profit: bigint;
  /** Profit as a share of received (null when nothing was received). */
  margin: number | null;
}

/** Received minus spent, per currency (both minor units). */
export function profitByCurrency(received: ReadonlyMap<CurrencyCode, bigint>, spent: ReadonlyMap<CurrencyCode, bigint>): ProfitRow[] {
  const cur = new Set<CurrencyCode>([...received.keys(), ...spent.keys()]);
  return [...cur].sort().map((currency) => {
    const r = received.get(currency) ?? 0n;
    const s = spent.get(currency) ?? 0n;
    return { currency, received: r, spent: s, profit: r - s, margin: r > 0n ? Number(((r - s) * 1000n) / r) / 10 : null };
  });
}
