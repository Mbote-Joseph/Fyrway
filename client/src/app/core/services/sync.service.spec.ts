import '@angular/compiler';
import { Injector } from '@angular/core';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { PLATFORM, type PlatformBridge } from '../platform/platform';
import { MemoryImageStore, SqlJsAdapter } from '../data/sqljs-adapter';
import { StoreService } from '../data/store.service';
import { projectDefaults, taskDefaults } from '../data/defaults';
import { newId } from '../data/ids';
import { FakeSyncServer } from '../domain/sync.fake-server';
import type { Note } from '../model/types';
import { SyncEngine, UPLOAD_ORDER, type SyncTransport } from './sync.service';

async function makeStore() {
  const injector = Injector.create({ providers: [{ provide: PLATFORM, useValue: {} as PlatformBridge }, { provide: StoreService }] });
  const store = injector.get(StoreService);
  await store.init(new SqlJsAdapter(() => initSqlJs(), new MemoryImageStore()));
  return store;
}

function transport(server: FakeSyncServer): SyncTransport & { pushes: number } {
  const t = {
    pushes: 0,
    async push(req: Parameters<FakeSyncServer['push']>[0]) {
      t.pushes++;
      return structuredClone(server.push(structuredClone(req)));
    },
    async pull(q: { workspaceId: string; cursor: number; limit?: number }) {
      return server.pull(q);
    },
  };
  return t;
}

/** Device A with a synced workspace and a project; device B empty (will pull). */
async function setup() {
  const server = new FakeSyncServer();
  const a = await makeStore();
  const wsId = a.activeWorkspaceId();
  a.update('workspace', wsId, { mode: 'synced' });
  const project = a.create('project', { ...projectDefaults('side'), name: 'Garden app' });
  const b = await makeStore();
  const ea = new SyncEngine(a, transport(server), async () => 'device-a');
  const tb = transport(server);
  const eb = new SyncEngine(b, tb, async () => 'device-b');
  await a.flush();
  return { server, a, b, ea, eb, tb, wsId, project };
}

describe('SyncEngine', () => {
  it('pushes pending ops, records server versions and empties the outbox', async () => {
    const { a, ea, wsId, project, server } = await setup();
    await ea.pushAll(wsId);
    expect(await ea.outbox(wsId)).toEqual([]);
    expect(a.get('project', project.id)?.version).toBe(1);
    expect(server.records.size).toBe(3); // workspace, project, created event
  });

  it('a second device pulls the workspace and converges', async () => {
    const { a, b, ea, eb, wsId, project } = await setup();
    const task = a.create('task', { ...taskDefaults(project.id), title: 'Sketch layout' });
    await a.flush();
    await ea.pushAll(wsId);
    expect(await eb.pullAll(wsId)).toBeGreaterThan(0);
    expect(b.get('task', task.id)?.title).toBe('Sketch layout');
    expect(b.get('workspace', wsId)?.mode).toBe('synced');
    // B edits; A pulls the edit.
    b.update('task', task.id, { title: 'Sketch layout v2' });
    await b.flush();
    await eb.pushAll(wsId);
    await ea.pullAll(wsId);
    expect(a.get('task', task.id)?.title).toBe('Sketch layout v2');
    expect(a.get('task', task.id)?.version).toBe(b.get('task', task.id)?.version);
  });

  it('keeps ops with retry state on network failure and succeeds later', async () => {
    const { ea, wsId, server, a } = await setup();
    server.faults.failRequests = 1;
    await expect(ea.pushAll(wsId)).rejects.toThrow('request failed');
    const failed = await ea.outbox(wsId);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((o) => o.state === 'failed' && o.attempts === 1 && o.lastError === 'request failed')).toBe(true);
    await ea.pushAll(wsId);
    expect(await ea.outbox(wsId)).toEqual([]);
    expect(a.get('workspace', wsId)?.version).toBe(1);
  });

  it('a lost response followed by a retry does not duplicate or self-conflict', async () => {
    const { ea, wsId, server, project, a } = await setup();
    server.faults.dropResponses = 1;
    await expect(ea.pushAll(wsId)).rejects.toThrow('response lost');
    const before = server.seq;
    await ea.pushAll(wsId);
    expect(server.seq).toBe(before); // duplicates are not re-applied
    expect(await ea.conflicts()).toEqual([]);
    expect(a.get('project', project.id)?.version).toBe(1);
    // Edited after the lost response: the store replaced the failed op; still no conflict.
    server.faults.dropResponses = 1;
    a.update('project', project.id, { name: 'Garden app 2' });
    await a.flush();
    await expect(ea.pushAll(wsId)).rejects.toThrow();
    a.update('project', project.id, { name: 'Garden app 3' });
    await a.flush();
    await ea.pushAll(wsId);
    await ea.pushAll(wsId);
    expect(await ea.conflicts()).toEqual([]);
    expect((server.snapshot(wsId).get(`project:${project.id}`)?.data as { name: string }).name).toBe('Garden app 3');
  });

  it('surfaces concurrent edits as a conflict and resolves with "keep mine"', async () => {
    const { a, b, ea, eb, wsId, project, server } = await setup();
    await ea.pushAll(wsId);
    await eb.pullAll(wsId);
    a.update('project', project.id, { name: 'From A' });
    b.update('project', project.id, { name: 'From B' });
    await a.flush();
    await b.flush();
    await ea.pushAll(wsId);
    await eb.pushAll(wsId);
    const [c] = await eb.conflicts();
    expect(c?.entity).toBe('project');
    expect((c?.server as { name: string }).name).toBe('From A');
    expect((await eb.outbox(wsId)).filter((o) => o.id === project.id).every((o) => o.state === 'conflict')).toBe(true);
    expect(b.pendingOps()).toBe(0); // conflict ops are not counted as unsynced
    await eb.resolve(c!, 'mine');
    await eb.pushAll(wsId);
    expect(await eb.conflicts()).toEqual([]);
    expect((server.snapshot(wsId).get(`project:${project.id}`)?.data as { name: string }).name).toBe('From B');
    await ea.pullAll(wsId);
    expect(a.get('project', project.id)?.name).toBe('From B');
  });

  it('"use server" adopts the server copy', async () => {
    const { a, b, ea, eb, wsId, project } = await setup();
    await ea.pushAll(wsId);
    await eb.pullAll(wsId);
    a.update('project', project.id, { name: 'From A' });
    b.update('project', project.id, { name: 'From B' });
    await a.flush();
    await b.flush();
    await ea.pushAll(wsId);
    await eb.pullAll(wsId); // conflict detected on pull this time
    const [c] = await eb.conflicts();
    expect(c).toBeDefined();
    await eb.resolve(c!, 'theirs');
    expect(b.get('project', project.id)?.name).toBe('From A');
    expect(await eb.outbox(wsId)).toEqual([]);
  });

  it('note conflicts keep both versions', async () => {
    const { a, b, ea, eb, wsId, project } = await setup();
    const note = a.create('note', {
      projectId: project.id, kind: 'sketch', title: 'Plan', body: '', color: 'glow', tags: [], pinned: false,
      linkedTaskIds: [], attachmentIds: [], rev: 1, sketch: { width: 10, height: 10, strokes: [] },
    } as Omit<Note, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt' | 'version'>);
    await a.flush();
    await ea.pushAll(wsId);
    await eb.pullAll(wsId);
    a.update('note', note.id, { title: 'Plan A' });
    b.update('note', note.id, { title: 'Plan B' });
    await a.flush();
    await b.flush();
    await ea.pushAll(wsId);
    await eb.pushAll(wsId);
    const [c] = await eb.conflicts();
    await eb.resolve(c!, 'mine');
    const notes = b.snapshot('note', false).filter((n) => n.workspaceId === wsId);
    expect(notes.map((n) => n.title).sort()).toEqual(['Plan A', 'Plan B (conflict copy)']);
    expect(notes.find((n) => n.conflictOf === note.id)).toBeDefined();
  });

  it('rejected ops stay visible as failed and are not retried automatically', async () => {
    const { a, ea, wsId } = await setup();
    const p = a.create('project', { ...projectDefaults('personal'), name: 'Me' });
    a.update('project', p.id, { billingEnabled: true }); // server rule rejects
    await a.flush();
    await ea.pushAll(wsId);
    const ops = await ea.outbox(wsId);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.lastError).toContain('rejected: personal projects cannot enable billing');
    expect(a.get('project', p.id)?.billingEnabled).toBe(true); // local data never dropped
  });

  it('enqueues a local workspace in dependency order when sync is enabled', async () => {
    const store = await makeStore();
    const wsId = store.activeWorkspaceId();
    const client = store.create('client', { name: 'Acme', defaultCurrency: 'USD' });
    const project = store.create('project', { ...projectDefaults('freelance'), name: 'Site', clientId: client.id });
    store.create('task', { ...taskDefaults(project.id), title: 'Build' });
    await store.flush();
    expect(store.pendingOps()).toBe(0); // local-only: nothing queued
    store.update('workspace', wsId, { mode: 'synced' });
    const engine = new SyncEngine(store, transport(new FakeSyncServer()), async () => 'd');
    const n = await engine.enqueueWorkspace(wsId);
    expect(n).toBeGreaterThanOrEqual(4);
    const order = (await engine.outbox(wsId)).map((o) => o.entity);
    const rank = (e: string) => UPLOAD_ORDER.indexOf(e as never);
    expect(order.map(rank)).toEqual([...order.map(rank)].sort((x, y) => x - y));
    expect(order[0]).toBe('workspace');
  });

  it('pages through pulls with the stored cursor', async () => {
    const { a, b, ea, eb, wsId, project } = await setup();
    for (let i = 0; i < 12; i++) a.create('task', { ...taskDefaults(project.id), title: `T${i}`, id: newId() });
    await a.flush();
    await ea.pushAll(wsId);
    const orig = eb['transport' as never] as SyncTransport;
    void orig;
    await eb.pullAll(wsId);
    expect(b.snapshot('task').filter((t) => t.workspaceId === wsId)).toHaveLength(12);
    expect(Number(await b.kvGet(`cursor:${wsId}`))).toBeGreaterThan(0);
    expect(await eb.pullAll(wsId)).toBe(0);
  });
  it('sends parents before children even when the parent was edited later', async () => {
    const server = new FakeSyncServer({
      validators: {
        task: (d, srv) => (srv.records.has(`project:${String(d['projectId'])}`) ? null : 'project does not exist in this workspace'),
      },
    });
    const store = await makeStore();
    const wsId = store.activeWorkspaceId();
    store.update('workspace', wsId, { mode: 'synced' });
    const p = store.create('project', { ...projectDefaults('side'), name: 'P' });
    store.create('task', { ...taskDefaults(p.id), title: 'T' });
    store.update('project', p.id, { name: 'P2' }); // re-queued after the task
    await store.flush();
    const sent: string[] = [];
    const t = transport(server);
    const engine = new SyncEngine(store, { push: async (r) => { sent.push(...r.ops.map((o) => o.entity)); return t.push(r); }, pull: t.pull }, async () => 'd');
    await engine.pushAll(wsId);
    expect(sent.indexOf('project')).toBeLessThan(sent.indexOf('task'));
    expect(await engine.outbox(wsId)).toEqual([]);
  });
});
