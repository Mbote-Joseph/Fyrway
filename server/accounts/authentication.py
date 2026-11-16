from __future__ import annotations

import hmac
from datetime import timedelta

from django.utils import timezone
from drf_spectacular.extensions import OpenApiAuthenticationExtension
from rest_framework import authentication, exceptions

from .models import TOKEN_PREFIX_LEN, AuthToken


class HashedTokenAuthentication(authentication.BaseAuthentication):
    """``Authorization: Token <raw>`` (``Bearer`` also accepted).

    Lookup uses the non-secret prefix; the full value is compared by SHA-256 hash in
    constant time. Expired or revoked tokens are rejected.
    """

    keywords = ("token", "bearer")

    def authenticate(self, request):
        header = authentication.get_authorization_header(request).split()
        if not header or header[0].lower().decode(errors="ignore") not in self.keywords:
            return None
        if len(header) != 2:
            raise exceptions.AuthenticationFailed("Invalid token header.")
        try:
            raw = header[1].decode("ascii")
        except UnicodeError as exc:
            raise exceptions.AuthenticationFailed("Invalid token header.") from exc
        return self.authenticate_raw(raw)

    def authenticate_raw(self, raw: str):
        if len(raw) < TOKEN_PREFIX_LEN + 10:
            raise exceptions.AuthenticationFailed("Invalid token.")
        digest = AuthToken.hash_raw(raw)
        candidates = AuthToken.objects.select_related("user").filter(prefix=raw[:TOKEN_PREFIX_LEN])
        token = next((t for t in candidates if hmac.compare_digest(t.key_hash, digest)), None)
        if token is None:
            raise exceptions.AuthenticationFailed("Invalid token.")
        if not token.is_active:
            raise exceptions.AuthenticationFailed("Token expired or revoked.")
        if not token.user.is_active:
            raise exceptions.AuthenticationFailed("User inactive.")
        now = timezone.now()
        if token.last_used_at is None or now - token.last_used_at > timedelta(minutes=5):
            AuthToken.objects.filter(pk=token.pk).update(last_used_at=now)
        return token.user, token

    def authenticate_header(self, request):
        return "Token"


class HashedTokenScheme(OpenApiAuthenticationExtension):
    target_class = "accounts.authentication.HashedTokenAuthentication"
    name = "tokenAuth"

    def get_security_definition(self, auto_schema):
        return {
            "type": "apiKey",
            "in": "header",
            "name": "Authorization",
            "description": "`Token <token>` as returned by /api/auth/login",
        }
