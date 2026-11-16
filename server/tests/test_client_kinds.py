"""Client kinds: every task belongs to a client; the built-in "Me (personal)" client is never billed."""

import uuid

import pytest

from billing.models import Invoice
from billing.self_client import self_client_id
from tests import docs

pytestmark = pytest.mark.django_db


def self_doc(ws, **extra):
    return docs.client_doc(ws, id=str(self_client_id(ws)), name="Me (personal)", kind="self", hourlyRate=None,
                           members=[], **extra)


def test_self_client_id_matches_the_client_algorithm():
    # Same vector as client/src/app/core/data/defaults.spec.ts.
    assert str(self_client_id("0b6c8e2a-1f3d-4a5b-9c7e-123456789abc")) == "7065926c-ef1c-59e9-9d4a-72f39076e5d4"
    upper = "0B6C8E2A-1F3D-4A5B-9C7E-123456789ABC"
    assert self_client_id(upper) == self_client_id(upper.lower())


def test_task_client_and_client_kind_fields_are_validated(owner, workspace):
    ws = workspace.pk
    group = docs.client_doc(ws, kind="group", hourlyRate="95.00",
                            members=[{"id": docs.uid(), "name": "Dana", "role": "PO", "email": "d@example.com"}])
    project = docs.project_doc(ws, client_id=group["id"])
    task = docs.task_doc(ws, project["id"], clientId=group["id"])
    owner.push_ok(ws, docs.op("client", group), docs.op("project", project), docs.op("task", task))
    [bad_kind] = owner.push(ws, [docs.op("client", docs.client_doc(ws, kind="team"))])
    assert bad_kind["status"] == "rejected" and "kind" in bad_kind["error"]
    [bad_task] = owner.push(ws, [docs.op("task", docs.task_doc(ws, project["id"], clientId="nope"))])
    assert bad_task["status"] == "rejected" and "clientId" in bad_task["error"]
    [bad_member] = owner.push(ws, [docs.op("client", docs.client_doc(ws, kind="group", members=[{"role": "x"}]))])
    assert bad_member["status"] == "rejected" and "members[0].name" in bad_member["error"]
    # Older documents without kind/clientId stay valid.
    owner.push_ok(ws, docs.op("client", docs.client_doc(ws)), docs.op("task", docs.task_doc(ws, project["id"])))


def test_self_client_cannot_be_deleted_archived_or_spoofed(owner, workspace):
    ws = workspace.pk
    me = self_doc(ws)
    owner.push_ok(ws, docs.op("client", me))
    [tomb] = owner.push(ws, [docs.op("client", None, base_version=1, deleted=True, rec_id=me["id"])])
    assert tomb["status"] == "rejected" and "cannot be deleted" in tomb["error"]
    [archived] = owner.push(ws, [docs.op("client", {**me, "archivedAt": "2026-11-16T10:00:00Z"}, base_version=1)])
    assert archived["status"] == "rejected" and "archived" in archived["error"]
    [rate] = owner.push(ws, [docs.op("client", {**me, "hourlyRate": "10.00"}, base_version=1)])
    assert rate["status"] == "rejected" and "never billable" in rate["error"]
    [kind] = owner.push(ws, [docs.op("client", {**me, "kind": "individual"}, base_version=1)])
    assert kind["status"] == "rejected"
    [spoof] = owner.push(ws, [docs.op("client", docs.client_doc(ws, kind="self"))])
    assert spoof["status"] == "rejected" and "built-in" in spoof["error"]
    owner.push_ok(ws, docs.op("client", {**me, "name": "Me", "defaultCurrency": "KES"}, base_version=1))


def test_invoice_for_self_client_is_rejected(owner, workspace, billing_setup):
    ws = workspace.pk
    me = self_doc(ws)
    owner.push_ok(ws, docs.op("client", me))
    [res] = owner.push(ws, [docs.op("invoice", docs.invoice_doc(ws, me["id"], billing_setup["project"]))])
    assert res["status"] == "rejected" and "never invoiced" in res["error"]
    # Even before the self client was ever synced, its deterministic id is recognised.
    ws_doc_id = str(uuid.uuid4())
    owner.post("/api/workspaces", {"id": ws_doc_id, "name": "Other"})
    [res2] = owner.push(ws_doc_id, [docs.op("invoice", docs.invoice_doc(ws_doc_id, str(self_client_id(ws_doc_id))))])
    assert res2["status"] == "rejected" and "never invoiced" in res2["error"]


def test_issue_command_refuses_self_client(owner, workspace, make_draft):
    ws = workspace.pk
    me = self_doc(ws)
    owner.push_ok(ws, docs.op("client", me))
    inv = make_draft()
    Invoice.objects.filter(pk=inv).update(client_id=me["id"])  # tampered/legacy draft
    resp = owner.command(f"/api/invoices/{inv}/issue", {}, None)
    assert resp.status_code == 422, resp.content
    assert resp.json()["error"]["code"] == "self_client_billing"
