# Fyrway server: configuration and deployment

The server lives in `server/` (Django 5.2 LTS, DRF, PostgreSQL 17). It is **optional**. Fyrway works
fully offline without an account. It is needed only for opt-in sync and server-authoritative invoice numbering
in synced workspaces.

## Production endpoint

> **NEEDS CONFIGURATION:** the production API endpoint has not been provisioned yet.
> The placeholder used throughout the docs and `.env.example` is **`https://api.fyrway.example`**.
> Before you distribute a sync-enabled release, deploy the server, replace the placeholder in the client's
> environment configuration, and record the real URL here.

## Pinned versions

| Package | Version |
| --- | --- |
| Python | 3.13 (`python:3.13-slim` image) |
| Django | 5.2.19 (LTS branch, supported to April 2028) |
| djangorestframework | 3.18.3 |
| drf-spectacular / sidecar | 0.30.0 / 2026.10.1 (Swagger UI served locally, no CDN) |
| psycopg[binary] | 3.3.9 |
| django-cors-headers | 4.9.0 |
| gunicorn | 27.0.1 |
| whitenoise | 6.12.0 |
| PostgreSQL | 17 (`postgres:17` image) |
| Dev: pytest / pytest-django / pytest-cov / ruff | 9.2.0 / 4.14.0 / 7.1.0 / 0.17.5 |

## Settings modules

| Module | Use |
| --- | --- |
| `fyrway.settings.dev` | Default for `manage.py`. DEBUG on, CORS also allows `http://localhost:4200` |
| `fyrway.settings.test` | pytest. Same PostgreSQL engine, temp media, high throttle limits |
| `fyrway.settings.prod` | Default for WSGI and the Docker image. Refuses to start without a strong secret and allowed hosts |

## Environment variables

Every secret comes from the environment. `server/.env.example` lists all of them. Never commit `.env`.

| Variable | Default | Notes |
| --- | --- | --- |
| `DJANGO_SECRET_KEY` | none (required in prod) | ≥ 50 random characters. Signs attachment and export links |
| `DJANGO_ALLOWED_HOSTS` | none (required in prod) | Comma-separated |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | empty | Only needed for the admin over HTTPS |
| `DATABASE_URL` | `postgres://fyrway:fyrway-dev-only@127.0.0.1:54329/fyrway` | `?sslmode=require` is passed through |
| `DB_CONN_MAX_AGE` | 60 | Persistent connections, with health checks on |
| `SECURE_SSL_REDIRECT` | `true` (prod) | `/healthz` and `/readyz` are exempt for in-cluster probes |
| `SECURE_HSTS_SECONDS` / `_INCLUDE_SUBDOMAINS` / `_PRELOAD` | 31536000 / true / false | |
| `FORWARDED_ALLOW_IPS` | 127.0.0.1 | gunicorn. Set it to your proxy's address so `X-Forwarded-Proto` is trusted |
| `CORS_ALLOWED_ORIGINS` | `capacitor://localhost,https://localhost,app://fyrway` | iOS Capacitor, Android Capacitor, Electron. Credentials are never allowed (token auth) |
| `MEDIA_ROOT` | `server/media` (`/app/media` in Docker) | Attachments and export bundles. Never served directly |
| `ATTACHMENT_MAX_BYTES` | 26214400 (25 MB) | A DB check constraint also caps it at 25 MB |
| `AUTH_TOKEN_TTL_DAYS` | 90 | |
| `TOMBSTONE_RETENTION_DAYS` | 90 | Deletion tombstones older than this are purged by the worker |
| `THROTTLE_LOGIN` / `THROTTLE_SYNC` / `THROTTLE_DEFAULT` | 10/min, 120/min, 600/min | Also `THROTTLE_UPLOAD` (60/min), `THROTTLE_AI` (30/min), `THROTTLE_ANON` |
| `SYNC_MAX_OPS_PER_PUSH` / `SYNC_MAX_RECORD_BYTES` | 200 / 2 MiB | |
| `AI_PROVIDER_API_KEY` / `AI_PROVIDER_CLASS` | unset / `ai.providers.OutlineStubProvider` | Unset means `/api/ai/suggest` returns 501. The key stays on the server |
| `LOG_LEVEL` | INFO | |
| `GUNICORN_WORKERS` / `GUNICORN_THREADS` / `GUNICORN_TIMEOUT` | 3 / 2 / 60 | |

Throttle counters use Django's **database cache** (`fyrway_cache` table, created by the `core` migration),
so all gunicorn workers share them without Redis.

## Deployment

`server/Dockerfile` builds a `python:3.13-slim` image. It runs as the non-root user `fyrway` (uid 10001),
includes the static files (WhiteNoise) and `postgresql-client` for backups, and starts gunicorn with
`scripts/entrypoint-web.sh` (which runs `migrate` first).

`server/docker-compose.yml` defines three services:

- `db`: `postgres:17` with the named volume `pgdata`, bound to `127.0.0.1:${FYRWAY_DB_PORT:-54329}`.
- `web`: gunicorn on container port 8000, bound to `127.0.0.1:${FYRWAY_WEB_PORT:-8080}`. Its healthcheck calls `/readyz`.
- `worker`: `python manage.py run_worker`. Its healthcheck uses a heartbeat file. You can run more than one worker safely.

```bash
cd server
cp .env.example .env      # set DJANGO_SECRET_KEY, DJANGO_ALLOWED_HOSTS, POSTGRES_PASSWORD
docker compose up -d --build
curl -fsS http://127.0.0.1:8080/readyz
```

Put a TLS-terminating reverse proxy (Caddy, nginx, a cloud load balancer) in front of `web`. Forward
`X-Forwarded-Proto` and set `FORWARDED_ALLOW_IPS` to the proxy's address. Keep the media volume on durable
storage and include it in backups.

Verified locally on 2026-11-16 (Docker 29, Apple Silicon): image build, `web` healthy at `/readyz`, `worker`
healthy and processing the scheduled `mark_overdue`/`purge_tombstones` jobs, container user `uid=10001(fyrway)`,
CORS allowed for `capacitor://localhost`.

### Health probes

- `GET /healthz`: liveness. Returns 200 `{"status":"ok"}` when the process is up. It touches no dependencies.
- `GET /readyz`: readiness. Returns 200 only when PostgreSQL answers `SELECT 1` **and** no migrations are pending.
  Otherwise it returns 503 with `{"checks": {...}}`.

### Background jobs

`run_worker` polls the `jobs_job` table and claims work with `SELECT … FOR UPDATE SKIP LOCKED`. A failed job is
retried with exponential backoff (10 s × 2ⁿ, ±20 % jitter, capped at 1 h) up to `max_attempts` (default 5), then
marked `dead`. A job stuck in `running` for more than 15 minutes (its worker crashed) is reclaimed. The worker
enqueues these jobs once per UTC day, deduplicated by key:

- `mark_overdue` writes an `overdue` audit entry the first time an issued invoice is past due with a balance.
  The stored lifecycle status is not changed, because the client derives `overdue` itself.
- `purge_tombstones` hard-deletes sync tombstones older than the retention period, plus old idempotency ops and
  expired tokens. It also records `tombstones_purged_seq`, so a device that last synced before the purge gets
  `resetRequired: true` on its next pull.
- `build_export` is enqueued on demand by `POST /api/workspaces/{id}/export`.

## Security notes

- Tokens: the raw value is shown once and only its SHA-256 hash is stored. Lookup uses a 10-character
  non-secret prefix and a constant-time hash compare. Tokens expire after 90 days and can be revoked per device.
  Changing the password revokes every other token.
- Object-level access: every workspace-scoped call resolves membership first. Non-members get **404**, so the
  workspace's existence is not disclosed. Insufficient role gets 403 (or per-op `rejected` in sync push).
  Viewer can read and pull. Editor can also push and run invoice commands. Owner can also manage members,
  export and delete.
- Logs use `core.logging.RedactingFilter`. It scrubs tokens, `Authorization` values, passwords, signatures,
  emails and note-like fields. Request bodies and sync `data` documents are never logged. The admin hides `SyncRecord.data`.
- Attachments: the file size limit is 25 MB. Allowed types are an allow-list (PNG, JPEG, GIF, WebP, PDF, UTF-8 text/Markdown/CSV, DOCX),
  and the declared MIME must match the magic bytes. The server verifies the device's SHA-256. Files are stored by id, never by
  user filename, and are downloadable only through a `TimestampSigner` link valid for 10 minutes. The link is bound
  to the file and the requesting user, and membership is re-checked when the file is downloaded.
- Account deletion (`DELETE /api/auth/me`) removes the user, every workspace they own (records, billing rows,
  files, jobs) and their memberships elsewhere. `DELETE /api/workspaces/{id}` does the same for one workspace.
  Devices keep their local copy.
