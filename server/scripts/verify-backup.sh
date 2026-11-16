#!/usr/bin/env bash
# End-to-end backup check: back up the dev database + media, restore into a scratch database
# and scratch media dir, and compare row counts, record checksums and file hashes.
#
#   scripts/verify-backup.sh     (needs: docker compose up -d db; migrated dev DB)
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=${COMPOSE:-docker compose}
PGUSER_=${POSTGRES_USER:-fyrway}
SRC_DB=${POSTGRES_DB:-fyrway}
SCRATCH_DB=fyrway_restore_check
WORK=$(mktemp -d "${TMPDIR:-/tmp}/fyrway-backup-check.XXXXXX")
trap 'rm -rf "$WORK"; $COMPOSE exec -T db psql -U "$PGUSER_" -d postgres -qc "DROP DATABASE IF EXISTS $SCRATCH_DB WITH (FORCE)" >/dev/null' EXIT

psql_q() { $COMPOSE exec -T db psql -U "$PGUSER_" -d "$1" -tAc "$2"; }
fingerprint() {
  psql_q "$1" "SELECT
    (SELECT count(*) FROM accounts_user) || ':' ||
    (SELECT count(*) FROM workspaces_workspace) || ':' ||
    (SELECT count(*) FROM sync_syncrecord) || ':' ||
    (SELECT count(*) FROM billing_invoice) || ':' ||
    (SELECT count(*) FROM billing_payment) || ':' ||
    (SELECT count(*) FROM billing_invoiceaudit) || ':' ||
    (SELECT count(*) FROM attachments_storedfile) || ':' ||
    (SELECT coalesce(md5(string_agg(record_id::text || version || seq || data::text, ',' ORDER BY seq, record_id)), '')
       FROM sync_syncrecord) || ':' ||
    (SELECT coalesce(string_agg(number || '=' || total, ',' ORDER BY number), '') FROM billing_invoice
       WHERE number IS NOT NULL)"
}

SEEDED=0
if [ "$(psql_q "$SRC_DB" "SELECT count(*) FROM workspaces_workspace WHERE is_demo")" = "0" ]; then
  echo "==> seeding synthetic demo data for the check"
  SEEDED=1
  ${PYTHON:-.venv/bin/python} manage.py seed_demo --email backup-check@example.com --password Backup-check-123 >/dev/null
fi
mkdir -p media/attachments/backup-check
printf 'synthetic attachment bytes %s\n' "$(date -u +%s)" > media/attachments/backup-check/sample.txt

BEFORE=$(fingerprint "$SRC_DB")
OUT=$(scripts/backup.sh "$WORK/backups" | tail -1)
COMPOSE="$COMPOSE" MEDIA_RESTORE_DIR="$WORK/media-restored" scripts/restore.sh "$OUT" "$SCRATCH_DB"
AFTER=$(fingerprint "$SCRATCH_DB")

echo "source   : ${BEFORE:0:120}..."
echo "restored : ${AFTER:0:120}..."
[ "$BEFORE" = "$AFTER" ] || { echo "FAIL: restored database differs" >&2; exit 1; }

SRC_SUM=$(cd media && find . -type f -exec shasum -a 256 {} + | sort -k2 | shasum -a 256)
DST_SUM=$(cd "$WORK/media-restored" && find . -type f -exec shasum -a 256 {} + | sort -k2 | shasum -a 256)
[ "$SRC_SUM" = "$DST_SUM" ] || { echo "FAIL: restored media differs" >&2; exit 1; }

MIGRATIONS=$(psql_q "$SCRATCH_DB" "SELECT count(*) FROM django_migrations")
echo "==> OK: database ($MIGRATIONS migrations recorded) and media restored identically"
rm -rf media/attachments/backup-check
if [ "$SEEDED" = "1" ]; then ${PYTHON:-.venv/bin/python} manage.py seed_demo --delete >/dev/null; fi
