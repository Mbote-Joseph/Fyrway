"""Tiny, dependency-free environment parsing helpers.

All secrets and deployment-specific values come from the process environment.
"""

from __future__ import annotations

import os
from urllib.parse import parse_qs, unquote, urlparse

from django.core.exceptions import ImproperlyConfigured

_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off", ""}


def env_str(name: str, default: str | None = None, *, required: bool = False) -> str | None:
    value = os.environ.get(name)
    if value is None or value == "":
        if required:
            raise ImproperlyConfigured(f"Environment variable {name} is required")
        return default
    return value


def env_bool(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    lowered = value.strip().lower()
    if lowered in _TRUE:
        return True
    if lowered in _FALSE:
        return False
    raise ImproperlyConfigured(f"Environment variable {name} must be a boolean, got {value!r}")


def env_int(name: str, default: int) -> int:
    value = os.environ.get(name)
    if value is None or value.strip() == "":
        return default
    try:
        return int(value)
    except ValueError as exc:
        raise ImproperlyConfigured(f"Environment variable {name} must be an integer") from exc


def env_list(name: str, default: list[str] | None = None) -> list[str]:
    value = os.environ.get(name)
    if value is None:
        return list(default or [])
    return [item.strip() for item in value.split(",") if item.strip()]


_POSTGRES = {"postgres", "postgresql", "pgsql"}
_MYSQL = {"mysql", "mariadb"}


def _load_mysql_driver() -> None:
    """Use mysqlclient when installed; otherwise PyMySQL (pure Python, for shared hosting)."""
    try:
        import MySQLdb  # noqa: F401
    except ImportError:
        import pymysql

        # Django checks the mysqlclient version; PyMySQL is API-compatible with 2.2.
        pymysql.version_info = (2, 2, 1, "final", 0)
        pymysql.install_as_MySQLdb()


def database_from_url(url: str) -> dict:
    """Parse ``postgres://user:pass@host:port/name?sslmode=require`` (or ``mysql://...``,
    for MySQL 8 / MariaDB 10.6+ shared hosting) into a Django DB dict."""
    parsed = urlparse(url)
    if parsed.scheme not in _POSTGRES | _MYSQL:
        raise ImproperlyConfigured("DATABASE_URL must use the postgres:// or mysql:// scheme")
    options = {k: v[-1] for k, v in parse_qs(parsed.query).items()}
    if parsed.scheme in _MYSQL:
        _load_mysql_driver()
        # READ COMMITTED matches PostgreSQL, which the row-locking in sync/billing assumes.
        options.setdefault("charset", "utf8mb4")
        options.setdefault("isolation_level", "read committed")
        options.setdefault("init_command", "SET sql_mode='STRICT_TRANS_TABLES'")
        return {
            "ENGINE": "django.db.backends.mysql",
            "NAME": unquote(parsed.path.lstrip("/")),
            "USER": unquote(parsed.username or ""),
            "PASSWORD": unquote(parsed.password or ""),
            "HOST": parsed.hostname or "",
            "PORT": str(parsed.port or ""),
            "OPTIONS": options,
            "TEST": {"CHARSET": "utf8mb4", "COLLATION": "utf8mb4_unicode_ci"},
        }
    config = {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": unquote(parsed.path.lstrip("/")),
        "USER": unquote(parsed.username or ""),
        "PASSWORD": unquote(parsed.password or ""),
        "HOST": parsed.hostname or "",
        "PORT": str(parsed.port or ""),
        "OPTIONS": options,
    }
    return config
