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
PY="$(command -v python3.13 || command -v python3.12 || true)"
[ -n "$PY" ] || { echo "Missing Python 3.12 or 3.13"; exit 1; }

echo "==> Client dependencies"
(cd client && npm ci)
echo "==> Desktop dependencies"
(cd desktop && npm ci)
echo "==> Server virtualenv"
(cd server && "$PY" -m venv .venv && .venv/bin/pip install -q --upgrade pip && .venv/bin/pip install -q -r requirements.txt -r requirements-dev.txt)
[ -f server/.env ] || cp server/.env.example server/.env
echo "==> PostgreSQL (docker compose)"
docker compose -f server/docker-compose.yml up -d db
for i in $(seq 1 30); do docker compose -f server/docker-compose.yml exec -T db pg_isready -U fyrway >/dev/null 2>&1 && break; sleep 1; done
(cd server && .venv/bin/python manage.py migrate --noinput)
echo
echo "Ready. Next steps:"
echo "  make server      # Django API on http://localhost:8000 (OpenAPI at /api/docs/)"
echo "  make client      # Angular dev server on http://localhost:4200 (local-only, no account needed)"
echo "  make desktop     # Electron app (arm64) using the local client build"
echo "  make test        # all automated tests"
