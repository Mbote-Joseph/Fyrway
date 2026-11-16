#!/usr/bin/env bash
# One-command development bootstrap for Fyrway.
#   ./scripts/bootstrap.sh          # install everything, start Postgres, migrate, seed demo user
# Requirements: Node 22 LTS, Python 3.12/3.13, Docker (for PostgreSQL). Optional: Xcode 16+ (iOS/macOS), Android Studio + JDK 21.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing required tool: $1 ($2)"; exit 1; }; }
need node "https://nodejs.org (22 LTS)"
need npm "ships with Node"
need docker "https://docs.docker.com/get-docker/"
command -v python3.13 >/dev/null || command -v python3.12 >/dev/null || { echo "Missing Python 3.12 or 3.13"; exit 1; }

echo "==> Client dependencies"
(cd client && npm ci)
echo "==> Desktop dependencies"
(cd desktop && npm ci)
echo "==> Server virtualenv, PostgreSQL (docker compose, host port 54329) and migrations"
make -C server venv
[ -f server/.env ] || cp server/.env.example server/.env
make -C server migrate
echo
echo "Ready. Next steps:"
echo "  make server      # Django API on http://localhost:8000 (OpenAPI at /api/docs/)"
echo "  make client      # Angular dev server on http://localhost:4200 (local-only, no account needed)"
echo "  make desktop     # Electron app (arm64) using the local client build"
echo "  make test        # all automated tests"
