/**
 * Search view-model helpers. Indexing/ranking lives in core/domain/search.ts
 * (`SearchIndex`, `docsFromRecords`); this file maps hits to routes and highlights.
 */
import { foldText, tokenize, type SearchEntity } from '../../core/domain/search';

export type SearchDocType = SearchEntity;

/** A search hit ready for display. */
export interface SearchResult {
  key: string;
  id: string;
  type: SearchDocType;
  title: string;
  snippet: string;
  route: string;
  /** Query parameters for the route (e.g. the Learning tab). */
  query?: Record<string, string> | null;
  projectId: string | null;
  meta?: string;
}

export function routeFor(type: SearchDocType, id: string, projectId?: string | null): string {
  switch (type) {
    case 'project': return `/projects/${id}`;
    case 'task': return `/tasks/${id}`;
    case 'requirement': return projectId ? `/projects/${projectId}/requirements` : '/projects';
    case 'note': return `/notes/${id}`;
    case 'client': return `/clients/${id}`;
    case 'invoice': return `/invoices/${id}`;
    case 'skill':
    case 'learning_objective': return '/learning';
  }
}

export function queryFor(type: SearchDocType): Record<string, string> | null {
  if (type === 'skill') return { tab: 'skills' };
  if (type === 'learning_objective') return { tab: 'objectives', status: 'all' };
  return null;
}

/** Split `text` into parts with `m` flags for highlighting prefix matches of the query tokens. */
export function highlight(text: string, query: string): { t: string; m: boolean }[] {
  const terms = tokenize(query);
  if (!terms.length || !text) return [{ t: text, m: false }];
  const n = foldText(text);
  // Folding may change length for some characters; skip highlighting then.
  if (n.length !== text.length) return [{ t: text, m: false }];
  const marks = new Array<boolean>(text.length).fill(false);
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(n))) {
    for (const term of terms) {
      if (m[0].startsWith(term)) {
        for (let i = 0; i < term.length; i++) marks[m.index + i] = true;
        break;
      }
    }
  }
  const out: { t: string; m: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.m === marks[i]) last.t += text[i];
    else out.push({ t: text[i], m: marks[i] });
  }
  return out;
}
