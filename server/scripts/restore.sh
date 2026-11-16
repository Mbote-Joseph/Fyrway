#!/usr/bin/env bash
# Restore a backup produced by scripts/backup.sh.
#
#   scripts/restore.sh BACKUP_DIR [TARGET_DB]
#
# TARGET_DB defaults to $POSTGRES_DB. The target database is created if it does not exist;
# existing objects are replaced (pg_restore --clean --if-exists). Stop web/worker first when
# restoring over the live database. Media is extracted into MEDIA_SERVICE:/app/media or
# MEDIA_RESTORE_DIR (default: ./media). Set SKIP_MEDIA=1 to restore the database only.
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP=${1:?usage: scripts/restore.sh BACKUP_DIR [TARGET_DB]}
COMPOSE=${COMPOSE:-docker compose}
DB_SERVICE=${DB_SERVICE:-db}
PGUSER_=${POSTGRES_USER:-fyrway}
TARGET=${2:-${POSTGRES_DB:-fyrway}}

[[ "$TARGET" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "invalid database name: $TARGET" >&2; exit 2; }
echo "==> verifying checksums"
(cd "$BACKUP" && shasum -a 256 -c SHA256SUMS)

exists=$($COMPOSE exec -T "$DB_SERVICE" psql -U "$PGUSER_" -d postgres -tAc \
  "SELECT 1 FROM pg_database WHERE datname='$TARGET'")
if [ "$exists" != "1" ]; then
  echo "==> creating database $TARGET"
  $COMPOSE exec -T "$DB_SERVICE" psql -U "$PGUSER_" -d postgres -qc "CREATE DATABASE \"$TARGET\""
fi

echo "==> pg_restore into $TARGET"
$COMPOSE exec -T "$DB_SERVICE" pg_restore -U "$PGUSER_" -d "$TARGET" --clean --if-exists --no-owner \
  --no-privileges --exit-on-error < "$BACKUP/db.dump"

if [ "${SKIP_MEDIA:-0}" != "1" ]; then
  if [ -n "${MEDIA_SERVICE:-}" ]; then
    echo "==> media into service $MEDIA_SERVICE:/app/media"
    $COMPOSE exec -T "$MEDIA_SERVICE" tar -C /app/media -xzf - < "$BACKUP/media.tgz"
  else
    DEST=${MEDIA_RESTORE_DIR:-media}
    mkdir -p "$DEST"
    echo "==> media into $DEST"
    tar -C "$DEST" -xzf "$BACKUP/media.tgz"
  fi
fi
echo "==> restore complete ($TARGET)"
