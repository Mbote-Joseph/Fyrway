import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { StoreService } from '../../core/data/store.service';
import { SearchIndex, docsFromRecords, type SearchEntity, type SearchableRecords } from '../../core/domain/search';
import type { EntityMap, InvoiceTotals } from '../../core/model/types';
import { formatPhone, phoneQueryDigits } from '../../core/domain/phone';
import { groupBy, money, safeTotals } from '../invoices/billing-util';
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
      // Invoices are re-indexed when their amounts change (lines, payments), so amount search stays right.
      const totals = entity === 'invoice' ? this.invoiceTotals() : null;
      untracked(() => {
        const live = new Set<string>();
        const changed: EntityMap[E][] = [];
        for (const r of list) {
          live.add(r.id);
          const t = totals?.get(r.id);
          const sig: unknown = t ? `${r.updatedAt}|${r.version}|${t.total}|${t.paid}|${t.balance}` : r;
          if (seen.get(r.id) !== sig) {
            seen.set(r.id, sig);
            changed.push(r);
          }
        }
        let dirty = changed.length > 0;
        if (changed.length) {
          const recs: SearchableRecords = { [RECORD_KEY[entity]]: changed };
          if (totals) recs.invoiceTotals = totals;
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

  /** Current totals of every invoice (amount search and result labels). */
  private readonly invoiceTotals = computed(() => {
    const lines = groupBy(this.store.list('invoice_line')(), (l) => l.invoiceId);
    const pays = groupBy(this.store.list('payment')(), (p) => p.invoiceId);
    const out = new Map<string, InvoiceTotals>();
    for (const i of this.store.list('invoice')()) out.set(i.id, safeTotals(i, lines.get(i.id) ?? [], pays.get(i.id) ?? []));
    return out;
  });

  /** Reactive when called inside a computed (depends on the index version). */
  search(query: string, opts: { types?: SearchDocType[]; projectId?: string | null; limit?: number } = {}): SearchResult[] {
    this.version();
    const names = this.projectNames();
    // "0712 345 678" / "+254-712…" → one digit run, matching the indexed phone forms.
    const phone = phoneQueryDigits(query);
    const q = phone ? phone.replace(/^0+/, '') : query;
    return this.index
      .search(q, { workspaceId: this.store.activeWorkspaceId(), entities: opts.types, projectId: opts.projectId ?? null, limit: opts.limit ?? 200 })
      .map((h) => {
        const meta = h.meta ?? {};
        let label: string | undefined;
        if (h.entity === 'task') label = [h.projectId ? names.get(h.projectId) : null, meta['clientName'] ? `For ${String(meta['clientName'])}` : null].filter(Boolean).join(' · ') || undefined;
        else if (h.entity === 'requirement') label = h.projectId ? names.get(h.projectId) : undefined;
        else if (h.entity === 'client' && meta['phone']) label = formatPhone(String(meta['phone']));
        else if (h.entity === 'invoice') {
          const t = untracked(() => this.invoiceTotals()).get(h.id);
          const cur = String(meta['currency'] ?? '');
          if (t && cur) label = `${money(t.total, cur as never)}${t.paid !== '0.00' ? ' · paid ' + money(t.paid, cur as never) : ''}${t.balance !== '0.00' && meta['status'] !== 'draft' && meta['status'] !== 'void' ? ' · pending ' + money(t.balance, cur as never) : ''}`;
        }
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
