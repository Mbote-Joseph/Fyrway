import json
import uuid
from datetime import date, timedelta
from pathlib import Path

import pytest

from billing.models import Invoice, InvoiceAudit, InvoiceSeries, Payment
from sync.models import SyncRecord
from tests import docs

pytestmark = pytest.mark.django_db

FIXTURES = json.loads((Path(__file__).resolve().parents[2] / "docs" / "billing-fixtures.json").read_text())


def issue(api, inv, key=None, body=None):
    return api.command(f"/api/invoices/{inv}/issue", body or {}, key)


def pay(api, inv, amount, key=None, **extra):
    return api.command(f"/api/invoices/{inv}/payments", {"amount": amount, "date": "2026-11-16", **extra}, key)


def test_issue_assigns_number_snapshots_and_syncs(owner, workspace, make_draft):
    inv = make_draft(lines=(("2", "150.00", "0"), ("1", "99.995", "0")), tax="16")
    pre = owner.pull(workspace.pk)["cursor"]
    resp = issue(owner, inv, body={"issueDate": "2026-11-16"})
    assert resp.status_code == 200, resp.content
    doc = resp.json()["invoice"]
    assert doc["number"] == "FYR-0001" and doc["status"] == "issued"
    assert doc["issueDate"] == "2026-11-16" and doc["dueDate"] == "2026-11-30"  # 14-day terms
    assert doc["totalsSnapshot"] == {"subtotal": "400.00", "discount": "0.00", "taxableAmount": "400.00",
                                     "tax": "64.00", "total": "464.00", "paid": "0.00", "balance": "464.00"}
    assert doc["issuerSnapshot"]["businessName"] == "Synthetic Studio"
    assert doc["clientSnapshot"]["name"] == "Acme Synthetic"
    assert len(doc["linesSnapshot"]) == 2 and doc["projectTypeAtIssue"] == "freelance"
    assert doc["issuePending"] is False and doc["issuedAt"]
    # Devices pull the authoritative state as a new version.
    pulled = owner.pull(workspace.pk, cursor=pre)["records"]
    assert [(r["entity"], r["data"]["number"]) for r in pulled] == [("invoice", "FYR-0001")]
    assert pulled[0]["version"] == 2
    assert InvoiceAudit.objects.filter(invoice_id=inv, action="issued").count() == 1


def test_issue_idempotent_same_key_same_number(owner, make_draft):
    inv = make_draft()
    r1 = issue(owner, inv, key="issue-key-0001")
    r2 = issue(owner, inv, key="issue-key-0001")
    assert r1.status_code == r2.status_code == 200
    assert r1.json()["invoice"]["number"] == r2.json()["invoice"]["number"] == "FYR-0001"
    assert r2["Idempotency-Replayed"] == "true"
    # Different key on an issued invoice: no second number.
    r3 = issue(owner, inv, key="issue-key-0002")
    assert r3.status_code == 409 and r3.json()["error"]["code"] == "invalid_state"
    assert InvoiceSeries.objects.get().next_seq == 2


def test_idempotency_key_required_and_reuse_rejected(owner, make_draft):
    inv1, inv2 = make_draft(), make_draft()
    resp = owner.post(f"/api/invoices/{inv1}/issue", {})
    assert resp.status_code == 400 and resp.json()["error"]["code"] == "idempotency_key_required"
    assert issue(owner, inv1, key="shared-key-123").status_code == 200
    reuse = issue(owner, inv2, key="shared-key-123")
    assert reuse.status_code == 422 and reuse.json()["error"]["code"] == "idempotency_key_reused"


def test_sequential_numbers_and_series_past_existing(owner, make_draft):
    numbers = [issue(owner, make_draft()).json()["invoice"]["number"] for _ in range(3)]
    assert numbers == ["FYR-0001", "FYR-0002", "FYR-0003"]


@pytest.mark.parametrize("currency", ["USD", "AED", "KES"])
def test_issue_each_currency_matches_fixture(owner, make_draft, currency):
    fx = next(f for f in FIXTURES if f["currency"] == currency and f["lines"]
              and all(not line["quantity"].startswith("-") for line in f["lines"]))
    lines = [(ln["quantity"], ln["unitRate"], ln["discountPercent"]) for ln in fx["lines"]]
    inv = make_draft(lines=lines, currency=currency, discount=fx["discountPercent"], tax=fx["taxRate"])
    resp = issue(owner, inv)
    assert resp.status_code == 200, resp.content
    totals = resp.json()["invoice"]["totalsSnapshot"]
    for k in ("subtotal", "discount", "taxableAmount", "tax", "total"):
        assert totals[k] == fx["expected"][k], k
    for p in fx["payments"]:
        assert pay(owner, inv, p).status_code == 201
    final = owner.get(f"/api/invoices/{inv}").json()
    assert final["invoice"]["totalsSnapshot"]["balance"] == fx["expected"]["balance"]
    assert final["invoice"]["currency"] == currency


def test_issue_rejects_negative_total_and_empty(owner, make_draft):
    neg = make_draft(lines=(("-1", "10.00", "0"),))
    resp = issue(owner, neg)
    assert resp.status_code == 422 and resp.json()["error"]["code"] == "negative_total"
    empty = make_draft(lines=())
    assert issue(owner, empty).json()["error"]["code"] == "no_lines"
    credit = make_draft(lines=(("1", "500.00", "0"), ("-1", "120.125", "0")), tax="16")
    assert issue(owner, credit).json()["invoice"]["totalsSnapshot"]["total"] == "440.65"


def test_partial_then_full_payment(owner, workspace, make_draft):
    inv = make_draft(lines=(("1", "1000.00", "0"),))
    issue(owner, inv)
    r1 = pay(owner, inv, "400.00", reference="M-PESA ABC123", id=str(uuid.uuid4()))
    assert r1.status_code == 201, r1.content
    body = r1.json()
    assert body["invoice"]["status"] == "partially_paid"
    assert body["invoice"]["totalsSnapshot"]["balance"] == "600.00"
    payment_doc = body["payment"]
    assert payment_doc["amount"] == "400.00" and payment_doc["version"] == 1
    assert set(payment_doc) >= {"id", "workspaceId", "invoiceId", "date", "amount", "reference", "paymentKey",
                                "createdAt", "updatedAt", "version"}
    r2 = pay(owner, inv, "600.00")
    assert r2.json()["invoice"]["status"] == "paid"
    assert r2.json()["invoice"]["totalsSnapshot"] == {**r2.json()["invoice"]["totalsSnapshot"], "paid": "1000.00",
                                                      "balance": "0.00"}
    assert len(r2.json()["payments"]) == 2
    assert pay(owner, inv, "1.00").status_code == 409  # already paid
    entities = [r["entity"] for r in owner.pull(workspace.pk)["records"]]
    assert entities.count("payment") == 2


def test_payment_idempotent(owner, make_draft):
    inv = make_draft(lines=(("1", "100.00", "0"),))
    issue(owner, inv)
    pid = str(uuid.uuid4())
    r1 = pay(owner, inv, "30.00", key="pay-key-0001", id=pid)
    r2 = pay(owner, inv, "30.00", key="pay-key-0001", id=pid)
    assert r1.status_code == r2.status_code == 201
    assert r1.json()["payment"]["id"] == r2.json()["payment"]["id"] == pid
    assert Payment.objects.filter(invoice_id=inv).count() == 1
    assert Invoice.objects.get(pk=inv).paid == 30
    changed = pay(owner, inv, "31.00", key="pay-key-0001", id=pid)
    assert changed.status_code == 422


def test_overpayment_and_invalid_amounts_rejected(owner, make_draft):
    inv = make_draft(lines=(("1", "100.00", "0"),))
    assert pay(owner, inv, "10.00").status_code == 409  # draft: not payable
    issue(owner, inv)
    over = pay(owner, inv, "100.01")
    assert over.status_code == 422 and over.json()["error"]["code"] == "overpayment"
    assert pay(owner, inv, "0").status_code == 400
    assert pay(owner, inv, "-5.00").status_code == 400
    assert pay(owner, inv, "1.001").status_code == 400
    assert Payment.objects.count() == 0


def test_void_rules(owner, make_draft):
    draft = make_draft()
    assert owner.command(f"/api/invoices/{draft}/void", {"reason": "x"}).status_code == 409
    inv = make_draft()
    issue(owner, inv)
    r = owner.command(f"/api/invoices/{inv}/void", {"reason": "Sent to wrong client"})
    assert r.status_code == 200 and r.json()["invoice"]["status"] == "void"
    assert r.json()["invoice"]["voidReason"] == "Sent to wrong client"
    assert owner.command(f"/api/invoices/{inv}/void", {}).status_code == 409
    assert pay(owner, inv, "1.00").status_code == 409
    paid = make_draft()
    issue(owner, paid)
    pay(owner, paid, "10.00")
    resp = owner.command(f"/api/invoices/{paid}/void", {})
    assert resp.status_code == 409 and resp.json()["error"]["code"] == "has_payments"
    # Voided number stays consumed (FYR-0001 void, FYR-0002 paid-then-void-rejected).
    assert issue(owner, make_draft()).json()["invoice"]["number"] == "FYR-0003"


def test_personal_project_invoice_rejected_via_push_and_issue(owner, workspace, billing_setup):
    ws = workspace.pk
    personal = docs.project_doc(ws, type_="personal", billing=False)
    owner.push_ok(ws, docs.op("project", personal))
    inv = docs.invoice_doc(ws, billing_setup["client"], personal["id"])
    [res] = owner.push(ws, [docs.op("invoice", inv)])
    assert res["status"] == "rejected" and "personal" in res["error"]

    # A draft whose project is later re-typed to personal cannot be issued.
    project = SyncRecord.objects.get(record_id=billing_setup["project"])
    draft = docs.invoice_doc(ws, billing_setup["client"], billing_setup["project"])
    owner.push_ok(ws, docs.op("invoice", draft), docs.op("invoice_line", docs.line_doc(ws, draft["id"])))
    owner.push_ok(ws, docs.op("project", {**project.data, "type": "personal", "billingEnabled": False,
                                          "clientId": None}, base_version=project.version))
    resp = issue(owner, draft["id"])
    assert resp.status_code == 422 and resp.json()["error"]["code"] == "personal_project_billing"


def test_issued_invoice_survives_project_archive_and_type_change(owner, workspace, billing_setup, make_draft):
    inv = make_draft()
    number = issue(owner, inv).json()["invoice"]["number"]
    project = SyncRecord.objects.get(record_id=billing_setup["project"])
    archived = {**project.data, "status": "archived", "archivedAt": docs.NOW}
    owner.push_ok(workspace.pk, docs.op("project", archived, base_version=project.version))
    project.refresh_from_db()
    owner.push_ok(workspace.pk, docs.op("project", {**project.data, "type": "personal", "billingEnabled": False,
                                                    "clientId": None}, base_version=project.version))
    view = owner.get(f"/api/invoices/{inv}")
    assert view.status_code == 200
    assert view.json()["invoice"]["number"] == number
    assert view.json()["invoice"]["projectTypeAtIssue"] == "freelance"
    audit = owner.get(f"/api/invoices/{inv}/audit").json()["results"]
    assert [a["action"] for a in audit] == ["draft_synced", "issued"]


def test_push_cannot_issue_or_edit_issued_financials(owner, workspace, billing_setup, make_draft):
    ws = workspace.pk
    inv = docs.invoice_doc(ws, billing_setup["client"], billing_setup["project"])
    owner.push_ok(ws, docs.op("invoice", inv))
    [r] = owner.push(ws, [docs.op("invoice", {**inv, "status": "issued", "number": "FYR-0099"}, base_version=1)])
    assert r["status"] == "rejected" and "command endpoint" in r["error"].replace("POST /api/invoices/{id}/issue",
                                                                                   "command endpoint")
    [r2] = owner.push(ws, [docs.op("invoice", {**inv, "number": "FYR-0042"}, base_version=1)])
    assert r2["status"] == "rejected"

    issued_id = make_draft()
    issued = issue(owner, issued_id).json()
    doc, version = issued["invoice"], issued["version"]
    [r3] = owner.push(ws, [docs.op("invoice", {**doc, "taxRate": "5"}, base_version=version)])
    assert r3["status"] == "rejected" and "taxRate is locked" in r3["error"]
    [r4] = owner.push(ws, [docs.op("invoice", None, base_version=version, deleted=True, rec_id=issued_id)])
    assert r4["status"] == "rejected"
    [r5] = owner.push(ws, [docs.op("invoice", {**doc, "notes": "Thanks!"}, base_version=version)])
    assert r5["status"] == "applied"
    assert Invoice.objects.get(pk=issued_id).notes == "Thanks!"
    # Lines of an issued invoice are frozen.
    [r6] = owner.push(ws, [docs.op("invoice_line", docs.line_doc(ws, issued_id))])
    assert r6["status"] == "rejected" and "draft" in r6["error"]


def test_payments_only_via_command(owner, workspace, make_draft):
    inv = make_draft()
    issue(owner, inv)
    payment = docs.base(workspace.pk, invoiceId=inv, date="2026-11-16", amount="10.00", reference="",
                        paymentKey="k-123456789")
    [r] = owner.push(workspace.pk, [docs.op("payment", payment)])
    assert r["status"] == "rejected" and "/payments" in r["error"]


def test_draft_projection_totals_follow_lines(owner, workspace, billing_setup):
    ws = workspace.pk
    inv = docs.invoice_doc(ws, billing_setup["client"], billing_setup["project"], discount="10", tax="16")
    line = docs.line_doc(ws, inv["id"], "3", "100.00")
    owner.push_ok(ws, docs.op("invoice", inv), docs.op("invoice_line", line))
    row = Invoice.objects.get(pk=inv["id"])
    assert [str(v) for v in (row.subtotal, row.discount, row.tax, row.total)] == ["300.00", "30.00", "43.20",
                                                                                 "313.20"]
    owner.push_ok(ws, docs.op("invoice_line", None, base_version=1, deleted=True, rec_id=line["id"]))
    row.refresh_from_db()
    assert row.total == 0


def test_local_import_of_issued_invoice_advances_series(owner, workspace, billing_setup, make_draft):
    ws = workspace.pk
    lines = [docs.line_doc(ws, "00000000-0000-4000-8000-000000000000", "2", "50.00")]
    inv = docs.invoice_doc(ws, billing_setup["client"], billing_setup["project"], status="issued",
                           number="FYR-0007", issueDate="2026-10-01", dueDate="2026-10-15", issuedAt=docs.NOW,
                           linesSnapshot=lines,
                           totalsSnapshot={"subtotal": "100.00", "discount": "0.00", "taxableAmount": "100.00",
                                           "tax": "0.00", "total": "100.00", "paid": "0.00", "balance": "100.00"})
    owner.push_ok(ws, docs.op("invoice", inv))
    row = Invoice.objects.get(pk=inv["id"])
    assert row.source == "local_import" and row.number == "FYR-0007"
    assert issue(owner, make_draft()).json()["invoice"]["number"] == "FYR-0008"
    dup = {**inv, "id": str(uuid.uuid4())}
    [r] = owner.push(ws, [docs.op("invoice", dup)])
    assert r["status"] == "rejected" and "already used" in r["error"]
    bad_totals = {**inv, "id": str(uuid.uuid4()), "number": "FYR-0009",
                  "totalsSnapshot": {**inv["totalsSnapshot"], "total": "99.00"}}
    [r2] = owner.push(ws, [docs.op("invoice", bad_totals)])
    assert r2["status"] == "rejected" and "does not match" in r2["error"]


def test_overdue_derived_and_flagged_by_job(owner, make_draft):
    from billing.services import flag_overdue

    inv = make_draft()
    past = date.today() - timedelta(days=40)
    issue(owner, inv, body={"issueDate": past.isoformat(), "dueDate": (past + timedelta(days=10)).isoformat()})
    view = owner.get(f"/api/invoices/{inv}").json()
    assert view["overdue"] is True and view["invoice"]["status"] == "issued"  # stored status unchanged
    assert flag_overdue() == 1 and flag_overdue() == 0
    assert InvoiceAudit.objects.filter(invoice_id=inv, action="overdue").count() == 1
    listing = owner.get("/api/invoices", {"workspaceId": str(Invoice.objects.get(pk=inv).workspace_id)}).json()
    assert listing["results"][0]["overdue"] is True


def test_billing_summary_never_mixes_currencies(owner, workspace, make_draft):
    for cur in ("USD", "KES", "KES"):
        issue(owner, make_draft(currency=cur))
    summary = owner.get("/api/billing/summary", {"workspaceId": str(workspace.pk)}).json()
    assert {r["currency"]: r["count"] for r in summary["byCurrency"]} == {"KES": 2, "USD": 1}


def test_local_import_lines_and_payments_then_server_payment(owner, workspace, billing_setup):
    ws = workspace.pk
    inv_id = docs.uid()
    line = docs.line_doc(ws, inv_id, "1", "200.00")
    inv = docs.invoice_doc(ws, billing_setup["client"], billing_setup["project"], rec_id=None, id=inv_id,
                           status="partially_paid", number="FYR-0003", issueDate="2026-10-01",
                           dueDate="2026-10-15", issuedAt=docs.NOW, linesSnapshot=[line],
                           totalsSnapshot={"subtotal": "200.00", "discount": "0.00", "taxableAmount": "200.00",
                                           "tax": "0.00", "total": "200.00", "paid": "50.00",
                                           "balance": "150.00"})
    payment = docs.base(ws, invoiceId=inv_id, date="2026-10-05", amount="50.00", reference="local",
                        paymentKey="local-pay-00001")
    owner.push_ok(ws, docs.op("invoice", inv), docs.op("invoice_line", line), docs.op("payment", payment))
    row = Invoice.objects.get(pk=inv_id)
    assert (str(row.paid), str(row.balance)) == ("50.00", "150.00")
    # Re-pushing an imported payment with the same key is rejected; editing the imported line too.
    [dup] = owner.push(ws, [docs.op("payment", {**payment, "id": docs.uid()})])
    assert dup["status"] == "rejected"
    [edit] = owner.push(ws, [docs.op("invoice_line", {**line, "quantity": "2"}, base_version=1)])
    assert edit["status"] == "rejected"
    over = pay(owner, inv_id, "150.01")
    assert over.status_code == 422
    assert pay(owner, inv_id, "150.00").json()["invoice"]["status"] == "paid"


def test_draft_can_be_trashed_and_deleted(owner, workspace, make_draft):
    inv = make_draft()
    rec = SyncRecord.objects.get(record_id=inv)
    owner.push_ok(workspace.pk, docs.op("invoice", {**rec.data, "deletedAt": docs.NOW}, base_version=rec.version))
    assert Invoice.objects.get(pk=inv).deleted is True
    owner.push_ok(workspace.pk, docs.op("invoice", None, base_version=rec.version + 1, deleted=True, rec_id=inv))
    assert InvoiceAudit.objects.filter(invoice_id=inv, action="draft_deleted").exists()
    assert owner.get("/api/invoices", {"workspaceId": str(workspace.pk)}).json()["count"] == 0
