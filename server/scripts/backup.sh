#!/usr/bin/env bash
# Back up the Fyrway PostgreSQL database (custom-format pg_dump) and attachment media.
#
#   scripts/backup.sh [OUTPUT_DIR]          (default: ./backups)
#
# Environment:
#   COMPOSE            compose command (default: "docker compose")
#   DB_SERVICE         compose service running PostgreSQL (default: db)
#   POSTGRES_USER/DB   credentials/database (default: fyrway/fyrway)
#   MEDIA_SERVICE      if set, tar /app/media from inside that compose service (e.g. web)
#   MEDIA_DIR          otherwise tar this host directory (default: ./media; skipped if missing)
#
# Output: OUTPUT_DIR/fyrway-<UTC timestamp>/{db.dump, media.tgz, SHA256SUMS}
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=${COMPOSE:-docker compose}
DB_SERVICE=${DB_SERVICE:-db}
PGUSER_=${POSTGRES_USER:-fyrway}
PGDB_=${POSTGRES_DB:-fyrway}
OUT_ROOT=${1:-backups}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$OUT_ROOT/fyrway-$STAMP"
umask 077
mkdir -p "$OUT"

echo "==> pg_dump $PGDB_ -> $OUT/db.dump"
$COMPOSE exec -T "$DB_SERVICE" pg_dump -U "$PGUSER_" -d "$PGDB_" --format=custom --no-owner --no-privileges \
  > "$OUT/db.dump"

if [ -n "${MEDIA_SERVICE:-}" ]; then
  echo "==> media from service $MEDIA_SERVICE:/app/media"
  $COMPOSE exec -T "$MEDIA_SERVICE" tar -C /app/media -czf - . > "$OUT/media.tgz"
else
  MEDIA_DIR=${MEDIA_DIR:-media}
  if [ -d "$MEDIA_DIR" ]; then
    echo "==> media from $MEDIA_DIR"
    tar -C "$MEDIA_DIR" -czf "$OUT/media.tgz" .
  else
    echo "==> no media directory ($MEDIA_DIR); writing empty archive"
    tar -czf "$OUT/media.tgz" -T /dev/null
  fi
fi

(cd "$OUT" && shasum -a 256 db.dump media.tgz > SHA256SUMS)
echo "==> backup complete: $OUT"
echo "$OUT"
