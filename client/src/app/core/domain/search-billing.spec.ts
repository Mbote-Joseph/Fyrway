import { describe, expect, it } from 'vitest';
import type { Client, Invoice } from '../model/types';
import { SearchIndex, amountMatches, amountSearchForms, docsFromRecords, parseAmountQuery } from './search';
import { phoneQueryDigits } from './phone';

const base = { workspaceId: 'ws', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', version: 1, deletedAt: null };
const client = (over: Partial<Client>): Client => ({ ...base, id: 'c1', name: 'Acme', defaultCurrency: 'KES', ...over });
const invoice = (over: Partial<Invoice>): Invoice => ({
  ...base, id: 'i1', clientId: 'c1', currency: 'KES', status: 'issued', number: 'FYR-0007', discountPercent: '0', taxRate: '0',
  taxLabel: 'Tax', notes: '', paymentInstructions: '', ...over,
});

function index() {
  const ix = new SearchIndex();
  const clients = [
    client({ phone: '+254712345678', members: [{ id: 'm', name: 'Amina Yusuf', phone: '+971501234567', role: 'Finance' }] }),
    client({ id: 'c2', name: 'Beta Ltd', phone: '+254733000111' }),
  ];
  const invoices = [invoice({}), invoice({ id: 'i2', clientId: 'c2', number: 'FYR-0008' })];
  const invoiceTotals = new Map([
    ['i1', { total: '1500.00', paid: '500.00', balance: '1000.00' }],
    ['i2', { total: '23450.50', paid: '0.00', balance: '23450.50' }],
  ]);
  for (const d of docsFromRecords({ clients, invoices, invoiceTotals })) ix.upsert(d);
  return ix;
}
const ids = (ix: SearchIndex, q: string) => ix.search(q, { workspaceId: 'ws' }).map((h) => `${h.entity}:${h.id}`).sort();

describe('search by phone and amount', () => {
  it('finds a client by any common form of its phone number, and by a member’s number or name', () => {
    const ix = index();
    for (const q of ['254712345678', '712345678', '0712345678']) expect(ids(ix, q)).toEqual(['client:c1']);
    // How the app turns a spaced or "+" query into digits (leading 0 dropped).
    expect(phoneQueryDigits('0712 345 678')!.replace(/^0+/, '')).toBe('712345678');
    expect(ids(ix, '971501234567')).toEqual(['client:c1']);
    expect(ids(ix, 'amina')).toEqual(['client:c1']);
    expect(ids(ix, '0733000111')).toEqual(['client:c2']);
  });

  it('finds invoices by total or pending amount, written with or without separators and currency', () => {
    const ix = index();
    expect(ids(ix, '1500')).toContain('invoice:i1');
    expect(ids(ix, '1,500.00')).toContain('invoice:i1');
    expect(ids(ix, 'KES 1,000')).toEqual(['invoice:i1']); // pending balance
    expect(ids(ix, '23450.50')).toEqual(['invoice:i2']);
    expect(ids(ix, '23,450')).toEqual(['invoice:i2']);
  });

  it('parses and matches amount queries exactly', () => {
    expect(parseAmountQuery('1,500')).toEqual({ cents: 150000n, exact: false });
    expect(parseAmountQuery('KES 1500.5')).toEqual({ cents: 150050n, exact: true });
    expect(parseAmountQuery('1500 AED')).toEqual({ cents: 150000n, exact: false });
    expect(parseAmountQuery('15,00')).toBeNull();
    expect(parseAmountQuery('Acme')).toBeNull();
    expect(amountMatches('1500', ['1500.75'])).toBe(true);
    expect(amountMatches('1500.00', ['1500.75'])).toBe(false);
    expect(amountMatches('1,500.75', ['1500.75'])).toBe(true);
    expect(amountMatches('150', ['1500.00'])).toBe(false);
    expect(amountSearchForms({ total: '1234567.5', balance: '0.00' })).toEqual(['1234567.50', '1,234,567.50']);
  });
});
