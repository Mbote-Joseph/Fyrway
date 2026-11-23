import { describe, expect, it } from 'vitest';
import { clientCards, nameForPhone, vcard, vcards } from './vcard';

describe('contact cards', () => {
  it('writes a card WhatsApp can match, with the name used in Fyrway', () => {
    const v = vcard({ name: '~Saeed  Alkhanbouli', phone: '+971554493363', email: 's@example.com' });
    expect(v).toContain('FN:Saeed Alkhanbouli\r\n');
    expect(v).toContain('N:Alkhanbouli;Saeed;;;\r\n');
    expect(v).toContain('TEL;TYPE=CELL;waid=971554493363:+971554493363\r\n');
    expect(v).toContain('EMAIL;TYPE=INTERNET:s@example.com');
    expect(v.endsWith('END:VCARD\r\n')).toBe(true);
  });

  it('escapes separators and never breaks out of a line', () => {
    const v = vcard({ name: 'Acme, Ltd; "North"\nTEL:+1', phone: '+254712345678' });
    expect(v).toContain('FN:Acme\\, Ltd\\; "North" TEL:+1\r\n');
    expect(v.split('\r\n').filter((l) => l.startsWith('TEL'))).toHaveLength(1);
    expect(vcard({ name: 'A', phone: '+254712345678', org: 'One\nTwo' })).toContain('ORG:One\\nTwo\r\n');
  });

  it('includes a group and its members once per number and skips bad numbers and "Me"', () => {
    const cards = clientCards({
      name: 'Acme', kind: 'group', phone: '+254700000001',
      members: [
        { id: '1', name: 'Amina Yusuf', phone: '+254700000002', role: 'Finance' },
        { id: '2', name: 'Copy', phone: '+254700000001' },
        { id: '3', name: 'No phone' },
      ],
    });
    const text = vcards(cards);
    expect(text.match(/BEGIN:VCARD/g)).toHaveLength(2);
    expect(text).toContain('TITLE:Finance');
    expect(clientCards({ name: 'Me (personal)', kind: 'self', phone: '+254700000009' })).toEqual([]);
  });

  it('finds the name behind a number', () => {
    const list = [{ name: '~Saeed', phone: '+971554493363' }, { name: 'Acme', phone: '+254700000001', members: [{ id: '1', name: 'Amina', phone: '+254700000002' }] }];
    expect(nameForPhone(list, '+971554493363')).toBe('Saeed');
    expect(nameForPhone(list, '+254700000002')).toBe('Amina');
    expect(nameForPhone(list, '+254711111111')).toBeNull();
  });
});
