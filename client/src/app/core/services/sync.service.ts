import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { StoreService, outboxStatements } from '../data/store.service';
import { newId, nowIso } from '../data/ids';
import type {
  Attachment,
  BaseRecord,
  EntityMap,
  EntityType,
  Invoice,
  Note,
  OutboxOp,
  Payment,
  PullRecord,
  PushResult,
  SyncConflict,
  UUID,
  Workspace,
} from '../model/types';
import { ENTITY_TYPES } from '../model/types';
import type { SqlStatement } from '../platform/platform';
import {
  REJECTED_PREFIX,
  applyPull,
  applyPushResults,
  backoffMs,
  recordKey,
  resolveConflict,
  resolveNoteConflict,
  sameContent,
  selectOpsToPush,
  type LocalRecordState,
  type RecordKey,
} from '../domain/sync';
import type { PullResponse, PushRequest, PushResponse } from '../domain/sync.fake-server';
import { ApiError, AuthService } from './auth.service';

export type SyncState = 'disabled' | 'idle' | 'syncing' | 'offline' | 'error';

export interface ServerPaymentInput {
  /** Client-generated payment UUID. */
  id: string;
  amount: string;
  date: string;
  reference: string;
  /** Idempotency key (persisted before sending). */
  paymentKey: string;
}

/** Wire transport for protocol v1 (HTTP in the app; FakeSyncServer in unit tests). */
export interface SyncTransport {
  push(req: PushRequest): Promise<PushResponse>;
  pull(q: { workspaceId: UUID; cursor: number; limit?: number }): Promise<PullResponse>;
}

/**
 * Order used when a local workspace is first uploaded: referenced records
 * (workspace → clients → projects → …) go before the records that point at them,
 * invoices before their lines and payments.
 */
export const UPLOAD_ORDER: EntityType[] = [
  'workspace', 'client', 'project', 'project_template', 'wbs_node', 'task', 'dependency', 'requirement',
  'trace_link', 'import_source', 'baseline', 'inbox_item', 'note', 'attachment', 'reminder', 'time_entry',
  'change_request', 'risk', 'issue', 'retrospective', 'decision', 'lesson', 'experiment', 'skill', 'learning_objective',
  'quote', 'invoice', 'invoice_line', 'payment', 'expense', 'event',
];

/** Rejections caused by ordering (missing referenced record) are retried a few times. */
const RETRYABLE_REJECTION = /does not exist|unknown|not found/i;
const MAX_REFERENCE_RETRIES = 5;
const OCTET_STREAM = 'application/octet-stream';

interface OutboxRow {
  op_id: string;
  entity: string;
  id: string;
  workspace_id: string;
  base_version: number;
  data: string | null;
  deleted: number;
  created_at: string;
  attempts: number;
  last_error: string | null;
  state: OutboxOp['state'];
}

interface ConflictRow {
  entity: string;
  id: string;
  local: string | null;
  server: string | null;
  server_version: number;
  detected_at: string;
}

function rowToOp(r: OutboxRow): OutboxOp {
  return {
    opId: r.op_id,
    entity: r.entity as EntityType,
    id: r.id,
    workspaceId: r.workspace_id,
    baseVersion: Number(r.base_version),
    data: r.data ? JSON.parse(r.data) : null,
    deleted: !!Number(r.deleted),
    createdAt: r.created_at,
    attempts: Number(r.attempts),
    lastError: r.last_error,
    state: r.state,
  };
}

function rowToConflict(r: ConflictRow): SyncConflict {
  return {
    entity: r.entity as EntityType,
    id: r.id,
    local: r.local ? JSON.parse(r.local) : null,
    server: r.server ? JSON.parse(r.server) : null,
    serverVersion: Number(r.server_version),
    detectedAt: r.detected_at,
  };
}

const isEntity = (e: string): e is EntityType => (ENTITY_TYPES as string[]).includes(e);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const isNetworkError = (e: unknown) =>
  (e instanceof ApiError && e.network) || (e instanceof Error && e.name === 'NetworkError') || e instanceof TypeError;

/**
 * Sync engine bound to the StoreService tables (outbox / conflicts / kv / records).
 * Framework-light so it can be unit tested with a real sql.js store and the fake server.
 * Never deletes local records: errors leave ops in the outbox with visible retry state.
 */
export class SyncEngine {
  /** Last data sent per record — detects "response lost, then rewritten" self-conflicts. */
  private readonly lastSent = new Map<RecordKey, unknown[]>();

  constructor(
    private readonly store: StoreService,
    private readonly transport: SyncTransport,
    private readonly deviceId: () => Promise<string>,
    private readonly now: () => string = nowIso,
  ) {}

  async outbox(workspaceId?: string): Promise<OutboxOp[]> {
    const rows = workspaceId
      ? await this.store.sql<OutboxRow>('SELECT * FROM outbox WHERE workspace_id = ? ORDER BY created_at, rowid', [workspaceId])
      : await this.store.sql<OutboxRow>('SELECT * FROM outbox ORDER BY created_at, rowid');
    return rows.map(rowToOp);
  }

  async conflicts(): Promise<SyncConflict[]> {
    return (await this.store.sql<ConflictRow>('SELECT * FROM conflicts ORDER BY detected_at')).map(rowToConflict);
  }

  private localState(entity: EntityType, id: UUID): LocalRecordState | undefined {
    if (!isEntity(entity)) return undefined;
    const r = this.store.get(entity, id) as BaseRecord | undefined;
    return r ? { version: r.version ?? 0, data: r, deleted: !!r.deletedAt } : undefined;
  }

  private setVersion(entity: EntityType, id: UUID, version: number) {
    const r = this.store.get(entity, id) as BaseRecord | undefined;
    if (r && version > (r.version ?? 0)) this.store.applyRemote(entity, { ...r, version } as never);
  }

  private async write(stmts: SqlStatement[]) {
    if (stmts.length) await this.store.persist(stmts);
    await this.store.refreshPending();
  }

  /** Push one batch. Returns the number of ops sent (0 = nothing to do). Throws on transport failure. */
  async pushOnce(workspaceId: string, maxBatch = 100): Promise<number> {
    const outbox = await this.outbox(workspaceId);
    // Parents before children (an invoice re-queued after an edit must still precede its lines).
    const rank = (e: EntityType) => UPLOAD_ORDER.indexOf(e);
    const batch = selectOpsToPush(outbox.filter((o) => o.state !== 'conflict'), maxBatch)
      .map((o, i) => ({ o, i }))
      .sort((a, b) => rank(a.o.entity) - rank(b.o.entity) || a.i - b.i)
      .map((x) => x.o);
    if (!batch.length) return 0;
    const ids = batch.map((o) => o.opId);
    const marks = ids.map((id) => ({ sql: `UPDATE outbox SET state = 'inflight' WHERE op_id = ?`, params: [id] }));
    await this.write(marks);
    for (const o of batch) {
      const k = recordKey(o.entity, o.id);
      this.lastSent.set(k, [...(this.lastSent.get(k) ?? []).slice(-4), o.data]);
    }
    let res: PushResponse;
    try {
      res = await this.transport.push({
        deviceId: await this.deviceId(),
        workspaceId,
        ops: batch.map((o) => ({ opId: o.opId, entity: o.entity, id: o.id, baseVersion: o.baseVersion, data: o.data, deleted: o.deleted })),
      });
    } catch (e) {
      await this.write(
        ids.map((id) => ({
          sql: `UPDATE outbox SET state = 'failed', attempts = attempts + 1, last_error = ? WHERE op_id = ?`,
          params: [errMsg(e), id],
        })),
      );
      throw e;
    }
    await this.applyResults(workspaceId, res.results);
    return batch.length;
  }

  private async applyResults(workspaceId: string, results: readonly PushResult[]) {
    const current = await this.outbox(workspaceId);
    const local = new Map<RecordKey, LocalRecordState>();
    for (const o of current) {
      const s = this.localState(o.entity, o.id);
      if (s) local.set(recordKey(o.entity, o.id), s);
    }
    const out = applyPushResults(current, results, local, this.now());
    const stmts: SqlStatement[] = [];
    for (const id of out.acked) stmts.push({ sql: 'DELETE FROM outbox WHERE op_id = ?', params: [id] });
    for (const p of out.recordVersionPatches) {
      this.setVersion(p.entity, p.id, p.version);
      stmts.push({
        sql: `UPDATE outbox SET base_version = ? WHERE entity = ? AND id = ? AND state != 'inflight'`,
        params: [p.version, p.entity, p.id],
      });
    }
    for (const e of out.errors) {
      const op = current.find((o) => o.opId === e.opId);
      if (RETRYABLE_REJECTION.test(e.error) && (op?.attempts ?? 0) < MAX_REFERENCE_RETRIES) {
        // A referenced record (e.g. the invoice of a line) has not reached the server yet: retry.
        stmts.push({
          sql: `UPDATE outbox SET state = 'pending', attempts = attempts + 1, last_error = ? WHERE op_id = ?`,
          params: [e.error, e.opId],
        });
        continue;
      }
      stmts.push({
        sql: `UPDATE outbox SET state = 'failed', attempts = attempts + 1, last_error = ? WHERE op_id = ?`,
        params: [REJECTED_PREFIX + e.error, e.opId],
      });
    }
    for (const c of out.conflicts) stmts.push(...this.conflictStatements(c));
    // Inflight ops the server did not answer go back to pending.
    const answered = new Set(results.map((r) => r.opId));
    for (const o of current) {
      if (o.state === 'inflight' && !answered.has(o.opId)) {
        stmts.push({ sql: `UPDATE outbox SET state = 'pending', attempts = attempts + 1 WHERE op_id = ?`, params: [o.opId] });
      }
    }
    await this.write(stmts);
  }

  /**
   * Turn a conflict into SQL. A "conflict" whose server copy is what this device
   * already sent (lost response) or equals the local record is not a real conflict:
   * adopt the server version and rebase any newer local edit.
   */
  private conflictStatements(c: SyncConflict): SqlStatement[] {
    const k = recordKey(c.entity, c.id);
    const sent = this.lastSent.get(k);
    const localRec = this.store.get(c.entity, c.id) as BaseRecord | undefined;
    const selfConflict = c.server !== null && ((sent ?? []).some((x) => sameContent(x, c.server)) || (localRec && sameContent(localRec, c.server)));
    if (selfConflict && localRec) {
      const stmts: SqlStatement[] = [{ sql: 'DELETE FROM outbox WHERE entity = ? AND id = ?', params: [c.entity, c.id] }];
      const rebased = { ...localRec, version: c.serverVersion };
      this.store.applyRemote(c.entity, rebased as never);
      if (!sameContent(localRec, c.server)) stmts.push(...outboxStatements(c.entity, rebased));
      return stmts;
    }
    return [
      {
        sql: `INSERT OR REPLACE INTO conflicts (entity, id, local, server, server_version, detected_at) VALUES (?, ?, ?, ?, ?, ?)`,
        params: [c.entity, c.id, c.local === null ? null : JSON.stringify(c.local), c.server === null ? null : JSON.stringify(c.server), c.serverVersion, c.detectedAt],
      },
      // Conflicting ops stay in the outbox (state 'conflict') until the user resolves them.
      { sql: `UPDATE outbox SET state = 'conflict' WHERE entity = ? AND id = ?`, params: [c.entity, c.id] },
    ];
  }

  /** Push everything pending (several batches). */
  async pushAll(workspaceId: string): Promise<void> {
    for (let i = 0; i < 1000; i++) {
      const n = await this.pushOnce(workspaceId);
      if (n === 0) return;
      const left = (await this.outbox(workspaceId)).filter((o) => o.state === 'pending');
      if (!left.length) return;
    }
  }

  /** Pull all pages after the stored cursor and apply them. Returns the number of records received. */
  async pullAll(workspaceId: string): Promise<number> {
    let total = 0;
    for (let page = 0; page < 10_000; page++) {
      const cursor = Number((await this.store.kvGet(`cursor:${workspaceId}`)) ?? 0);
      const res = await this.transport.pull({ workspaceId, cursor, limit: 500 });
      total += res.records.length;
      await this.applyPulled(res.records);
      await this.store.kvSet(`cursor:${workspaceId}`, String(res.cursor ?? cursor));
      if (!res.more) break;
    }
    // Records from older clients may lack task clients; the self client is per-workspace and deterministic.
    if (total) this.store.ensureClientModel(workspaceId);
    return total;
  }

  private async applyPulled(records: readonly PullRecord[]) {
    if (!records.length) return;
    const recs = records.filter((r) => isEntity(r.entity));
    const local = new Map<RecordKey, LocalRecordState>();
    for (const r of recs) {
      const s = this.localState(r.entity, r.id);
      if (s) local.set(recordKey(r.entity, r.id), s);
    }
    const pending = (await this.outbox()).filter((o) => o.state !== 'conflict');
    const out = applyPull({ local, pending, pulled: recs, now: this.now() });
    for (const u of out.upserts) {
      const data = u.data as BaseRecord | null;
      if (!data) continue;
      this.store.applyRemote(u.entity, { ...data, version: u.version } as never);
    }
    for (const d of out.deletes) {
      const prev = this.store.get(d.entity, d.id) as BaseRecord | undefined;
      const data = (d.data as BaseRecord | null) ?? prev;
      if (!data) continue;
      this.store.applyRemote(d.entity, { ...data, version: d.version, deletedAt: data.deletedAt ?? this.now() } as never);
    }
    const stmts: SqlStatement[] = [];
    for (const id of out.droppedOpIds) stmts.push({ sql: 'DELETE FROM outbox WHERE op_id = ?', params: [id] });
    for (const c of out.conflicts) stmts.push(...this.conflictStatements(c));
    await this.write(stmts);
  }

  /** Apply the user's choice for a conflict. Notes always keep both versions. */
  async resolve(c: SyncConflict, choice: 'mine' | 'theirs'): Promise<void> {
    const stmts: SqlStatement[] = [
      { sql: 'DELETE FROM conflicts WHERE entity = ? AND id = ?', params: [c.entity, c.id] },
      { sql: 'DELETE FROM outbox WHERE entity = ? AND id = ?', params: [c.entity, c.id] },
    ];
    if (c.entity === 'note' && c.local && c.server) {
      const { keep, copy } = resolveNoteConflict(c.local as Note, c.server as Note, newId, this.now());
      this.store.applyRemote('note', { ...keep, version: c.serverVersion });
      await this.write(stmts);
      this.store.create('note', copy);
      return;
    }
    const r = resolveConflict(c, choice, { newOpId: newId, now: this.now() });
    const data = r.record.data as BaseRecord | null;
    if (data) this.store.applyRemote(c.entity, { ...data, version: r.record.version, deletedAt: r.record.deleted ? data.deletedAt ?? this.now() : data.deletedAt ?? null } as never);
    else {
      const prev = this.store.get(c.entity, c.id) as BaseRecord | undefined;
      if (prev) this.store.applyRemote(c.entity, { ...prev, version: r.record.version, deletedAt: prev.deletedAt ?? this.now() } as never);
    }
    if (r.op) {
      const op = r.op;
      stmts.push({
        sql: `INSERT INTO outbox (op_id, entity, id, workspace_id, base_version, data, deleted, created_at, attempts, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending')`,
        params: [op.opId, op.entity, op.id, op.workspaceId, op.baseVersion, op.data === null ? null : JSON.stringify(op.data), op.deleted ? 1 : 0, op.createdAt],
      });
    }
    await this.write(stmts);
  }

  /** Re-queue failed ops (network errors and server rejections) for another attempt. */
  async retryFailed(): Promise<void> {
    await this.write([{ sql: `UPDATE outbox SET state = 'pending', attempts = 0, last_error = NULL WHERE state = 'failed'` }]);
  }

  /** Queue every existing record of a workspace (first upload after enabling sync). */
  async enqueueWorkspace(workspaceId: string, batchSize = 200): Promise<number> {
    let n = 0;
    let stmts: SqlStatement[] = [];
    for (const entity of UPLOAD_ORDER) {
      for (const rec of this.store.snapshot(entity) as BaseRecord[]) {
        if (rec.workspaceId !== workspaceId) continue;
        if (entity === 'workspace' && rec.id !== workspaceId) continue;
        if (entity === 'project_template' && (rec as unknown as { builtIn?: boolean }).builtIn) continue;
        if (rec.deletedAt && (rec.version ?? 0) === 0) continue; // never uploaded: nothing to delete remotely
        stmts.push(...outboxStatements(entity, rec));
        n++;
        if (stmts.length >= batchSize * 2) {
          await this.store.persist(stmts);
          stmts = [];
        }
      }
    }
    await this.write(stmts);
    return n;
  }
}

/**
 * Opt-in sync loop (docs/architecture.md → Client sync loop).
 * Triggers: local change (debounced 2 s), every 60 s, the browser `online` event, "Sync now".
 */
@Injectable({ providedIn: 'root' })
export class SyncService {
  private readonly store = inject(StoreService);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);

  readonly state = signal<SyncState>('disabled');
  readonly lastSyncAt = signal<string | null>(null);
  readonly lastError = signal<string | null>(null);
  readonly failedOps = signal<OutboxOp[]>([]);
  readonly conflicts = signal<SyncConflict[]>([]);
  readonly online = signal(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  readonly nextRetryAt = signal<number | null>(null);
  /** True when the active workspace is synced. */
  readonly isSynced = computed(() => this.store.workspace()?.mode === 'synced');

  readonly engine = new SyncEngine(this.store, new HttpTransport(this.auth), () => this.auth.deviceId());

  private started = false;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;

  constructor() {
    // Local change → debounced sync. pendingOps changes after each outbox write.
    effect(() => {
      const n = this.store.pendingOps();
      untracked(() => {
        if (this.started && n > 0 && this.failures === 0) this.schedule(2000);
      });
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const onOnline = () => {
      this.online.set(true);
      this.failures = 0;
      this.schedule(0);
    };
    const onOffline = () => {
      this.online.set(false);
      if (this.state() !== 'disabled') this.state.set('offline');
    };
    // Back in the foreground (phone unlocked, window focused): pick up changes from other devices now.
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') this.schedule(300);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      document.addEventListener('visibilitychange', onVisible);
    }
    const interval = setInterval(() => this.schedule(0), 60_000);
    this.destroyRef.onDestroy(() => {
      clearInterval(interval);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        document.removeEventListener('visibilitychange', onVisible);
      }
    });
    void this.auth.init().then(async () => {
      const last = await this.store.kvGet('sync:lastAt');
      if (last) this.lastSyncAt.set(last);
      await this.refreshStatus();
      this.schedule(0);
    });
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.syncNow();
    }, ms);
  }

  private syncedWorkspaces(): Workspace[] {
    return this.store.workspaces().filter((w) => w.mode === 'synced');
  }

  /** Run one full cycle (push → pull → attachments → pending invoice issues). */
  syncNow(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.cycle().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.schedule(500);
      }
    });
    return this.running;
  }

  private async cycle(): Promise<void> {
    await this.auth.init();
    const spaces = this.syncedWorkspaces();
    if (!spaces.length || !this.auth.isSignedIn()) {
      this.state.set('disabled');
      await this.refreshStatus();
      return;
    }
    this.state.set('syncing');
    try {
      for (const ws of spaces) {
        await this.engine.pushAll(ws.id);
        await this.engine.pullAll(ws.id);
        await this.uploadAttachments(ws.id);
        await this.retryPendingIssues(ws.id);
      }
      this.failures = 0;
      this.nextRetryAt.set(null);
      const at = nowIso();
      this.lastSyncAt.set(at);
      await this.store.kvSet('sync:lastAt', at);
      this.lastError.set(null);
      this.online.set(true);
      this.state.set('idle');
    } catch (e) {
      this.failures++;
      const net = isNetworkError(e);
      this.lastError.set(errMsg(e));
      this.state.set(net ? 'offline' : 'error');
      if (net) this.online.set(false);
      const wait = backoffMs(this.failures);
      this.nextRetryAt.set(Date.now() + wait);
      this.schedule(wait);
    } finally {
      await this.refreshStatus();
    }
  }

  async refreshStatus(): Promise<void> {
    const ops = await this.engine.outbox();
    this.failedOps.set(ops.filter((o) => o.state === 'failed'));
    this.conflicts.set(await this.engine.conflicts());
  }

  /** Create/link the active workspace on the server (same UUID), then upload everything. */
  async enableSync(): Promise<number> {
    const ws = this.store.workspace();
    if (!ws) throw new Error('No active workspace.');
    if (!this.auth.isSignedIn()) throw new Error('Sign in before enabling sync.');
    await this.auth.request('POST', '/api/workspaces', { id: ws.id, name: ws.name });
    if (ws.mode !== 'synced') this.store.update('workspace', ws.id, { mode: 'synced' });
    await this.store.flush();
    const n = await this.engine.enqueueWorkspace(ws.id);
    void this.syncNow();
    return n;
  }

  /**
   * Right after sign-in: make this device show the account's data.
   * - Account has no workspaces yet → upload the active workspace (this device becomes the source).
   * - Otherwise download every account workspace; if the active one isn't among them, switch to the
   *   account's first workspace. A local-only workspace with real data is uploaded first, so nothing
   *   is merged silently or hidden: every workspace stays listed under Settings → Sync & account.
   */
  async connectAccount(): Promise<{ action: 'uploaded' | 'opened' | 'synced'; workspace?: string }> {
    const remote = await this.remoteWorkspaces();
    const active = this.store.workspace();
    if (remote.length === 0) {
      await this.enableSync();
      return { action: 'uploaded', workspace: active?.name };
    }
    for (const w of remote) await this.engine.pullAll(w.id);
    await this.store.flush();
    if (active && remote.some((w) => w.id === active.id)) {
      if (active.mode !== 'synced') this.store.update('workspace', active.id, { mode: 'synced' });
      await this.syncNow();
      return { action: 'synced', workspace: active.name };
    }
    const target = remote.map((w) => this.store.get('workspace', w.id)).find((w) => !!w && !w.deletedAt);
    if (!target) {
      // The account's workspaces have no data on the server yet: keep this device's workspace and upload it.
      await this.enableSync();
      return { action: 'uploaded', workspace: active?.name };
    }
    if (active && active.mode !== 'synced' && this.hasContent(active.id)) await this.enableSync();
    await this.store.setActiveWorkspace(target.id);
    if (target.mode !== 'synced') this.store.update('workspace', target.id, { mode: 'synced' });
    await this.syncNow();
    return { action: 'opened', workspace: target.name };
  }

  /** Whether a workspace holds anything the person made (not just the built-in defaults). */
  private hasContent(workspaceId: string): boolean {
    const kinds = ['project', 'task', 'note', 'inbox_item', 'invoice', 'reminder'] as const;
    return kinds.some((k) => this.store.snapshot(k, false).some((r) => r.workspaceId === workspaceId));
  }

  /** Server workspaces this account can open. */
  remoteWorkspaces(): Promise<{ id: string; name: string; role: string | null }[]> {
    return this.auth.request<{ id: string; name: string; role: string | null }[] | { results: { id: string; name: string; role: string | null }[] }>('GET', '/api/workspaces').then((r) =>
      Array.isArray(r) ? r : r.results,
    );
  }

  /** Download a server workspace onto this device and switch to it. Local workspaces are kept. */
  async openRemoteWorkspace(id: string): Promise<void> {
    await this.engine.pullAll(id);
    await this.store.flush();
    if (this.store.get('workspace', id)) await this.store.setActiveWorkspace(id);
    else throw new Error('The workspace has no data on the server yet.');
    await this.syncNow();
  }

  async retryFailed(): Promise<void> {
    await this.engine.retryFailed();
    this.failures = 0;
    await this.syncNow();
  }

  async resolve(c: SyncConflict, choice: 'mine' | 'theirs'): Promise<void> {
    await this.engine.resolve(c, choice);
    await this.refreshStatus();
    void this.syncNow();
  }

  // ------------------------------------------------------------------ attachments

  private async uploadAttachments(workspaceId: string) {
    const todo = this.store
      .snapshot('attachment', false)
      .filter((a) => a.workspaceId === workspaceId && a.localKey && (a.uploadState === 'local' || a.uploadState === 'pending'));
    for (const a of todo) await this.uploadAttachment(a);
  }

  private async uploadAttachment(a: Attachment) {
    const rows = await this.store.sql<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM blobs WHERE key = ?', [a.localKey]);
    const blob = rows[0];
    if (!blob) return;
    const post = (mime: string) => {
      const form = new FormData();
      form.append('file', new Blob([blob.data.slice().buffer as ArrayBuffer], { type: mime }), a.filename);
      form.append('id', a.id);
      form.append('workspaceId', a.workspaceId);
      form.append('sha256', a.sha256);
      form.append('mime', mime);
      form.append('filename', a.filename);
      return this.auth.request('POST', '/api/attachments', form);
    };
    const mime = a.mime || blob.mime || OCTET_STREAM;
    try {
      // A type the server doesn't know (design files, text in another encoding…) goes up as plain bytes.
      await post(mime).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 415 && mime !== OCTET_STREAM) return post(OCTET_STREAM);
        throw e;
      });
      this.store.update('attachment', a.id, { uploadState: 'uploaded', remoteKey: a.id });
    } catch (e) {
      if (isNetworkError(e)) throw e;
      this.store.update('attachment', a.id, { uploadState: 'failed' });
    }
  }

  // ------------------------------------------------------------------ invoice commands (server = authority)

  private async flushInvoice(invoiceId: string) {
    const inv = this.store.get('invoice', invoiceId);
    if (!inv) throw new Error('Invoice not found.');
    await this.store.flush();
    await this.engine.pushAll(inv.workspaceId);
    const related = new Set([invoiceId, inv.clientId, inv.projectId ?? '', inv.workspaceId]);
    for (const l of this.store.snapshot('invoice_line')) if (l.invoiceId === invoiceId) related.add(l.id);
    const ops = (await this.engine.outbox(inv.workspaceId)).filter((o) => related.has(o.id));
    const rejected = ops.find((o) => o.lastError?.startsWith(REJECTED_PREFIX));
    if (rejected) {
      const why = rejected.lastError?.slice(REJECTED_PREFIX.length) ?? '';
      throw new ApiError(`The server rejected the ${rejected.entity.replace('_', ' ')}: ${why}`, 422, 'rejected');
    }
    if (ops.some((o) => o.state === 'conflict')) {
      throw new ApiError('Resolve the sync conflict in Settings → Sync & account first.', 409, 'conflict');
    }
    // Only the invoice's own draft op (e.g. issuePending) may still be queued; anything else must be uploaded.
    if (ops.some((o) => o.entity !== 'invoice' || o.state === 'failed')) {
      throw new ApiError('Changes are still waiting to upload.', 0, 'network');
    }
  }

  private applyServerInvoice(r: { invoice: Invoice; version: number; payments?: Payment[]; payment?: Payment }) {
    const local = this.store.get('invoice', r.invoice.id);
    this.store.applyRemote('invoice', { ...r.invoice, issuePending: false, version: Math.max(r.version, local?.version ?? 0) });
    for (const p of [...(r.payments ?? []), ...(r.payment ? [r.payment] : [])]) {
      const cur = this.store.get('payment', p.id);
      this.store.applyRemote('payment', { ...p, version: Math.max(p.version ?? 0, cur?.version ?? 0) });
    }
  }

  private async dropInvoiceOps(invoiceId: string) {
    await this.store.persist([{ sql: `DELETE FROM outbox WHERE entity = 'invoice' AND id = ? AND state != 'inflight'`, params: [invoiceId] }]);
    await this.store.refreshPending();
  }

  /**
   * Synced workspace: issue through the server with Idempotency-Key = invoice.issueKey.
   * Offline → `issuePending` stays set and the sync loop retries with the same key.
   */
  async issueInvoice(invoiceId: string): Promise<{ status: 'issued' | 'pending'; number?: string }> {
    let inv = this.store.get('invoice', invoiceId);
    if (!inv) throw new Error('Invoice not found.');
    if (inv.status !== 'draft') return { status: 'issued', number: inv.number ?? undefined };
    if (!inv.issueKey || !inv.issuePending) {
      inv = this.store.update('invoice', invoiceId, { issueKey: inv.issueKey ?? newId(), issuePending: true });
      await this.store.flush(); // key is durable before it is ever sent
    }
    try {
      await this.flushInvoice(invoiceId);
      const r = await this.auth.request<{ invoice: Invoice; version: number; payments?: Payment[] }>(
        'POST',
        `/api/invoices/${invoiceId}/issue`,
        { issueDate: inv.issueDate ?? null, dueDate: inv.dueDate ?? null },
        { 'Idempotency-Key': inv.issueKey as string },
      );
      await this.dropInvoiceOps(invoiceId);
      this.applyServerInvoice(r);
      this.store.logEvent('invoice', invoiceId, 'invoice_issued', { message: r.invoice.number ?? null, projectId: r.invoice.projectId ?? null });
      return { status: 'issued', number: r.invoice.number ?? undefined };
    } catch (e) {
      if (isNetworkError(e)) {
        void this.syncNow();
        return { status: 'pending' };
      }
      // Rejected by the authority: unlock the draft so the user can fix it (a new key next time).
      this.store.update('invoice', invoiceId, { issuePending: false, issueKey: null });
      throw e;
    }
  }

  private async retryPendingIssues(workspaceId: string) {
    const pending = this.store.snapshot('invoice', false).filter((i) => i.workspaceId === workspaceId && i.status === 'draft' && i.issuePending);
    for (const inv of pending) {
      try {
        await this.issueInvoice(inv.id);
      } catch {
        /* surfaced on the invoice (issuePending cleared) */
      }
    }
  }

  /** Synced workspace: record a payment through the server (Idempotency-Key = paymentKey). */
  async recordPayment(invoiceId: string, p: ServerPaymentInput): Promise<void> {
    await this.flushInvoice(invoiceId);
    const r = await this.auth.request<{ invoice: Invoice; version: number; payment?: Payment; payments?: Payment[] }>(
      'POST',
      `/api/invoices/${invoiceId}/payments`,
      { id: p.id, amount: p.amount, date: p.date, reference: p.reference },
      { 'Idempotency-Key': p.paymentKey },
    ).catch((e: unknown) => {
      if (isNetworkError(e)) throw new Error('You are offline. Payments in a synced workspace are recorded by the server; try again when connected.');
      throw e;
    });
    await this.dropInvoiceOps(invoiceId);
    this.applyServerInvoice(r);
    this.store.logEvent('invoice', invoiceId, 'payment_recorded', { message: p.amount, projectId: r.invoice.projectId ?? null });
  }

  /** Synced workspace: void through the server. */
  async voidInvoice(invoiceId: string, reason: string): Promise<void> {
    await this.flushInvoice(invoiceId);
    const r = await this.auth.request<{ invoice: Invoice; version: number }>(
      'POST',
      `/api/invoices/${invoiceId}/void`,
      { reason },
      { 'Idempotency-Key': `void-${invoiceId}` },
    ).catch((e: unknown) => {
      if (isNetworkError(e)) throw new Error('You are offline. Voiding a synced invoice needs the server; try again when connected.');
      throw e;
    });
    await this.dropInvoiceOps(invoiceId);
    this.applyServerInvoice(r);
  }
}

/** HTTP transport against the Django API. */
export class HttpTransport implements SyncTransport {
  constructor(private readonly auth: AuthService) {}

  push(req: PushRequest): Promise<PushResponse> {
    return this.auth.request<PushResponse>('POST', '/api/sync/push', req);
  }

  pull(q: { workspaceId: UUID; cursor: number; limit?: number }): Promise<PullResponse> {
    const qs = new URLSearchParams({ workspaceId: q.workspaceId, cursor: String(q.cursor), limit: String(q.limit ?? 500) });
    return this.auth.request<PullResponse>('GET', `/api/sync/pull?${qs.toString()}`);
  }
}

export type { EntityMap };
