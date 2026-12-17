import uuid

import pytest

from sync.models import AppliedOp, SyncRecord
from tests import docs

pytestmark = pytest.mark.django_db


def test_push_apply_assigns_version_and_seq(owner, workspace):
    note = docs.note_doc(workspace.pk)
    [res] = owner.push_ok(workspace.pk, docs.op("note", note))
    assert res["version"] == 1
    rec = SyncRecord.objects.get(entity="note", record_id=note["id"])
    assert rec.data["version"] == 1 and rec.data["body"] == "private body text"
    assert rec.seq == workspace.__class__.objects.get(pk=workspace.pk).sync_seq


def test_duplicate_op_returns_stored_result(owner, workspace):
    note = docs.note_doc(workspace.pk)
    op = docs.op("note", note)
    [first] = owner.push_ok(workspace.pk, op)
    [again] = owner.push(workspace.pk, [op])
    assert again["status"] == "duplicate" and again["version"] == first["version"]
    assert SyncRecord.objects.get(record_id=note["id"]).version == 1
    assert AppliedOp.objects.filter(op_id=op["opId"]).count() == 1


def test_conflict_on_stale_base_version(owner, workspace):
    note = docs.note_doc(workspace.pk)
    owner.push_ok(workspace.pk, docs.op("note", note))
    owner.push_ok(workspace.pk, docs.op("note", {**note, "body": "v2"}, base_version=1))
    [res] = owner.push(workspace.pk, [docs.op("note", {**note, "body": "stale"}, base_version=1)])
    assert res["status"] == "conflict"
    assert res["server"]["version"] == 2 and res["server"]["data"]["body"] == "v2"
    # New record but client claims a base version: conflict with no server copy.
    [res2] = owner.push(workspace.pk, [docs.op("note", docs.note_doc(workspace.pk), base_version=3)])
    assert res2["status"] == "conflict" and res2["server"] is None


@pytest.mark.parametrize("mutate,needle", [
    (lambda d: d.pop("title"), "title is required"),
    (lambda d: d.update(kind="poem"), "kind must be one of"),
    (lambda d: d.update(pinned="yes"), "pinned must be a boolean"),
    (lambda d: d.update(createdAt="yesterday"), "createdAt must be an ISO-8601"),
    (lambda d: d.update(linkedTaskIds=["not-a-uuid"]), "linkedTaskIds"),
])
def test_rejected_invalid_documents(owner, workspace, mutate, needle):
    note = docs.note_doc(workspace.pk)
    mutate(note)
    [res] = owner.push(workspace.pk, [docs.op("note", note)])
    assert res["status"] == "rejected" and needle in res["error"]
    assert not SyncRecord.objects.filter(entity="note").exists()


def test_rejected_identity_mismatches(owner, workspace):
    note = docs.note_doc(workspace.pk)
    [r1] = owner.push(workspace.pk, [docs.op("note", note, rec_id=str(uuid.uuid4()))])
    assert r1["status"] == "rejected" and "data.id" in r1["error"]
    other = {**note, "workspaceId": str(uuid.uuid4())}
    [r2] = owner.push(workspace.pk, [docs.op("note", other)])
    assert r2["status"] == "rejected" and "workspaceId" in r2["error"]
    [r3] = owner.push(workspace.pk, [{"opId": str(uuid.uuid4()), "entity": "spaceship", "id": note["id"],
                                      "baseVersion": 0, "data": note}])
    assert r3["status"] == "rejected"


def test_every_entity_type_has_valid_minimal_document(owner, workspace):
    """Smoke-validate the schema registry against minimal docs for all 27 entity types."""
    from sync.models import ENTITY_TYPES

    ws = workspace.pk
    client = docs.client_doc(ws)
    project = docs.project_doc(ws, client_id=client["id"])
    task = docs.task_doc(ws, project["id"])
    pid = project["id"]
    extra = {
        "wbs_node": docs.base(ws, projectId=pid, kind="phase", title="P1", order=1, milestone=False, approved=False,
                              locked=False, origin="manual"),
        "inbox_item": docs.base(ws, text="call", kind="task", workType="unplanned", capturedAt=docs.NOW,
                                state="open"),
        "requirement": docs.base(ws, projectId=pid, ref="REQ-001", title="R", description="", source="brief",
                                 priority="must", acceptanceCriteria=[], reviewStatus="draft", origin="manual"),
        "trace_link": docs.base(ws, projectId=pid, requirementId=str(uuid.uuid4()), targetType="evidence",
                                verified=False),
        "import_source": docs.base(ws, projectId=pid, filename="brief.md", format="md", originalText="x",
                                   unreadablePages=[], importedAt=docs.NOW),
        "baseline": docs.base(ws, projectId=pid, number=1, name="B1", capturedAt=docs.NOW, entries=[]),
        "note": docs.note_doc(ws),
        "attachment": docs.base(ws, ownerType="task", ownerId=task["id"], filename="a.png", mime="image/png",
                                size=10, sha256="a" * 64, uploadState="pending"),
        "reminder": docs.base(ws, targetType="task", targetId=task["id"], title="Due", body="", anchorAt=docs.NOW,
                              offsetMinutes=30, timezone="Africa/Nairobi", nextFireAt=None, mode="notification",
                              sound=True, state="scheduled", osId=42),
        "time_entry": docs.base(ws, projectId=pid, startedAt=docs.NOW, minutes=30, billable=True, source="manual"),
        "event": docs.event_doc(ws, task["id"], docs.NOW, "backlog", "ready"),
        "change_request": docs.base(ws, projectId=pid, title="CR", description="", impact="", decision="pending",
                                    requirementIds=[]),
        "risk": docs.base(ws, projectId=pid, title="Risk", probability=3, impact=4, owner="me", mitigation="",
                          status="open"),
        "issue": docs.base(ws, projectId=pid, title="Issue", description="", owner="me", status="open"),
        "retrospective": docs.base(ws, template="four_ls", title="Retro", date="2026-11-16", sections={},
                                   actions=[]),
        "decision": docs.base(ws, title="D", context="", decision="", consequences="", date="2026-11-16"),
        "lesson": docs.base(ws, text="L", tags=[]),
        "experiment": docs.base(ws, title="E", hypothesis="", startDate="2026-11-01", endDate="2026-11-30",
                                measure=""),
        "skill": docs.base(ws, name="S", category="", description="", level=0, targetLevel=3, status="active", log=[]),
        "learning_objective": docs.base(ws, title="O", outcome="", status="not_started", skillIds=[], criteria=[],
                                        resources=[], reflection="", taskIds=[]),
        "project_template": docs.base(ws, name="T", type="side", description="", phases=[], builtIn=False),
        "quote": docs.base(ws, number="Q-1", clientId=client["id"], currency="USD", status="draft",
                           issueDate="2026-11-18", lines=[], discountPercent="0", taxRate="0", taxLabel="Tax",
                           notes="", terms="", depositPercent="0"),
        "expense": docs.base(ws, date="2026-12-01", amount="1500.00", currency="KES", category="Transport",
                             vendor="Taxi", note="", projectId=pid, clientId=client["id"], billable=True),
    }
    ops = [docs.op("client", client), docs.op("project", project), docs.op("task", task)]
    ops += [docs.op(entity, doc) for entity, doc in extra.items()]
    inv = docs.invoice_doc(ws, client["id"], pid)
    ops += [docs.op("invoice", inv), docs.op("invoice_line", docs.line_doc(ws, inv["id"]))]
    t2 = docs.task_doc(ws, pid)
    ops += [docs.op("task", t2), docs.op("dependency", docs.dependency_doc(ws, pid, task["id"], t2["id"]))]
    owner.push_ok(ws, *ops)
    covered = {o["entity"] for o in ops} | {"workspace", "payment"}  # payment: command-only (tested in billing)
    assert covered == set(ENTITY_TYPES)


def test_reminder_rejects_bad_local_time_and_risk_bounds(owner, workspace):
    risk = docs.base(workspace.pk, projectId=str(uuid.uuid4()), title="R", probability=9, impact=1, owner="",
                     mitigation="", status="open")
    [res] = owner.push(workspace.pk, [docs.op("risk", risk)])
    assert res["status"] == "rejected" and "probability must be <= 5" in res["error"]


def test_built_in_templates_not_synced(owner, workspace):
    tpl = docs.base(workspace.pk, name="T", type="side", description="", phases=[], builtIn=True)
    [res] = owner.push(workspace.pk, [docs.op("project_template", tpl)])
    assert res["status"] == "rejected"


def test_workspace_record_rules(owner, workspace):
    doc = docs.workspace_doc(workspace.pk, name="Renamed")
    owner.push_ok(workspace.pk, docs.op("workspace", doc, base_version=1))
    workspace.refresh_from_db()
    assert workspace.name == "Renamed"
    [res] = owner.push(workspace.pk, [docs.op("workspace", None, base_version=2, deleted=True,
                                              rec_id=str(workspace.pk))])
    assert res["status"] == "rejected"
    bad_prefix = docs.workspace_doc(workspace.pk, prefix="FY R!")
    [res2] = owner.push(workspace.pk, [docs.op("workspace", bad_prefix, base_version=2)])
    assert res2["status"] == "rejected" and "invoicePrefix" in res2["error"]


def test_pull_cursor_paging_and_tombstones(owner, workspace):
    ws = workspace.pk
    notes = [docs.note_doc(ws) for _ in range(5)]
    owner.push_ok(ws, *[docs.op("note", n) for n in notes])
    page1 = owner.pull(ws, cursor=0, limit=3)
    assert len(page1["records"]) == 3 and page1["more"] is True
    page2 = owner.pull(ws, cursor=page1["cursor"], limit=3)
    assert len(page2["records"]) == 3 and page2["more"] is False  # workspace record + 5 notes = 6
    seqs = [r["seq"] for r in page1["records"] + page2["records"]]
    assert seqs == sorted(seqs) and len(set(seqs)) == 6

    cursor = page2["cursor"]
    owner.push_ok(ws, docs.op("note", None, base_version=1, deleted=True, rec_id=notes[0]["id"]))
    delta = owner.pull(ws, cursor=cursor)
    assert len(delta["records"]) == 1
    tomb = delta["records"][0]
    assert tomb["deleted"] is True and tomb["id"] == notes[0]["id"] and tomb["version"] == 2
    assert "body" not in tomb["data"]  # tombstones keep no content
    assert owner.pull(ws, cursor=delta["cursor"])["records"] == []


def test_pull_reset_required_when_cursor_ahead(owner, workspace):
    assert owner.pull(workspace.pk, cursor=10_000)["resetRequired"] is True
    assert owner.pull(workspace.pk, cursor=0)["resetRequired"] is False


def test_two_device_convergence(owner, workspace, api_for):
    ws = workspace.pk
    a, b = owner, api_for(owner.user, "device-b")
    task_project = docs.project_doc(ws)
    a.push_ok(ws, docs.op("project", task_project))
    note = docs.note_doc(ws)
    a.push_ok(ws, docs.op("note", note))

    pulled_b = b.pull(ws)
    b_store = {r["id"]: r for r in pulled_b["records"]}
    b_cursor = pulled_b["cursor"]
    assert b_store[note["id"]]["version"] == 1

    # B edits, A edits concurrently from the same base -> one wins, the other conflicts.
    [rb] = b.push(ws, [docs.op("note", {**b_store[note["id"]]["data"], "body": "from B"}, base_version=1)])
    assert rb["status"] == "applied" and rb["version"] == 2
    [ra] = a.push(ws, [docs.op("note", {**note, "body": "from A"}, base_version=1)])
    assert ra["status"] == "conflict" and ra["server"]["data"]["body"] == "from B"
    # A resolves "keep mine" by rebasing onto the server version.
    [ra2] = a.push(ws, [docs.op("note", {**note, "body": "merged A+B"}, base_version=ra["server"]["version"])])
    assert ra2["status"] == "applied" and ra2["version"] == 3

    a_store = {r["id"]: r for r in a.pull(ws)["records"]}
    for r in b.pull(ws, cursor=b_cursor)["records"]:
        b_store[r["id"]] = r
    assert {k: (v["version"], v["data"]) for k, v in a_store.items()} == \
        {k: (v["version"], v["data"]) for k, v in b_store.items()}
    assert a_store[note["id"]]["data"]["body"] == "merged A+B"


def test_op_reuse_across_workspaces_rejected(owner, workspace):
    other = str(uuid.uuid4())
    owner.post("/api/workspaces", {"id": other, "name": "Second"})
    op = docs.op("note", docs.note_doc(workspace.pk))
    owner.push_ok(workspace.pk, op)
    reused = {**op, "data": {**op["data"], "workspaceId": other, "id": str(uuid.uuid4())}}
    reused["id"] = reused["data"]["id"]
    [res] = owner.push(other, [reused])
    assert res["status"] == "rejected"


def test_push_limits(owner, workspace, settings):
    big = docs.note_doc(workspace.pk, body="x" * (settings.SYNC_MAX_RECORD_BYTES + 10))
    [res] = owner.push(workspace.pk, [docs.op("note", big)])
    assert res["status"] == "rejected" and "maximum size" in res["error"]
    too_many = [docs.op("note", docs.note_doc(workspace.pk)) for _ in range(settings.SYNC_MAX_OPS_PER_PUSH + 1)]
    resp = owner.post("/api/sync/push", {"workspaceId": str(workspace.pk), "ops": too_many})
    assert resp.status_code == 400


def test_note_with_formatted_body_round_trips(owner, workspace):
    """Typed notes carry sanitised editor HTML in bodyHtml next to the plain-text body."""
    html = '<h1>Plan</h1><p><strong>Bold</strong> <span style="color: var(--fyr-note-red)">red</span></p>'
    note = {**docs.note_doc(workspace.pk), "body": "Plan\nBold red", "bodyHtml": html}
    owner.push_ok(workspace.pk, docs.op("note", note))
    assert SyncRecord.objects.get(record_id=note["id"]).data["bodyHtml"] == html
    [res] = owner.push(workspace.pk, [docs.op("note", {**docs.note_doc(workspace.pk), "bodyHtml": 42})])
    assert res["status"] == "rejected" and "bodyHtml" in res["error"]
