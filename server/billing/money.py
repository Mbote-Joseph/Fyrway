"""Invoice arithmetic. Decimal, ROUND_HALF_UP, 2 places (USD, AED, KES all use 2 minor digits).

Rules (docs/architecture.md):
  line amount = round(qty × rate × (1 − lineDiscount%))
  subtotal    = Σ line amounts
  discount    = round(subtotal × discount%)
  taxable     = subtotal − discount
  tax         = round(taxable × tax%)
  total       = taxable + tax
  balance     = total − Σ payments
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

CENT = Decimal("0.01")
HUNDRED = Decimal("100")
ZERO = Decimal("0.00")


def D(value) -> Decimal:
    if isinstance(value, Decimal):
        return value
    if isinstance(value, float):
        value = repr(value)
    return Decimal(str(value))


def round2(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def fmt(value: Decimal) -> str:
    return f"{round2(value):.2f}"


def line_amount(quantity, unit_rate, discount_percent="0") -> Decimal:
    return round2(D(quantity) * D(unit_rate) * (1 - D(discount_percent) / HUNDRED))


@dataclass(frozen=True)
class Totals:
    subtotal: Decimal
    discount: Decimal
    taxable_amount: Decimal
    tax: Decimal
    total: Decimal
    paid: Decimal
    balance: Decimal

    def as_doc(self) -> dict:
        """``InvoiceTotals`` shape from types.ts (exact decimal strings)."""
        return {
            "subtotal": fmt(self.subtotal),
            "discount": fmt(self.discount),
            "taxableAmount": fmt(self.taxable_amount),
            "tax": fmt(self.tax),
            "total": fmt(self.total),
            "paid": fmt(self.paid),
            "balance": fmt(self.balance),
        }

    def with_paid(self, paid: Decimal) -> Totals:
        paid = round2(D(paid))
        return Totals(self.subtotal, self.discount, self.taxable_amount, self.tax, self.total, paid,
                      self.total - paid)


def compute_totals(lines: Iterable, discount_percent="0", tax_rate="0", payments: Iterable = ()) -> Totals:
    """``lines``: iterable of (quantity, unit_rate, discount_percent) or dicts with those keys."""
    subtotal = ZERO
    for line in lines:
        if isinstance(line, dict):
            q, r, d = line["quantity"], line["unitRate"], line.get("discountPercent", "0")
        else:
            q, r, d = line
        subtotal += line_amount(q, r, d)
    discount = round2(subtotal * D(discount_percent) / HUNDRED)
    taxable = subtotal - discount
    tax = round2(taxable * D(tax_rate) / HUNDRED)
    total = taxable + tax
    paid = ZERO
    for p in payments:
        paid += round2(D(p["amount"] if isinstance(p, dict) else p))
    return Totals(round2(subtotal), discount, round2(taxable), tax, round2(total), round2(paid),
                  round2(total - paid))
