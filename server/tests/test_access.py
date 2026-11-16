import uuid

import pytest

from tests import docs
from workspaces.models import Membership

pytestmark = pytest.mark.django_db


def test_link_workspace_idempotent_and_id_taken(owner, make_user, api_for):
    ws_id = str(uuid.uuid4())
    r1 = owner.post("/api/workspaces", {"id": ws_id, "name": "Local one"})
    assert r1.status_code == 201 and r1.json()["role"] == "owner"
    assert owner.post("/api/workspaces", {"id": ws_id, "name": "Local one"}).status_code == 200
    intruder = api_for(make_user())
    r3 = intruder.post("/api/workspaces", {"id": ws_id, "name": "Steal"})
    assert r3.status_code == 409 and r3.json()["error"]["code"] == "workspace_id_taken"
    assert [w["id"] for w in owner.get("/api/workspaces").json()["results"]] == [ws_id]
    assert intruder.get("/api/workspaces").json()["results"] == []


def test_user_b_cannot_read_push_or_pull_a(owner, workspace, make_user, api_for):
    b = api_for(make_user())
    ws = workspace.pk
    assert b.get(f"/api/workspaces/{ws}").status_code == 404
    assert b.get("/api/sync/pull", {"workspaceId": str(ws)}).status_code == 404
    resp = b.post("/api/sync/push", {"workspaceId": str(ws), "ops": [docs.op("note", docs.note_doc(ws))]})
    assert resp.status_code == 404
    assert b.get(f"/api/workspaces/{ws}/export").status_code == 404
    assert b.delete(f"/api/workspaces/{ws}").status_code == 404
    assert b.get(f"/api/workspaces/{ws}/members").status_code == 404
    assert b.get("/api/invoices", {"workspaceId": str(ws)}).status_code == 404
    assert b.get("/api/reports/flow", {"workspaceId": str(ws)}).status_code == 404


def test_user_b_cannot_overwrite_record_of_a_via_own_workspace(owner, workspace, make_user, api_for):
    note = docs.note_doc(workspace.pk)
    owner.push_ok(workspace.pk, docs.op("note", note))
    b = api_for(make_user())
    other_ws = str(uuid.uuid4())
    assert b.post("/api/workspaces", {"id": other_ws, "name": "B"}).status_code == 201
    hijack = {**note, "workspaceId": other_ws, "body": "overwritten"}
    [res] = b.push(other_ws, [docs.op("note", hijack, base_version=1)])
    assert res["status"] == "rejected" and "another workspace" in res["error"]


def test_viewer_can_pull_but_not_push(owner, workspace, add_member):
    viewer = add_member(workspace, "viewer")
    owner.push_ok(workspace.pk, docs.op("note", docs.note_doc(workspace.pk)))
    assert len(viewer.pull(workspace.pk)["records"]) == 2
    [res] = viewer.push(workspace.pk, [docs.op("note", docs.note_doc(workspace.pk))])
    assert res["status"] == "rejected" and "viewer" in res["error"]


def test_editor_can_push_but_not_manage_members(owner, workspace, add_member, make_user):
    editor = add_member(workspace, "editor")
    editor.push_ok(workspace.pk, docs.op("note", docs.note_doc(workspace.pk)))
    target = make_user()
    r = editor.post(f"/api/workspaces/{workspace.pk}/members", {"email": target.email, "role": "viewer"})
    assert r.status_code == 403
    assert editor.delete(f"/api/workspaces/{workspace.pk}").status_code == 403
    assert editor.get(f"/api/workspaces/{workspace.pk}/export").status_code == 403
    assert editor.patch(f"/api/workspaces/{workspace.pk}", {"name": "x"}).status_code == 403


def test_owner_invites_changes_role_and_removes(owner, workspace, make_user, api_for):
    invitee = make_user()
    path = f"/api/workspaces/{workspace.pk}/members"
    assert owner.post(path, {"email": "nobody@example.com", "role": "editor"}).status_code == 404
    r = owner.post(path, {"email": invitee.email.upper(), "role": "viewer"})
    assert r.status_code == 201 and r.json()["role"] == "viewer"
    assert owner.post(path, {"email": invitee.email, "role": "viewer"}).status_code == 409
    assert owner.post(path, {"email": invitee.email, "role": "owner"}).status_code == 400
    invitee_api = api_for(invitee)
    [res] = invitee_api.push(workspace.pk, [docs.op("note", docs.note_doc(workspace.pk))])
    assert res["status"] == "rejected"
    assert owner.patch(f"{path}/{invitee.pk}", {"role": "editor"}).status_code == 200
    invitee_api.push_ok(workspace.pk, docs.op("note", docs.note_doc(workspace.pk)))
    assert owner.patch(f"{path}/{owner.user.pk}", {"role": "viewer"}).status_code == 409
    assert owner.delete(f"{path}/{invitee.pk}").status_code == 204
    assert invitee_api.get("/api/sync/pull", {"workspaceId": str(workspace.pk)}).status_code == 404


def test_member_can_leave(owner, workspace, add_member):
    viewer = add_member(workspace, "viewer")
    assert viewer.delete(f"/api/workspaces/{workspace.pk}/members/{viewer.user.pk}").status_code == 204
    assert not Membership.objects.filter(workspace=workspace, user=viewer.user).exists()


def test_viewer_cannot_issue_or_pay(owner, workspace, add_member, make_draft):
    inv = make_draft()
    viewer = add_member(workspace, "viewer")
    assert viewer.command(f"/api/invoices/{inv}/issue").status_code == 403
    assert viewer.get(f"/api/invoices/{inv}").status_code == 200
