#!/usr/bin/env bash
# Django API for the two-device sync e2e (client/e2e/sync.spec.ts) on :8001 with a separate database.
set -euo pipefail
cd "$(dirname "$0")/../server"
make db >/dev/null
docker compose exec -T db psql -U fyrway -d fyrway -tc "SELECT 1 FROM pg_database WHERE datname='fyrway_e2e'" | grep -q 1 \
  || docker compose exec -T db createdb -U fyrway fyrway_e2e
export DYLD_LIBRARY_PATH=/opt/homebrew/opt/expat/lib
export DJANGO_SETTINGS_MODULE=fyrway.settings.dev
export DATABASE_URL=postgres://fyrway:fyrway-dev-only@127.0.0.1:${FYRWAY_DB_PORT:-54329}/fyrway_e2e
export THROTTLE_LOGIN=1000/min THROTTLE_SYNC=5000/min THROTTLE_DEFAULT=5000/min
.venv/bin/python manage.py migrate --noinput >/dev/null
exec .venv/bin/python manage.py runserver 127.0.0.1:8001 --noreload
