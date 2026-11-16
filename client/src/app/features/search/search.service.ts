import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { SearchIndex, docsFromRecords, type SearchEntity, type SearchableRecords } from '../../core/domain/search';
import type { EntityMap } from '../../core/model/types';
import { SearchDocType, SearchResult, routeFor, queryFor } from './search-index';

const NOTE_KIND: Record<string, string> = { text: 'Note', sticky: 'Sticky note', sketch: 'Sketch' };
const RECORD_KEY: Record<SearchEntity, keyof SearchableRecords> = {
  project: 'projects', task: 'tasks', requirement: 'requirements', note: 'notes', client: 'clients', invoice: 'invoices',
  skill: 'skills', learning_objective: 'objectives',
};

/**
 * Offline search over the local store, reusable from any feature. Uses the domain
 * `SearchIndex` + `docsFromRecords`; an effect per entity diffs record references
 * (records are replaced on every write) and upserts/removes only what changed.
 */
@Injectable({ providedIn: 'root' })
export class SearchService {
  private readonly store = inject(StoreService);
  private readonly index = new SearchIndex();
  private readonly seen = new Map<SearchEntity, Map<string, unknown>>();
  /** Bumped after each incremental update so callers' computeds re-run. */
  readonly version = signal(0);
  private readonly projectNames = computed(() => new Map(this.store.list('project')().map((p) => [p.id, p.name])));

  constructor() {
    for (const e of Object.keys(RECORD_KEY) as SearchEntity[]) this.sync(e);
  }

  private sync<E extends SearchEntity>(entity: E) {
    const seen = new Map<string, unknown>();
    this.seen.set(entity, seen);
    effect(() => {
      const list = this.store.list(entity)() as EntityMap[E][];
      untracked(() => {
        const live = new Set<string>();
        const changed: EntityMap[E][] = [];
        for (const r of list) {
          live.add(r.id);
          if (seen.get(r.id) !== r) {
            seen.set(r.id, r);
            changed.push(r);
          }
        }
        let dirty = changed.length > 0;
        if (changed.length) {
          const recs: SearchableRecords = { [RECORD_KEY[entity]]: changed };
          if (entity === 'invoice' || entity === 'task') recs.clients = untracked(() => this.store.list('client')());
          for (const d of docsFromRecords(recs)) if (d.entity === entity) this.index.upsert(d);
        }
        for (const id of [...seen.keys()]) {
          if (!live.has(id)) {
            seen.delete(id);
            this.index.remove(entity, id);
            dirty = true;
          }
        }
        if (dirty) this.version.update((v) => v + 1);
      });
    });
  }

  /** Reactive when called inside a computed (depends on the index version). */
  search(query: string, opts: { types?: SearchDocType[]; projectId?: string | null; limit?: number } = {}): SearchResult[] {
    this.version();
    const names = this.projectNames();
    return this.index
      .search(query, { workspaceId: this.store.activeWorkspaceId(), entities: opts.types, projectId: opts.projectId ?? null, limit: opts.limit ?? 200 })
      .map((h) => {
        const meta = h.meta ?? {};
        let label: string | undefined;
        if (h.entity === 'task') label = [h.projectId ? names.get(h.projectId) : null, meta['clientName'] ? `For ${String(meta['clientName'])}` : null].filter(Boolean).join(' · ') || undefined;
        else if (h.entity === 'requirement') label = h.projectId ? names.get(h.projectId) : undefined;
        else if (h.entity === 'skill') label = 'Skill';
        else if (h.entity === 'learning_objective') label = 'Learning objective';
        else if (h.entity === 'note') label = [NOTE_KIND[String(meta['kind'])], h.projectId ? names.get(h.projectId) : null].filter(Boolean).join(' · ');
        return {
          key: `${h.entity}:${h.id}`,
          id: h.id,
          type: h.entity,
          title: h.title,
          snippet: h.snippet,
          route: routeFor(h.entity, h.id, h.projectId),
          query: queryFor(h.entity),
          projectId: h.projectId ?? null,
          meta: label,
        };
      });
  }
}
