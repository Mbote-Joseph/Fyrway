"""Google sign-in (OAuth 2.0 authorization-code flow, run by the server).

Flow (see docs/architecture.md → Accounts):

1. The app creates a PKCE ``verifier``, keeps it, and opens
   ``GET /api/auth/google/start?returnTo=…&challenge=…&state=…`` in the browser.
2. The server signs ``returnTo``/``challenge``/``state`` into the OAuth ``state`` and redirects to Google.
3. Google redirects to ``/api/auth/google/callback``. The server exchanges the code with its client
   secret (never shipped in the app), reads the verified profile, finds or creates the account, and
   redirects to ``returnTo?code=<one-time code>&state=<app state>``.
4. The app posts ``code`` + ``verifier`` to ``/api/auth/google/exchange`` and receives a normal token.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

from django.conf import settings
from django.core import signing

logger = logging.getLogger("fyrway.accounts")

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"  # noqa: S105 - endpoint URL, not a secret
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
STATE_SALT = "fyrway.accounts.google"
STATE_MAX_AGE = 15 * 60
#: Native apps (iOS, Android, Mac) receive the result on this deep link.
NATIVE_RETURN = "fyrway://auth/callback"
#: Web builds use hash routing: <origin><path>#/auth/callback
WEB_CALLBACK_FRAGMENT = "#/auth/callback"
CHALLENGE_RE = re.compile(r"^[A-Za-z0-9_-]{43,128}$")


class GoogleError(Exception):
    def __init__(self, message: str, code: str = "google_failed"):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class GoogleProfile:
    sub: str
    email: str
    email_verified: bool
    given_name: str
    family_name: str
    picture: str


def is_configured() -> bool:
    return bool(settings.GOOGLE_OAUTH_CLIENT_ID and settings.GOOGLE_OAUTH_CLIENT_SECRET)


def _allowed_origin(origin: str) -> bool:
    if origin in settings.APP_WEB_ORIGINS:
        return True
    return any(re.match(rx, origin) for rx in getattr(settings, "CORS_ALLOWED_ORIGIN_REGEXES", []))


def valid_return_to(url: str) -> bool:
    """Only the native deep link or a known web origin's ``#/auth/callback`` are allowed (no open redirect)."""
    if not url or len(url) > 500:
        return False
    if url == NATIVE_RETURN:
        return True
    if not url.endswith(WEB_CALLBACK_FRAGMENT):
        return False
    try:
        u = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    if u.scheme not in ("http", "https") or not u.netloc or u.username or u.password or u.query:
        return False
    return _allowed_origin(f"{u.scheme}://{u.netloc}")


def with_params(return_to: str, params: dict[str, str]) -> str:
    sep = "&" if "?" in return_to.rsplit("#", 1)[-1] else "?"
    return return_to + sep + urllib.parse.urlencode(params)


def sign_state(return_to: str, challenge: str, app_state: str, device_label: str) -> str:
    return signing.dumps({"r": return_to, "c": challenge, "s": app_state, "d": device_label[:100]},
                         salt=STATE_SALT, compress=True)


def read_state(raw: str) -> dict:
    try:
        data = signing.loads(raw, salt=STATE_SALT, max_age=STATE_MAX_AGE)
    except signing.SignatureExpired as exc:
        raise GoogleError("The sign-in link expired. Please try again.", "state_expired") from exc
    except signing.BadSignature as exc:
        raise GoogleError("Invalid sign-in state.", "bad_state") from exc
    if not valid_return_to(data.get("r", "")):
        raise GoogleError("Invalid sign-in state.", "bad_state")
    return data


def authorize_url(callback_uri: str, state: str) -> str:
    q = {
        "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
        "redirect_uri": callback_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "prompt": "select_account",
        "access_type": "online",
        "include_granted_scopes": "true",
    }
    return AUTH_URL + "?" + urllib.parse.urlencode(q)


def _http_json(req: urllib.request.Request) -> dict:
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:  # noqa: S310 - fixed https Google endpoints
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        logger.warning("google http error status=%s", exc.code)
        raise GoogleError("Google rejected the sign-in. Please try again.") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        logger.warning("google request failed: %s", type(exc).__name__)
        raise GoogleError("Could not reach Google. Please try again.", "google_unreachable") from exc


def fetch_profile(code: str, callback_uri: str) -> GoogleProfile:
    """Exchange the authorization code (server-side, with the client secret) and read the profile."""
    body = urllib.parse.urlencode({
        "code": code,
        "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
        "client_secret": settings.GOOGLE_OAUTH_CLIENT_SECRET,
        "redirect_uri": callback_uri,
        "grant_type": "authorization_code",
    }).encode()
    tokens = _http_json(urllib.request.Request(TOKEN_URL, data=body, method="POST",
                                               headers={"Content-Type": "application/x-www-form-urlencoded"}))
    access = tokens.get("access_token")
    if not access:
        raise GoogleError("Google did not return an access token.")
    info = _http_json(urllib.request.Request(USERINFO_URL, headers={"Authorization": f"Bearer {access}"}))
    sub, email = str(info.get("sub") or ""), str(info.get("email") or "").strip().lower()
    if not sub or not email:
        raise GoogleError("Google did not share an email address for this account.", "google_no_email")
    return GoogleProfile(
        sub=sub,
        email=email,
        email_verified=info.get("email_verified") in (True, "true"),
        given_name=str(info.get("given_name") or "")[:75],
        family_name=str(info.get("family_name") or "")[:75],
        picture=str(info.get("picture") or "")[:500] if str(info.get("picture") or "").startswith("https://") else "",
    )


def challenge_matches(verifier: str, challenge: str) -> bool:
    digest = hashlib.sha256(verifier.encode("ascii", errors="ignore")).digest()
    expected = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
    return hmac.compare_digest(expected, challenge)


def find_or_create_user(profile: GoogleProfile):
    """Return ``(user, created)``. Links an existing account only when Google verified the email."""
    from .models import User, unique_username

    user = User.objects.filter(google_sub=profile.sub).first()
    if user is not None:
        if profile.picture and user.avatar_url != profile.picture:
            user.avatar_url = profile.picture
            user.save(update_fields=["avatar_url"])
        return user, False
    if not profile.email_verified:
        raise GoogleError("Your Google email address is not verified.", "google_unverified")
    user = User.objects.filter(email=profile.email).first()
    if user is not None:
        user.google_sub = profile.sub
        fields = ["google_sub"]
        if profile.picture and not user.avatar_url:
            user.avatar_url = profile.picture
            fields.append("avatar_url")
        if not (user.first_name or user.last_name) and (profile.given_name or profile.family_name):
            user.set_names(profile.given_name, profile.family_name)
            fields += ["first_name", "last_name", "name"]
        user.save(update_fields=fields)
        logger.info("google linked to existing user=%s", user.pk)
        return user, False
    user = User(email=profile.email, username=unique_username(profile.email.split("@")[0]),
                google_sub=profile.sub, avatar_url=profile.picture)
    user.set_names(profile.given_name, profile.family_name)
    user.set_unusable_password()
    user.save()
    logger.info("google created user=%s", user.pk)
    return user, True
