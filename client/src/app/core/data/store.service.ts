import { Injectable, Signal, WritableSignal, computed, inject, signal } from '@angular/core';
import {
  ActivityEvent,
  BaseRecord,
  ENTITY_TYPES,
  EntityMap,
  EntityType,
  EventType,
  Requirement,
  Task,
  Workspace,
} from '../model/types';
import { PLATFORM, SqlStatement, StorageAdapter } from '../platform/platform';
import { migrate } from './migrations';
import { newId, nowIso } from './ids';
import { defaultWorkspace } from './defaults';

/** Fields the store fills in when creating a record. */
export type NewRecord<E extends EntityType> = Omit<EntityMap[E], keyof BaseRecord> & Partial<BaseRecord>;

interface RecordRow {
  entity: string;
  data: string;
}

/**
 * Local-first record store.
 *
 * - All records live in memory as signals (instant UI), and are written
 *   through to on-device SQLite in ordered, atomic batches.
 * - In a synced workspace every write also appends a coalesced outbox op in
 *   the SAME transaction, so a crash can never lose a local edit or its sync intent.
 * - Deletes are soft (Trash) and become tombstones for sync.
 * - Status/blocked/requirement changes are recorded as ActivityEvents, which feed
 *   the activity feed and the flow metrics (metrics come from real event history).
 */
@Injectable({ providedIn: 'root' })
export class StoreService {
  private readonly platform = inject(PLATFORM);
  private db!: StorageAdapter;
  private readonly tables = {} as { [K in EntityType]: WritableSignal<Map<string, EntityMap[K]>> };
  private readonly listCache = new Map<string, Signal<unknown[]>>();
  private writeChain: Promise<void> = Promise.resolve();
  private txBuffer: SqlStatement[] | null = null;

  readonly ready = signal(false);
  readonly persistError = signal<string | null>(null);
  readonly activeWorkspaceId = signal<string>('');
  /** Number of pending outbox ops (unsynced changes). */
  readonly pendingOps = signal(0);
  readonly actor = signal('me');

  constructor() {
    for (const e of ENTITY_TYPES) {
      (this.tables as Record<string, WritableSignal<Map<string, unknown>>>)[e] = signal(new Map(), { equal: () => false });
    }
  }

  readonly workspace = computed<Workspace | undefined>(() => this.tables.workspace().get(this.activeWorkspaceId()));
  readonly workspaces = computed(() => [...this.tables.workspace().values()].filter((w) => !w.deletedAt));

  // ------------------------------------------------------------------ lifecycle

  async init(adapter?: StorageAdapter): Promise<void> {
    this.db = adapter ?? this.platform.createStorage();
    await this.db.open();
    await migrate(this.db);
    const rows = await this.db.query<RecordRow>('SELECT entity, data FROM records');
    for (const row of rows) {
      const table = (this.tables as Record<string, WritableSignal<Map<string, BaseRecord>> | undefined>)[row.entity];
      if (!table) continue;
      const rec = JSON.parse(row.data) as BaseRecord;
      table().set(rec.id, rec);
    }
    for (const e of ENTITY_TYPES) this.touch(e);
    await this.refreshPending();

    let active = await this.kvGet('activeWorkspaceId');
    if (!active || !this.tables.workspace().get(active) || this.tables.workspace().get(active)?.deletedAt) {
      const existing = this.workspaces()[0];
      if (existing) active = existing.id;
      else {
        const ws = defaultWorkspace(newId(), nowIso());
        this.tables.workspace().set(ws.id, ws);
        this.touch('workspace');
        await this.persist([this.upsertStmt('workspace', ws)]);
        active = ws.id;
      }
      await this.kvSet('activeWorkspaceId', active);
    }
    this.activeWorkspaceId.set(active);
    this.ready.set(true);
  }

  /** Wait until all queued writes are durable. */
  flush(): Promise<void> {
    return this.writeChain;
  }

  async setActiveWorkspace(id: string) {
    this.activeWorkspaceId.set(id);
    await this.kvSet('activeWorkspaceId', id);
  }

  // ------------------------------------------------------------------ reads

  /** Reactive list of live (non-deleted) records in the active workspace. */
  list<E extends EntityType>(entity: E): Signal<EntityMap[E][]> {
    const key = `live:${entity}`;
    let s = this.listCache.get(key) as Signal<EntityMap[E][]> | undefined;
    if (!s) {
      s = computed(() => {
        const ws = this.activeWorkspaceId();
        const out: EntityMap[E][] = [];
        for (const r of this.tables[entity]().values()) {
          if (r.deletedAt) continue;
          if (entity !== 'workspace' && r.workspaceId !== ws) continue;
          out.push(r);
        }
        return out;
      });
      this.listCache.set(key, s as Signal<unknown[]>);
    }
    return s;
  }

  /** Reactive list of soft-deleted records (Trash) in the active workspace. */
  trash<E extends EntityType>(entity: E): Signal<EntityMap[E][]> {
    const key = `trash:${entity}`;
    let s = this.listCache.get(key) as Signal<EntityMap[E][]> | undefined;
    if (!s) {
      s = computed(() => {
        const ws = this.activeWorkspaceId();
        return [...this.tables[entity]().values()].filter((r) => !!r.deletedAt && r.workspaceId === ws);
      });
      this.listCache.set(key, s as Signal<unknown[]>);
    }
    return s;
  }

  /** Reactive single-record read (includes deleted records; check deletedAt). */
  get<E extends EntityType>(entity: E, id: string | null | undefined): EntityMap[E] | undefined {
    if (!id) return undefined;
    return this.tables[entity]().get(id);
  }

  /** All records of a type across workspaces (export, sync). Non-reactive snapshot. */
  snapshot<E extends EntityType>(entity: E, includeDeleted = true): EntityMap[E][] {
    return [...this.tables[entity]().values()].filter((r) => includeDeleted || !r.deletedAt);
  }

  // ------------------------------------------------------------------ writes

  create<E extends EntityType>(entity: E, data: NewRecord<E>): EntityMap[E] {
    const now = nowIso();
    const rec = {
      ...data,
      id: data.id ?? newId(),
      workspaceId: data.workspaceId ?? this.activeWorkspaceId(),
      createdAt: data.createdAt ?? now,
      updatedAt: data.updatedAt ?? now,
      version: data.version ?? 0,
      deletedAt: data.deletedAt ?? null,
    } as EntityMap[E];
    const stmts = this.writeStatements(entity, rec);
    if (entity === 'task' || entity === 'project' || entity === 'requirement' || entity === 'invoice') {
      stmts.push(...this.eventStatements(entity, rec.id, 'created', { message: titleOf(rec) }));
    }
    this.commit(stmts);
    return rec;
  }

  update<E extends EntityType>(entity: E, id: string, patch: Partial<EntityMap[E]>): EntityMap[E] {
    const prev = this.tables[entity]().get(id);
    if (!prev) throw new Error(`${entity} ${id} not found`);
    let next = { ...prev, ...patch, id: prev.id, workspaceId: prev.workspaceId, updatedAt: nowIso() } as EntityMap[E];
    const stmts: SqlStatement[] = [];
    if (entity === 'task') {
      const r = this.taskSideEffects(prev as unknown as Task, next as unknown as Task);
      next = r.task as unknown as EntityMap[E];
      stmts.push(...r.events);
    }
    if (entity === 'requirement') {
      const r = this.requirementSideEffects(prev as unknown as Requirement, next as unknown as Requirement);
      next = r.req as unknown as EntityMap[E];
      stmts.push(...r.events);
    }
    stmts.unshift(...this.writeStatements(entity, next));
    this.commit(stmts);
    return next;
  }

  /** Soft delete (moves to Trash). */
  remove(entity: EntityType, id: string): void {
    const prev = this.tables[entity]().get(id);
    if (!prev || prev.deletedAt) return;
    const next = { ...prev, deletedAt: nowIso(), updatedAt: nowIso() };
    const stmts = this.writeStatements(entity, next as never);
    if (entity !== 'event') stmts.push(...this.eventStatements(entity, id, 'deleted', { message: titleOf(prev) }));
    this.commit(stmts);
  }

  restore(entity: EntityType, id: string): void {
    const prev = this.tables[entity]().get(id);
    if (!prev || !prev.deletedAt) return;
    const next = { ...prev, deletedAt: null, updatedAt: nowIso() };
    const stmts = this.writeStatements(entity, next as never);
    stmts.push(...this.eventStatements(entity, id, 'restored', { message: titleOf(prev) }));
    this.commit(stmts);
  }

  /** Permanently removes a trashed record from this device (tombstone already queued for sync). */
  purge(entity: EntityType, id: string): void {
    const prev = this.tables[entity]().get(id);
    if (!prev) return;
    this.tables[entity]().delete(id);
    this.touch(entity);
    this.commit([{ sql: 'DELETE FROM records WHERE entity = ? AND id = ?', params: [entity, id] }]);
  }

  /**
   * Group several writes into one atomic SQLite transaction (cross-record mutations,
   * e.g. issuing an invoice + bumping the numbering counter + marking time billed).
   */
  transaction<T>(fn: () => T): T {
    if (this.txBuffer) return fn();
    this.txBuffer = [];
    try {
      const result = fn();
      const stmts = this.txBuffer;
      this.txBuffer = null;
      this.persist(stmts);
      return result;
    } catch (e) {
      this.txBuffer = null;
      throw e;
    }
  }

  /** Append an explicit activity event (comments, WIP overrides, handoffs, …). */
  logEvent(
    entityType: EntityType,
    entityId: string,
    type: EventType,
    extra: Partial<Pick<ActivityEvent, 'from' | 'to' | 'message' | 'meta' | 'projectId'>> = {},
  ): void {
    this.commit(this.eventStatements(entityType, entityId, type, extra));
  }

  /**
   * Apply a record that came from the server (sync pull/ack). Does NOT create an outbox op.
   */
  applyRemote<E extends EntityType>(entity: E, rec: EntityMap[E]): void {
    this.tables[entity]().set(rec.id, rec);
    this.touch(entity);
    this.persist([this.upsertStmt(entity, rec)]);
  }

  /** Raw access for the sync engine and data tools. */
  async sql<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    await this.writeChain;
    return this.db.query<T>(sql, params);
  }

  persist(stmts: SqlStatement[]): Promise<void> {
    if (!stmts.length) return this.writeChain;
    if (this.txBuffer) {
      this.txBuffer.push(...stmts);
      return this.writeChain;
    }
    const run = () => this.db.batch(stmts);
    this.writeChain = this.writeChain
      .then(run)
      .then(() => {
        if (stmts.some((s) => s.sql.includes('outbox'))) void this.refreshPending();
      })
      .catch((e: unknown) => {
        this.persistError.set(e instanceof Error ? e.message : String(e));
        console.error('[store] persist failed', e);
      });
    return this.writeChain;
  }

  async refreshPending(): Promise<void> {
    if (!this.db) return;
    const r = await this.db.query<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE state != 'conflict'");
    this.pendingOps.set(Number(r[0]?.n ?? 0));
  }

  // ------------------------------------------------------------------ kv

  async kvGet(key: string): Promise<string | null> {
    const r = await this.db.query<{ value: string }>('SELECT value FROM kv WHERE key = ?', [key]);
    return r[0]?.value ?? null;
  }

  kvSet(key: string, value: string): Promise<void> {
    return this.persist([{ sql: 'INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', params: [key, value] }]);
  }

  // ------------------------------------------------------------------ internals

  /** Notify dependents after an in-place map mutation. */
  private touch(entity: EntityType) {
    const t = this.tables[entity] as unknown as WritableSignal<Map<string, BaseRecord>>;
    t.set(t());
  }

  private commit(stmts: SqlStatement[]) {
    this.persist(stmts);
  }

  private upsertStmt(entity: EntityType, rec: BaseRecord): SqlStatement {
    return {
      sql: `INSERT OR REPLACE INTO records (entity, id, workspace_id, version, updated_at, deleted, data) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [entity, rec.id, rec.workspaceId, rec.version ?? 0, rec.updatedAt, rec.deletedAt ? 1 : 0, JSON.stringify(rec)],
    };
  }

  /** Memory update + record upsert + coalesced outbox op (synced workspaces only). */
  private writeStatements<E extends EntityType>(entity: E, rec: EntityMap[E]): SqlStatement[] {
    this.tables[entity]().set(rec.id, rec);
    this.touch(entity);
    const stmts = [this.upsertStmt(entity, rec)];
    if (this.isSynced(rec.workspaceId, entity, rec)) stmts.push(...outboxStatements(entity, rec));
    return stmts;
  }

  private isSynced(workspaceId: string, entity: EntityType, rec: BaseRecord): boolean {
    if (entity === 'project_template' && (rec as unknown as { builtIn?: boolean }).builtIn) return false;
    const ws = entity === 'workspace' ? (rec as unknown as Workspace) : this.tables.workspace().get(workspaceId);
    return ws?.mode === 'synced';
  }

  private eventStatements(
    entityType: EntityType,
    entityId: string,
    type: EventType,
    extra: Partial<Pick<ActivityEvent, 'from' | 'to' | 'message' | 'meta' | 'projectId'>>,
  ): SqlStatement[] {
    const target = this.tables[entityType]().get(entityId) as unknown as { projectId?: string; workspaceId?: string } | undefined;
    const now = nowIso();
    const ev: ActivityEvent = {
      id: newId(),
      workspaceId: target?.workspaceId ?? this.activeWorkspaceId(),
      createdAt: now,
      updatedAt: now,
      version: 0,
      deletedAt: null,
      entityType,
      entityId,
      projectId: extra.projectId ?? (entityType === 'project' ? entityId : target?.projectId ?? null),
      type,
      at: now,
      actor: this.actor(),
      from: extra.from ?? null,
      to: extra.to ?? null,
      message: extra.message ?? null,
      meta: extra.meta ?? null,
    };
    return this.writeStatements('event', ev);
  }

  private taskSideEffects(prev: Task, next: Task): { task: Task; events: SqlStatement[] } {
    const events: SqlStatement[] = [];
    const now = nowIso();
    let task = next;
    if (prev.status !== next.status) {
      task = { ...task };
      if (next.status === 'in_progress' && !prev.startedAt) task.startedAt = now;
      if (next.status === 'done') {
        task.completedAt = now;
        task.progress = 100;
        task.blocked = false;
      }
      if (prev.status === 'done' && next.status !== 'done') task.completedAt = null;
      // Write the task first so event projectId resolves.
      this.tables.task().set(task.id, task);
      events.push(...this.eventStatements('task', task.id, 'status_changed', { from: prev.status, to: next.status, message: task.title }));
    }
    if (prev.blocked !== task.blocked) {
      task = { ...task, blockedSince: task.blocked ? now : null, blockedReason: task.blocked ? task.blockedReason : task.blockedReason };
      this.tables.task().set(task.id, task);
      events.push(
        ...this.eventStatements('task', task.id, task.blocked ? 'blocked' : 'unblocked', {
          message: task.blocked ? task.blockedReason ?? 'Blocked' : 'Unblocked',
        }),
      );
    }
    if (!prev.feedbackRequestedAt && task.feedbackRequestedAt) {
      events.push(...this.eventStatements('task', task.id, 'feedback_requested', { message: task.feedbackFrom ?? null }));
    }
    if (!prev.feedbackResolvedAt && task.feedbackResolvedAt) {
      events.push(...this.eventStatements('task', task.id, 'feedback_resolved', { message: task.reviewNotes ?? null }));
    }
    if ((prev.startDate !== task.startDate || prev.dueDate !== task.dueDate) && prev.status !== 'backlog') {
      events.push(
        ...this.eventStatements('task', task.id, 'rescheduled', {
          from: `${prev.startDate ?? '—'} → ${prev.dueDate ?? '—'}`,
          to: `${task.startDate ?? '—'} → ${task.dueDate ?? '—'}`,
          message: task.title,
        }),
      );
    }
    return { task, events };
  }

  private requirementSideEffects(prev: Requirement, next: Requirement): { req: Requirement; events: SqlStatement[] } {
    const changed =
      prev.title !== next.title ||
      prev.description !== next.description ||
      JSON.stringify(prev.acceptanceCriteria) !== JSON.stringify(next.acceptanceCriteria) ||
      prev.priority !== next.priority;
    if (prev.reviewStatus === 'approved' && next.reviewStatus === 'approved' && changed) {
      const req = { ...next, reviewStatus: 'changed' as const, changedAt: nowIso() };
      this.tables.requirement().set(req.id, req);
      return {
        req,
        events: this.eventStatements('requirement', req.id, 'requirement_changed', {
          message: `${req.ref} changed after approval`,
          projectId: req.projectId,
        }),
      };
    }
    if (prev.reviewStatus !== next.reviewStatus) {
      this.tables.requirement().set(next.id, next);
      return {
        req: next,
        events: this.eventStatements('requirement', next.id, 'status_changed', {
          from: prev.reviewStatus,
          to: next.reviewStatus,
          projectId: next.projectId,
          message: next.ref,
        }),
      };
    }
    return { req: next, events: [] };
  }
}

function titleOf(rec: unknown): string | null {
  const r = rec as { title?: string; name?: string; number?: string | null; ref?: string };
  return r.title ?? r.name ?? r.number ?? r.ref ?? null;
}

/** Coalesce: replace any not-yet-sent op for the same record. */
export function outboxStatements(entity: EntityType, rec: BaseRecord): SqlStatement[] {
  return [
    { sql: `DELETE FROM outbox WHERE entity = ? AND id = ? AND state IN ('pending', 'failed')`, params: [entity, rec.id] },
    {
      sql: `INSERT INTO outbox (op_id, entity, id, workspace_id, base_version, data, deleted, created_at, attempts, state)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending')`,
      params: [newId(), entity, rec.id, rec.workspaceId, rec.version ?? 0, JSON.stringify(rec), rec.deletedAt ? 1 : 0, nowIso()],
    },
  ];
}
