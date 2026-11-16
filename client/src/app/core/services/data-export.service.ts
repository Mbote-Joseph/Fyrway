import { Injectable, inject } from '@angular/core';
import { StoreService } from '../data/store.service';
import { PLATFORM } from '../platform/platform';
import { toCsv, type CsvCell } from '../domain/csv';
import { ENTITY_TYPES, type BaseRecord, type EntityType } from '../model/types';

/** Backup file format (Settings → Data). Version bumps only for breaking changes. */
export const BACKUP_FORMAT = 'fyrway-backup';
export const BACKUP_VERSION = 1;

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  appVersion: string;
  workspaceId: string;
  workspaceName: string;
  /** entity → records (including Trash tombstones, so deletions are preserved). */
  records: Partial<Record<EntityType, BaseRecord[]>>;
}

export type ImportAction = 'create' | 'update' | 'restore' | 'skip';

export interface ImportPlanItem {
  entity: EntityType;
  record: BaseRecord;
  action: ImportAction;
}

export interface ImportCounts {
  create: number;
  update: number;
  restore: number;
  skip: number;
}

export interface ImportPlan {
  items: ImportPlanItem[];
  byEntity: Partial<Record<EntityType, ImportCounts>>;
  totals: ImportCounts;
}

/** Entities exported in backups (built-in templates are seeded, not exported). */
export const BACKUP_ENTITIES: EntityType[] = ENTITY_TYPES;

export function buildBackup(input: {
  workspaceId: string;
  workspaceName: string;
  appVersion: string;
  now: string;
  records: Partial<Record<EntityType, readonly BaseRecord[]>>;
}): Backup {
  const records: Partial<Record<EntityType, BaseRecord[]>> = {};
  for (const e of BACKUP_ENTITIES) {
    let list = (input.records[e] ?? []).filter((r) => (e === 'workspace' ? r.id === input.workspaceId : r.workspaceId === input.workspaceId));
    if (e === 'project_template') list = list.filter((r) => !(r as unknown as { builtIn?: boolean }).builtIn);
    if (list.length) records[e] = list.map((r) => structuredClone(r));
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: input.now,
    appVersion: input.appVersion,
    workspaceId: input.workspaceId,
    workspaceName: input.workspaceName,
    records,
  };
}

export class BackupError extends Error {}

/** Parse and validate a backup file. Throws BackupError with a user-facing message. */
export function parseBackup(text: string): Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupError('This file is not valid JSON.');
  }
  const b = raw as Partial<Backup> | null;
  if (!b || typeof b !== 'object' || b.format !== BACKUP_FORMAT) throw new BackupError('This is not a Fyrway backup file.');
  if (typeof b.version !== 'number' || b.version > BACKUP_VERSION)
    throw new BackupError(`Backup version ${String(b.version)} is newer than this app supports. Update Fyrway first.`);
  if (!b.records || typeof b.records !== 'object') throw new BackupError('The backup has no records.');
  const records: Partial<Record<EntityType, BaseRecord[]>> = {};
  for (const [k, v] of Object.entries(b.records)) {
    if (!(ENTITY_TYPES as string[]).includes(k)) continue; // unknown entity types are ignored
    if (!Array.isArray(v)) throw new BackupError(`Records for ${k} are malformed.`);
    records[k as EntityType] = v.filter(
      (r): r is BaseRecord => !!r && typeof r === 'object' && typeof (r as BaseRecord).id === 'string' && typeof (r as BaseRecord).updatedAt === 'string',
    );
  }
  return { ...(b as Backup), records };
}

/**
 * Merge plan: by id; the newer `updatedAt` wins. Records missing locally are
 * created. When `restoreTrashed` is set, a live backup record whose local copy
 * is in Trash is restored (the backup is the user's explicit intent).
 */
export function planImport(
  backup: Backup,
  local: (entity: EntityType, id: string) => BaseRecord | undefined,
  opts: { restoreTrashed?: boolean } = {},
): ImportPlan {
  const items: ImportPlanItem[] = [];
  const byEntity: Partial<Record<EntityType, ImportCounts>> = {};
  const totals: ImportCounts = { create: 0, update: 0, restore: 0, skip: 0 };
  for (const e of BACKUP_ENTITIES) {
    for (const rec of backup.records[e] ?? []) {
      const cur = local(e, rec.id);
      let action: ImportAction;
      if (e === 'workspace') action = cur && rec.updatedAt > cur.updatedAt ? 'update' : 'skip';
      else if (!cur) action = 'create';
      else if (opts.restoreTrashed && cur.deletedAt && !rec.deletedAt) action = 'restore';
      else if (rec.updatedAt > cur.updatedAt) action = 'update';
      else action = 'skip';
      items.push({ entity: e, record: rec, action });
      const c = (byEntity[e] ??= { create: 0, update: 0, restore: 0, skip: 0 });
      c[action]++;
      totals[action]++;
    }
  }
  return { items, byEntity, totals };
}

function flatten(v: unknown): CsvCell {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return JSON.stringify(v);
}

/** CSV for one entity type: union of top-level keys, nested values as JSON. */
export function entityCsv(records: readonly BaseRecord[]): string {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const r of records)
    for (const k of Object.keys(r))
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
  return toCsv(
    keys,
    records.map((r) => keys.map((k) => flatten((r as unknown as Record<string, unknown>)[k]))),
  );
}

/** Settings → Data: backup/restore, CSV export, storage info. */
@Injectable({ providedIn: 'root' })
export class DataExportService {
  private readonly store = inject(StoreService);
  private readonly platform = inject(PLATFORM);

  backup(): Backup {
    const ws = this.store.workspace();
    const records: Partial<Record<EntityType, BaseRecord[]>> = {};
    for (const e of BACKUP_ENTITIES) records[e] = this.store.snapshot(e) as BaseRecord[];
    return buildBackup({
      workspaceId: this.store.activeWorkspaceId(),
      workspaceName: ws?.name ?? '',
      appVersion: this.platform.appVersion(),
      now: new Date().toISOString(),
      records,
    });
  }

  backupFileName(now = new Date()): string {
    return `fyrway-backup-${now.toISOString().slice(0, 10)}.json`;
  }

  async exportJson(): Promise<string> {
    const name = this.backupFileName();
    await this.platform.files.save(name, 'application/json', JSON.stringify(this.backup(), null, 2));
    return name;
  }

  /** Live records of one entity type in the active workspace. */
  liveRecords(entity: EntityType): BaseRecord[] {
    return this.store.list(entity)() as BaseRecord[];
  }

  async exportCsv(entity: EntityType): Promise<string> {
    const name = `fyrway-${entity.replace(/_/g, '-')}s.csv`;
    await this.platform.files.save(name, 'text/csv', entityCsv(this.liveRecords(entity)));
    return name;
  }

  plan(backup: Backup, restoreTrashed = true): ImportPlan {
    return planImport(backup, (e, id) => this.store.get(e, id) as BaseRecord | undefined, { restoreTrashed });
  }

  /**
   * Apply an import plan in one transaction. Records are re-homed into the
   * active workspace (so a backup from another device restores here); writes
   * go through the store, so synced workspaces get outbox ops.
   */
  apply(plan: ImportPlan): ImportCounts {
    const ws = this.store.activeWorkspaceId();
    const done: ImportCounts = { create: 0, update: 0, restore: 0, skip: 0 };
    // A backup's "Me (personal)" client maps onto this workspace's own self client (one per workspace).
    const selfId = this.store.selfClientId(ws);
    const foreignSelf = new Set(
      plan.items
        .filter((it) => it.entity === 'client' && (it.record as unknown as { kind?: string }).kind === 'self' && it.record.id !== selfId)
        .map((it) => it.record.id),
    );
    this.store.transaction(() => {
      for (const it of plan.items) {
        if (it.action === 'skip' || (it.entity === 'client' && foreignSelf.has(it.record.id))) {
          done.skip++;
          continue;
        }
        if (it.entity === 'workspace') {
          const r = it.record as unknown as { name: string; settings: unknown; issuer: unknown };
          this.store.update('workspace', ws, { name: r.name, settings: r.settings, issuer: r.issuer } as never);
          done.update++;
          continue;
        }
        const data = { ...structuredClone(it.record), workspaceId: ws } as BaseRecord & { clientId?: string | null };
        if (it.entity === 'task' && data.clientId && foreignSelf.has(data.clientId)) data.clientId = selfId;
        if (it.action === 'create') {
          // Never carry a stale server version into a new local record.
          this.store.create(it.entity, { ...data, version: 0 } as never);
        } else {
          const { id, version: _v, createdAt: _c, ...rest } = data;
          void _v;
          void _c;
          this.store.update(it.entity, id, { ...rest, deletedAt: it.action === 'restore' ? null : rest.deletedAt ?? null } as never);
        }
        done[it.action]++;
      }
    });
    this.store.ensureClientModel(ws);
    return done;
  }

  /** Record counts per entity in the active workspace (live + trash). */
  counts(): { entity: EntityType; live: number; trash: number }[] {
    return BACKUP_ENTITIES.map((e) => ({ entity: e, live: this.store.list(e)().length, trash: this.store.trash(e)().length })).filter(
      (c) => c.live + c.trash > 0,
    );
  }

  async storageEstimate(): Promise<{ usage: number; quota: number } | null> {
    try {
      const est = await globalThis.navigator?.storage?.estimate?.();
      if (!est) return null;
      return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
    } catch {
      return null;
    }
  }

  /**
   * Remove every record of the active workspace from this device (the workspace
   * record and its settings stay). Server copies of synced data are not deleted.
   */
  deleteWorkspaceData(): number {
    const ws = this.store.activeWorkspaceId();
    let n = 0;
    this.store.transaction(() => {
      for (const e of BACKUP_ENTITIES) {
        if (e === 'workspace') continue;
        for (const r of this.store.snapshot(e)) {
          if (r.workspaceId !== ws) continue;
          if (e === 'project_template' && (r as unknown as { builtIn?: boolean }).builtIn) continue;
          this.store.purge(e, r.id);
          n++;
        }
      }
    });
    // The built-in "Me (personal)" client always exists.
    this.store.ensureClientModel(ws);
    return n;
  }
}
