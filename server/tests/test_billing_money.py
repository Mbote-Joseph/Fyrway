"""Invoice arithmetic against the fixture file shared with the client (docs/billing-fixtures.json)."""

import json
from decimal import Decimal
from pathlib import Path

import pytest

from billing.money import compute_totals, line_amount

FIXTURES_PATH = Path(__file__).resolve().parents[2] / "docs" / "billing-fixtures.json"
FIXTURES = json.loads(FIXTURES_PATH.read_text()) if FIXTURES_PATH.exists() else []


def test_fixture_file_present():
    assert FIXTURES, f"shared fixtures missing at {FIXTURES_PATH}"
    assert {f["currency"] for f in FIXTURES} >= {"USD", "AED", "KES"}


@pytest.mark.parametrize("fx", FIXTURES, ids=[f["name"] for f in FIXTURES])
def test_totals_match_shared_fixtures(fx):
    totals = compute_totals(fx["lines"], fx["discountPercent"], fx["taxRate"], fx["payments"])
    assert totals.as_doc() == fx["expected"]


@pytest.mark.parametrize("qty,rate,disc,expected", [
    ("1", "0.005", "0", "0.01"),
    ("1", "2.675", "0", "2.68"),
    ("-1", "120.125", "0", "-120.13"),  # half away from zero for credits
    ("3", "33.333", "10", "90.00"),
])
def test_line_amount_half_up(qty, rate, disc, expected):
    assert line_amount(qty, rate, disc) == Decimal(expected)


def test_float_inputs_are_not_binary_rounded():
    assert compute_totals([(1, 2.675, 0)]).total == Decimal("2.68")
