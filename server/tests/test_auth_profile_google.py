"""Sign-up with profile fields, username sign-in, profile edits and Google sign-in."""

import base64
import hashlib
import secrets
import urllib.parse
from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from accounts import google
from accounts.models import LoginCode, User
from tests.conftest import PASSWORD

pytestmark = pytest.mark.django_db


def _register(c: APIClient, **over):
    body = {"email": "ada@example.com", "password": PASSWORD, "username": "Ada.L", "firstName": "Ada",
            "lastName": "Lovelace", "phone": "+254 712-345 678", "deviceLabel": "Mac"}
    body.update(over)
    return c.post("/api/auth/register", body, format="json")


def test_register_with_profile_fields():
    resp = _register(APIClient())
    assert resp.status_code == 201, resp.content
    u = resp.json()["user"]
    assert u["username"] == "ada.l"
    assert (u["firstName"], u["lastName"], u["name"]) == ("Ada", "Lovelace", "Ada Lovelace")
    assert u["phone"] == "+254712345678"
    assert u["hasPassword"] is True and u["googleLinked"] is False
    assert resp.json()["created"] is True


def test_register_validates_username_and_phone(make_user):
    c = APIClient()
    bad = _register(c, username="a", phone="12")
    assert bad.status_code == 400
    fields = bad.json()["error"]["fields"]
    assert "username" in fields and "phone" in fields
    make_user("taken@example.com")
    User.objects.filter(email="taken@example.com").update(username="taken")
    dup = _register(c, username="Taken")
    assert dup.status_code == 400 and "username" in dup.json()["error"]["fields"]


def test_register_without_username_gets_one_and_legacy_name_is_split():
    resp = APIClient().post("/api/auth/register", {"email": "grace.hopper@example.com", "password": PASSWORD,
                                                   "name": "Grace Brewster Hopper"}, format="json")
    assert resp.status_code == 201, resp.content
    u = resp.json()["user"]
    assert u["username"] == "grace.hopper"
    assert (u["firstName"], u["lastName"]) == ("Grace", "Brewster Hopper")


def test_login_with_username_or_email():
    _register(APIClient())
    c = APIClient()
    for ident in ("ada.l", "@Ada.L", "ADA@example.com"):
        r = c.post("/api/auth/login", {"identifier": ident, "password": PASSWORD}, format="json")
        assert r.status_code == 200, (ident, r.content)
    legacy = c.post("/api/auth/login", {"email": "ada@example.com", "password": PASSWORD}, format="json")
    assert legacy.status_code == 200
    bad = c.post("/api/auth/login", {"identifier": "nobody", "password": PASSWORD}, format="json")
    assert bad.status_code == 401 and bad.json()["error"]["code"] == "invalid_credentials"


def test_username_available():
    _register(APIClient())
    c = APIClient()
    assert c.get("/api/auth/username-available", {"username": "ada.l"}).json()["available"] is False
    assert c.get("/api/auth/username-available", {"username": "new_person"}).json()["available"] is True
    assert c.get("/api/auth/username-available", {"username": "x"}).json()["available"] is False


def test_update_profile(api_for, make_user):
    a = api_for(make_user())
    r = a.patch("/api/auth/me", {"firstName": "Alan", "lastName": "Turing", "phone": "0044 20 7946 0958",
                                 "username": "alan"})
    assert r.status_code == 200, r.content
    assert r.json()["name"] == "Alan Turing" and r.json()["phone"] == "+442079460958"
    # partial update leaves other fields alone
    r = a.patch("/api/auth/me", {"phone": ""})
    assert r.json()["phone"] == "" and r.json()["username"] == "alan" and r.json()["firstName"] == "Alan"
    b = api_for(make_user())
    assert b.patch("/api/auth/me", {"username": "ALAN"}).status_code == 400


def test_existing_users_have_usernames(make_user):
    u = make_user("someone@example.com")
    assert u.username  # manager assigns one


# ------------------------------------------------------------------ Google

NATIVE = google.NATIVE_RETURN


def _pkce():
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


@pytest.fixture
def google_on(settings, monkeypatch):
    settings.GOOGLE_OAUTH_CLIENT_ID = "cid.apps.googleusercontent.com"
    settings.GOOGLE_OAUTH_CLIENT_SECRET = "secret"
    settings.GOOGLE_OAUTH_REDIRECT_URI = "https://api.example.test/api/auth/google/callback"
    settings.APP_WEB_ORIGINS = ["https://app.example.test"]
    profile = {"value": google.GoogleProfile("sub-123", "ada@gmail.com", True, "Ada", "Lovelace",
                                             "https://lh3.googleusercontent.com/a")}
    seen = {}

    def fake_fetch(code, callback):
        seen["code"], seen["callback"] = code, callback
        if isinstance(profile["value"], Exception):
            raise profile["value"]
        return profile["value"]

    monkeypatch.setattr(google, "fetch_profile", fake_fetch)
    return {"profile": profile, "seen": seen}


def _start(c, return_to=NATIVE, challenge=None, state="app-state-1"):
    return c.get("/api/auth/google/start", {"returnTo": return_to, "challenge": challenge or _pkce()[1],
                                            "state": state, "deviceLabel": "Fyrway ios"})


def _google_state(resp) -> str:
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(resp["Location"]).query)
    return q["state"][0]


def _flow(c, return_to=NATIVE):
    verifier, challenge = _pkce()
    start = _start(c, return_to, challenge)
    assert start.status_code == 302 and start["Location"].startswith(google.AUTH_URL)
    cb = c.get("/api/auth/google/callback", {"code": "google-code", "state": _google_state(start)})
    assert cb.status_code == 302
    return verifier, cb["Location"]


def _params(location: str) -> dict:
    tail = location.rsplit("?", 1)[1]
    return {k: v[0] for k, v in urllib.parse.parse_qs(tail).items()}


def test_config_reports_google(settings, google_on):
    assert APIClient().get("/api/auth/config").json() == {"google": True}
    settings.GOOGLE_OAUTH_CLIENT_SECRET = ""
    assert APIClient().get("/api/auth/config").json() == {"google": False}


def test_google_full_flow_creates_account_then_logs_in(google_on):
    c = APIClient()
    verifier, loc = _flow(c)
    assert loc.startswith("fyrway://auth/callback?")
    p = _params(loc)
    assert p["state"] == "app-state-1" and "code" in p
    assert google_on["seen"]["callback"] == "https://api.example.test/api/auth/google/callback"
    r = c.post("/api/auth/google/exchange", {"code": p["code"], "verifier": verifier}, format="json")
    assert r.status_code == 200, r.content
    body = r.json()
    assert body["created"] is True
    assert body["user"]["email"] == "ada@gmail.com" and body["user"]["username"] == "ada"
    assert body["user"]["googleLinked"] is True and body["user"]["hasPassword"] is False
    assert body["user"]["name"] == "Ada Lovelace"
    authed = APIClient()
    authed.credentials(HTTP_AUTHORIZATION=f"Token {body['token']}")
    assert authed.get("/api/auth/me").status_code == 200
    # code is single use
    again = c.post("/api/auth/google/exchange", {"code": p["code"], "verifier": verifier}, format="json")
    assert again.status_code == 400 and again.json()["error"]["code"] == "invalid_code"
    # second sign-in finds the same account
    verifier2, loc2 = _flow(c)
    r2 = c.post("/api/auth/google/exchange", {"code": _params(loc2)["code"], "verifier": verifier2}, format="json")
    assert r2.json()["created"] is False and r2.json()["user"]["id"] == body["user"]["id"]
    assert User.objects.filter(email="ada@gmail.com").count() == 1


def test_google_links_existing_verified_email(google_on, make_user):
    existing = make_user("ada@gmail.com")
    c = APIClient()
    verifier, loc = _flow(c)
    r = c.post("/api/auth/google/exchange", {"code": _params(loc)["code"], "verifier": verifier}, format="json")
    assert r.json()["user"]["id"] == str(existing.pk)
    existing.refresh_from_db()
    assert existing.google_sub == "sub-123" and existing.has_usable_password()


def test_google_unverified_email_is_not_linked(google_on, make_user):
    make_user("ada@gmail.com")
    google_on["profile"]["value"] = google.GoogleProfile("sub-9", "ada@gmail.com", False, "", "", "")
    _, loc = _flow(APIClient())
    assert _params(loc)["error"] == "google_unverified"


def test_google_wrong_verifier_burns_code(google_on):
    c = APIClient()
    verifier, loc = _flow(c)
    code = _params(loc)["code"]
    wrong = c.post("/api/auth/google/exchange", {"code": code, "verifier": _pkce()[0]}, format="json")
    assert wrong.status_code == 400
    right = c.post("/api/auth/google/exchange", {"code": code, "verifier": verifier}, format="json")
    assert right.status_code == 400  # already burnt


def test_google_expired_code(google_on):
    c = APIClient()
    verifier, loc = _flow(c)
    LoginCode.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
    r = c.post("/api/auth/google/exchange", {"code": _params(loc)["code"], "verifier": verifier}, format="json")
    assert r.status_code == 400


def test_google_web_return_to(google_on):
    _, loc = _flow(APIClient(), "https://app.example.test/#/auth/callback")
    assert loc.startswith("https://app.example.test/#/auth/callback?code=")


@pytest.mark.parametrize("bad", [
    "https://evil.example/#/auth/callback",
    "https://app.example.test/evil",
    "https://app.example.test/?x=1#/auth/callback",
    "fyrway://open?path=/today",
    "javascript:alert(1)//#/auth/callback",
    "",
])
def test_google_rejects_unknown_return_to(google_on, bad):
    r = _start(APIClient(), bad)
    assert r.status_code == 400 and "text/html" in r["Content-Type"]


def test_google_tampered_state(google_on):
    r = APIClient().get("/api/auth/google/callback", {"code": "x", "state": "nope"})
    assert r.status_code == 400


def test_google_cancelled(google_on):
    c = APIClient()
    start = _start(c)
    r = c.get("/api/auth/google/callback", {"error": "access_denied", "state": _google_state(start)})
    assert _params(r["Location"])["error"] == "cancelled"


def test_google_not_configured_redirects_with_error(settings):
    settings.GOOGLE_OAUTH_CLIENT_ID = ""
    r = _start(APIClient())
    assert r.status_code == 302 and _params(r["Location"])["error"] == "not_configured"


def test_google_only_account_password_login_and_delete(google_on):
    c = APIClient()
    verifier, loc = _flow(c)
    token = c.post("/api/auth/google/exchange", {"code": _params(loc)["code"], "verifier": verifier},
                   format="json").json()["token"]
    r = c.post("/api/auth/login", {"identifier": "ada@gmail.com", "password": "whatever-123456"}, format="json")
    assert r.status_code == 401 and r.json()["error"]["code"] == "use_google"
    a = APIClient()
    a.credentials(HTTP_AUTHORIZATION=f"Token {token}")
    # set a first password without a current one
    assert a.post("/api/auth/password", {"newPassword": PASSWORD}, format="json").status_code == 204
    assert c.post("/api/auth/login", {"identifier": "ada", "password": PASSWORD}, format="json").status_code == 200
    User.objects.filter(email="ada@gmail.com").update(password="!")  # back to passwordless
    assert a.delete("/api/auth/me", {}, format="json").status_code == 403
    assert a.delete("/api/auth/me", {"confirm": "DELETE"}, format="json").status_code == 204
    assert not User.objects.filter(email="ada@gmail.com").exists()


def test_challenge_matches():
    v, ch = _pkce()
    assert google.challenge_matches(v, ch)
    assert not google.challenge_matches(v + "x", ch)
