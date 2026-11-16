import { describe, expect, it } from 'vitest';
import type { Client, Invoice, Note, Project, Requirement, Task } from '../model/types';
import { SearchIndex, docsFromRecords, foldText, makeSnippet, tokenize, type SearchDoc } from './search';

const doc = (over: Partial<SearchDoc>): SearchDoc => ({ entity: 'task', id: 'x', workspaceId: 'ws', title: '', text: '', tags: [], ...over });

describe('tokenize', () => {
  it('folds case and diacritics', () => {
    expect(foldText('Crème BRÛLÉE Ñandú')).toBe('creme brulee nandu');
    expect(tokenize('Résumé: café-au-lait, v2.0!')).toEqual(['resume', 'cafe', 'au', 'lait', 'v2', '0']);
    expect(tokenize('   ')).toEqual([]);
  });
});

describe('SearchIndex', () => {
  const ix = new SearchIndex();
  ix.upsert(doc({ id: 't1', title: 'Write literature review', text: 'Summarise twelve papers on café supply chains', tags: ['thesis'], projectId: 'p1' }));
  ix.upsert(doc({ id: 't2', title: 'Review invoice layout', text: 'Check the literature on typography', tags: ['design'], projectId: 'p2' }));
  ix.upsert(doc({ id: 't3', title: 'Plan sprint', text: 'Nothing relevant', tags: ['review'], projectId: 'p1' }));
  ix.upsert(doc({ entity: 'note', id: 'n1', title: 'Ideas', text: 'Literature mapping for the review chapter', tags: [], projectId: 'p1' }));
  ix.upsert(doc({ id: 'other', workspaceId: 'ws2', title: 'Literature review', text: '', tags: [] }));

  it('uses AND semantics with title boost', () => {
    const hits = ix.search('literature review', { workspaceId: 'ws' });
    expect(hits.map((h) => h.id)).toEqual(['t1', 't2', 'n1']);
    expect(hits[0]?.score).toBeGreaterThan(hits[1]?.score ?? 0);
  });
  it('prefix-matches the last token (search as you type)', () => {
    expect(ix.search('lit', { workspaceId: 'ws' }).map((h) => h.id).sort()).toEqual(['n1', 't1', 't2']);
    expect(ix.search('review lit', { workspaceId: 'ws' }).map((h) => h.id).sort()).toEqual(['n1', 't1', 't2']);
    expect(ix.search('l', { workspaceId: 'ws' }).length).toBeGreaterThan(0);
  });
  it('is case and diacritic insensitive in both directions', () => {
    expect(ix.search('CAFE', { workspaceId: 'ws' }).map((h) => h.id)).toEqual(['t1']);
    expect(ix.search('café', { workspaceId: 'ws' }).map((h) => h.id)).toEqual(['t1']);
  });
  it('boosts tags over body text', () => {
    const hits = ix.search('review', { workspaceId: 'ws', entities: ['task'] });
    const t3 = hits.find((h) => h.id === 't3');
    const n = new SearchIndex();
    n.upsert(doc({ id: 'a', title: 'A', text: 'review' }));
    n.upsert(doc({ id: 'b', title: 'B', tags: ['review'] }));
    expect(n.search('review', { workspaceId: 'ws' }).map((h) => h.id)).toEqual(['b', 'a']);
    expect(t3).toBeDefined();
  });
  it('filters by workspace, entity and project', () => {
    expect(ix.search('literature', { workspaceId: 'ws2' }).map((h) => h.id)).toEqual(['other']);
    expect(ix.search('literature', { workspaceId: 'ws', entities: ['note'] }).map((h) => h.id)).toEqual(['n1']);
    expect(ix.search('literature', { workspaceId: 'ws', projectId: 'p1' }).map((h) => h.id).sort()).toEqual(['n1', 't1']);
    expect(ix.search('literature', { workspaceId: 'ws', limit: 1 })).toHaveLength(1);
  });
  it('returns nothing for missing tokens or empty queries', () => {
    expect(ix.search('literature zebra', { workspaceId: 'ws' })).toEqual([]);
    expect(ix.search('  ', { workspaceId: 'ws' })).toEqual([]);
  });
  it('upsert replaces and remove deletes', () => {
    const j = new SearchIndex();
    j.upsert(doc({ id: 'a', title: 'alpha' }));
    j.upsert(doc({ id: 'a', title: 'beta' }));
    expect(j.search('alpha', { workspaceId: 'ws' })).toEqual([]);
    expect(j.search('beta', { workspaceId: 'ws' })).toHaveLength(1);
    j.remove('task', 'a');
    expect(j.search('beta', { workspaceId: 'ws' })).toEqual([]);
    expect(j.size).toBe(0);
    j.remove('task', 'nope');
  });
  it('extracts snippets around the match', () => {
    const hit = ix.search('typography', { workspaceId: 'ws' })[0];
    expect(hit?.snippet).toContain('typography');
    const long = `${'lorem ipsum '.repeat(30)}the Pivotal sentence about Zürich ${'dolor sit '.repeat(30)}`;
    const s = makeSnippet(long, ['zurich']);
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s).toContain('Zürich');
    expect(s.length).toBeLessThan(160);
    expect(makeSnippet('short text', ['nomatch'])).toBe('short text');
    expect(makeSnippet('', ['x'])).toBe('');
  });
  it('searches 10k docs in under 50ms', () => {
    const big = new SearchIndex();
    const words = ['alpha', 'beta', 'gamma', 'delta', 'thesis', 'invoice', 'client', 'design', 'review', 'deploy', 'kenya', 'dubai', 'sketch', 'milestone', 'budget'];
    for (let i = 0; i < 10_000; i++) {
      const w = (k: number) => words[(i * 7 + k * 13) % words.length];
      big.upsert(doc({ id: `d${i}`, title: `${w(1)} ${w(2)} item ${i}`, text: `${w(3)} ${w(4)} ${w(5)} body number ${i} with some filler words to index`, tags: [w(6) as string] }));
    }
    const t0 = performance.now();
    const r1 = big.search('thesis rev', { workspaceId: 'ws', limit: 20 });
    const r2 = big.search('item 9999', { workspaceId: 'ws' });
    const r3 = big.search('d', { workspaceId: 'ws' });
    const elapsed = performance.now() - t0;
    expect(r1.length).toBeGreaterThan(0);
    expect(r2[0]?.id).toBe('d9999');
    expect(r3.length).toBe(20);
    expect(elapsed / 3).toBeLessThan(50);
  });
});

describe('docsFromRecords', () => {
  const base = { workspaceId: 'ws', createdAt: '', updatedAt: '', version: 1 };
  it('builds docs per entity with privacy rules', () => {
    const docs = docsFromRecords({
      projects: [{ ...base, id: 'p1', name: 'Thesis', objective: 'Study coffee', scope: 'Kenya', tags: ['msc'], type: 'thesis', status: 'active' } as Project],
      tasks: [
        { ...base, id: 't1', projectId: 'p1', title: 'Draft', description: 'Chapter 2', tags: [], checklist: [{ id: 'c', text: 'cite Smith', done: false }], acceptance: [], status: 'ready' } as unknown as Task,
        { ...base, id: 't2', projectId: 'p1', title: 'Gone', description: '', tags: [], checklist: [], acceptance: [], deletedAt: 'x' } as unknown as Task,
      ],
      requirements: [{ ...base, id: 'r1', projectId: 'p1', ref: 'REQ-001', title: 'Export PDF', description: 'Printable', acceptanceCriteria: ['A4'], source: 'brief', priority: 'must', reviewStatus: 'approved' } as unknown as Requirement],
      notes: [
        { ...base, id: 'n1', kind: 'text', title: 'Meeting', body: 'Discussed pricing', tags: ['client'] } as unknown as Note,
        { ...base, id: 'n2', kind: 'sketch', title: 'Whiteboard', body: 'hidden body', tags: ['arch'], transcription: 'queue design' } as unknown as Note,
        { ...base, id: 'n3', kind: 'sketch', title: '', body: '', tags: [] } as unknown as Note,
      ],
      clients: [{ ...base, id: 'c1', name: 'Acme Ltd', email: 'ap@acme.test', notes: 'secret notes' } as unknown as Client],
      invoices: [{ ...base, id: 'i1', clientId: 'c1', number: 'FYR-0001', currency: 'KES', status: 'partially_paid', notes: 'private note', projectId: 'p1' } as unknown as Invoice],
    });
    const ix = new SearchIndex();
    for (const d of docs) ix.upsert(d);
    const q = (s: string) => ix.search(s, { workspaceId: 'ws' }).map((h) => `${h.entity}:${h.id}`);
    expect(q('Smith')).toEqual(['task:t1']);
    expect(q('gone')).toEqual([]);
    expect(q('REQ-001')).toEqual(['requirement:r1']);
    expect(q('pricing')).toEqual(['note:n1']);
    expect(q('queue')).toEqual(['note:n2']);
    expect(q('hidden')).toEqual([]);
    expect(q('sketch')).toEqual(['note:n3']);
    expect(q('acme').sort()).toEqual(['client:c1', 'invoice:i1']);
    expect(q('secret')).toEqual([]);
    expect(q('private')).toEqual([]);
    expect(q('FYR-0001')).toEqual(['invoice:i1']);
    expect(q('partially paid kes')).toEqual(['invoice:i1']);
    const noTx = docsFromRecords({ notes: [{ ...base, id: 'n2', kind: 'sketch', title: 'W', body: '', tags: [], transcription: 'queue' } as unknown as Note] }, { includeTranscriptions: false });
    expect(noTx[0]?.text).toBe('');
  });
});
