"""Settings shared by every environment. Environment-specific modules import * from here."""

from __future__ import annotations

from pathlib import Path

from .env import database_from_url, env_bool, env_int, env_list, env_str

BASE_DIR = Path(__file__).resolve().parent.parent.parent

SECRET_KEY = env_str("DJANGO_SECRET_KEY", "insecure-dev-only-key-change-me")
DEBUG = env_bool("DJANGO_DEBUG", False)
ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", ["localhost", "127.0.0.1"])
CSRF_TRUSTED_ORIGINS = env_list("DJANGO_CSRF_TRUSTED_ORIGINS", [])

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "drf_spectacular",
    "drf_spectacular_sidecar",
    "corsheaders",
    "core",
    "accounts",
    "workspaces",
    "sync",
    "billing",
    "attachments",
    "jobs",
    "reporting",
    "ai",
    "automation",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "fyrway.urls"
WSGI_APPLICATION = "fyrway.wsgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

DATABASES = {
    "default": database_from_url(
        env_str("DATABASE_URL", "postgres://fyrway:fyrway-dev-only@127.0.0.1:54329/fyrway")
    )
}
DATABASES["default"]["CONN_MAX_AGE"] = env_int("DB_CONN_MAX_AGE", 60)
DATABASES["default"]["CONN_HEALTH_CHECKS"] = True
DATABASES["default"]["ATOMIC_REQUESTS"] = False

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
AUTH_USER_MODEL = "accounts.User"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 10}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_ROOT = Path(env_str("MEDIA_ROOT", str(BASE_DIR / "media")))
MEDIA_URL = "/media-not-served/"  # media is never served directly; use signed links.

STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}

# Throttle counters must be shared across gunicorn workers -> database cache.
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.db.DatabaseCache",
        "LOCATION": "fyrway_cache",
    }
}

# ---------------------------------------------------------------- uploads
ATTACHMENT_MAX_BYTES = env_int("ATTACHMENT_MAX_BYTES", 25 * 1024 * 1024)
ATTACHMENT_LINK_MAX_AGE = 600  # seconds (signed download links)
# Request body limit for non-file JSON (sync pushes may carry sketches).
DATA_UPLOAD_MAX_MEMORY_SIZE = env_int("DATA_UPLOAD_MAX_MEMORY_SIZE", 10 * 1024 * 1024)
FILE_UPLOAD_MAX_MEMORY_SIZE = 2 * 1024 * 1024
FILE_UPLOAD_PERMISSIONS = 0o640

# ---------------------------------------------------------------- sync
SYNC_MAX_OPS_PER_PUSH = env_int("SYNC_MAX_OPS_PER_PUSH", 200)
SYNC_MAX_RECORD_BYTES = env_int("SYNC_MAX_RECORD_BYTES", 2 * 1024 * 1024)
SYNC_PULL_DEFAULT_LIMIT = 500
SYNC_PULL_MAX_LIMIT = 1000
TOMBSTONE_RETENTION_DAYS = env_int("TOMBSTONE_RETENTION_DAYS", 90)

# ---------------------------------------------------------------- auth tokens
AUTH_TOKEN_TTL_DAYS = env_int("AUTH_TOKEN_TTL_DAYS", 90)

# ---------------------------------------------------------------- Google sign-in (optional)
# Create an OAuth client of type "Web application" in Google Cloud Console and add
# <API base>/api/auth/google/callback as an authorized redirect URI. Unset = Google sign-in off.
GOOGLE_OAUTH_CLIENT_ID = env_str("GOOGLE_OAUTH_CLIENT_ID", "")
GOOGLE_OAUTH_CLIENT_SECRET = env_str("GOOGLE_OAUTH_CLIENT_SECRET", "")
# Explicit callback URL (recommended behind a proxy); default is derived from the request.
GOOGLE_OAUTH_REDIRECT_URI = env_str("GOOGLE_OAUTH_REDIRECT_URI", "")

# ---------------------------------------------------------------- email (optional: backups and daily plan)
EMAIL_HOST = env_str("EMAIL_HOST", "")  # empty = email off
EMAIL_PORT = env_int("EMAIL_PORT", 587)
EMAIL_HOST_USER = env_str("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = env_str("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_SSL = env_bool("EMAIL_USE_SSL", False)  # port 465
EMAIL_USE_TLS = env_bool("EMAIL_USE_TLS", not EMAIL_USE_SSL)  # port 587
EMAIL_TIMEOUT = 20
DEFAULT_FROM_EMAIL = env_str("DEFAULT_FROM_EMAIL", EMAIL_HOST_USER or "fyrway@localhost")

# ---------------------------------------------------------------- WhatsApp Cloud API (optional)
WHATSAPP_TOKEN = env_str("WHATSAPP_TOKEN", "")
WHATSAPP_PHONE_NUMBER_ID = env_str("WHATSAPP_PHONE_NUMBER_ID", "")
WHATSAPP_API_VERSION = env_str("WHATSAPP_API_VERSION", "v23.0")
# Accounts allowed to receive WhatsApp messages from this server (you pay for them).
WHATSAPP_ALLOWED_EMAILS = [e.lower() for e in env_list("WHATSAPP_ALLOWED_EMAILS", [])]
# Approved templates; without them WhatsApp only delivers within 24 h of a message from the person.
WHATSAPP_TEMPLATE_DIGEST = env_str("WHATSAPP_TEMPLATE_DIGEST", "")
WHATSAPP_TEMPLATE_BACKUP = env_str("WHATSAPP_TEMPLATE_BACKUP", "")
WHATSAPP_TEMPLATE_LANGUAGE = env_str("WHATSAPP_TEMPLATE_LANGUAGE", "en")

# ---------------------------------------------------------------- AI (optional)
AI_PROVIDER_API_KEY = env_str("AI_PROVIDER_API_KEY", None)
AI_PROVIDER_CLASS = env_str("AI_PROVIDER_CLASS", "ai.providers.OutlineStubProvider")

# ---------------------------------------------------------------- DRF
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["accounts.authentication.HashedTokenAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": [
        "rest_framework.parsers.JSONParser",
        "rest_framework.parsers.MultiPartParser",
    ],
    "DEFAULT_PAGINATION_CLASS": "core.pagination.StandardPagination",
    "PAGE_SIZE": 50,
    "DEFAULT_THROTTLE_CLASSES": [
        "core.throttling.DefaultUserRateThrottle",
        "core.throttling.DefaultAnonRateThrottle",
        "rest_framework.throttling.ScopedRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "default_user": env_str("THROTTLE_DEFAULT", "600/min"),
        "default_anon": env_str("THROTTLE_ANON", "600/min"),
        "login": env_str("THROTTLE_LOGIN", "10/min"),
        "sync": env_str("THROTTLE_SYNC", "120/min"),
        "upload": env_str("THROTTLE_UPLOAD", "60/min"),
        "ai": env_str("THROTTLE_AI", "30/min"),
        "automation": env_str("THROTTLE_AUTOMATION", "20/hour"),
    },
    "EXCEPTION_HANDLER": "core.errors.exception_handler",
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "UNAUTHENTICATED_USER": None,
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Fyrway API",
    "DESCRIPTION": (
        "Sync hub and invoice authority for the local-first Fyrway app. "
        "Authenticate with `Authorization: Token <token>`. Errors use "
        '`{"error": {"code", "message", "fields"?}}`.'
    ),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "SWAGGER_UI_DIST": "SIDECAR",
    "SWAGGER_UI_FAVICON_HREF": "SIDECAR",
    "REDOC_DIST": "SIDECAR",
    "COMPONENT_SPLIT_REQUEST": True,
    "ENUM_NAME_OVERRIDES": {
        "RoleEnum": "workspaces.models.Role",
        "AssignableRoleEnum": ["editor", "viewer"],
        "InvoiceStatusEnum": "billing.models.InvoiceStatus",
        "JobStatusEnum": "jobs.models.JobStatus",
    },
    "APPEND_COMPONENTS": {
        "securitySchemes": {
            "tokenAuth": {
                "type": "apiKey",
                "in": "header",
                "name": "Authorization",
                "description": "`Token <token>` as returned by /api/auth/login",
            }
        }
    },
    "SECURITY": [{"tokenAuth": []}],
}

# ---------------------------------------------------------------- CORS
# Token auth (no cookies) -> credentials are never allowed cross-origin.
CORS_ALLOWED_ORIGINS = env_list(
    "CORS_ALLOWED_ORIGINS", ["capacitor://localhost", "https://localhost", "app://fyrway"]
)
CORS_ALLOW_CREDENTIALS = False
# Web origins allowed to receive the Google sign-in result (<origin>/…#/auth/callback).
APP_WEB_ORIGINS = env_list("APP_WEB_ORIGINS", [o for o in CORS_ALLOWED_ORIGINS if o.startswith(("http://", "https://"))])
CORS_URLS_REGEX = r"^/(api|healthz|readyz)(/.*)?$"
CORS_ALLOW_HEADERS = ["accept", "authorization", "content-type", "idempotency-key", "x-device-id"]
CORS_EXPOSE_HEADERS = ["retry-after"]
CORS_PREFLIGHT_MAX_AGE = 3600

# ---------------------------------------------------------------- security (overridden in prod)
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"
SESSION_COOKIE_HTTPONLY = True

# ---------------------------------------------------------------- logging
LOG_LEVEL = env_str("LOG_LEVEL", "INFO")
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "filters": {"redact": {"()": "core.logging.RedactingFilter"}},
    "formatters": {
        "plain": {"format": "%(asctime)s %(levelname)s %(name)s %(message)s"},
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "formatter": "plain", "filters": ["redact"]},
    },
    "root": {"handlers": ["console"], "level": LOG_LEVEL},
    "loggers": {
        "django": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": False},
        "django.db.backends": {"handlers": ["console"], "level": "WARNING", "propagate": False},
        "fyrway": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": False},
    },
}

# MySQL/MariaDB (shared hosting): utf8mb4 + InnoDB allow the 300-char unique attachment key
# (3072-byte index limit); verified on MariaDB 10.6 and MySQL 8.0.
SILENCED_SYSTEM_CHECKS = ["mysql.W003"]
