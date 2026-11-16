"""Concurrent issuance against real PostgreSQL row locks (transactional tests + threads)."""

import threading
import uuid

import pytest
from django.db import connection

from billing.models import Invoice, InvoiceSeries
from tests import docs

pytestmark = pytest.mark.django_db(transaction=True)


def _run_parallel(fns):
    barrier = threading.Barrier(len(fns))
    results = [None] * len(fns)

    def wrap(i, fn):
        try:
            barrier.wait()
            results[i] = fn()
        finally:
            connection.close()

    threads = [threading.Thread(target=wrap, args=(i, fn)) for i, fn in enumerate(fns)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    return results


def _issue(api, invoice_id, key):
    def go():
        resp = api.command(f"/api/invoices/{invoice_id}/issue", {}, key)
        return resp.status_code, resp.json()
    return go


def test_concurrent_issue_of_different_invoices_gets_distinct_sequential_numbers(owner, make_draft):
    invoices = [make_draft() for _ in range(6)]
    results = _run_parallel([_issue(owner, inv, f"k-{uuid.uuid4()}") for inv in invoices])
    assert all(code == 200 for code, _ in results), results
    numbers = sorted(body["invoice"]["number"] for _, body in results)
    assert numbers == [f"FYR-{n:04d}" for n in range(1, 7)]
    assert InvoiceSeries.objects.get().next_seq == 7


def test_concurrent_issue_of_same_invoice_with_different_keys_yields_one_number(owner, make_draft):
    inv = make_draft()
    results = _run_parallel([_issue(owner, inv, f"k-{uuid.uuid4()}") for _ in range(5)])
    codes = sorted(code for code, _ in results)
    assert codes == [200, 409, 409, 409, 409], results
    assert Invoice.objects.get(pk=inv).number == "FYR-0001"
    assert InvoiceSeries.objects.get().next_seq == 2


def test_concurrent_retries_with_same_key_return_same_result(owner, make_draft):
    inv = make_draft()
    results = _run_parallel([_issue(owner, inv, "same-key-abcdef") for _ in range(4)])
    assert {code for code, _ in results} == {200}
    assert {body["invoice"]["number"] for _, body in results} == {"FYR-0001"}


def test_concurrent_payments_never_overpay(owner, make_draft):
    inv = make_draft(lines=(("1", "100.00", "0"),))
    owner.command(f"/api/invoices/{inv}/issue", {})

    def pay():
        resp = owner.command(f"/api/invoices/{inv}/payments", {"amount": "60.00"})
        return resp.status_code
    codes = sorted(_run_parallel([pay, pay, pay]))
    assert codes == [201, 422, 422]
    assert Invoice.objects.get(pk=inv).balance == 40


def test_concurrent_pushes_assign_unique_monotonic_seq(owner, workspace):
    def push():
        note = docs.note_doc(workspace.pk)
        return owner.push(workspace.pk, [docs.op("note", note)])[0]["status"]
    assert set(_run_parallel([push] * 6)) == {"applied"}
    seqs = [r["seq"] for r in owner.pull(workspace.pk)["records"]]
    assert seqs == sorted(seqs) and len(seqs) == len(set(seqs)) == 7
