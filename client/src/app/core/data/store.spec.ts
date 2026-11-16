import '@angular/compiler';
import { Injector } from '@angular/core';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { PLATFORM, PlatformBridge } from '../platform/platform';
import { MIGRATIONS, SCHEMA_VERSION, currentSchemaVersion, migrate } from './migrations';
import { MemoryImageStore, SqlJsAdapter } from './sqljs-adapter';
import { StoreService } from './store.service';
import { taskDefaults, projectDefaults } from './defaults';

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
});
