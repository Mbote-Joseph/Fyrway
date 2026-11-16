/**
 * Exact money arithmetic for Fyrway.
 *
 * Money crosses every boundary as an exact decimal string ("1250.00"). All
 * arithmetic is done on `bigint` integers (minor units or scaled decimals) and
 * every rounding step is ROUND_HALF_UP (ties away from zero), identical to
 * Python's `Decimal.quantize(..., ROUND_HALF_UP)` used by the Django server.
 * Both implementations are tested against `docs/billing-fixtures.json`.
 *
 * Invoice rules (docs/architecture.md):
 *   line      = round(qty × rate × (1 − lineDiscount%))
 *   subtotal  = Σ lines
 *   discount  = round(subtotal × discount%)
 *   taxable   = subtotal − discount
 *   tax       = round(taxable × tax%)
 *   total     = taxable + tax
 *   paid      = Σ payments
 *   balance   = total − paid
 */
import type {
  CurrencyCode,
  DecimalString,
  InvoiceLine,
  InvoiceTotals,
  Payment,
} from '../model/types';

export interface CurrencyInfo {
  code: CurrencyCode;
  name: string;
  /** ISO 4217 minor unit digits. */
  minorDigits: number;
  symbol: string;
}

/** ISO 4217 data for supported currencies. Add entries here to support more. */
export const CURRENCY_INFO: Readonly<Record<CurrencyCode, CurrencyInfo>> = {
  USD: { code: 'USD', name: 'US Dollar', minorDigits: 2, symbol: '$' },
  AED: { code: 'AED', name: 'UAE Dirham', minorDigits: 2, symbol: 'د.إ' },
  KES: { code: 'KES', name: 'Kenyan Shilling', minorDigits: 2, symbol: 'KSh' },
};

export function isCurrencyCode(v: unknown): v is CurrencyCode {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(CURRENCY_INFO, v);
}

export function minorDigits(currency: CurrencyCode): number {
  return CURRENCY_INFO[currency].minorDigits;
}

/** Exact decimal: value = n / 10^s */
export interface ExactDecimal {
  n: bigint;
  s: number;
}

const DECIMAL_RE = /^([+-]?)(\d+)(?:\.(\d+))?$/;
const DECIMAL_RE_LOOSE = /^([+-]?)(\d*)(?:\.(\d*))?$/;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

const pow10Cache: bigint[] = [];
export function pow10(n: number): bigint {
  if (n < 0) throw new MoneyError(`negative exponent ${n}`);
  let v = pow10Cache[n];
  if (v === undefined) {
    v = 10n ** BigInt(n);
    pow10Cache[n] = v;
  }
  return v;
}

/**
 * Parse a decimal string exactly (no rounding). Accepts optional sign and
 * fraction ("12", "-0.5", "1250.00", ".5" and "5." are accepted too).
 * Rejects exponents, separators, NaN/Infinity and empty strings.
 */
export function parseExact(s: DecimalString): ExactDecimal {
  if (typeof s !== 'string') throw new MoneyError(`Not a decimal string: ${String(s)}`);
  const t = s.trim();
  const m = DECIMAL_RE.exec(t) ?? DECIMAL_RE_LOOSE.exec(t);
  if (!m) throw new MoneyError(`Invalid decimal: "${s}"`);
  const sign = m[1] === '-' ? -1n : 1n;
  const int = m[2] ?? '';
  const frac = m[3] ?? '';
  if (int.length === 0 && frac.length === 0) throw new MoneyError(`Invalid decimal: "${s}"`);
  const digits = (int || '0') + frac;
  return { n: sign * BigInt(digits), s: frac.length };
}

export function isValidDecimal(s: unknown): s is DecimalString {
  if (typeof s !== 'string') return false;
  try {
    parseExact(s);
    return true;
  } catch {
    return false;
  }
}

/** Divide by 10^k with ROUND_HALF_UP (ties away from zero). */
export function roundShift(n: bigint, k: number): bigint {
  if (k <= 0) return n * pow10(-k);
  const d = pow10(k);
  const neg = n < 0n;
  const a = neg ? -n : n;
  let q = a / d;
  const r = a % d;
  if (r * 2n >= d) q += 1n;
  return neg ? -q : q;
}

/** Round an exact decimal to `scale` digits → integer scaled by 10^scale. */
export function quantize(x: ExactDecimal, scale: number): bigint {
  return roundShift(x.n, x.s - scale);
}

/**
 * Parse a decimal string into an integer scaled by 10^scale, rounding
 * ROUND_HALF_UP when the input has more fraction digits.
 * parseDecimal("2.675") === 268n; parseDecimal("-0.005") === -1n.
 */
export function parseDecimal(s: DecimalString, scale = 2): bigint {
  return quantize(parseExact(s), scale);
}

/** Format an integer scaled by 10^scale as a plain decimal string ("-10.50"). */
export function toDecimalString(minor: bigint, scale = 2): DecimalString {
  const neg = minor < 0n;
  const a = (neg ? -minor : minor).toString();
  if (scale === 0) return (neg ? '-' : '') + a;
  const padded = a.padStart(scale + 1, '0');
  const int = padded.slice(0, padded.length - scale);
  const frac = padded.slice(padded.length - scale);
  return `${neg ? '-' : ''}${int}.${frac}`;
}

/** Normalise any decimal string to `scale` digits (half-up). */
export function normalizeDecimal(s: DecimalString, scale = 2): DecimalString {
  return toDecimalString(parseDecimal(s, scale), scale);
}

export function mulExact(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return { n: a.n * b.n, s: a.s + b.s };
}

/** Exact a × b, rounded once (half-up) to `scale` digits, as a decimal string. */
export function mulRound(a: DecimalString, b: DecimalString, scale = 2): DecimalString {
  return toDecimalString(quantize(mulExact(parseExact(a), parseExact(b)), scale), scale);
}

/** round(amountMinor × percent / 100) in the same minor units. */
export function percentOf(amountMinor: bigint, percent: DecimalString): bigint {
  const p = parseExact(percent);
  return roundShift(amountMinor * p.n, p.s + 2);
}

function groupThousands(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * "USD 1,250.00", "KES 162,500.00", negatives as "USD -10.00".
 * A bigint is interpreted as minor units of the currency; a string is parsed
 * (and half-up rounded) to the currency's minor digits.
 */
export function formatMoney(value: bigint | DecimalString, currency: CurrencyCode): string {
  const digits = minorDigits(currency);
  const minor = typeof value === 'bigint' ? value : parseDecimal(value, digits);
  const str = toDecimalString(minor, digits);
  const neg = str.startsWith('-');
  const body = neg ? str.slice(1) : str;
  const [int = '0', frac] = body.split('.');
  const grouped = groupThousands(int) + (frac !== undefined ? `.${frac}` : '');
  return `${currency} ${neg ? '-' : ''}${grouped}`;
}

/**
 * Subtotal amounts per currency. NEVER adds across currencies: each code gets
 * its own sum; only currencies present in `items` appear in the result.
 */
export function sumByCurrency(
  items: readonly { currency: CurrencyCode; amount: DecimalString }[],
): Partial<Record<CurrencyCode, DecimalString>> {
  const sums = new Map<CurrencyCode, bigint>();
  for (const it of items) {
    if (!isCurrencyCode(it.currency)) throw new MoneyError(`Unsupported currency ${String(it.currency)}`);
    const d = minorDigits(it.currency);
    sums.set(it.currency, (sums.get(it.currency) ?? 0n) + parseDecimal(it.amount, d));
  }
  const out: Partial<Record<CurrencyCode, DecimalString>> = {};
  for (const [code, v] of sums) out[code] = toDecimalString(v, minorDigits(code));
  return out;
}

// ------------------------------------------------------------------ invoices

export type LineInput = Pick<InvoiceLine, 'quantity' | 'unitRate' | 'discountPercent'> & {
  deletedAt?: string | null;
};

function checkPercent(p: DecimalString, label: string, max: bigint | null): ExactDecimal {
  const x = parseExact(p);
  if (x.n < 0n) throw new MoneyError(`${label} must not be negative`);
  if (max !== null && x.n > max * pow10(x.s)) throw new MoneyError(`${label} must be ≤ ${max}%`);
  return x;
}

/** Line amount in minor units: round(qty × rate × (100 − d) / 100). */
export function lineAmountMinor(line: LineInput, scale = 2): bigint {
  const q = parseExact(line.quantity);
  const r = parseExact(line.unitRate);
  const d = checkPercent(line.discountPercent || '0', 'Line discount', 100n);
  // (100 − d) as exact decimal with scale d.s
  const factor: ExactDecimal = { n: 100n * pow10(d.s) - d.n, s: d.s };
  const prod = mulExact(mulExact(q, r), factor);
  return roundShift(prod.n, prod.s + 2 - scale);
}

/** Line amount as decimal string (2 places). */
export function lineAmount(line: LineInput, scale = 2): DecimalString {
  return toDecimalString(lineAmountMinor(line, scale), scale);
}

export interface InvoiceTotalsMinor {
  subtotal: bigint;
  discount: bigint;
  taxableAmount: bigint;
  tax: bigint;
  total: bigint;
  paid: bigint;
  balance: bigint;
}

export type PaymentInput = Pick<Payment, 'amount'> & { deletedAt?: string | null };

export function computeInvoiceTotalsMinor(
  lines: readonly LineInput[],
  invoice: { discountPercent: DecimalString; taxRate: DecimalString },
  payments: readonly (PaymentInput | DecimalString)[] = [],
  scale = 2,
): InvoiceTotalsMinor {
  let subtotal = 0n;
  for (const l of lines) if (!l.deletedAt) subtotal += lineAmountMinor(l, scale);
  const dp = checkPercent(invoice.discountPercent || '0', 'Discount', 100n);
  const tp = checkPercent(invoice.taxRate || '0', 'Tax rate', null);
  const discount = roundShift(subtotal * dp.n, dp.s + 2);
  const taxableAmount = subtotal - discount;
  const tax = roundShift(taxableAmount * tp.n, tp.s + 2);
  const total = taxableAmount + tax;
  let paid = 0n;
  for (const p of payments) {
    if (typeof p === 'string') paid += parseDecimal(p, scale);
    else if (!p.deletedAt) paid += parseDecimal(p.amount, scale);
  }
  return { subtotal, discount, taxableAmount, tax, total, paid, balance: total - paid };
}

export function totalsToStrings(t: InvoiceTotalsMinor, scale = 2): InvoiceTotals {
  return {
    subtotal: toDecimalString(t.subtotal, scale),
    discount: toDecimalString(t.discount, scale),
    taxableAmount: toDecimalString(t.taxableAmount, scale),
    tax: toDecimalString(t.tax, scale),
    total: toDecimalString(t.total, scale),
    paid: toDecimalString(t.paid, scale),
    balance: toDecimalString(t.balance, scale),
  };
}

export function totalsToMinor(t: InvoiceTotals, scale = 2): InvoiceTotalsMinor {
  return {
    subtotal: parseDecimal(t.subtotal, scale),
    discount: parseDecimal(t.discount, scale),
    taxableAmount: parseDecimal(t.taxableAmount, scale),
    tax: parseDecimal(t.tax, scale),
    total: parseDecimal(t.total, scale),
    paid: parseDecimal(t.paid, scale),
    balance: parseDecimal(t.balance, scale),
  };
}

/** Totals per docs/architecture.md, as exact 2-place decimal strings. */
export function computeInvoiceTotals(
  lines: readonly LineInput[],
  invoice: { discountPercent: DecimalString; taxRate: DecimalString },
  payments: readonly (PaymentInput | DecimalString)[] = [],
): InvoiceTotals {
  return totalsToStrings(computeInvoiceTotalsMinor(lines, invoice, payments));
}

/** Replace paid/balance of fixed (issued snapshot) totals with a new payments sum. */
export function withPayments(
  totals: InvoiceTotals,
  payments: readonly (PaymentInput | DecimalString)[],
): InvoiceTotals {
  let paid = 0n;
  for (const p of payments) {
    if (typeof p === 'string') paid += parseDecimal(p);
    else if (!p.deletedAt) paid += parseDecimal(p.amount);
  }
  const total = parseDecimal(totals.total);
  return { ...totals, paid: toDecimalString(paid), balance: toDecimalString(total - paid) };
}

export function compareDecimal(a: DecimalString, b: DecimalString): -1 | 0 | 1 {
  const x = parseExact(a);
  const y = parseExact(b);
  const s = Math.max(x.s, y.s);
  const xa = x.n * pow10(s - x.s);
  const ya = y.n * pow10(s - y.s);
  return xa < ya ? -1 : xa > ya ? 1 : 0;
}
