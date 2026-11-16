import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SqlParam, ValidStatement } from './guard';

/**
 * On-device SQLite for the desktop app, owned by the main process.
 * Uses Node's built-in `node:sqlite` (verified available in Electron 45 / Node 24),
 * so there is no native addon to rebuild for Electron.
 */
export class Db {
  private db: DatabaseSync | null = null;

  constructor(private readonly file: string) {}

  open(): void {
    if (this.db) return;
    const db = new DatabaseSync(this.file, { enableForeignKeyConstraints: true, allowExtension: false });
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA busy_timeout = 5000');
    this.db = db;
  }

  private get handle(): DatabaseSync {
    if (!this.db) this.open();
    return this.db!;
  }

  query(sql: string, params: SqlParam[]): Record<string, unknown>[] {
    const stmt = this.handle.prepare(sql);
    // Large integers come back as numbers (record versions/seq fit in 2^53).
    return stmt.all(...(params as SQLInputValue[])) as Record<string, unknown>[];
  }

  /** All statements in one transaction: all or nothing. */
  batch(statements: ValidStatement[]): void {
    const db = this.handle;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const s of statements) db.prepare(s.sql).run(...(s.params as SQLInputValue[]));
      db.exec('COMMIT');
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* already rolled back */
      }
      throw e;
    }
  }

  close(): void {
    if (!this.db) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* ignore */
    }
    this.db.close();
    this.db = null;
  }

  journalMode(): string {
    const r = this.handle.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    return r.journal_mode;
  }
}
