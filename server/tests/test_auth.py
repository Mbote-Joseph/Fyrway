import hashlib
from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import AuthToken, User
from tests.conftest import PASSWORD

pytestmark = pytest.mark.django_db


def test_register_returns_token_and_stores_only_hash():
    c = APIClient()
    resp = c.post("/api/auth/register", {"email": "New@Example.com", "password": PASSWORD, "deviceLabel": "Mac"},
                  format="json")
    assert resp.status_code == 201, resp.content
    body = resp.json()
    raw = body["token"]
    assert body["user"]["email"] == "new@example.com"
    token = AuthToken.objects.get(pk=body["tokenId"])
    assert token.key_hash == hashlib.sha256(raw.encode()).hexdigest()
    assert raw not in (token.key_hash, token.prefix) and token.prefix == raw[:10]
    assert token.label == "Mac"
    # expiry 90 days
    assert abs((token.expires_at - timezone.now()) - timedelta(days=90)) < timedelta(minutes=1)
    assert not AuthToken.objects.filter(key_hash=raw).exists()


def test_register_rejects_weak_password_and_duplicate_email(make_user):
    c = APIClient()
    resp = c.post("/api/auth/register", {"email": "a@example.com", "password": "123"}, format="json")
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "validation_error"
    make_user("dup@example.com")
    resp = c.post("/api/auth/register", {"email": "dup@example.com", "password": PASSWORD}, format="json")
    assert resp.status_code == 400
    assert "email" in resp.json()["error"]["fields"]


def test_login_me_logout(make_user):
    make_user("me@example.com")
    c = APIClient()
    bad = c.post("/api/auth/login", {"email": "me@example.com", "password": "wrong-password"}, format="json")
    assert bad.status_code == 401 and bad.json()["error"]["code"] == "invalid_credentials"
    resp = c.post("/api/auth/login", {"email": "ME@example.com", "password": PASSWORD, "deviceLabel": "iPhone"},
                  format="json")
    assert resp.status_code == 200
    raw = resp.json()["token"]
    c.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
    assert c.get("/api/auth/me").json()["email"] == "me@example.com"
    # Bearer keyword also accepted
    c2 = APIClient()
    c2.credentials(HTTP_AUTHORIZATION=f"Bearer {raw}")
    assert c2.get("/api/auth/me").status_code == 200
    assert c.post("/api/auth/logout").status_code == 204
    assert c.get("/api/auth/me").status_code == 401


def test_expired_and_revoked_tokens_rejected(make_user):
    user = make_user()
    token, raw = AuthToken.issue(user, "old")
    c = APIClient()
    c.credentials(HTTP_AUTHORIZATION=f"Token {raw}")
    assert c.get("/api/auth/me").status_code == 200
    AuthToken.objects.filter(pk=token.pk).update(expires_at=timezone.now() - timedelta(seconds=1))
    resp = c.get("/api/auth/me")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "authentication_failed"
    token2, raw2 = AuthToken.issue(user, "new")
    token2.revoke()
    c.credentials(HTTP_AUTHORIZATION=f"Token {raw2}")
    assert c.get("/api/auth/me").status_code == 401


def test_garbage_token_and_no_token(make_user):
    c = APIClient()
    assert c.get("/api/auth/me").status_code == 401
    c.credentials(HTTP_AUTHORIZATION="Token " + "x" * 43)
    assert c.get("/api/auth/me").status_code == 401


def test_token_list_and_revoke_other_device(owner):
    other, _ = AuthToken.issue(owner.user, "Android")
    resp = owner.get("/api/auth/tokens")
    assert resp.status_code == 200
    labels = {t["label"]: t for t in resp.json()["results"]}
    assert labels["test-device"]["current"] is True and labels["Android"]["current"] is False
    assert "key_hash" not in labels["Android"]
    assert owner.delete(f"/api/auth/tokens/{other.pk}").status_code == 204
    other.refresh_from_db()
    assert other.revoked_at is not None


def test_change_password_revokes_other_tokens(owner):
    other, _raw = AuthToken.issue(owner.user, "Other")
    resp = owner.post("/api/auth/password", {"currentPassword": "nope-nope-nope", "newPassword": "Another-good-pw-7"})
    assert resp.status_code == 400
    resp = owner.post("/api/auth/password", {"currentPassword": PASSWORD, "newPassword": "Another-good-pw-7"})
    assert resp.status_code == 204
    other.refresh_from_db()
    assert other.revoked_at is not None
    assert owner.get("/api/auth/me").status_code == 200  # current token kept
    owner.user.refresh_from_db()
    assert owner.user.check_password("Another-good-pw-7")


def test_delete_account_removes_owned_workspaces(owner, workspace, add_member):
    from sync.models import SyncRecord
    from workspaces.models import Workspace

    assert owner.delete("/api/auth/me", {"password": "wrong"}).status_code == 403
    assert owner.delete("/api/auth/me", {"password": PASSWORD}).status_code == 204
    assert not User.objects.filter(pk=owner.user.pk).exists()
    assert not Workspace.objects.filter(pk=workspace.pk).exists()
    assert not SyncRecord.objects.filter(workspace_id=workspace.pk).exists()
