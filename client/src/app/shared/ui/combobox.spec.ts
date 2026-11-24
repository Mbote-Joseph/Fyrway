import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { filterOptions, foldForSearch, type ComboOption } from './combobox.component';
import { clientComboOptions } from './client-options';
import type { Client } from '../../core/model/types';

const base = { workspaceId: 'w', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', version: 1, deletedAt: null };
const client = (o: Partial<Client>): Client => ({ ...base, id: o.name ?? 'x', name: 'x', defaultCurrency: 'USD', ...o });

describe('searchable picker', () => {
  const opts: ComboOption[] = [
    { value: '1', label: 'Karim Haddad', hint: 'Individual · +971 55 000 1234', keywords: '971550001234 550001234 0550001234' },
    { value: '2', label: 'Yusuf Karim Hadi', hint: 'Individual · +971 50 000 6660' },
    { value: '3', label: 'Café Noir', keywords: 'hello@cafe.example Amina' },
  ];

  it('matches words anywhere, label prefixes first, ignoring case and accents', () => {
    expect(filterOptions(opts, 'karim').map((o) => o.value)).toEqual(['1', '2']);
    expect(filterOptions(opts, 'karim had').map((o) => o.value)).toEqual(['1', '2']);
    expect(filterOptions(opts, 'cafe').map((o) => o.value)).toEqual(['3']);
    expect(filterOptions(opts, 'AMINA').map((o) => o.value)).toEqual(['3']);
    expect(filterOptions(opts, '').length).toBe(3);
    expect(filterOptions(opts, 'zzz')).toEqual([]);
    expect(foldForSearch('Ça Été')).toBe('ca ete');
  });

  it('matches phone numbers however they are typed', () => {
    expect(filterOptions(opts, '055 000').map((o) => o.value)).toEqual(['1']);
    expect(filterOptions(opts, '+971 50 000 6').map((o) => o.value)).toEqual(['2']);
    expect(filterOptions(opts, '0550001234').map((o) => o.value)).toEqual(['1']);
  });

  it('builds client options with "Me" first, type and phone as hint, members searchable, archived hidden', () => {
    const list = clientComboOptions([
      client({ id: 'b', name: 'Beta', phone: '+254712345678', members: [{ id: 'm', name: 'Dana Reyes', phone: '+971501234567' }], kind: 'group' }),
      client({ id: 'a', name: 'Alpha', archivedAt: '2026-11-01T00:00:00Z' }),
      client({ id: 'me', name: 'Me (personal)', kind: 'self' }),
    ]);
    expect(list.map((o) => o.value)).toEqual(['me', 'b']);
    expect(list[1].hint).toBe('Group · +254 712 345 678');
    expect(filterOptions(list, 'dana').map((o) => o.value)).toEqual(['b']);
    expect(filterOptions(list, '050 123 4567').map((o) => o.value)).toEqual(['b']);
    expect(clientComboOptions([client({ id: 'a', name: 'Alpha', archivedAt: 'x' })], { currentId: 'a' })[0].hint).toContain('Archived');
  });
});
