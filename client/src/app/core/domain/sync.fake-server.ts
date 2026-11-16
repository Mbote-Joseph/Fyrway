/**
 * In-memory implementation of the Fyrway sync protocol v1 server plus a
 * simulated client device built on the pure engine in `sync.ts`.
 *
 * Used by unit tests (replay/convergence) and usable by UI/e2e tests as a
 * deterministic stand-in for the Django sync API. Not shipped logic.
 */
import type { EntityType, ISODateTime, OutboxOp, PullRecord, PushResult, SyncConflict, UUID } from '../model/types';
import {
  applyPull,
  applyPushResults,
  dropRecordOps,
  markConflict,
  enqueueOp,
  markInflight,
  markNetworkFailure,
  recordKey,
  resolveConflict,
  selectOpsToPush,
  type LocalRecordState,
  type RecordKey,
} from './sync';

export interface PushOpWire {
  opId: UUID;
  entity: EntityType;
  id: UUID;
  baseVersion: number;
  data: unknown;
  deleted: boolean;
}

export interface PushRequest {
  deviceId: UUID;
  workspaceId: UUID;
  ops: PushOpWire[];
}

export interface PushResponse {
  results: PushResult[];
  cursor: number;
}

export interface PullResponse {
  records: PullRecord[];
  cursor: number;
  more: boolean;
}

export class NetworkError extends Error {
  constructor(message = 'network unavailable') {
    super(message);
    this.name = 'NetworkError';
  }
}

interface ServerRecord {
  entity: EntityType;
  id: UUID;
  workspaceId: UUID;
  version: number;
  deleted: boolean;
  data: unknown;
  seq: number;
}

export type EntityValidator = (data: Record<string, unknown>, server: FakeSyncServer) => string | null;

export interface FaultPlan {
  /** Throw before processing the next N pushes (request lost). */
  failRequests?: number;
  /** Process the next N pushes but throw instead of answering (response lost). */
  dropResponses?: number;
  /** Throw on the next N pulls. */
  failPulls?: number;
}

const defaultValidators: Partial<Record<EntityType, EntityValidator>> = {
  project: (d) => (d['type'] === 'personal' && d['billingEnabled'] === true ? 'personal projects cannot enable billing' : null),
  invoice: (d) => (d['status'] !== undefined && d['status'] !== 'draft' ? 'invoices can only be issued through the command endpoint' : null),
  payment: () => 'payments are recorded through the command endpoint',
};

export class FakeSyncServer {
  readonly records = new Map<RecordKey, ServerRecord>();
  readonly applied = new Map<UUID, PushResult>();
  readonly workspaces = new Set<UUID>();
  seq = 0;
  faults: FaultPlan = {};
  pushCount = 0;
  validators: Partial<Record<EntityType, EntityValidator>>;

  constructor(opts: { workspaces?: UUID[]; validators?: Partial<Record<EntityType, EntityValidator>> } = {}) {
    for (const w of opts.workspaces ?? []) this.workspaces.add(w);
    this.validators = { ...defaultValidators, ...(opts.validators ?? {}) };
  }

  push(req: PushRequest): PushResponse {
    this.pushCount++;
    if (this.faults.failRequests) {
      this.faults.failRequests--;
      throw new NetworkError('request failed');
    }
    const results = req.ops.map((op) => this.applyOp(req.workspaceId, op));
    if (this.faults.dropResponses) {
      this.faults.dropResponses--;
      throw new NetworkError('response lost');
    }
    return { results, cursor: this.seq };
  }

  private applyOp(workspaceId: UUID, op: PushOpWire): PushResult {
    const prior = this.applied.get(op.opId);
    if (prior) return { ...prior, status: 'duplicate' };
    const reject = (error: string): PushResult => {
      const r: PushResult = { opId: op.opId, status: 'rejected', error };
      this.applied.set(op.opId, r);
      return r;
    };
    if (this.workspaces.size && !this.workspaces.has(workspaceId)) return reject('workspace not accessible');
    const data = op.data as Record<string, unknown> | null;
    if (!op.deleted || data) {
      if (!data || typeof data !== 'object') return reject('data required');
      if (data['id'] !== op.id) return reject('data.id must equal id');
      if (data['workspaceId'] !== workspaceId) return reject('data.workspaceId must equal workspaceId');
      const v = op.deleted ? null : this.validators[op.entity]?.(data, this);
      if (v) return reject(v);
    }
    const k = recordKey(op.entity, op.id);
    const cur = this.records.get(k);
    if (cur && cur.workspaceId !== workspaceId) return reject('record belongs to another workspace');
    if ((cur && op.baseVersion !== cur.version) || (!cur && op.baseVersion !== 0)) {
      // Conflicts are not stored as applied: the client may retry after resolving.
      return {
        opId: op.opId,
        status: 'conflict',
        server: cur ? { data: cur.data, version: cur.version, deleted: cur.deleted } : null,
      };
    }
    const version = (cur?.version ?? 0) + 1;
    const rec: ServerRecord = {
      entity: op.entity,
      id: op.id,
      workspaceId,
      version,
      deleted: op.deleted,
      data: data ? { ...data, version } : null,
      seq: ++this.seq,
    };
    this.records.set(k, rec);
    const result: PushResult = { opId: op.opId, status: 'applied', version };
    this.applied.set(op.opId, result);
    return result;
  }

  pull(q: { workspaceId: UUID; cursor: number; limit?: number }): PullResponse {
    if (this.faults.failPulls) {
      this.faults.failPulls--;
      throw new NetworkError('pull failed');
    }
    const limit = q.limit ?? 500;
    const all = [...this.records.values()]
      .filter((r) => r.workspaceId === q.workspaceId && r.seq > q.cursor)
      .sort((a, b) => a.seq - b.seq);
    const page = all.slice(0, limit);
    return {
      records: page.map((r) => ({ ...r, data: structuredClone(r.data) })),
      cursor: page.at(-1)?.seq ?? q.cursor,
      more: all.length > page.length,
    };
  }

  /** Snapshot of live state for convergence assertions. */
  snapshot(workspaceId: UUID): Map<RecordKey, { version: number; deleted: boolean; data: unknown }> {
    const m = new Map<RecordKey, { version: number; deleted: boolean; data: unknown }>();
    for (const [k, r] of this.records) if (r.workspaceId === workspaceId) m.set(k, { version: r.version, deleted: r.deleted, data: r.data });
    return m;
  }
}

/** A simulated client device using the pure engine (records + outbox + cursor). */
export class SyncSimDevice {
  records = new Map<RecordKey, LocalRecordState & { entity: EntityType; id: UUID }>();
  outbox: OutboxOp[] = [];
  conflicts = new Map<RecordKey, SyncConflict>();
  cursor = 0;
  lastError: string | null = null;
  private clock = 0;

  constructor(
    readonly deviceId: UUID,
    readonly workspaceId: UUID,
    private readonly newId: () => UUID,
  ) {}

  private now(): ISODateTime {
    return new Date(Date.UTC(2026, 10, 16) + ++this.clock * 1000).toISOString();
  }

  write(entity: EntityType, id: UUID, fields: Record<string, unknown>): void {
    const k = recordKey(entity, id);
    const cur = this.records.get(k);
    const data = { ...((cur?.data as object | null) ?? {}), ...fields, id, workspaceId: this.workspaceId, updatedAt: this.now(), deletedAt: null };
    this.records.set(k, { entity, id, version: cur?.version ?? 0, data, deleted: false });
    this.outbox = enqueueOp(this.outbox, {
      opId: this.newId(),
      entity,
      id,
      workspaceId: this.workspaceId,
      baseVersion: cur?.version ?? 0,
      data,
      deleted: false,
      createdAt: this.now(),
    });
  }

  remove(entity: EntityType, id: UUID): void {
    const k = recordKey(entity, id);
    const cur = this.records.get(k);
    if (!cur || cur.deleted) return;
    const data = { ...((cur.data as object | null) ?? {}), deletedAt: this.now() };
    this.records.set(k, { ...cur, data, deleted: true });
    this.outbox = enqueueOp(this.outbox, {
      opId: this.newId(),
      entity,
      id,
      workspaceId: this.workspaceId,
      baseVersion: cur.version,
      data,
      deleted: true,
      createdAt: this.now(),
    });
  }

  /** One push + full pull. Returns false when the network failed. */
  sync(server: FakeSyncServer): boolean {
    const batch = selectOpsToPush(this.outbox);
    if (batch.length) {
      this.outbox = markInflight(this.outbox, batch.map((o) => o.opId));
      try {
        const res = server.push({
          deviceId: this.deviceId,
          workspaceId: this.workspaceId,
          ops: batch.map((o) => ({ opId: o.opId, entity: o.entity, id: o.id, baseVersion: o.baseVersion, data: o.data, deleted: o.deleted })),
        });
        const out = applyPushResults(this.outbox, res.results, this.records, this.now());
        this.outbox = out.outbox;
        for (const p of out.recordVersionPatches) {
          const k = recordKey(p.entity, p.id);
          const r = this.records.get(k);
          if (r && p.version > r.version) {
            const data = r.data && typeof r.data === 'object' ? { ...(r.data as object), version: p.version } : r.data;
            this.records.set(k, { ...r, version: p.version, data });
          }
        }
        for (const c of out.conflicts) this.conflicts.set(recordKey(c.entity, c.id), c);
      } catch (e) {
        this.outbox = markNetworkFailure(this.outbox, batch.map((o) => o.opId), (e as Error).message);
        this.lastError = (e as Error).message;
        return false;
      }
    }
    for (;;) {
      let page: PullResponse;
      try {
        page = server.pull({ workspaceId: this.workspaceId, cursor: this.cursor });
      } catch (e) {
        this.lastError = (e as Error).message;
        return false;
      }
      const out = applyPull({ local: this.records, pending: this.outbox, pulled: page.records, now: this.now() });
      for (const u of [...out.upserts, ...out.deletes]) {
        this.records.set(recordKey(u.entity, u.id), { entity: u.entity, id: u.id, version: u.version, data: u.data, deleted: out.deletes.includes(u) });
      }
      const drop = new Set(out.droppedOpIds);
      this.outbox = markConflict(this.outbox.filter((o) => !drop.has(o.opId)), out.conflictOpIds);
      for (const k of out.clearedConflicts) this.conflicts.delete(k);
      for (const c of out.conflicts) this.conflicts.set(recordKey(c.entity, c.id), c);
      this.cursor = page.cursor;
      if (!page.more) break;
    }
    this.lastError = null;
    return true;
  }

  resolve(key: RecordKey, choice: 'mine' | 'theirs'): void {
    const c = this.conflicts.get(key);
    if (!c) return;
    const cur = this.records.get(key);
    const local = cur ? (cur.deleted && !cur.data ? null : cur.data) : c.local;
    const r = resolveConflict({ ...c, local }, choice, { newOpId: this.newId, now: this.now(), workspaceId: this.workspaceId });
    this.records.set(key, { entity: c.entity, id: c.id, version: r.record.version, data: r.record.data, deleted: r.record.deleted });
    this.outbox = dropRecordOps(this.outbox, c.entity, c.id);
    if (r.op) this.outbox = [...this.outbox, r.op];
    this.conflicts.delete(key);
  }

  snapshot(): Map<RecordKey, { version: number; deleted: boolean; data: unknown }> {
    const m = new Map<RecordKey, { version: number; deleted: boolean; data: unknown }>();
    for (const [k, r] of this.records) m.set(k, { version: r.version, deleted: r.deleted, data: r.data });
    return m;
  }
}
