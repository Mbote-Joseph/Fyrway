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

## Layout

| App | Responsibility |
| --- | --- |
| `accounts` | Email-login user model, hashed API tokens (SHA-256, prefix lookup, 90-day expiry, per-device label, revoke), register/login/logout/me/password/delete-account |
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
