/**
 * Repeating invoices (retainers, monthly hosting, subscriptions).
 *
 * An invoice with `repeat` is the pattern: on each `repeat.nextDate` a new DRAFT
 * is made with the same client, project, currency, lines, tax, payment methods
 * and notes. Nothing is issued or sent automatically, so you review each one first.
 *
 * Ids of generated drafts derive from (pattern id, date), so two devices that
 * both catch up offline produce the same records instead of duplicates.
 */
import type { Invoice, InvoiceLine, ISODate, RepeatEvery, UUID } from '../model/types';
import { addDays, addMonths, diffDays, isValidISODate } from './dates';

export const REPEAT_LABEL: Record<RepeatEvery, string> = { week: 'Every week', month: 'Every month', quarter: 'Every 3 months', year: 'Every year' };

/** Most drafts made for one pattern in one catch-up (e.g. after months offline). */
export const MAX_CATCH_UP = 12;

export function nextRepeatDate(d: ISODate, every: RepeatEvery): ISODate {
  switch (every) {
    case 'week':
      return addDays(d, 7);
    case 'month':
      return addMonths(d, 1);
    case 'quarter':
      return addMonths(d, 3);
    case 'year':
      return addMonths(d, 12);
  }
}

/** Deterministic UUID-shaped id from a seed (two FNV-1a 64-bit hashes). Not for security. */
export function stableId(seed: string): UUID {
  const fnv = (s: string, basis: bigint) => {
    let h = basis;
    for (let i = 0; i < s.length; i++) {
      h ^= BigInt(s.charCodeAt(i));
      h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    return h.toString(16).padStart(16, '0');
  };
  const hex = fnv(seed, 0xcbf29ce484222325n) + fnv(`~${seed}`, 0x84222325cbf29ce4n);
  // RFC 4122 layout: version 5 nibble, variant 10xx.
  const v = `5${hex.slice(13, 16)}`;
  const variant = ((parseInt(hex[16] as string, 16) & 0x3) | 0x8).toString(16) + hex.slice(17, 20);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${v}-${variant}-${hex.slice(20, 32)}`;
}

/** Dates on which `inv` should have produced a draft by `today` (oldest first, capped). */
export function dueRepeatDates(inv: Pick<Invoice, 'repeat' | 'status' | 'deletedAt'>, today: ISODate): ISODate[] {
  const r = inv.repeat;
  if (!r || inv.deletedAt || inv.status === 'void' || !isValidISODate(r.nextDate)) return [];
  const out: ISODate[] = [];
  let d = r.nextDate;
  while (d <= today && (!r.until || d <= r.until) && out.length < MAX_CATCH_UP) {
    out.push(d);
    d = nextRepeatDate(d, r.every);
  }
  return out;
}

export interface RepeatDraft {
  invoice: Omit<Invoice, 'createdAt' | 'updatedAt' | 'version'>;
  lines: Omit<InvoiceLine, 'createdAt' | 'updatedAt' | 'version'>[];
}

/**
 * The draft made from `source` for `date`. Lines are copied as plain items
 * (time, task and milestone links are not copied, so nothing is billed twice).
 * Payment terms keep the source's gap between issue and due date.
 */
export function buildRepeatDraft(source: Invoice, lines: readonly InvoiceLine[], date: ISODate, defaultTermsDays: number): RepeatDraft {
  const id = stableId(`repeat|${source.id}|${date}`);
  const gap =
    source.issueDate && source.dueDate && isValidISODate(source.issueDate) && isValidISODate(source.dueDate)
      ? Math.max(0, diffDays(source.dueDate, source.issueDate))
      : defaultTermsDays;
  return {
    invoice: {
      id,
      workspaceId: source.workspaceId,
      clientId: source.clientId,
      projectId: source.projectId ?? null,
      number: null,
      currency: source.currency,
      status: 'draft',
      issueDate: date,
      dueDate: addDays(date, gap),
      discountPercent: source.discountPercent,
      taxRate: source.taxRate,
      taxLabel: source.taxLabel,
      notes: source.notes,
      paymentInstructions: source.paymentInstructions,
      paymentMethods: source.paymentMethods ?? null,
      attention: source.attention ?? null,
      issueKey: null,
      issuePending: false,
      repeat: null,
      repeatOf: source.id,
    },
    lines: [...lines]
      .filter((l) => !l.deletedAt)
      .sort((a, b) => a.order - b.order)
      .map((l, i) => ({
        id: stableId(`repeat|${source.id}|${date}|${i}`),
        workspaceId: source.workspaceId,
        invoiceId: id,
        description: l.description,
        quantity: l.quantity,
        unitRate: l.unitRate,
        discountPercent: l.discountPercent,
        order: i,
        sourceType: 'manual' as const,
        sourceIds: [],
      })),
  };
}
