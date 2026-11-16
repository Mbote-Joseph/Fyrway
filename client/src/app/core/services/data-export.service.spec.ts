import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { BACKUP_FORMAT, BackupError, buildBackup, entityCsv, parseBackup, planImport } from './data-export.service';
import type { BaseRecord, EntityType } from '../model/types';

const rec = (id: string, updatedAt: string, extra: Record<string, unknown> = {}): BaseRecord =>
  ({ id, workspaceId: 'w1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt, version: 0, deletedAt: null, ...extra }) as BaseRecord;

describe('backup build/parse', () => {
  it('keeps only the active workspace and skips built-in templates', () => {
    const b = buildBackup({
      workspaceId: 'w1',
      workspaceName: 'Mine',
      appVersion: '1.0.0',
      now: '2026-11-16T00:00:00.000Z',
      records: {
        workspace: [rec('w1', 'x'), rec('w2', 'x', { workspaceId: 'w2' })],
        task: [rec('t1', 'a'), rec('t2', 'a', { workspaceId: 'w2' }), rec('t3', 'a', { deletedAt: 'z' })],
        project_template: [rec('bt', 'a', { builtIn: true }), rec('ut', 'a', { builtIn: false })],
      },
    });
    expect(b.format).toBe(BACKUP_FORMAT);
    expect(b.records.workspace?.map((r) => r.id)).toEqual(['w1']);
    expect(b.records.task?.map((r) => r.id)).toEqual(['t1', 't3']);
    expect(b.records.project_template?.map((r) => r.id)).toEqual(['ut']);
    const round = parseBackup(JSON.stringify(b));
    expect(round.records.task).toHaveLength(2);
  });

  it('rejects invalid files with clear messages', () => {
    expect(() => parseBackup('nope')).toThrow(BackupError);
    expect(() => parseBackup('{"format":"other"}')).toThrow('not a Fyrway backup');
    expect(() => parseBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 99, records: {} }))).toThrow('newer');
  });

  it('ignores unknown entity types and malformed rows', () => {
    const b = parseBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 1, records: { alien: [{}], task: [{ id: 't1', updatedAt: 'a' }, { bad: true }] } }));
    expect(Object.keys(b.records)).toEqual(['task']);
    expect(b.records.task).toHaveLength(1);
  });
});

describe('planImport', () => {
  const backup = parseBackup(
    JSON.stringify({
      format: BACKUP_FORMAT,
      version: 1,
      records: {
        task: [rec('new', '2026-02-01'), rec('newer', '2026-03-01'), rec('older', '2026-01-01'), rec('trashed', '2026-01-01')],
      },
    }),
  );
  const local = new Map<string, BaseRecord>([
    ['newer', rec('newer', '2026-02-01')],
    ['older', rec('older', '2026-02-01')],
    ['trashed', rec('trashed', '2026-05-01', { deletedAt: '2026-05-01' })],
  ]);
  const get = (_e: EntityType, id: string) => local.get(id);

  it('merges by id with newer updatedAt winning', () => {
    const p = planImport(backup, get);
    const actions = Object.fromEntries(p.items.map((i) => [i.record.id, i.action]));
    expect(actions).toEqual({ new: 'create', newer: 'update', older: 'skip', trashed: 'skip' });
    expect(p.totals).toEqual({ create: 1, update: 1, restore: 0, skip: 2 });
  });

  it('restores trashed records when asked', () => {
    const p = planImport(backup, get, { restoreTrashed: true });
    expect(p.items.find((i) => i.record.id === 'trashed')?.action).toBe('restore');
    expect(p.byEntity.task?.restore).toBe(1);
  });
});

describe('entityCsv', () => {
  it('uses the union of keys and JSON for nested values', () => {
    const csv = entityCsv([rec('a', 'x', { tags: ['p', 'q'] }), rec('b', 'y', { title: '=SUM(1)' })]);
    const [head, r1, r2] = csv.trim().split('\r\n');
    expect(head).toBe('id,workspaceId,createdAt,updatedAt,version,deletedAt,tags,title');
    expect(r1).toContain('"[""p"",""q""]"');
    expect(r2).toContain("'=SUM(1)");
  });
});
