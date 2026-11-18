/**
 * Quotes (estimates): numbering, totals, deposit, expiry, and the lines of the
 * deposit invoice and of the final invoice made from an accepted quote.
 */
import type { InvoiceTotals, Quote, QuoteLine, QuoteStatus } from '../model/types';
import { computeInvoiceTotals, parseDecimal, toDecimalString } from './money';

export type QuoteDisplayStatus = QuoteStatus | 'expired';

export const QUOTE_STATUS: Record<QuoteDisplayStatus, { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: 'planned' },
  sent: { label: 'Sent', cls: 'active' },
  accepted: { label: 'Accepted', cls: 'done' },
  declined: { label: 'Declined', cls: 'blocked' },
  invoiced: { label: 'Invoiced', cls: 'done' },
  expired: { label: 'Expired', cls: 'due-soon' },
};

/** "Q-261118-4F2": date plus three characters of the id, unique without a server. */
export function quoteNumber(id: string, issueDate: string): string {
  const d = issueDate.replace(/-/g, '').slice(2, 8);
  return `Q-${d}-${id.replace(/[^0-9a-z]/gi, '').slice(0, 3).toUpperCase()}`;
}

const ZERO: InvoiceTotals = { subtotal: '0.00', discount: '0.00', taxableAmount: '0.00', tax: '0.00', total: '0.00', paid: '0.00', balance: '0.00' };

/** Totals with the invoice rules (half-up per line and per total). Invalid input → zeros. */
export function quoteTotals(q: Pick<Quote, 'lines' | 'discountPercent' | 'taxRate'>): InvoiceTotals {
  try {
    return computeInvoiceTotals(q.lines, q, []);
  } catch {
    return ZERO;
  }
}

/** Deposit = total × percent, rounded half-up to cents. */
export function depositAmount(total: string, percent: string): string {
  const p = (percent || '0').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(p) || Number(p) > 100) return '0.00';
  const t = parseDecimal(total);
  const pp = BigInt(Math.round(Number(p) * 100)); // percent in hundredths
  const num = t * pp;
  const den = 10000n;
  return toDecimalString((num + den / 2n) / den);
}

/** Expired = sent or draft, not accepted, and past its "valid until" date. */
export function quoteDisplayStatus(q: Pick<Quote, 'status' | 'validUntil'>, today: string): QuoteDisplayStatus {
  if ((q.status === 'draft' || q.status === 'sent') && q.validUntil && q.validUntil < today) return 'expired';
  return q.status;
}

export interface DraftInvoiceLine {
  description: string;
  quantity: string;
  unitRate: string;
  discountPercent: string;
}

/**
 * Deposit before tax: percent of the quote's amount after its discount. The deposit
 * invoice charges this with the quote's tax rate, and the final invoice takes the
 * same pre-tax amount off, so deposit + final invoice always equal the quote total.
 */
export function depositNet(q: Pick<Quote, 'lines' | 'discountPercent' | 'taxRate' | 'depositPercent'>): string {
  return depositAmount(quoteTotals(q).taxableAmount, q.depositPercent);
}

/** What the client pays for the deposit (with tax), as shown on the quote. */
export function depositGross(q: Pick<Quote, 'lines' | 'discountPercent' | 'taxRate' | 'depositPercent'>): string {
  try {
    return computeInvoiceTotals([{ quantity: '1', unitRate: depositNet(q), discountPercent: '0' }], { discountPercent: '0', taxRate: q.taxRate }, []).total;
  } catch {
    return '0.00';
  }
}

/** The single line of the deposit invoice (invoice tax rate = the quote's, no discount). */
export function depositLine(q: Pick<Quote, 'number' | 'depositPercent' | 'lines' | 'discountPercent' | 'taxRate'>, title?: string | null): DraftInvoiceLine {
  return {
    description: `Deposit (${q.depositPercent}%) for quote ${q.number}${title ? ` — ${title}` : ''}`,
    quantity: '1',
    unitRate: depositNet(q),
    discountPercent: '0',
  };
}

/**
 * Lines of the final invoice (invoice tax rate = the quote's, invoice discount 0):
 * every quote line, the quote's discount as its own line, then — when a deposit was
 * invoiced — a line taking the deposit (before tax) off, so the client pays only the rest.
 */
export function finalInvoiceLines(
  q: Pick<Quote, 'lines' | 'discountPercent' | 'taxRate'>,
  deposit?: { number: string; net: string } | null,
): DraftInvoiceLine[] {
  const lines: DraftInvoiceLine[] = q.lines
    .filter((l: QuoteLine) => l.description.trim() || parseDecimal(l.unitRate || '0') !== 0n)
    .map((l) => ({ description: l.description, quantity: l.quantity || '1', unitRate: l.unitRate || '0', discountPercent: l.discountPercent || '0' }));
  const disc = quoteTotals(q).discount;
  if (parseDecimal(disc) > 0n) lines.push({ description: `Discount (${q.discountPercent}%)`, quantity: '-1', unitRate: disc, discountPercent: '0' });
  if (deposit && parseDecimal(deposit.net) > 0n) {
    lines.push({ description: `Less deposit paid (invoice ${deposit.number})`, quantity: '-1', unitRate: deposit.net, discountPercent: '0' });
  }
  return lines;
}
