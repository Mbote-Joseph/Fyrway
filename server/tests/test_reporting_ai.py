from datetime import date

import pytest

from tests import docs

pytestmark = pytest.mark.django_db


def test_flow_metrics_from_events(owner, workspace):
    ws = workspace.pk
    project = docs.project_doc(ws)
    a = docs.task_doc(ws, project["id"], status="done", createdAt="2026-11-01T09:00:00.000Z")
    b = docs.task_doc(ws, project["id"], status="in_progress", createdAt="2026-11-02T09:00:00.000Z")
    c = docs.task_doc(ws, project["id"], status="done", createdAt="2026-11-03T09:00:00.000Z")  # straight to done
    d = docs.task_doc(ws, project["id"], status="in_review", createdAt="2026-11-03T09:00:00.000Z")
    events = [
        docs.event_doc(ws, a["id"], "2026-11-02T09:00:00.000Z", "ready", "in_progress"),
        docs.event_doc(ws, a["id"], "2026-11-04T09:00:00.000Z", "in_progress", "done"),
        docs.event_doc(ws, a["id"], "2026-11-05T09:00:00.000Z", "done", "in_progress"),  # reopened
        docs.event_doc(ws, a["id"], "2026-11-06T09:00:00.000Z", "in_progress", "done"),
        docs.event_doc(ws, b["id"], "2026-11-03T09:00:00.000Z", "ready", "in_progress"),
        docs.event_doc(ws, c["id"], "2026-11-05T21:00:00.000Z", "backlog", "done"),
        docs.event_doc(ws, d["id"], "2026-11-04T09:00:00.000Z", "ready", "in_progress"),
        docs.event_doc(ws, d["id"], "2026-11-05T09:00:00.000Z", "in_progress", "in_review"),
    ]
    owner.push_ok(ws, docs.op("project", project), *[docs.op("task", t) for t in (a, b, c, d)],
                  *[docs.op("event", e) for e in events])
    resp = owner.get("/api/reports/flow", {"workspaceId": str(ws), "from": "2026-11-01", "to": "2026-11-07"})
    assert resp.status_code == 200, resp.content
    r = resp.json()
    assert r["window"]["days"] == 7.0
    assert r["wip"]["count"] == 2 and r["wip"]["byStatus"] == {"in_progress": 1, "in_review": 1}
    assert r["throughput"]["count"] == 2 and r["throughput"]["perWeek"] == 2.0
    assert sorted(r["throughput"]["taskIds"]) == sorted([a["id"], c["id"]])
    lead = {i["taskId"]: i["days"] for i in r["leadTime"]["items"]}
    assert lead == {a["id"]: 5.0, c["id"]: 2.5}
    assert r["cycleTime"]["items"] == [{"taskId": a["id"], "days": 4.0}]  # first start -> last done
    assert r["cycleTime"]["excludedTaskIds"] == [c["id"]]
    assert r["reopened"] == {"count": 1, "taskIds": [a["id"]]}
    assert r["leadTime"]["p85Days"] == 5.0 and r["leadTime"]["medianDays"] == 3.8

    narrow = owner.get("/api/reports/flow", {"workspaceId": str(ws), "from": "2026-11-05", "to": "2026-11-05"}).json()
    assert narrow["throughput"]["taskIds"] == [c["id"]]


def test_flow_validation(owner, workspace):
    bad = owner.get("/api/reports/flow", {"workspaceId": str(workspace.pk), "from": "2026-11-10", "to": "2026-11-01"})
    assert bad.status_code == 400
    too_long = owner.get("/api/reports/flow", {"workspaceId": str(workspace.pk), "from": "2024-01-01",
                                               "to": date(2026, 1, 1).isoformat()})
    assert too_long.status_code == 400


def test_ai_suggest_501_without_key(owner, workspace, settings):
    settings.AI_PROVIDER_API_KEY = None
    resp = owner.post("/api/ai/suggest", {"workspaceId": str(workspace.pk), "kind": "tasks", "context": "- a"})
    assert resp.status_code == 501 and resp.json()["error"]["code"] == "ai_not_configured"


def test_ai_suggest_proposes_only_when_configured(owner, workspace, settings, add_member):
    from sync.models import SyncRecord

    settings.AI_PROVIDER_API_KEY = "server-side-only"
    before = SyncRecord.objects.count()
    resp = owner.post("/api/ai/suggest", {"workspaceId": str(workspace.pk), "kind": "tasks",
                                          "context": "Brief\n- Draft outline\n2) Collect data"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["proposalOnly"] is True
    assert [s["title"] for s in body["suggestions"]] == ["Draft outline", "Collect data"]
    assert "server-side-only" not in resp.content.decode()
    assert SyncRecord.objects.count() == before
    viewer = add_member(workspace, "viewer")
    assert viewer.post("/api/ai/suggest", {"workspaceId": str(workspace.pk), "kind": "tasks",
                                           "context": "x"}).status_code == 403


def test_ai_status_reports_availability_without_leaking_key(owner, settings):
    settings.AI_PROVIDER_API_KEY = None
    assert owner.get("/api/ai/status").json() == {"available": False}
    settings.AI_PROVIDER_API_KEY = "server-side-only"
    resp = owner.get("/api/ai/status")
    assert resp.json() == {"available": True}
    assert "server-side-only" not in resp.content.decode()
