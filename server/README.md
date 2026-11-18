# Fyrway server

Django 5.2 LTS + Django REST Framework + PostgreSQL 17. It is the opt-in sync hub for the local-first
Fyrway client and the **authority for irreversible billing actions** (invoice numbering, issuing,
payments, voids) in synced workspaces. The distributed apps never bundle or run this server.

- Architecture and protocol: [`../docs/architecture.md`](../docs/architecture.md)
- Configuration and deployment: [`../docs/server.md`](../docs/server.md)
- API overview: [`../docs/api.md`](../docs/api.md). The full contract is [`openapi.yaml`](openapi.yaml), also served at `/api/docs/`
- Backups: [`../docs/backup-restore.md`](../docs/backup-restore.md)

## Quick start (macOS / Linux)

You need Python 3.13 and Docker. PostgreSQL runs in Docker on host port **54329**, so it does not
clash with a local 5432. Set `FYRWAY_DB_PORT` to change the port.

```bash
cd server
make venv          # .venv + pinned requirements-dev.txt
make dev           # docker compose up -d db, migrate, runserver 0.0.0.0:8000
make seed          # synthetic demo user/workspace (prints a one-time password)
make test          # pytest against PostgreSQL
make lint          # ruff
make openapi       # regenerate openapi.yaml (fails on any schema warning)
make worker        # durable job worker (overdue audit, tombstone purge, export bundles)
```

The full containerised stack (db + gunicorn web + worker) runs with `cp .env.example .env`. Fill in
`DJANGO_SECRET_KEY` and `DJANGO_ALLOWED_HOSTS`, then run `make up`. The API is then on `http://127.0.0.1:8080`.

> **Homebrew Python note:** some Homebrew `python@3.13` builds fail in `ensurepip`/`pyexpat` with
> `Symbol not found: _XML_SetAllocTrackerActivationThreshold`. The Makefile exports
> `DYLD_LIBRARY_PATH=/opt/homebrew/opt/expat/lib` when that directory exists. Do the same when you
> run `.venv/bin/python` by hand.

## Shared hosting (DirectAdmin / cPanel "Setup Python App")

The server also runs on shared hosting with MySQL 8 or MariaDB 10.6+ (the test suite passes on both).
`passenger_wsgi.py` is the startup file (entry point `application`) and loads `.env` itself.

1. Create a MySQL database and make it utf8mb4: `ALTER DATABASE <db> CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
2. Upload `server/` (without `.venv`, `media`, `staticfiles`, `tests`), create a Python 3.13 app on it.
3. `.env`: `DATABASE_URL=mysql://user:password@localhost:3306/db`, `SECURE_SSL_REDIRECT=false`
   (force HTTPS in the panel instead), `MEDIA_ROOT=` a folder inside the app.
4. In the app's virtualenv: `pip install -r requirements.txt`, then with `.env` loaded
   (`set -a; . ./.env; set +a`): `python manage.py migrate` and `python manage.py collectstatic --noinput`.
5. Cron every 5 minutes: `python manage.py run_worker --once` (with `.env` loaded).
6. Back up with the panel's database export plus the media folder (`make backup` is PostgreSQL-only).

## Hosting checklist (accounts and sign-in)

1. Deploy the stack on an HTTPS host (`make up`, behind your TLS proxy). Set `DJANGO_ALLOWED_HOSTS` to its hostname.
2. Point the apps at it: `cd client && npm run set-api-url -- https://api.your-host` (or set the
   `FYRWAY_API_BASE_URL` repo variable for release builds). That updates web, iOS, Android and the Mac app.
3. Web build only: add its origin (e.g. `https://app.your-host`) to `CORS_ALLOWED_ORIGINS`.
4. Optional Google sign-in:
   - Google Cloud Console → APIs & Services → Credentials → **Create OAuth client ID** → *Web application*.
   - Authorized redirect URI: `https://api.your-host/api/auth/google/callback`.
   - Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and `GOOGLE_OAUTH_REDIRECT_URI` (that same URL) in `.env`.
   - Until these are set, `GET /api/auth/config` reports `{"google": false}` and the app explains that Google
     sign-in isn't set up yet; email/username sign-in works regardless.

How Google sign-in works: the server runs the OAuth code exchange with its client secret (never shipped in the
apps) and hands the app a one-time code on `fyrway://auth/callback` (iOS, Android, Mac) or
`<web origin>/#/auth/callback`. Only those return addresses are accepted (`APP_WEB_ORIGINS`, default: the http(s)
entries of `CORS_ALLOWED_ORIGINS`). The code expires in 5 minutes, works once, and is bound to a PKCE verifier
that never leaves the device, so an intercepted deep link is useless. Google accounts are linked to an existing
account only when Google reports the email as verified.

## Layout

| App | Responsibility |
| --- | --- |
| `accounts` | User model (email, username, first/last name, phone), sign-in with email **or** username, Google sign-in, hashed API tokens (SHA-256, prefix lookup, 90-day expiry, per-device label, revoke), register/login/logout/me/password/delete-account |
| `workspaces` | Client-supplied UUID workspaces, owner/editor/viewer memberships, invites, object-level access helpers |
| `sync` | `SyncRecord` + `AppliedOp`, push/pull protocol v1, per-entity schema validators and rules (dependencies, personal projects, templates) |
| `billing` | Decimal `Client`/`Invoice`/`InvoiceLine`/`Payment`/`InvoiceSeries`/`IdempotencyKey`/`InvoiceAudit`, projection of synced billing documents, issue/pay/void commands |
| `attachments` | Validated uploads (25 MB, MIME allow-list + magic bytes, SHA-256 verify) and 10-minute signed download links |
| `jobs` | PostgreSQL job queue (`SELECT … FOR UPDATE SKIP LOCKED`), retries with backoff, dead-lettering, `run_worker` |
| `reporting` | `GET /api/reports/flow`: a port of the client's flow metrics (see `docs/metrics.md`) |
| `core` | `/healthz`, `/readyz`, error envelope, pagination, throttles, log redaction, export, `seed_demo` |
| `ai` | Optional `POST /api/ai/suggest`. Returns 501 unless `AI_PROVIDER_API_KEY` is set. It only proposes and never writes |

## Tests

`make test` runs about 130 pytest-django tests against real PostgreSQL. They include thread-based concurrency
tests (`transaction=True`) for invoice numbering and payments. Invoice arithmetic is checked
against the fixture file shared with the client, `docs/billing-fixtures.json`.
