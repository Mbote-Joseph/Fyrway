import { describe, expect, it } from 'vitest';
import { highlight, routeFor } from './search-index';

describe('search view helpers', () => {
  it('highlights matched prefixes', () => {
    expect(highlight('Literature review', 'lit rev').filter((p) => p.m).map((p) => p.t)).toEqual(['Lit', 'rev']);
    expect(highlight('Nothing', '')).toEqual([{ t: 'Nothing', m: false }]);
  });
  it('routes each result type to its detail', () => {
    expect(routeFor('task', 't1')).toBe('/tasks/t1');
    expect(routeFor('requirement', 'r1', 'p1')).toBe('/projects/p1/requirements');
    expect(routeFor('invoice', 'i1')).toBe('/invoices/i1');
  });
});
