"""Test settings: PostgreSQL (same engine as prod), fast hashing, isolated media."""

import tempfile
from pathlib import Path

from .base import *  # noqa: F403
from .base import REST_FRAMEWORK

DEBUG = False
SECRET_KEY = "test-only-secret-key-not-for-production-use-0123456789"
ALLOWED_HOSTS = ["testserver", "localhost"]
PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]
MEDIA_ROOT = Path(tempfile.mkdtemp(prefix="fyrway-test-media-"))
STATIC_ROOT = Path(tempfile.mkdtemp(prefix="fyrway-test-static-"))
CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
}
# Keep production rates configured but generous for the suite; throttle tests override.
REST_FRAMEWORK = {
    **REST_FRAMEWORK,
    "DEFAULT_THROTTLE_RATES": {
        **REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"],
        "default_user": "100000/min",
        "default_anon": "100000/min",
        "login": "100000/min",
        "sync": "100000/min",
        "upload": "100000/min",
        "ai": "100000/min",
        "automation": "100000/min",
    },
}
