import { describe, expect, it } from 'vitest';
import { csvCell, guardFormula, parseCsv, toCsv } from './csv';

describe('csv', () => {
  it('quotes per RFC 4180 and ends records with CRLF', () => {
    const s = toCsv(['a', 'b'], [['x,y', 'say "hi"'], ['line\nbreak', ' padded '], [null, undefined], [1.5, 10n], [true, '']]);
    expect(s).toBe('a,b\r\n"x,y","say ""hi"""\r\n"line\nbreak"," padded "\r\n,\r\n1.5,10\r\ntrue,\r\n');
  });
  it('guards spreadsheet formulas but not plain numbers', () => {
    for (const f of ['=SUM(A1)', '+1+1', '-2+3', '@cmd', '\tx', '\rx']) expect(guardFormula(f).startsWith("'")).toBe(true);
    expect(guardFormula('-10.00')).toBe('-10.00');
    expect(guardFormula('Normal')).toBe('Normal');
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell(Number.NaN)).toBe('');
    expect(csvCell(-5)).toBe('-5');
  });
  it('round-trips through the parser, with optional BOM', () => {
    const rows = [['Number', 'Client'], ['FYR-0001', 'Acme, "Ltd"'], ['', 'multi\r\nline'], ['ü', '']];
    const s = toCsv(rows[0] as string[], rows.slice(1), { bom: true });
    expect(s.startsWith('﻿')).toBe(true);
    expect(parseCsv(s)).toEqual(rows);
    expect(parseCsv('a,b\nc,d')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseCsv('')).toEqual([]);
  });
});
