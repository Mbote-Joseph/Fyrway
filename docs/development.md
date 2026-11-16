# Development guide

## One-time setup

`./scripts/bootstrap.sh` checks the toolchain, runs `npm ci` for `client/` and `desktop/`, creates `server/.venv`,
starts PostgreSQL 17 with Docker (host port 54329), and applies migrations.

## Everyday commands (root Makefile)

| Command | What it does |
| --- | --- |
| `make client` | `ng serve` browser preview (SQLite via sql.js in IndexedDB; local-only, no account) |
| `make server` / `make worker` | Django API on :8000 / durable job worker |
| `make desktop` | Builds the client and launches Electron |
| `make lint` | ESLint (incl. template accessibility rules) + ruff |
| `make test` | Vitest unit tests + type-checked build, pytest on PostgreSQL, desktop unit + e2e |
| `make e2e` | Playwright (desktop 1366×860 and iPhone 14 Pro Max 430×932 for tests tagged `@mobile`) |
| `make android` / `ios` / `mac` | Release APK+AAB / simulator build / arm64 DMG into `release-artifacts/` |

## Configuration

- **Client API endpoint:** set it in `client/src/environments/environment.ts` (dev, `http://localhost:8000`) or `environment.prod.ts`, which is empty until a production host exists. While it is empty, the app is local-only and Settings → Sync shows "not configured".
- **Server:** settings come from environment variables. See `server/.env.example` and `docs/server.md`.
- **Sync e2e:** `scripts/run-e2e-server.sh` starts the API on :8001 with a separate `fyrway_e2e` database. `client/e2e/sync.spec.ts` skips itself when that server isn't reachable.

## Conventions

- Domain rules live in framework-free TypeScript under `client/src/app/core/domain`, with Vitest specs next to each file. UI components call these functions and never re-implement them.
- All writes go through `StoreService`, which updates signals, writes atomically to SQLite, appends the outbox op, and records activity events.
- Platform APIs sit behind `PlatformBridge` (`core/platform/platform.ts`), with web, Electron and Capacitor implementations.
- Accessibility: every control has a label, color is never the only signal, every drag has a non-drag alternative, and dark and light themes use the brand tokens.

## Data safety

- **Schema migrations:** `core/data/migrations.ts`. They are forward-only, and each runs in a transaction; this is tested, including rollback of a failed migration.
- **Backups:** Settings → Data exports a JSON backup and restores from one. Server backups are covered in `docs/backup-restore.md`.
