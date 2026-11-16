import logging
import uuid
from pathlib import Path

import pytest
from django.core.cache import cache
from django.test import override_settings
from rest_framework.settings import api_settings
from rest_framework.test import APIClient

from core.logging import RedactingFilter, redact
from sync.models import SyncRecord
from tests import docs

pytestmark = pytest.mark.django_db


def test_healthz():
    resp = APIClient().get("/healthz")
    assert resp.status_code == 200 and resp.json() == {"status": "ok"}


def test_readyz_ok_and_reports_pending_migrations(monkeypatch):
    resp = APIClient().get("/readyz")
    assert resp.status_code == 200, resp.content
    assert resp.json()["checks"] == {"database": "ok", "migrations": "ok"}

    from django.db.migrations.executor import MigrationExecutor

    monkeypatch.setattr(MigrationExecutor, "migration_plan", lambda self, targets: [("fake", False)])
    resp = APIClient().get("/readyz")
    assert resp.status_code == 503 and resp.json()["checks"]["migrations"] == "1 pending"


def test_readyz_db_down(monkeypatch):
    from django.db.backends.utils import CursorWrapper

    def boom(*a, **k):
        raise RuntimeError("db down")

    monkeypatch.setattr(CursorWrapper, "execute", boom)
    resp = APIClient().get("/readyz")
    assert resp.status_code == 503 and resp.json()["checks"]["database"] == "unavailable"


def test_export_contains_records_members_audit(owner, workspace, make_draft):
    inv = make_draft()
    owner.command(f"/api/invoices/{inv}/issue")
    note = docs.note_doc(workspace.pk)
    owner.push_ok(workspace.pk, docs.op("note", note))
    resp = owner.get(f"/api/workspaces/{workspace.pk}/export")
    assert resp.status_code == 200
    assert "attachment" in resp["Content-Disposition"]
    body = resp.json()
    entities = {r["entity"] for r in body["records"]}
    assert {"workspace", "client", "project", "invoice", "invoice_line", "note"} <= entities
    assert body["members"][0]["role"] == "owner"
    assert {a["action"] for a in body["invoiceAudit"]} >= {"issued"}


def test_delete_workspace_removes_everything(owner, workspace, make_draft, settings,
                                             django_capture_on_commit_callbacks):
    import hashlib

    from django.core.files.uploadedfile import SimpleUploadedFile

    from billing.models import Invoice

    inv = make_draft()
    owner.command(f"/api/invoices/{inv}/issue")
    owner.command(f"/api/invoices/{inv}/payments", {"amount": "10.00"})
    pdf = b"%PDF-1.4 synthetic"
    owner.client.post("/api/attachments", {
        "file": SimpleUploadedFile("a.pdf", pdf, "application/pdf"), "id": str(uuid.uuid4()),
        "workspaceId": str(workspace.pk), "sha256": hashlib.sha256(pdf).hexdigest()}, format="multipart")
    folder = Path(settings.MEDIA_ROOT) / "attachments" / str(workspace.pk)
    assert folder.exists()
    with django_capture_on_commit_callbacks(execute=True):
        assert owner.delete(f"/api/workspaces/{workspace.pk}").status_code == 204
    assert not SyncRecord.objects.filter(workspace_id=workspace.pk).exists()
    assert not Invoice.objects.filter(workspace_id=workspace.pk).exists()
    assert not folder.exists()


def test_throttle_rates_configured():
    from fyrway.settings import base

    rates = base.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]
    assert rates["login"] == "10/min" and rates["sync"] == "120/min" and rates["default_user"] == "600/min"
    from accounts.views import LoginView
    from sync.views import PullView, PushView

    assert LoginView.throttle_scope == "login"
    assert PushView.throttle_scope == PullView.throttle_scope == "sync"


def test_login_throttle_enforced():
    cache.clear()
    rest = {**api_settings.user_settings,
            "DEFAULT_THROTTLE_RATES": {**api_settings.DEFAULT_THROTTLE_RATES, "login": "3/min"}}
    with override_settings(REST_FRAMEWORK=rest):
        from rest_framework.throttling import SimpleRateThrottle

        SimpleRateThrottle.THROTTLE_RATES = api_settings.DEFAULT_THROTTLE_RATES
        c = APIClient()
        codes = [c.post("/api/auth/login", {"email": "x@example.com", "password": "nope-nope-nope"},
                        format="json").status_code for _ in range(4)]
    from rest_framework.throttling import SimpleRateThrottle

    SimpleRateThrottle.THROTTLE_RATES = api_settings.DEFAULT_THROTTLE_RATES
    cache.clear()
    assert codes == [401, 401, 401, 429]


def test_error_envelope_shape(owner):
    resp = owner.get(f"/api/workspaces/{uuid.uuid4()}")
    assert resp.status_code == 404
    assert resp.json() == {"error": {"code": "not_found", "message": "Workspace not found."}}


@pytest.mark.parametrize("raw,leak", [
    ("Authorization: Token abcdefghijklmnopqrstuvwxyz", "abcdefghijklmnop"),
    ('{"password": "hunter2-secret"}', "hunter2"),
    ("user alice@example.com logged in", "alice@example.com"),
    ("GET /api/attachments/x/download?sig=eyJmIjoiMSJ9:abc:def", "eyJmIjoiMSJ9"),
    ('note body="my private diary entry"', "diary"),
])
def test_log_redaction(raw, leak):
    assert leak not in redact(raw)


def test_redacting_filter_applies_to_args(caplog):
    logger = logging.getLogger("fyrway.test")
    logger.addFilter(RedactingFilter())
    with caplog.at_level(logging.INFO, logger="fyrway.test"):
        logger.info("login %s token=%s", "bob@example.com", "sekret-token-value-123")
    assert "bob@example.com" not in caplog.text and "sekret-token-value" not in caplog.text


def test_cors_allows_app_origins_only():
    c = APIClient()
    for origin in ("capacitor://localhost", "https://localhost", "app://fyrway"):
        resp = c.options("/api/auth/login", HTTP_ORIGIN=origin, HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST")
        assert resp["access-control-allow-origin"] == origin
    resp = c.options("/api/auth/login", HTTP_ORIGIN="https://evil.example", HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST")
    assert "access-control-allow-origin" not in resp


def test_openapi_schema_served_and_committed(owner):
    resp = owner.get("/api/schema/")
    assert resp.status_code == 200
    committed = Path(__file__).resolve().parents[1] / "openapi.yaml"
    assert committed.exists() and "/api/invoices/{invoice_id}/issue" in committed.read_text()
    assert owner.get("/api/docs/").status_code == 200


def test_prod_settings_require_secrets(monkeypatch):
    import importlib

    from django.core.exceptions import ImproperlyConfigured

    monkeypatch.delenv("DJANGO_SECRET_KEY", raising=False)
    with pytest.raises(ImproperlyConfigured):
        importlib.reload(importlib.import_module("fyrway.settings.prod"))
    monkeypatch.setenv("DJANGO_SECRET_KEY", "k" * 60)
    monkeypatch.setenv("DJANGO_ALLOWED_HOSTS", "api.example.com")
    prod = importlib.reload(importlib.import_module("fyrway.settings.prod"))
    assert prod.SECURE_SSL_REDIRECT is True and prod.SECURE_HSTS_SECONDS >= 31536000
    assert prod.SESSION_COOKIE_SECURE and prod.CSRF_COOKIE_SECURE and prod.DEBUG is False
    assert prod.ALLOWED_HOSTS == ["api.example.com"]
