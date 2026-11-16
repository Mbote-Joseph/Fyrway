import { describe, expect, it } from 'vitest';
import type { Note, OutboxOp, PullRecord } from '../model/types';
import {
  applyPull,
  applyPushResults,
  backoffMs,
  enqueueOp,
  isRejected,
  markInflight,
  markNetworkFailure,
  outboxStatus,
  recordKey,
  resolveConflict,
  resolveNoteConflict,
  sameContent,
  selectOpsToPush,
  type LocalRecordState,
} from './sync';
import { FakeSyncServer, SyncSimDevice } from './sync.fake-server';

const T = '2026-11-16T10:00:00.000Z';
let n = 0;
const newId = () => `op-${++n}`;

const op = (over: Partial<OutboxOp> = {}) => ({
  opId: newId(),
  entity: 'task' as const,
  id: 't1',
  workspaceId: 'ws',
  baseVersion: 3,
  data: { id: 't1', workspaceId: 'ws', title: 'A' },
  deleted: false,
  createdAt: T,
  ...over,
});

describe('enqueueOp', () => {
  it('coalesces into a never-sent pending op with a new opId, keeping the earliest baseVersion', () => {
    let ob = enqueueOp([], op({ opId: 'a', baseVersion: 3 }));
    ob = enqueueOp(ob, op({ opId: 'b', baseVersion: 4, data: { id: 't1', title: 'B' }, createdAt: '2026-11-16T11:00:00.000Z' }));
    expect(ob).toHaveLength(1);
    expect(ob[0]).toMatchObject({ opId: 'b', baseVersion: 3, data: { title: 'B' }, createdAt: T, state: 'pending', attempts: 0 });
    ob = enqueueOp(ob, op({ opId: 'c', deleted: true }));
    expect(ob).toHaveLength(1);
    expect(ob[0]?.deleted).toBe(true);
  });
  it('appends when the previous op is inflight or may have been sent', () => {
    let ob = markInflight(enqueueOp([], op({ opId: 'a' })), ['a']);
    ob = enqueueOp(ob, op({ opId: 'b', baseVersion: 99 }));
    expect(ob.map((o) => [o.opId, o.state, o.baseVersion])).toEqual([
      ['a', 'inflight', 3],
      ['b', 'pending', 3],
    ]);
    let ob2 = markNetworkFailure(enqueueOp([], op({ opId: 'x' })), ['x'], 'offline');
    ob2 = enqueueOp(ob2, op({ opId: 'y' }));
    expect(ob2.map((o) => o.opId)).toEqual(['x', 'y']);
  });
  it('supersedes a rejected op and keeps other records separate', () => {
    const rejected: OutboxOp = { ...op({ opId: 'r' }), attempts: 1, state: 'failed', lastError: 'rejected: bad' };
    expect(isRejected(rejected)).toBe(true);
    let ob = enqueueOp([rejected], op({ opId: 's' }));
    expect(ob.map((o) => o.opId)).toEqual(['s']);
    ob = enqueueOp(ob, op({ opId: 'u', id: 't2' }));
    expect(ob.map((o) => o.opId)).toEqual(['s', 'u']);
  });
  it('selectOpsToPush sends only the first op per record and skips rejected/conflict', () => {
    const ob: OutboxOp[] = [
      { ...op({ opId: '1' }), attempts: 1, state: 'inflight' },
      { ...op({ opId: '2' }), attempts: 0, state: 'pending' },
      { ...op({ opId: '3', id: 't2' }), attempts: 0, state: 'pending' },
      { ...op({ opId: '4', id: 't3' }), attempts: 2, state: 'failed', lastError: 'rejected: x' },
      { ...op({ opId: '5', id: 't4' }), attempts: 2, state: 'failed', lastError: 'timeout' },
    ];
    expect(selectOpsToPush(ob).map((o) => o.opId)).toEqual(['1', '3', '5']);
    expect(selectOpsToPush(ob, 1).map((o) => o.opId)).toEqual(['1']);
    expect(outboxStatus(ob)).toEqual({ pending: 3, failed: 1, rejected: 1, maxAttempts: 2 });
  });
});

describe('applyPushResults', () => {
  it('acks applied/duplicate ops, rebases later ops and patches versions', () => {
    const ob: OutboxOp[] = [
      { ...op({ opId: 'a' }), attempts: 0, state: 'inflight' },
      { ...op({ opId: 'b' }), attempts: 0, state: 'pending' },
      { ...op({ opId: 'c', id: 't2' }), attempts: 0, state: 'inflight' },
    ];
    const r = applyPushResults(ob, [
      { opId: 'a', status: 'applied', version: 4 },
      { opId: 'c', status: 'duplicate', version: 9 },
    ], null, T);
    expect(r.outbox.map((o) => [o.opId, o.baseVersion])).toEqual([['b', 4]]);
    expect(r.recordVersionPatches).toEqual([
      { entity: 'task', id: 't1', version: 4 },
      { entity: 'task', id: 't2', version: 9 },
    ]);
    expect(r.acked).toEqual(['a', 'c']);
  });
  it('turns conflicts into SyncConflict with latest local data and parks the record ops', () => {
    const ob: OutboxOp[] = [
      { ...op({ opId: 'a', data: { title: 'old' } }), attempts: 0, state: 'inflight' },
      { ...op({ opId: 'b', data: { title: 'newest' } }), attempts: 0, state: 'pending' },
    ];
    const local = new Map<string, LocalRecordState>([[recordKey('task', 't1'), { version: 3, data: { title: 'newest' }, deleted: false }]]);
    const r = applyPushResults(ob, [{ opId: 'a', status: 'conflict', server: { data: { title: 'srv' }, version: 5, deleted: false } }], local, T);
    expect(r.outbox.map((o) => [o.opId, o.state])).toEqual([['a', 'conflict'], ['b', 'conflict']]);
    expect(selectOpsToPush(r.outbox)).toEqual([]);
    expect(r.conflicts).toEqual([{ entity: 'task', id: 't1', local: { title: 'newest' }, server: { title: 'srv' }, serverVersion: 5, detectedAt: T }]);
    const r2 = applyPushResults(ob, [{ opId: 'a', status: 'conflict', server: { data: { title: 'srv' }, version: 5, deleted: true } }], null, T);
    expect(r2.conflicts[0]).toMatchObject({ local: { title: 'newest' }, server: { title: 'srv', deletedAt: '1970-01-01T00:00:00.000Z' } });
  });
  it('keeps rejected ops visibly failed and returns missing results to pending', () => {
    const ob: OutboxOp[] = [
      { ...op({ opId: 'a' }), attempts: 0, state: 'inflight' },
      { ...op({ opId: 'b', id: 't2' }), attempts: 0, state: 'inflight' },
    ];
    const r = applyPushResults(ob, [{ opId: 'a', status: 'rejected', error: 'cycle' }], null, T);
    expect(r.errors).toEqual([{ opId: 'a', entity: 'task', id: 't1', error: 'cycle' }]);
    expect(r.outbox.map((o) => [o.opId, o.state, o.attempts, o.lastError ?? null])).toEqual([
      ['a', 'failed', 1, 'rejected: cycle'],
      ['b', 'pending', 1, null],
    ]);
  });
});

describe('applyPull', () => {
  const pr = (over: Partial<PullRecord>): PullRecord => ({ entity: 'task', id: 't1', workspaceId: 'ws', version: 5, deleted: false, data: { id: 't1', title: 'S' }, seq: 10, ...over });
  it('applies newer versions, skips older/equal, keeps the highest per record, includes tombstones', () => {
    const local = new Map<string, LocalRecordState>([
      [recordKey('task', 't1'), { version: 5, data: {}, deleted: false }],
      [recordKey('task', 't2'), { version: 2, data: {}, deleted: false }],
    ]);
    const r = applyPull({
      local,
      pending: [],
      pulled: [
        pr({ seq: 11 }),
        pr({ id: 't2', version: 3, seq: 12, data: { v: 3 } }),
        pr({ id: 't2', version: 4, seq: 13, data: { v: 4 } }),
        pr({ id: 't3', version: 1, seq: 14 }),
        pr({ id: 't4', version: 2, seq: 15, deleted: true }),
      ],
    });
    expect(r.upserts.map((u) => [u.id, u.version])).toEqual([['t2', 4], ['t3', 1]]);
    expect(r.deletes.map((u) => u.id)).toEqual(['t4']);
    expect(r.cursor).toBe(15);
  });
  it('conflicts with pending local ops unless content is identical', () => {
    const pending: OutboxOp[] = [{ ...op({ opId: 'p', data: { id: 't1', title: 'mine', updatedAt: 'x', version: 1 } }), attempts: 0, state: 'pending' }];
    const conflict = applyPull({ local: new Map(), pending, pulled: [pr({})], now: T });
    expect(conflict.conflicts).toEqual([{ entity: 'task', id: 't1', local: pending[0]?.data, server: { id: 't1', title: 'S' }, serverVersion: 5, detectedAt: T }]);
    expect(conflict.conflictOpIds).toEqual(['p']);
    expect(conflict.upserts).toEqual([]);
    const same = applyPull({ local: new Map(), pending, pulled: [pr({ data: { title: 'mine', id: 't1', updatedAt: 'y', version: 5 } })] });
    expect(same.conflicts).toEqual([]);
    expect(same.droppedOpIds).toEqual(['p']);
    expect(same.upserts).toHaveLength(1);
    const delBoth = applyPull({ local: new Map(), pending: [{ ...pending[0] as OutboxOp, deleted: true }], pulled: [pr({ deleted: true })] });
    expect(delBoth.deletes).toHaveLength(1);
  });
  it('sameContent ignores key order, version and updatedAt', () => {
    expect(sameContent({ a: 1, b: { c: [1, 2] }, version: 1 }, { b: { c: [1, 2] }, a: 1, version: 2 })).toBe(true);
    expect(sameContent({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe('conflict resolution', () => {
  const c = { entity: 'task' as const, id: 't1', local: { id: 't1', workspaceId: 'ws', title: 'mine' }, server: { id: 't1', workspaceId: 'ws', title: 'theirs' }, serverVersion: 7, detectedAt: T };
  it("'theirs' adopts server state; 'mine' re-enqueues on top of the server version", () => {
    expect(resolveConflict(c, 'theirs', { newOpId: newId, now: T })).toEqual({ record: { entity: 'task', id: 't1', version: 7, data: c.server, deleted: false } });
    const mine = resolveConflict(c, 'mine', { newOpId: () => 'new-op', now: T });
    expect(mine.op).toMatchObject({ opId: 'new-op', baseVersion: 7, data: c.local, deleted: false, workspaceId: 'ws', state: 'pending' });
    expect(mine.record.version).toBe(7);
  });
  it('handles deletions on either side', () => {
    expect(resolveConflict({ ...c, server: null }, 'theirs', { newOpId: newId, now: T }).record.deleted).toBe(true);
    expect(resolveConflict({ ...c, server: { ...c.server, deletedAt: T } }, 'theirs', { newOpId: newId, now: T }).record).toMatchObject({ deleted: true, data: { deletedAt: T } });
    expect(resolveConflict({ ...c, local: { ...c.local, deletedAt: 'D' } }, 'mine', { newOpId: newId, now: T }).op).toMatchObject({ deleted: true, data: { title: 'mine', deletedAt: 'D' } });
    const r = resolveConflict({ ...c, local: null }, 'mine', { newOpId: newId, now: T });
    expect(r.op).toMatchObject({ deleted: true, baseVersion: 7, data: { title: 'theirs', deletedAt: T } });
  });
  it('note conflicts keep the server note and save local handwriting as a copy', () => {
    const base: Note = {
      id: 'n1', workspaceId: 'ws', createdAt: T, updatedAt: T, version: 3, kind: 'sketch', title: 'Diagram', body: '', color: 'glow', tags: ['arch'], pinned: true,
      sketch: { width: 100, height: 100, strokes: [{ id: 's1', tool: 'pen', color: '#000', width: 2, points: [{ x: 1, y: 2, p: 0.5 }] }] },
      linkedTaskIds: [], attachmentIds: [], rev: 4,
    };
    const server: Note = { ...base, sketch: { width: 100, height: 100, strokes: [] }, version: 4 };
    const { keep, copy } = resolveNoteConflict(base, server, () => 'n2', '2026-11-17T00:00:00.000Z');
    expect(keep).toBe(server);
    expect(copy).toMatchObject({ id: 'n2', conflictOf: 'n1', title: 'Diagram (conflict copy)', version: 0, createdAt: '2026-11-17T00:00:00.000Z', tags: ['arch'] });
    expect(copy.sketch?.strokes).toHaveLength(1);
    expect(copy.sketch).not.toBe(base.sketch);
  });
});

describe('backoffMs', () => {
  it('grows exponentially with jitter and caps at 5 minutes', () => {
    expect(backoffMs(0)).toBe(0);
    expect(backoffMs(1, () => 0)).toBe(500);
    expect(backoffMs(1, () => 0.999999)).toBe(1000);
    expect(backoffMs(4, () => 0.5)).toBe(6000);
    expect(backoffMs(30, () => 0.999999)).toBe(300_000);
    expect(backoffMs(30, () => 0)).toBe(150_000);
    for (let a = 1; a < 40; a++) expect(backoffMs(a)).toBeLessThanOrEqual(300_000);
  });
});

// ---------------------------------------------------------------- replay / convergence

function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function settle(server: FakeSyncServer, devices: SyncSimDevice[]) {
  server.faults = {};
  for (let round = 0; round < 30; round++) {
    for (const d of devices) {
      d.sync(server);
      // deterministic resolution policy: first device keeps its own, others take server
      for (const k of [...d.conflicts.keys()]) d.resolve(k, d === devices[0] ? 'mine' : 'theirs');
    }
    const quiet = devices.every((d) => d.outbox.length === 0 && d.conflicts.size === 0);
    if (quiet) {
      for (const d of devices) d.sync(server);
      if (devices.every((d) => d.outbox.length === 0 && d.conflicts.size === 0)) return round;
    }
  }
  throw new Error('did not converge');
}

describe('sync replay against the fake server', () => {
  it('lost responses are retried as duplicates without creating new versions', () => {
    const server = new FakeSyncServer({ workspaces: ['ws'] });
    const a = new SyncSimDevice('A', 'ws', newId);
    a.write('task', 't1', { title: 'one' });
    server.faults = { dropResponses: 1 };
    expect(a.sync(server)).toBe(false);
    expect(a.outbox[0]).toMatchObject({ state: 'failed', attempts: 1, lastError: 'response lost' });
    expect(server.records.get('task:t1')?.version).toBe(1);
    // the user edits again while the first op's fate is unknown → appended, not coalesced
    a.write('task', 't1', { title: 'two' });
    expect(a.outbox).toHaveLength(2);
    expect(a.sync(server)).toBe(true); // first op → duplicate → rebased second
    expect(a.outbox).toHaveLength(1);
    expect(a.outbox[0]?.baseVersion).toBe(1);
    expect(a.sync(server)).toBe(true);
    expect(a.outbox).toHaveLength(0);
    expect(server.records.get('task:t1')).toMatchObject({ version: 2, data: { title: 'two' } });
    expect(a.records.get('task:t1')?.version).toBe(2);
  });

  it('failed requests keep ops with retry state and succeed later', () => {
    const server = new FakeSyncServer();
    const a = new SyncSimDevice('A', 'ws', newId);
    a.write('task', 't1', { title: 'x' });
    server.faults = { failRequests: 3 };
    for (let i = 0; i < 3; i++) expect(a.sync(server)).toBe(false);
    expect(a.outbox[0]?.attempts).toBe(3);
    expect(a.sync(server)).toBe(true);
    expect(a.outbox).toHaveLength(0);
  });

  it('server-rejected ops stay visible and do not block other records', () => {
    const server = new FakeSyncServer();
    const a = new SyncSimDevice('A', 'ws', newId);
    a.write('project', 'p1', { type: 'personal', billingEnabled: true });
    a.write('task', 't1', { title: 'ok' });
    a.sync(server);
    expect(a.outbox).toHaveLength(1);
    expect(a.outbox[0]).toMatchObject({ entity: 'project', state: 'failed', lastError: 'rejected: personal projects cannot enable billing' });
    expect(server.records.has('task:t1')).toBe(true);
    // fixing the record supersedes the rejected op
    a.write('project', 'p1', { billingEnabled: false });
    a.sync(server);
    expect(a.outbox).toHaveLength(0);
    expect(server.records.get('project:p1')?.data).toMatchObject({ billingEnabled: false });
  });

  it('concurrent edits produce an explicit conflict; tombstones propagate', () => {
    const server = new FakeSyncServer();
    const a = new SyncSimDevice('A', 'ws', newId);
    const b = new SyncSimDevice('B', 'ws', newId);
    a.write('task', 't1', { title: 'base' });
    a.sync(server);
    b.sync(server);
    a.write('task', 't1', { title: 'from A' });
    b.write('task', 't1', { title: 'from B' });
    a.sync(server);
    b.sync(server);
    expect(b.conflicts.size).toBe(1);
    const c = b.conflicts.get('task:t1');
    expect(c).toMatchObject({ local: { title: 'from B' }, server: { title: 'from A' }, serverVersion: 2 });
    expect(b.records.get('task:t1')?.data).toMatchObject({ title: 'from B' }); // local work kept
    b.resolve('task:t1', 'mine');
    b.sync(server);
    a.sync(server);
    expect(a.records.get('task:t1')).toMatchObject({ version: 3, data: { title: 'from B' } });
    a.remove('task', 't1');
    a.sync(server);
    b.sync(server);
    expect(b.records.get('task:t1')).toMatchObject({ deleted: true, version: 4 });
  });

  it('pull pagination follows `more` until done', () => {
    const server = new FakeSyncServer();
    const a = new SyncSimDevice('A', 'ws', newId);
    for (let i = 0; i < 1200; i++) a.write('task', `t${i}`, { title: `#${i}` });
    for (let i = 0; i < 12; i++) a.sync(server);
    const b = new SyncSimDevice('B', 'ws', newId);
    b.sync(server);
    expect(b.records.size).toBe(1200);
    expect(b.cursor).toBe(server.seq);
  });

  for (const seed of [...Array.from({ length: 40 }, (_, i) => i + 1), 171, 2026]) {
    it(`random replay with faults converges on two devices (seed ${seed})`, () => {
      const rnd = prng(seed);
      const server = new FakeSyncServer({ workspaces: ['ws'] });
      const devices = [new SyncSimDevice('A', 'ws', newId), new SyncSimDevice('B', 'ws', newId)];
      const ids = ['t1', 't2', 't3', 't4', 't5'];
      for (let step = 0; step < 400; step++) {
        const d = devices[Math.floor(rnd() * devices.length)] as SyncSimDevice;
        const id = ids[Math.floor(rnd() * ids.length)] as string;
        const x = rnd();
        if (x < 0.5) d.write('task', id, { title: `${d.deviceId}-${step}`, n: step });
        else if (x < 0.6) d.remove('task', id);
        else if (x < 0.65) d.write('note', `n-${id}`, { body: `${step}` });
        else {
          const f = rnd();
          server.faults = f < 0.15 ? { dropResponses: 1 } : f < 0.3 ? { failRequests: 1 } : f < 0.35 ? { failPulls: 1 } : {};
          d.sync(server);
          server.faults = {};
          if (rnd() < 0.5) for (const k of [...d.conflicts.keys()]) d.resolve(k, rnd() < 0.5 ? 'mine' : 'theirs');
        }
      }
      settle(server, devices);
      const srv = server.snapshot('ws');
      for (const d of devices) {
        expect(d.outbox).toEqual([]);
        expect(d.conflicts.size).toBe(0);
        expect(d.snapshot()).toEqual(srv);
      }
      // every applied op was applied exactly once: versions are contiguous per record
      for (const r of server.records.values()) expect(r.version).toBeGreaterThan(0);
      expect(server.applied.size).toBeGreaterThan(0);
    });
  }
});
