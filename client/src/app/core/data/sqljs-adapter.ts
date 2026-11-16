import type { Database, SqlJsStatic } from 'sql.js';
import type { SqlStatement, StorageAdapter } from '../platform/platform';

/**
 * Persistence target for the sql.js database image.
 * Web: IndexedDB. Tests: in-memory.
 */
export interface ImageStore {
  load(): Promise<Uint8Array | null>;
  save(image: Uint8Array): Promise<void>;
}

export class MemoryImageStore implements ImageStore {
  image: Uint8Array | null = null;
  async load() {
    return this.image;
  }
  async save(image: Uint8Array) {
    this.image = image;
  }
}

export class IndexedDbImageStore implements ImageStore {
  constructor(private readonly dbName = 'fyrway', private readonly key = 'sqlite-image') {}

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('images');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async load(): Promise<Uint8Array | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('images', 'readonly');
      const req = tx.objectStore('images').get(this.key);
      req.onsuccess = () => resolve(req.result ? new Uint8Array(req.result as ArrayBuffer) : null);
      req.onerror = () => reject(req.error);
    });
  }

  async save(image: Uint8Array): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('images', 'readwrite');
      tx.objectStore('images').put(image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength), this.key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

/**
 * SQLite via sql.js (WebAssembly). Used for the browser build (development,
 * Playwright e2e) and unit tests. Every committed batch is persisted to the
 * image store before the promise resolves, so a reload never loses acknowledged writes.
 */
export class SqlJsAdapter implements StorageAdapter {
  readonly kind = 'web' as const;
  private db: Database | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly loadSqlJs: () => Promise<SqlJsStatic>,
    private readonly store: ImageStore,
  ) {}

  async open(): Promise<void> {
    if (this.db) return;
    const SQL = await this.loadSqlJs();
    const image = await this.store.load();
    this.db = image ? new SQL.Database(image) : new SQL.Database();
    this.db.run('PRAGMA foreign_keys = ON');
  }

  private get handle(): Database {
    if (!this.db) throw new Error('Database is not open');
    return this.db;
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    await this.queue;
    const stmt = this.handle.prepare(sql);
    try {
      stmt.bind(params as never);
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      return rows;
    } finally {
      stmt.free();
    }
  }

  batch(statements: SqlStatement[]): Promise<void> {
    const run = async () => {
      const db = this.handle;
      db.run('BEGIN');
      try {
        for (const s of statements) db.run(s.sql, (s.params ?? []) as never);
        db.run('COMMIT');
      } catch (e) {
        db.run('ROLLBACK');
        throw e;
      }
      await this.store.save(db.export());
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  async close(): Promise<void> {
    await this.queue;
    this.db?.close();
    this.db = null;
  }
}
