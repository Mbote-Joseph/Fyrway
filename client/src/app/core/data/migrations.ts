import type { SqlStatement, StorageAdapter } from '../platform/platform';

/**
 * Forward-only, versioned schema migrations for the on-device SQLite store.
 * Each migration runs in one transaction together with its bookkeeping row,
 * so a failed upgrade leaves the previous schema intact (recovery = app keeps
 * running on the old version and reports the error; data is never dropped).
 */
export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial',
    statements: [
      `CREATE TABLE IF NOT EXISTS records (
        entity TEXT NOT NULL,
        id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        data TEXT NOT NULL,
        PRIMARY KEY (entity, id)
      )`,
      `CREATE INDEX IF NOT EXISTS records_ws ON records (workspace_id, entity)`,
      `CREATE TABLE IF NOT EXISTS outbox (
        op_id TEXT PRIMARY KEY,
        entity TEXT NOT NULL,
        id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        base_version INTEGER NOT NULL,
        data TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        state TEXT NOT NULL DEFAULT 'pending'
      )`,
      `CREATE INDEX IF NOT EXISTS outbox_record ON outbox (entity, id)`,
      `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    ],
  },
  {
    version: 2,
    name: 'conflicts-and-blobs',
    statements: [
      `CREATE TABLE IF NOT EXISTS conflicts (
        entity TEXT NOT NULL,
        id TEXT NOT NULL,
        local TEXT,
        server TEXT,
        server_version INTEGER NOT NULL,
        detected_at TEXT NOT NULL,
        PRIMARY KEY (entity, id)
      )`,
      `CREATE TABLE IF NOT EXISTS blobs (
        key TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        data BLOB NOT NULL,
        created_at TEXT NOT NULL
      )`,
    ],
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export async function currentSchemaVersion(db: StorageAdapter): Promise<number> {
  await db.batch([
    { sql: `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)` },
  ]);
  const rows = await db.query<{ v: number | null }>(`SELECT MAX(version) AS v FROM schema_migrations`);
  return Number(rows[0]?.v ?? 0);
}

/** Applies pending migrations; returns the list of applied versions. */
export async function migrate(db: StorageAdapter, migrations: Migration[] = MIGRATIONS, now = () => new Date().toISOString()): Promise<number[]> {
  const from = await currentSchemaVersion(db);
  const applied: number[] = [];
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (m.version <= from) continue;
    const stmts: SqlStatement[] = m.statements.map((sql) => ({ sql }));
    stmts.push({ sql: `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`, params: [m.version, m.name, now()] });
    await db.batch(stmts);
    applied.push(m.version);
  }
  return applied;
}
