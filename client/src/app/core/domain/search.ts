/**
 * Local, offline full-text search over workspace records.
 *
 * - Case- and diacritic-insensitive tokens (NFKD + strip combining marks).
 * - AND semantics: every query token must match; the LAST token also matches
 *   as a prefix (search-as-you-type). Earlier tokens match whole tokens or,
 *   with a lower weight, prefixes of length ≥ 3.
 * - Title matches weigh most, then tags, then body text.
 * - Handwriting is indexed only by title, tags and (optional) transcription.
 * - Invoices are indexed by metadata only (number, client name, currency, status).
 */
import { phoneSearchForms } from './phone';
import type {
  Client,
  EntityType,
  Invoice,
  InvoiceTotals,
  LearningObjective,
  Note,
  Project,
  Requirement,
  Skill,
  Task,
  UUID,
} from '../model/types';

export type SearchEntity = Extract<EntityType, 'project' | 'task' | 'requirement' | 'note' | 'client' | 'invoice' | 'skill' | 'learning_objective'>;

export interface SearchDoc {
  entity: SearchEntity;
  id: UUID;
  workspaceId: UUID;
  title: string;
  text: string;
  tags: string[];
  projectId?: UUID | null;
  meta?: Record<string, unknown>;
}

export interface SearchHit {
  entity: SearchEntity;
  id: UUID;
  title: string;
  snippet: string;
  score: number;
  projectId?: UUID | null;
  meta?: Record<string, unknown>;
}

export interface SearchOptions {
  workspaceId: UUID;
  entities?: readonly SearchEntity[];
  projectId?: UUID | null;
  limit?: number;
}

const W_TITLE = 4;
const W_TAG = 2.5;
const W_TEXT = 1;
const PREFIX_FACTOR = 0.6;

/** Lower-case, strip diacritics. Keeps string length roughly aligned for snippets. */
export function foldText(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
}

export function tokenize(s: string): string[] {
  return foldText(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

interface Indexed {
  doc: SearchDoc;
  foldedTitle: string;
  title: Set<string>;
  tags: Set<string>;
  text: Set<string>;
  all: Set<string>;
}

const docKey = (entity: string, id: string) => `${entity}\u0000${id}`;

export class SearchIndex {
  private readonly docs = new Map<string, Indexed>();
  private readonly postings = new Map<string, Set<string>>();
  private vocab: string[] | null = null;

  get size(): number {
    return this.docs.size;
  }

  upsert(doc: SearchDoc): void {
    const k = docKey(doc.entity, doc.id);
    if (this.docs.has(k)) this.remove(doc.entity, doc.id);
    const title = new Set(tokenize(doc.title));
    const tags = new Set(doc.tags.flatMap(tokenize));
    const text = new Set(tokenize(doc.text));
    const all = new Set([...title, ...tags, ...text]);
    this.docs.set(k, { doc, foldedTitle: foldText(doc.title), title, tags, text, all });
    for (const t of all) {
      let p = this.postings.get(t);
      if (!p) {
        p = new Set();
        this.postings.set(t, p);
        this.vocab = null;
      }
      p.add(k);
    }
  }

  remove(entity: SearchEntity, id: UUID): void {
    const k = docKey(entity, id);
    const ix = this.docs.get(k);
    if (!ix) return;
    this.docs.delete(k);
    for (const t of ix.all) {
      const p = this.postings.get(t);
      if (!p) continue;
      p.delete(k);
      if (p.size === 0) {
        this.postings.delete(t);
        this.vocab = null;
      }
    }
  }

  clear(): void {
    this.docs.clear();
    this.postings.clear();
    this.vocab = null;
  }

  private sortedVocab(): string[] {
    if (!this.vocab) this.vocab = [...this.postings.keys()].sort();
    return this.vocab;
  }

  /** Vocabulary tokens starting with `prefix` (binary search on sorted vocab). */
  private expand(prefix: string): string[] {
    const v = this.sortedVocab();
    let lo = 0;
    let hi = v.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((v[mid] as string) < prefix) lo = mid + 1;
      else hi = mid;
    }
    const out: string[] = [];
    for (let i = lo; i < v.length && (v[i] as string).startsWith(prefix); i++) out.push(v[i] as string);
    return out;
  }

  search(query: string, opts: SearchOptions): SearchHit[] {
    const q = tokenize(query);
    const limit = opts.limit ?? 20;
    if (q.length === 0 || limit <= 0) return [];
    const entities = opts.entities ? new Set(opts.entities) : null;

    // per query token: token → weight-factor (1 exact, PREFIX_FACTOR prefix)
    const terms: Map<string, number>[] = q.map((tok, i) => {
      const m = new Map<string, number>();
      if (this.postings.has(tok)) m.set(tok, 1);
      const last = i === q.length - 1;
      if (last || tok.length >= 3) for (const t of this.expand(tok)) if (!m.has(t)) m.set(t, PREFIX_FACTOR);
      return m;
    });
    if (terms.some((m) => m.size === 0)) return [];

    // Candidate set = intersection of the rarest term's docs with the rest.
    const docSets = terms.map((m) => {
      const s = new Set<string>();
      for (const t of m.keys()) for (const k of this.postings.get(t) ?? []) s.add(k);
      return s;
    });
    docSets.sort((a, b) => a.size - b.size);
    const [first, ...rest] = docSets;
    const scored: { ix: Indexed; score: number }[] = [];
    const phrase = foldText(query.trim());
    for (const k of first ?? []) {
      if (!rest.every((s) => s.has(k))) continue;
      const ix = this.docs.get(k);
      if (!ix) continue;
      const d = ix.doc;
      if (d.workspaceId !== opts.workspaceId) continue;
      if (entities && !entities.has(d.entity)) continue;
      if (opts.projectId !== undefined && opts.projectId !== null && d.projectId !== opts.projectId && !(d.entity === 'project' && d.id === opts.projectId)) continue;
      let score = 0;
      for (const m of terms) {
        let best = 0;
        for (const [t, f] of m) {
          const s = (ix.title.has(t) ? W_TITLE : 0) + (ix.tags.has(t) ? W_TAG : 0) + (ix.text.has(t) ? W_TEXT : 0);
          best = Math.max(best, s * f);
        }
        score += best;
      }
      const ft = ix.foldedTitle;
      if (ft === phrase) score += 3;
      else if (ft.startsWith(phrase)) score += 1.5;
      else if (q.length > 1 && ft.includes(phrase)) score += 1;
      scored.push({ ix, score: Math.round(score * 1000) / 1000 });
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        (a.ix.doc.title < b.ix.doc.title ? -1 : a.ix.doc.title > b.ix.doc.title ? 1 : 0) ||
        (a.ix.doc.id < b.ix.doc.id ? -1 : 1),
    );
    // Snippets only for the returned page (they are the expensive part).
    return scored.slice(0, limit).map(({ ix, score }) => {
      const d = ix.doc;
      return {
        entity: d.entity,
        id: d.id,
        title: d.title,
        snippet: makeSnippet(d.text, q),
        score,
        projectId: d.projectId ?? null,
        ...(d.meta ? { meta: d.meta } : {}),
      };
    });
  }
}

/**
 * Snippet around the first matching token (window ~ 120 chars), with
 * ellipses when truncated. Falls back to the beginning of the text.
 */
export function makeSnippet(text: string, queryTokens: readonly string[], width = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  // Build folded string with a map back to original indices.
  let folded = '';
  const map: number[] = [];
  for (let i = 0; i < clean.length; ) {
    const cp = clean.codePointAt(i) as number;
    const ch = String.fromCodePoint(cp);
    const f = foldText(ch);
    for (let j = 0; j < f.length; j++) map.push(i);
    folded += f;
    i += ch.length;
  }
  let pos = -1;
  for (const t of queryTokens) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u');
    const m = re.exec(folded);
    if (m) {
      const p = m.index + (m[1]?.length ?? 0);
      if (pos === -1 || p < pos) pos = p;
    }
  }
  const at = pos === -1 ? 0 : (map[pos] ?? 0);
  let start = Math.max(0, at - Math.floor(width / 3));
  if (start > 0) {
    const sp = clean.lastIndexOf(' ', start);
    start = sp > at - width / 2 && sp >= 0 ? sp + 1 : start;
  }
  let end = Math.min(clean.length, start + width);
  if (end < clean.length) {
    const sp = clean.indexOf(' ', end);
    if (sp !== -1 && sp - end < 20) end = sp;
  }
  return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
}

// ------------------------------------------------------------------ amounts

/** Amount forms indexed for an invoice: "1500", "1,500.00", "1500.00" for total and balance. */
export function amountSearchForms(t: Pick<InvoiceTotals, 'total' | 'balance'> | null | undefined): string[] {
  if (!t) return [];
  const forms = new Set<string>();
  for (const v of [t.total, t.balance]) {
    if (!v || !/^-?\d+(\.\d+)?$/.test(v) || /^-?0+(\.0+)?$/.test(v)) continue;
    const [int, frac = '00'] = v.split('.');
    forms.add(`${int}.${frac.padEnd(2, '0')}`);
    forms.add(`${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.padEnd(2, '0')}`);
  }
  return [...forms];
}

/** Parse "1,500", "KES 1500.50", "1500" → minor units and whether cents were given; null if not an amount. */
export function parseAmountQuery(q: string): { cents: bigint; exact: boolean } | null {
  const m = /^\s*(?:[A-Za-z]{3}\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(?:[A-Za-z]{3})?\s*$/.exec(q);
  if (!m) return null;
  const int = BigInt(m[1].replace(/,/g, ''));
  return { cents: int * 100n + BigInt((m[2] ?? '0').padEnd(2, '0')), exact: m[2] !== undefined };
}

/** Does a query like "1,500" or "KES 1500.50" equal one of the amounts? Without cents, the whole-unit part must match. */
export function amountMatches(q: string, amounts: readonly string[]): boolean {
  const p = parseAmountQuery(q);
  if (!p) return false;
  return amounts.some((a) => {
    if (!/^\d+(\.\d+)?$/.test(a)) return false;
    const [int, frac = '0'] = a.split('.');
    const cents = BigInt(int) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
    return p.exact ? cents === p.cents : cents / 100n === p.cents / 100n;
  });
}

// ------------------------------------------------------------------ record → doc

export interface SearchableRecords {
  projects?: readonly Project[];
  tasks?: readonly Task[];
  requirements?: readonly Requirement[];
  notes?: readonly Note[];
  clients?: readonly Client[];
  invoices?: readonly Invoice[];
  /** Current totals per invoice id (amount search). */
  invoiceTotals?: ReadonlyMap<string, Pick<InvoiceTotals, 'total' | 'paid' | 'balance'>>;
  skills?: readonly Skill[];
  objectives?: readonly LearningObjective[];
}

const INVOICE_STATUS_TEXT: Record<Invoice['status'], string> = {
  draft: 'draft',
  issued: 'issued',
  partially_paid: 'partially paid',
  paid: 'paid',
  void: 'void',
};

export function docsFromRecords(r: SearchableRecords, opts: { includeTranscriptions?: boolean } = {}): SearchDoc[] {
  const out: SearchDoc[] = [];
  const live = <T extends { deletedAt?: string | null }>(xs: readonly T[] | undefined) => (xs ?? []).filter((x) => !x.deletedAt);
  const clientNames = new Map((r.clients ?? []).map((c) => [c.id, c.name]));
  for (const p of live(r.projects))
    out.push({
      entity: 'project',
      id: p.id,
      workspaceId: p.workspaceId,
      title: p.name,
      text: [p.objective, p.scope].filter(Boolean).join('\n'),
      tags: p.tags,
      projectId: p.id,
      meta: { type: p.type, status: p.status },
    });
  for (const t of live(r.tasks))
    out.push({
      entity: 'task',
      id: t.id,
      workspaceId: t.workspaceId,
      title: t.title,
      // The client name is indexed so searching for a client finds its tasks.
      text: [t.description, t.nextAction ?? '', ...t.checklist.map((c) => c.text), ...t.acceptance.map((c) => c.text), clientNames.get(t.clientId ?? '') ?? '']
        .filter(Boolean)
        .join('\n'),
      tags: t.tags,
      projectId: t.projectId,
      meta: { status: t.status, dueDate: t.dueDate ?? null, clientName: clientNames.get(t.clientId ?? '') ?? null },
    });
  for (const q of live(r.requirements))
    out.push({
      entity: 'requirement',
      id: q.id,
      workspaceId: q.workspaceId,
      title: `${q.ref} ${q.title}`,
      text: [q.description, ...q.acceptanceCriteria, q.source].filter(Boolean).join('\n'),
      tags: [q.priority],
      projectId: q.projectId,
      meta: { ref: q.ref, reviewStatus: q.reviewStatus },
    });
  for (const n of live(r.notes)) {
    const sketch = n.kind === 'sketch';
    const transcription = opts.includeTranscriptions !== false && n.transcription ? n.transcription : '';
    out.push({
      entity: 'note',
      id: n.id,
      workspaceId: n.workspaceId,
      title: n.title || (sketch ? 'Sketch' : 'Untitled note'),
      text: sketch ? transcription : n.body,
      tags: n.tags,
      projectId: n.projectId ?? null,
      meta: { kind: n.kind, taskId: n.taskId ?? null },
    });
  }
  for (const s of live(r.skills))
    out.push({
      entity: 'skill',
      id: s.id,
      workspaceId: s.workspaceId,
      title: s.name,
      text: [s.category, s.description, ...s.log.map((e) => e.note)].filter(Boolean).join('\n'),
      tags: s.category ? [s.category] : [],
      meta: { status: s.status },
    });
  for (const o of live(r.objectives))
    out.push({
      entity: 'learning_objective',
      id: o.id,
      workspaceId: o.workspaceId,
      title: o.title,
      text: [o.outcome, o.reflection, ...o.criteria.map((c) => c.text), ...o.resources.map((x) => x.title)].filter(Boolean).join('\n'),
      tags: [],
      projectId: o.projectId ?? null,
      meta: { status: o.status },
    });
  for (const c of live(r.clients))
    out.push({
      entity: 'client',
      id: c.id,
      workspaceId: c.workspaceId,
      title: c.name,
      // Phone numbers in every common form, so "0712 345 678" and "+254712…" both find the client.
      text: [
        c.email ?? '',
        ...phoneSearchForms(c.phone),
        ...(c.members ?? []).flatMap((m) => [m.name, m.role ?? '', m.email ?? '', ...phoneSearchForms(m.phone)]),
      ]
        .filter(Boolean)
        .join(' '),
      tags: [],
      meta: { phone: c.phone ?? null },
    });
  for (const i of live(r.invoices)) {
    const clientName = i.clientSnapshot?.name ?? clientNames.get(i.clientId) ?? '';
    out.push({
      entity: 'invoice',
      id: i.id,
      workspaceId: i.workspaceId,
      title: i.number ? `Invoice ${i.number}` : 'Draft invoice',
      text: [clientName, i.currency, INVOICE_STATUS_TEXT[i.status], ...amountSearchForms(r.invoiceTotals?.get(i.id))].filter(Boolean).join(' · '),
      tags: [],
      projectId: i.projectId ?? null,
      meta: { number: i.number ?? null, currency: i.currency, status: i.status },
    });
  }
  return out;
}
