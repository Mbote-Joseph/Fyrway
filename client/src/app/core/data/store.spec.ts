import '@angular/compiler';
import { Injector } from '@angular/core';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { PLATFORM, PlatformBridge } from '../platform/platform';
import { MIGRATIONS, SCHEMA_VERSION, currentSchemaVersion, migrate } from './migrations';
import { MemoryImageStore, SqlJsAdapter } from './sqljs-adapter';
import { StoreService } from './store.service';
import { taskDefaults, projectDefaults, selfClientId } from './defaults';

function adapter(store = new MemoryImageStore()) {
  return new SqlJsAdapter(() => initSqlJs(), store);
}

function makeStore() {
  const injector = Injector.create({
    providers: [{ provide: PLATFORM, useValue: {} as PlatformBridge }, { provide: StoreService }],
  });
  return injector.get(StoreService);
}

describe('migrations', () => {
  it('upgrades an empty database to the latest schema and is idempotent', async () => {
    const db = adapter();
    await db.open();
    expect(await migrate(db)).toEqual(MIGRATIONS.map((m) => m.version));
    expect(await currentSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(await migrate(db)).toEqual([]);
  });

  it('upgrades a v1 database with data to the latest version without losing rows', async () => {
    const image = new MemoryImageStore();
    const db = adapter(image);
    await db.open();
    await migrate(db, MIGRATIONS.slice(0, 1));
    await db.batch([{ sql: `INSERT INTO records VALUES ('task','t1','w1',0,'x',0,'{"id":"t1"}')` }]);
    await db.close();
    const db2 = adapter(image);
    await db2.open();
    expect(await currentSchemaVersion(db2)).toBe(1);
    await migrate(db2);
    expect(await currentSchemaVersion(db2)).toBe(SCHEMA_VERSION);
    expect((await db2.query('SELECT id FROM records')).length).toBe(1);
  });

  it('rolls back a failing migration atomically', async () => {
    const db = adapter();
    await db.open();
    await migrate(db);
    const bad = [...MIGRATIONS, { version: 99, name: 'bad', statements: ['CREATE TABLE ok_table (a)', 'THIS IS NOT SQL'] }];
    await expect(migrate(db, bad)).rejects.toThrow();
    expect(await currentSchemaVersion(db)).toBe(SCHEMA_VERSION);
    expect((await db.query(`SELECT name FROM sqlite_master WHERE name='ok_table'`)).length).toBe(0);
  });
});

describe('StoreService', () => {
  it('persists records across restarts and records status events', async () => {
    const image = new MemoryImageStore();
    const s1 = makeStore();
    await s1.init(adapter(image));
    const p = s1.create('project', { ...projectDefaults('thesis'), name: 'Thesis' });
    const t = s1.create('task', { ...taskDefaults(p.id), title: 'Write chapter' });
    s1.update('task', t.id, { status: 'in_progress' });
    s1.update('task', t.id, { blocked: true, blockedReason: 'Waiting for data' });
    s1.update('task', t.id, { status: 'done' });
    await s1.flush();

    const s2 = makeStore();
    await s2.init(adapter(image));
    const t2 = s2.get('task', t.id)!;
    expect(t2.status).toBe('done');
    expect(t2.completedAt).toBeTruthy();
    expect(t2.startedAt).toBeTruthy();
    expect(t2.blocked).toBe(false);
    const types = s2.list('event')().filter((e) => e.entityId === t.id).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['created', 'status_changed', 'blocked']));
    expect(s2.list('event')().every((e) => e.workspaceId === s2.activeWorkspaceId())).toBe(true);
  });

  it('soft deletes to trash, restores, and purges', async () => {
    const s = makeStore();
    await s.init(adapter());
    const p = s.create('project', { ...projectDefaults('side'), name: 'Side' });
    s.remove('project', p.id);
    expect(s.list('project')().length).toBe(0);
    expect(s.trash('project')().length).toBe(1);
    s.restore('project', p.id);
    expect(s.list('project')().length).toBe(1);
    s.remove('project', p.id);
    s.purge('project', p.id);
    expect(s.trash('project')().length).toBe(0);
  });

  it('writes coalesced outbox ops only for synced workspaces', async () => {
    const s = makeStore();
    await s.init(adapter());
    s.create('project', { ...projectDefaults('side'), name: 'Local' });
    await s.flush();
    expect(s.pendingOps()).toBe(0);
    s.update('workspace', s.activeWorkspaceId(), { mode: 'synced' });
    const p = s.create('project', { ...projectDefaults('side'), name: 'Synced' });
    s.update('project', p.id, { name: 'Synced 2' });
    s.update('project', p.id, { name: 'Synced 3' });
    await s.flush();
    const ops = await s.sql<{ entity: string; data: string }>(`SELECT entity, data FROM outbox WHERE entity='project'`);
    expect(ops.length).toBe(1);
    expect(JSON.parse(ops[0].data).name).toBe('Synced 3');
  });

  it('marks approved requirements as changed when edited', async () => {
    const s = makeStore();
    await s.init(adapter());
    const r = s.create('requirement', {
      projectId: 'p', ref: 'REQ-001', title: 'Export', description: 'CSV', source: 'brief', priority: 'must',
      acceptanceCriteria: ['a'], reviewStatus: 'approved', origin: 'manual',
    });
    const r2 = s.update('requirement', r.id, { description: 'CSV and PDF' });
    expect(r2.reviewStatus).toBe('changed');
    expect(s.list('event')().some((e) => e.type === 'requirement_changed')).toBe(true);
  });

  it('transaction batches writes atomically', async () => {
    const s = makeStore();
    await s.init(adapter());
    s.transaction(() => {
      for (let i = 0; i < 50; i++) s.create('inbox_item', { text: `i${i}`, kind: 'idea', workType: 'unplanned', capturedAt: 'x', state: 'open' });
    });
    await s.flush();
    const n = await s.sql<{ n: number }>(`SELECT COUNT(*) n FROM records WHERE entity='inbox_item'`);
    expect(Number(n[0].n)).toBe(50);
  });

  it('creates the "Me (personal)" client per workspace and backfills task clients idempotently', async () => {
    const image = new MemoryImageStore();
    const db = adapter(image);
    await db.open();
    await migrate(db);
    const ws = '0b6c8e2a-1f3d-4a5b-9c7e-123456789abc';
    const now = '2026-11-01T10:00:00.000Z';
    const base = { workspaceId: ws, createdAt: now, updatedAt: now, version: 3, deletedAt: null };
    const wsRec = { ...base, id: ws, name: 'Old', mode: 'local', localInvoiceSeq: 0, settings: {}, issuer: { defaultCurrency: 'KES' } };
    const client = { ...base, id: 'c-acme', name: 'Acme', defaultCurrency: 'USD' };
    const pClient = { ...base, ...projectDefaults('freelance'), id: 'p1', name: 'Site', clientId: 'c-acme' };
    const pNone = { ...base, ...projectDefaults('thesis'), id: 'p2', name: 'Thesis' };
    const t1 = { ...base, ...taskDefaults('p1'), id: 't1', title: 'Old site task' };
    const t2 = { ...base, ...taskDefaults('p2'), id: 't2', title: 'Old thesis task' };
    delete (t1 as { clientId?: unknown }).clientId;
    delete (t2 as { clientId?: unknown }).clientId;
    const rows = [['workspace', wsRec], ['client', client], ['project', pClient], ['project', pNone], ['task', t1], ['task', t2]] as const;
    await db.batch(rows.map(([e, r]) => ({ sql: 'INSERT INTO records VALUES (?,?,?,?,?,?,?)', params: [e, r.id, ws, 3, now, 0, JSON.stringify(r)] })));
    await db.close();

    const s1 = makeStore();
    await s1.init(adapter(image));
    const selfId = selfClientId(ws);
    const self = s1.get('client', selfId)!;
    expect(self.kind).toBe('self');
    expect(self.defaultCurrency).toBe('KES');
    expect(s1.get('client', 'c-acme')!.kind).toBe('individual');
    expect(s1.get('task', 't1')!.clientId).toBe('c-acme');
    expect(s1.get('task', 't2')!.clientId).toBe(selfId);
    // Second run changes nothing; restart keeps the result and still has exactly one "Me" client.
    expect(s1.ensureClientModel(ws)).toBe(0);
    await s1.flush();
    const s2 = makeStore();
    await s2.init(adapter(image));
    expect(s2.ensureClientModel(ws)).toBe(0);
    expect(s2.snapshot('client').filter((c) => c.kind === 'self')).toHaveLength(1);
    expect(s2.get('task', 't2')!.clientId).toBe(selfId);
    // Migration writes are local-only: no sync ops.
    expect(s2.pendingOps()).toBe(0);
  });

  it('protects the self client and fills a missing task client on create', async () => {
    const s = makeStore();
    await s.init(adapter());
    const selfId = s.selfClientId();
    expect(() => s.remove('client', selfId)).toThrow();
    s.update('client', selfId, { archivedAt: '2026-11-01T00:00:00.000Z', name: 'Me' });
    expect(s.get('client', selfId)!.archivedAt).toBeNull();
    const c = s.create('client', { name: 'Acme', kind: 'group', defaultCurrency: 'USD' });
    const p = s.create('project', { ...projectDefaults('freelance'), name: 'P', clientId: c.id });
    const p2 = s.create('project', { ...projectDefaults('freelance'), name: 'P2' });
    expect(s.create('task', { ...taskDefaults(p.id), title: 'a' }).clientId).toBe(c.id);
    expect(s.create('task', { ...taskDefaults(p2.id), title: 'b' }).clientId).toBe(selfId);
    const t = s.create('task', { ...taskDefaults(p2.id, c.id), title: 'c' });
    expect(t.clientId).toBe(c.id);
    expect(() => s.update('task', t.id, { clientId: null })).toThrow();
  });
});
