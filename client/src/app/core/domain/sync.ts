/**
 * Pure sync engine logic for protocol v1 (docs/architecture.md → Sync protocol).
 *
 * - Outbox: one durable op per local mutation, coalesced while never sent.
 * - Only the FIRST unacknowledged op per record is pushed per round (later
 *   ops are rebased onto the acknowledged version), so chained edits never
 *   self-conflict.
 * - Conflicts are explicit; nothing local is ever silently discarded.
 */
import type {
  EntityType,
  ISODateTime,
  Note,
  OutboxOp,
  PullRecord,
  PushResult,
  SyncConflict,
  UUID,
} from '../model/types';

export type RecordKey = string;
export const recordKey = (entity: EntityType, id: UUID): RecordKey => `${entity}:${id}`;

export interface LocalRecordState {
  version: number;
  data: unknown;
  deleted: boolean;
}

export type NewOutboxOp = Pick<OutboxOp, 'opId' | 'entity' | 'id' | 'workspaceId' | 'baseVersion' | 'data' | 'deleted' | 'createdAt'>;

/**
 * Deleted records travel as tombstones: their data carries `deletedAt`.
 * In a SyncConflict, `null` or data with `deletedAt` means "deleted".
 */
export function isTombstone(data: unknown): boolean {
  return data === null || data === undefined || (typeof data === 'object' && !!(data as { deletedAt?: unknown }).deletedAt);
}

function tombstoneData(data: unknown, deleted: boolean): unknown {
  if (!deleted) return data;
  if (data && typeof data === 'object') return (data as { deletedAt?: unknown }).deletedAt ? data : { ...(data as object), deletedAt: new Date(0).toISOString() };
  return null;
}

export const REJECTED_PREFIX = 'rejected: ';

/** A rejected op failed validation on the server and will not be retried. */
export function isRejected(op: OutboxOp): boolean {
  return op.state === 'failed' && !!op.lastError?.startsWith(REJECTED_PREFIX);
}

/** True when the server may already have seen this opId. */
function maybeSent(op: OutboxOp): boolean {
  return op.state === 'inflight' || op.attempts > 0;
}

/**
 * Add a local mutation to the outbox.
 * - A pending op for the same record that was never sent is replaced (new
 *   opId, latest data/deleted, earliest baseVersion and createdAt).
 * - A rejected op is superseded the same way (the server never applied it).
 * - If the previous op may have reached the server (inflight / attempted),
 *   the new op is appended; it is rebased when the earlier op is acknowledged.
 */
export function enqueueOp(outbox: readonly OutboxOp[], op: NewOutboxOp): OutboxOp[] {
  let prevIdx = -1;
  for (let i = outbox.length - 1; i >= 0; i--) {
    const o = outbox[i] as OutboxOp;
    if (o.entity === op.entity && o.id === op.id) {
      prevIdx = i;
      break;
    }
  }
  const fresh: OutboxOp = { ...op, attempts: 0, lastError: null, state: 'pending' };
  const prev = prevIdx >= 0 ? (outbox[prevIdx] as OutboxOp) : null;
  if (prev && prev.state !== 'conflict' && (isRejected(prev) || !maybeSent(prev))) {
    const merged: OutboxOp = { ...fresh, baseVersion: prev.baseVersion, createdAt: prev.createdAt < op.createdAt ? prev.createdAt : op.createdAt };
    const out = [...outbox];
    out[prevIdx] = merged;
    return out;
  }
  if (prev) fresh.baseVersion = prev.baseVersion;
  return [...outbox, fresh];
}

/** Ops to send now: the first non-rejected, non-conflict op of each record, in order. */
export function selectOpsToPush(outbox: readonly OutboxOp[], maxBatch = 100): OutboxOp[] {
  const seen = new Set<RecordKey>();
  const out: OutboxOp[] = [];
  for (const op of outbox) {
    const k = recordKey(op.entity, op.id);
    if (seen.has(k)) continue;
    seen.add(k);
    if (op.state === 'conflict' || isRejected(op)) continue;
    out.push(op);
    if (out.length >= maxBatch) break;
  }
  return out;
}

export function markInflight(outbox: readonly OutboxOp[], opIds: readonly UUID[]): OutboxOp[] {
  const ids = new Set(opIds);
  return outbox.map((o) => (ids.has(o.opId) ? { ...o, state: 'inflight' as const } : o));
}

/** Network/transport failure: keep ops, count the attempt, show retry state. */
export function markNetworkFailure(outbox: readonly OutboxOp[], opIds: readonly UUID[], error: string): OutboxOp[] {
  const ids = new Set(opIds);
  return outbox.map((o) => (ids.has(o.opId) ? { ...o, state: 'failed' as const, attempts: o.attempts + 1, lastError: error } : o));
}

export interface PushOutcome {
  outbox: OutboxOp[];
  recordVersionPatches: { entity: EntityType; id: UUID; version: number }[];
  conflicts: SyncConflict[];
  errors: { opId: UUID; entity: EntityType; id: UUID; error: string }[];
  /** opIds that were acknowledged (applied or duplicate). */
  acked: UUID[];
}

/**
 * Apply push results. `localRecords` provides current local data so a
 * conflict carries the latest local state (including later coalesced ops).
 */
export function applyPushResults(
  outbox: readonly OutboxOp[],
  results: readonly PushResult[],
  localRecords: ReadonlyMap<RecordKey, LocalRecordState> | null,
  now: ISODateTime = new Date().toISOString(),
): PushOutcome {
  const byOp = new Map(results.map((r) => [r.opId, r]));
  let ops = [...outbox];
  const out: PushOutcome = { outbox: [], recordVersionPatches: [], conflicts: [], errors: [], acked: [] };
  const handled = new Set<UUID>();

  for (const op of outbox) {
    const res = byOp.get(op.opId);
    if (!res || handled.has(op.opId)) continue;
    handled.add(op.opId);
    const k = recordKey(op.entity, op.id);
    if (res.status === 'applied' || res.status === 'duplicate') {
      const version = res.version ?? res.server?.version;
      ops = ops.filter((o) => o.opId !== op.opId);
      out.acked.push(op.opId);
      if (version !== undefined) {
        out.recordVersionPatches.push({ entity: op.entity, id: op.id, version });
        ops = ops.map((o) => (o.entity === op.entity && o.id === op.id ? { ...o, baseVersion: version } : o));
      }
    } else if (res.status === 'conflict') {
      const later = ops.filter((o) => o.entity === op.entity && o.id === op.id);
      const latest = later.at(-1) ?? op;
      const local = localRecords?.get(k);
      // Keep the ops (durable) but park them in 'conflict' until resolved.
      ops = ops.map((o) => (o.entity === op.entity && o.id === op.id ? { ...o, state: 'conflict' as const, lastError: 'conflict' } : o));
      for (const l of later) handled.add(l.opId);
      const server = res.server ?? null;
      out.conflicts.push({
        entity: op.entity,
        id: op.id,
        local: local ? tombstoneData(local.data, local.deleted) : tombstoneData(latest.data, latest.deleted),
        server: server ? tombstoneData(server.data, server.deleted) : null,
        serverVersion: server?.version ?? 0,
        detectedAt: now,
      });
    } else {
      const error = res.error ?? 'rejected';
      ops = ops.map((o) => (o.opId === op.opId ? { ...o, state: 'failed' as const, attempts: o.attempts + 1, lastError: REJECTED_PREFIX + error } : o));
      out.errors.push({ opId: op.opId, entity: op.entity, id: op.id, error });
    }
  }
  // Inflight ops without a result (partial response) go back to pending.
  out.outbox = ops.map((o) => (o.state === 'inflight' && !byOp.has(o.opId) ? { ...o, state: 'pending' as const, attempts: o.attempts + 1 } : o));
  return out;
}

export interface PullOutcome {
  upserts: { entity: EntityType; id: UUID; version: number; data: unknown }[];
  deletes: { entity: EntityType; id: UUID; version: number; data: unknown }[];
  conflicts: SyncConflict[];
  /** Pending ops made redundant because the server already has identical data. */
  droppedOpIds: UUID[];
  /** Records whose stored conflict (if any) is now stale: the server state
   * was applied (identical content or no pending work). Delete those conflicts. */
  clearedConflicts: RecordKey[];
  /** Ops of records now in conflict: set their state to 'conflict' (kept until resolved). */
  conflictOpIds: UUID[];
  /** Highest seq seen (new cursor). */
  cursor: number | null;
}

const IGNORED_FIELDS = new Set(['version', 'updatedAt']);

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) o[k] = stable(x);
    }
    return o;
  }
  return v;
}

/** Content equality ignoring `version`/`updatedAt` and key order. */
export function sameContent(a: unknown, b: unknown): boolean {
  const strip = (x: unknown) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x as object)) if (!IGNORED_FIELDS.has(k)) o[k] = v;
    return o;
  };
  return JSON.stringify(stable(strip(a))) === JSON.stringify(stable(strip(b)));
}

/**
 * Apply pulled records (ordered by seq) against local state and pending ops
 * (including ops parked in 'conflict', whose conflict entry is refreshed with
 * the newer server version).
 */
export function applyPull(input: {
  local: ReadonlyMap<RecordKey, LocalRecordState>;
  pending: readonly OutboxOp[];
  pulled: readonly PullRecord[];
  now?: ISODateTime;
}): PullOutcome {
  const now = input.now ?? new Date().toISOString();
  const latestOp = new Map<RecordKey, OutboxOp[]>();
  for (const op of input.pending) {
    if (isRejected(op)) continue;
    const k = recordKey(op.entity, op.id);
    const arr = latestOp.get(k);
    if (arr) arr.push(op);
    else latestOp.set(k, [op]);
  }
  // Only the highest version per record matters.
  const best = new Map<RecordKey, PullRecord>();
  let cursor: number | null = null;
  for (const p of input.pulled) {
    cursor = cursor === null ? p.seq : Math.max(cursor, p.seq);
    const k = recordKey(p.entity, p.id);
    const cur = best.get(k);
    if (!cur || p.version > cur.version) best.set(k, p);
  }
  const out: PullOutcome = { upserts: [], deletes: [], conflicts: [], droppedOpIds: [], conflictOpIds: [], clearedConflicts: [], cursor };
  for (const [k, p] of best) {
    const local = input.local.get(k);
    if (local && local.version >= p.version) continue;
    const ops = latestOp.get(k);
    if (ops?.length) {
      const last = ops[ops.length - 1] as OutboxOp;
      const identical = last.deleted === p.deleted && (p.deleted || sameContent(last.data, p.data));
      if (!identical) {
        out.conflicts.push({
          entity: p.entity,
          id: p.id,
          local: tombstoneData(last.data, last.deleted),
          server: tombstoneData(p.data, p.deleted),
          serverVersion: p.version,
          detectedAt: now,
        });
        out.conflictOpIds.push(...ops.map((o) => o.opId));
        continue;
      }
      out.droppedOpIds.push(...ops.map((o) => o.opId));
    }
    out.clearedConflicts.push(k);
    (p.deleted ? out.deletes : out.upserts).push({ entity: p.entity, id: p.id, version: p.version, data: p.data });
  }
  return out;
}

/** Ops for a record to remove after resolving its conflict ('theirs' or before re-enqueue). */
export function dropRecordOps(outbox: readonly OutboxOp[], entity: EntityType, id: UUID): OutboxOp[] {
  return outbox.filter((o) => !(o.entity === entity && o.id === id));
}

/** Mark ops (by id) as parked in conflict. */
export function markConflict(outbox: readonly OutboxOp[], opIds: readonly UUID[]): OutboxOp[] {
  const ids = new Set(opIds);
  return outbox.map((o) => (ids.has(o.opId) ? { ...o, state: 'conflict' as const, lastError: 'conflict' } : o));
}

export interface ConflictResolution {
  record: { entity: EntityType; id: UUID; version: number; data: unknown; deleted: boolean };
  op?: OutboxOp;
}

/**
 * 'theirs' → adopt server state. 'mine' → keep local and re-enqueue it based
 * on the server version so the next push applies cleanly. Either way the
 * caller removes the record's parked ops (`dropRecordOps`) and, for 'mine',
 * appends `op`. Pass the CURRENT local data as `conflict.local`.
 * `server === null` / `local === null` represent deletions.
 */
export function resolveConflict(
  conflict: SyncConflict,
  choice: 'mine' | 'theirs',
  ctx: { newOpId: () => UUID; now: ISODateTime; workspaceId?: UUID },
): ConflictResolution {
  if (choice === 'theirs') {
    return {
      record: { entity: conflict.entity, id: conflict.id, version: conflict.serverVersion, data: conflict.server, deleted: isTombstone(conflict.server) },
    };
  }
  const deleted = isTombstone(conflict.local);
  const src = conflict.local ?? conflict.server;
  const data = deleted
    ? src && typeof src === 'object'
      ? { ...(src as object), deletedAt: (src as { deletedAt?: unknown }).deletedAt || ctx.now }
      : null
    : conflict.local;
  const wsFromData = (x: unknown) => (x && typeof x === 'object' ? (x as { workspaceId?: UUID }).workspaceId : undefined);
  const workspaceId = ctx.workspaceId ?? wsFromData(conflict.local) ?? wsFromData(conflict.server) ?? '';
  const op: OutboxOp = {
    opId: ctx.newOpId(),
    entity: conflict.entity,
    id: conflict.id,
    workspaceId,
    baseVersion: conflict.serverVersion,
    data,
    deleted,
    createdAt: ctx.now,
    attempts: 0,
    lastError: null,
    state: 'pending',
  };
  return { record: { entity: conflict.entity, id: conflict.id, version: conflict.serverVersion, data: op.data, deleted }, op };
}

/**
 * Notes (and especially handwriting) never lose data: keep the server
 * version and save the local one as a new note marked `conflictOf`.
 */
export function resolveNoteConflict(local: Note, server: Note, newId: () => UUID, now: ISODateTime): { keep: Note; copy: Note } {
  const copy: Note = {
    ...structuredClone(local),
    id: newId(),
    title: `${local.title || 'Untitled'} (conflict copy)`,
    conflictOf: server.id,
    createdAt: now,
    updatedAt: now,
    version: 0,
    deletedAt: null,
    pinned: false,
  };
  return { keep: server, copy };
}

/** Exponential backoff: 1s, 2s, 4s … capped at 5 min, with injectable jitter in [0,1). */
export function backoffMs(attempts: number, jitter: () => number = Math.random): number {
  if (attempts <= 0) return 0;
  const cap = 300_000;
  const base = Math.min(cap, 1000 * 2 ** Math.min(attempts - 1, 20));
  // "equal jitter": half fixed, half random — never 0, never above cap.
  return Math.min(cap, Math.round(base / 2 + (base / 2) * jitter()));
}

/** Summary for the visible sync status (Settings → Sync). */
export function outboxStatus(outbox: readonly OutboxOp[]): { pending: number; failed: number; rejected: number; maxAttempts: number } {
  let pending = 0;
  let failed = 0;
  let rejected = 0;
  let maxAttempts = 0;
  for (const o of outbox) {
    if (isRejected(o)) rejected++;
    else if (o.state === 'failed') failed++;
    else pending++;
    maxAttempts = Math.max(maxAttempts, o.attempts);
  }
  return { pending, failed, rejected, maxAttempts };
}
