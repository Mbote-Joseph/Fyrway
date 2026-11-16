# Backup and restore (server)

Server state consists of two parts. You need both to restore:

1. **PostgreSQL**: users, tokens (hashes only), workspaces, memberships, sync records, billing tables,
   invoice audit, job queue, attachment metadata.
2. **Media** (`MEDIA_ROOT`, the `media` volume in Docker): attachment bytes and export bundles.

Device-local data (SQLite on each device) is not part of a server backup. Local-only workspaces never reach
the server. Users can export them from Settings in the app.

## Scripts

All scripts run from `server/` and talk to PostgreSQL through `docker compose exec db`, so no host
`pg_dump` is needed.

```bash
# Back up: custom-format pg_dump + media tarball + SHA256SUMS
scripts/backup.sh                         # -> backups/fyrway-<UTC>/{db.dump,media.tgz,SHA256SUMS}
MEDIA_SERVICE=web scripts/backup.sh       # take media from the running web container's volume

# Restore (verifies checksums first). TARGET_DB defaults to $POSTGRES_DB.
docker compose stop web worker            # when restoring over the live database
scripts/restore.sh backups/fyrway-20261116T124334Z            # into fyrway
scripts/restore.sh backups/fyrway-20261116T124334Z fyrway_tmp # into a scratch DB (created if missing)
MEDIA_SERVICE=web scripts/restore.sh backups/fyrway-…        # media back into the container volume
docker compose start web worker           # /readyz must return 200 again

# End-to-end check: backup -> restore into scratch DB + dir -> compare -> clean up
make verify-backup                        # = scripts/verify-backup.sh
```

Restores use `pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error`. Run migrations
after restoring an older backup into a newer server version (`python manage.py migrate`). The web entrypoint
does this on start. `/readyz` stays 503 until migrations are applied.

Equivalent plain commands, if you are not using Docker:

```bash
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges -f db.dump
tar -C "$MEDIA_ROOT" -czf media.tgz .
createdb fyrway_restored && pg_restore -d fyrway_restored --no-owner --no-privileges --exit-on-error db.dump
tar -C "$MEDIA_ROOT" -xzf media.tgz
```

## Schedule and retention (recommendation)

- Run a nightly `scripts/backup.sh` from cron or your platform scheduler. Copy the output directory to off-host,
  encrypted storage (for example `restic`/`age`, or a bucket with server-side encryption) and keep 7 daily,
  4 weekly and 12 monthly copies.
- Backups contain private notes and client billing data. Restrict access as tightly as you restrict the database.
- Run `make verify-backup` (or a restore into a scratch database) at least monthly and after every upgrade.

## Sync clients after a restore

A restore can move the server's per-workspace `sync_seq` backwards. When a device pulls with a cursor ahead
of the server, it gets `resetRequired: true` and re-pulls from cursor 0. Its local edits stay in the
outbox and are pushed again. Records the server lost come back as `conflict` responses or as
new versions. Local data is never silently discarded.

## Verification log

`scripts/verify-backup.sh` was run on **2026-11-16** against the dev stack (PostgreSQL 17 in Docker,
Apple Silicon). It seeded synthetic demo data, backed up, restored into the scratch database
`fyrway_restore_check` plus a scratch media directory, and compared:

- row counts of users, workspaces, sync records, invoices, payments, invoice audit and stored files,
- an md5 over every sync record's `(id, version, seq, data)`,
- issued invoice numbers and totals,
- SHA-256 of every media file.

Output (abridged):

```
db.dump: OK
media.tgz: OK
==> creating database fyrway_restore_check
==> pg_restore into fyrway_restore_check
source   : 1:1:78:4:2:9:0:1bdf8c17daf02c3576e98f6ea3d14697:DEMO-0001=1462.50,DEMO-0002=2940.00,DEMO-0003=168200.00...
restored : 1:1:78:4:2:9:0:1bdf8c17daf02c3576e98f6ea3d14697:DEMO-0001=1462.50,DEMO-0002=2940.00,DEMO-0003=168200.00...
==> OK: database (25 migrations recorded) and media restored identically
```

The scratch database, scratch media and the seeded demo data were removed afterwards.
