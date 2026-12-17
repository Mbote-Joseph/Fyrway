"""Client phone numbers, saved payment methods and invoice contact person / payment methods."""
import pytest

from tests import docs

pytestmark = pytest.mark.django_db

METHODS = [{"id": "m1", "label": "M-Pesa Paybill", "details": "Paybill 123456, account INV", "isDefault": True},
           {"id": "m2", "label": "Bank transfer", "details": "IBAN AE07 0331 2345 6789 0123 456"}]


def test_phones_payment_methods_and_attention_round_trip(owner, workspace):
    ws = workspace.pk
    client = docs.client_doc(ws, phone="+254712345678",
                             members=[{"id": "p1", "name": "Amina", "phone": "+971501234567", "role": "Finance"}])
    inv = docs.invoice_doc(ws, client["id"], paymentMethods=METHODS[:1],
                           attention={"name": "Amina", "phone": "+971501234567", "role": "Finance"})
    owner.push_ok(ws, docs.op("client", client), docs.op("invoice", inv))


@pytest.mark.parametrize("entity,mutate,needle", [
    ("client", lambda d: d.update(phone="call me maybe"), "phone must be a phone number"),
    ("client", lambda d: d.update(members=[{"id": "p", "name": "X", "phone": "<script>"}]), "members[0].phone"),
    ("invoice", lambda d: d.update(paymentMethods=[{"id": "m", "label": "", "details": "x"}]), "needs a label"),
    ("invoice", lambda d: d.update(paymentMethods=["cash"]), "paymentMethods[0] must be an object"),
    ("invoice", lambda d: d.update(attention={"role": "Boss"}), "attention.name is required"),
])
def test_invalid_contact_and_method_documents_rejected(owner, workspace, entity, mutate, needle):
    ws = workspace.pk
    client = docs.client_doc(ws)
    if entity == "invoice":
        owner.push_ok(ws, docs.op("client", client))
        doc = docs.invoice_doc(ws, client["id"])
    else:
        doc = client
    mutate(doc)
    [res] = owner.push(ws, [docs.op(entity, doc)])
    assert res["status"] == "rejected", res
    assert needle in res["error"]


def test_workspace_payment_methods_validated(owner, workspace):
    from sync.models import SyncRecord
    rec = SyncRecord.objects.filter(entity="workspace", record_id=workspace.pk).first()
    doc = dict(rec.data) if rec else docs.workspace_doc(workspace.pk)
    good = {**doc, "issuer": {**doc["issuer"], "paymentMethods": METHODS}}
    [res] = owner.push(workspace.pk, [docs.op("workspace", good, base_version=rec.version if rec else 0)])
    assert res["status"] == "applied", res
    bad = {**good, "issuer": {**good["issuer"], "paymentMethods": [{"id": "x", "label": "L"}]}}
    [res] = owner.push(workspace.pk, [docs.op("workspace", bad, base_version=res["version"])])
    assert res["status"] == "rejected" and "paymentMethods[0].details" in res["error"]


def test_issued_invoice_locks_methods_and_attention_and_snapshots_client_phone(owner, workspace, billing_setup,
                                                                                make_draft):
    from tests.test_billing_commands import issue
    ws = workspace.pk
    inv = make_draft()
    from sync.models import SyncRecord
    cur = SyncRecord.objects.get(entity="invoice", record_id=inv)
    [r] = owner.push(ws, [docs.op("invoice", {**cur.data, "paymentMethods": METHODS[:1],
                                              "attention": {"name": "Amina"}}, base_version=cur.version)])
    assert r["status"] == "applied", r
    issued = issue(owner, inv).json()
    doc, version = issued["invoice"], issued["version"]
    assert doc["paymentMethods"] == METHODS[:1] and doc["attention"] == {"name": "Amina"}
    assert "phone" in doc["clientSnapshot"]
    for change in ({"paymentMethods": METHODS}, {"attention": {"name": "Someone else"}}):
        [r] = owner.push(ws, [docs.op("invoice", {**doc, **change}, base_version=version)])
        assert r["status"] == "rejected" and "is locked" in r["error"]


def test_receipt_wording_stays_editable_after_issue(owner, workspace, billing_setup, make_draft):
    from sync.models import SyncRecord
    from tests.test_billing_commands import issue, pay
    ws = workspace.pk
    inv = make_draft()
    issued = issue(owner, inv).json()
    pay(owner, inv, "10.00")
    cur = SyncRecord.objects.get(entity="invoice", record_id=inv)
    payment_id = SyncRecord.objects.filter(entity="payment").first().record_id
    receipts = {str(payment_id): {"receivedFrom": "Karim Holdings LLC", "project": ""}}
    [r] = owner.push(ws, [docs.op("invoice", {**cur.data, "receipts": receipts}, base_version=cur.version)])
    assert r["status"] == "applied", r
    assert SyncRecord.objects.get(entity="invoice", record_id=inv).data["receipts"] == receipts
    assert issued["invoice"]["number"]
    bad = {**cur.data, "receipts": {"not-a-uuid": {"receivedFrom": "x"}}}
    [r2] = owner.push(ws, [docs.op("invoice", bad, base_version=r["version"])])
    assert r2["status"] == "rejected" and "receipts" in r2["error"]


def test_repeat_schedule_stays_editable_after_issue_but_amounts_do_not(owner, workspace, billing_setup, make_draft):
    from sync.models import SyncRecord
    from tests.test_billing_commands import issue
    ws = workspace.pk
    inv = make_draft()
    issue(owner, inv)
    cur = SyncRecord.objects.get(entity="invoice", record_id=inv)
    repeat = {"every": "month", "nextDate": "2027-01-16", "until": None}
    [r] = owner.push(ws, [docs.op("invoice", {**cur.data, "repeat": repeat}, base_version=cur.version)])
    assert r["status"] == "applied", r
    assert SyncRecord.objects.get(entity="invoice", record_id=inv).data["repeat"] == repeat
    changed = {**cur.data, "repeat": repeat, "taxRate": "99"}
    [r2] = owner.push(ws, [docs.op("invoice", changed, base_version=r["version"])])
    assert r2["status"] == "rejected" and "taxRate" in r2["error"]


def quote_doc(ws_id, client_id, **extra):
    return docs._merge(extra, docs.base(
        ws_id, number="Q-261118-4F2", clientId=client_id, projectId=None, currency="AED", status="sent",
        issueDate="2026-11-18", validUntil="2026-12-18",
        lines=[{"id": "l1", "description": "Design", "quantity": "1", "unitRate": "1200.00", "discountPercent": "0"},
               {"id": "l2", "description": "Discount", "quantity": "-1", "unitRate": "100", "discountPercent": "0"}],
        discountPercent="0", taxRate="5", taxLabel="VAT", notes="", terms="Two revisions included.",
        paymentMethods=METHODS[:1], attention=None, depositPercent="30", depositInvoiceId=None, invoiceId=None))


def test_quotes_sync_and_are_validated(owner, workspace):
    ws = workspace.pk
    client = docs.client_doc(ws)
    owner.push_ok(ws, docs.op("client", client), docs.op("quote", quote_doc(ws, client["id"])))
    for mutate, needle in [
        (lambda d: d.update(status="won"), "status must be one of"),
        (lambda d: d["lines"][0].update(unitRate="lots"), "lines[0].unitRate"),
        (lambda d: d.update(lines=["x"]), "lines[0] must be an object"),
        (lambda d: d.update(depositPercent="150"), "depositPercent"),
    ]:
        doc = quote_doc(ws, client["id"])
        mutate(doc)
        [res] = owner.push(ws, [docs.op("quote", doc)])
        assert res["status"] == "rejected" and needle in res["error"], res


def test_quote_to_self_client_rejected(owner, workspace):
    from billing.self_client import self_client_id
    ws = workspace.pk
    [res] = owner.push(ws, [docs.op("quote", quote_doc(ws, str(self_client_id(ws))))])
    assert res["status"] == "rejected" and "Me" in res["error"]
