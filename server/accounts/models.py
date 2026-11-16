from __future__ import annotations

import hashlib
import re
import secrets
import uuid
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.db import models
from django.utils import timezone

TOKEN_PREFIX_LEN = 10

#: 3–30 chars: lowercase letters, digits, dot, underscore; starts with a letter or digit.
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._]{2,29}$")


class UserManager(BaseUserManager):
    use_in_migrations = True

    def _create(self, email: str, password: str | None, **extra):
        if not email:
            raise ValueError("Email is required")
        email = self.normalize_email(email).lower()
        if extra.get("username"):
            extra["username"] = extra["username"].strip().lower()
        else:
            extra["username"] = unique_username(email.split("@")[0])
        user = self.model(email=email, **extra)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_user(self, email: str, password: str | None = None, **extra):
        extra.setdefault("is_staff", False)
        extra.setdefault("is_superuser", False)
        return self._create(email, password, **extra)

    def create_superuser(self, email: str, password: str | None = None, **extra):
        extra["is_staff"] = True
        extra["is_superuser"] = True
        return self._create(email, password, **extra)


class User(AbstractBaseUser, PermissionsMixin):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    email = models.EmailField(unique=True)
    #: Lowercase handle; can be used instead of the email to sign in.
    username = models.CharField(max_length=30, unique=True, null=True, blank=True)
    first_name = models.CharField(max_length=75, blank=True)
    last_name = models.CharField(max_length=75, blank=True)
    #: Display name ("First Last"), kept in step with first/last name.
    name = models.CharField(max_length=150, blank=True)
    #: E.164 style, e.g. +254712345678.
    phone = models.CharField(max_length=20, blank=True)
    #: Google account subject id when the account is linked to Google sign-in.
    google_sub = models.CharField(max_length=255, unique=True, null=True, blank=True)
    avatar_url = models.URLField(max_length=500, blank=True)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    is_demo = models.BooleanField(default=False, help_text="Created by seed_demo; removable.")
    date_joined = models.DateTimeField(default=timezone.now)

    objects = UserManager()

    USERNAME_FIELD = "email"
    EMAIL_FIELD = "email"
    REQUIRED_FIELDS: list[str] = []

    def __str__(self) -> str:
        return f"User {self.pk}"

    def set_names(self, first: str, last: str) -> None:
        self.first_name = first.strip()[:75]
        self.last_name = last.strip()[:75]
        self.name = f"{self.first_name} {self.last_name}".strip()[:150]


def unique_username(seed: str) -> str:
    """A free username derived from ``seed`` (e.g. an email local part)."""
    base = re.sub(r"[^a-z0-9._]", "", seed.lower()).lstrip("._")[:24] or "user"
    if len(base) < 3:
        base = (base + "user")[:24]
    candidate = base
    while User.objects.filter(username=candidate).exists():
        candidate = f"{base}{secrets.randbelow(9000) + 1000}"
    return candidate


def _hash(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class AuthTokenQuerySet(models.QuerySet):
    def active(self):
        now = timezone.now()
        return self.filter(revoked_at__isnull=True, expires_at__gt=now)


class AuthToken(models.Model):
    """API token. Only the SHA-256 hash is stored; the raw value is shown once at login."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="tokens")
    prefix = models.CharField(max_length=TOKEN_PREFIX_LEN, db_index=True)
    key_hash = models.CharField(max_length=64, unique=True)
    label = models.CharField(max_length=100, blank=True, help_text="Device label, e.g. 'Mac M1'")
    created_at = models.DateTimeField(auto_now_add=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)

    objects = AuthTokenQuerySet.as_manager()

    class Meta:
        ordering = ["-created_at"]

    @classmethod
    def issue(cls, user, label: str = "") -> tuple[AuthToken, str]:
        raw = secrets.token_urlsafe(32)
        token = cls.objects.create(
            user=user,
            prefix=raw[:TOKEN_PREFIX_LEN],
            key_hash=_hash(raw),
            label=label[:100],
            expires_at=timezone.now() + timedelta(days=settings.AUTH_TOKEN_TTL_DAYS),
        )
        return token, raw

    @classmethod
    def hash_raw(cls, raw: str) -> str:
        return _hash(raw)

    @property
    def is_active(self) -> bool:
        return self.revoked_at is None and self.expires_at > timezone.now()

    def revoke(self) -> None:
        if self.revoked_at is None:
            self.revoked_at = timezone.now()
            self.save(update_fields=["revoked_at"])


class LoginCode(models.Model):
    """One-time code handed to the app after Google sign-in, exchanged for a token.

    Bound to a PKCE challenge from the app that started the flow, so a code that is
    intercepted (e.g. by another app claiming the ``fyrway://`` scheme) is useless.
    Only the SHA-256 hash is stored; codes expire after a few minutes and work once.
    """

    TTL = timedelta(minutes=5)

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="login_codes")
    code_hash = models.CharField(max_length=64, unique=True)
    challenge = models.CharField(max_length=128)
    device_label = models.CharField(max_length=100, blank=True)
    created = models.BooleanField(default=False, help_text="The account was created by this sign-in.")
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)

    @classmethod
    def issue(cls, user, challenge: str, device_label: str = "", created: bool = False) -> str:
        raw = secrets.token_urlsafe(32)
        cls.objects.filter(expires_at__lt=timezone.now() - timedelta(days=1)).delete()
        cls.objects.create(user=user, code_hash=_hash(raw), challenge=challenge, device_label=device_label[:100],
                           created=created, expires_at=timezone.now() + cls.TTL)
        return raw
