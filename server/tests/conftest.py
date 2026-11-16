from __future__ import annotations

import uuid

import pytest
from rest_framework.test import APIClient

from accounts.models import AuthToken, User
from tests import docs
from workspaces.models import Membership
from workspaces.services import create_workspace

PASSWORD = "correct-horse-battery-9"


class Api:
    """Authenticated API client + sync helpers for one user/device."""

    def __init__(self, user: User, label: str = "test-device"):
        self.user = user
        self.token_obj, self.token = AuthToken.issue(user, label)
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {self.token}")
        self.device_id = str(uuid.uuid4())

    def get(self, *a, **kw):
        return self.client.get(*a, **kw)

    def post(self, path, data=None, **kw):
        kw.setdefault("format", "json")
        return self.client.post(path, data, **kw)

    def patch(self, path, data=None, **kw):
        kw.setdefault("format", "json")
        return self.client.patch(path, data, **kw)

    def delete(self, path, data=None, **kw):
        kw.setdefault("format", "json")
        return self.client.delete(path, data, **kw)

    def push(self, ws_id, ops: list, expect=200) -> list[dict]:
        resp = self.post("/api/sync/push", {"deviceId": self.device_id, "workspaceId": str(ws_id), "ops": ops})
        assert resp.status_code == expect, resp.content
        return resp.json()["results"] if expect == 200 else resp.json()

    def push_ok(self, ws_id, *ops) -> list[dict]:
        results = self.push(ws_id, list(ops))
        assert all(r["status"] == "applied" for r in results), results
        return results

    def pull(self, ws_id, cursor=0, limit=500) -> dict:
        resp = self.get("/api/sync/pull", {"workspaceId": str(ws_id), "cursor": cursor, "limit": limit})
        assert resp.status_code == 200, resp.content
        return resp.json()

    def command(self, path, body=None, key=None):
        return self.post(path, body or {}, HTTP_IDEMPOTENCY_KEY=key or f"key-{uuid.uuid4()}")


@pytest.fixture
def make_user(db):
    counter = {"n": 0}

    def _make(email=None, password=PASSWORD) -> User:
        counter["n"] += 1
        return User.objects.create_user(email or f"user{counter['n']}-{uuid.uuid4().hex[:6]}@example.com", password)

    return _make


@pytest.fixture
def api_for():
    return Api


@pytest.fixture
def owner(make_user) -> Api:
    return Api(make_user())


@pytest.fixture
def workspace(owner):
    """Synced workspace owned by ``owner`` with its workspace record pushed."""
    ws = create_workspace(workspace_id=uuid.uuid4(), name="Studio", owner=owner.user)
    owner.push_ok(ws.pk, docs.op("workspace", docs.workspace_doc(ws.pk)))
    return ws


@pytest.fixture
def add_member(make_user):
    def _add(ws, role) -> Api:
        user = make_user()
        Membership.objects.create(workspace=ws, user=user, role=role)
        return Api(user)

    return _add


@pytest.fixture
def billing_setup(owner, workspace):
    """Client + freelance project in the workspace. Returns dict of ids."""
    client = docs.client_doc(workspace.pk)
    project = docs.project_doc(workspace.pk, client_id=client["id"])
    owner.push_ok(workspace.pk, docs.op("client", client), docs.op("project", project))
    return {"client": client["id"], "project": project["id"], "ws": workspace.pk}


@pytest.fixture
def make_draft(owner, billing_setup):
    def _make(lines=(("2", "150.00", "0"),), currency="USD", discount="0", tax="0", project=True, api=None):
        api = api or owner
        ws = billing_setup["ws"]
        inv = docs.invoice_doc(ws, billing_setup["client"], billing_setup["project"] if project else None,
                               currency=currency, discount=discount, tax=tax)
        ops = [docs.op("invoice", inv)]
        for i, (q, r, d) in enumerate(lines):
            ops.append(docs.op("invoice_line", docs.line_doc(ws, inv["id"], q, r, d, order=i)))
        api.push_ok(ws, *ops)
        return inv["id"]

    return _make
