import { describe, expect, it } from 'vitest';
import type { IssuerDetails } from '../model/types';
import { formatLongDate, ganttPdf, hexToRgb, imagePdf, invoiceHtml, invoicePdf, noteMarkdown, notePdf, pdfSafe, tablePdf, type InvoiceDocInput } from './export';
import { computeInvoiceTotals } from './money';

const PNG_1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
const pages = (b: Uint8Array) => (text(b).match(/\/Type \/Page[^s]/g) ?? []).length;

const issuer: IssuerDetails = {
  businessName: 'Ember Studio',
  contactName: 'Wanjiku M.',
  email: 'billing@ember.test',
  address: 'Ngong Rd\nNairobi',
  taxId: 'P051234567X',
  paymentInstructions: 'M-PESA Paybill 123456, account FYR',
  invoicePrefix: 'FYR',
  defaultCurrency: 'KES',
  defaultPaymentTermsDays: 14,
  accentColor: '#9F342E',
};

function input(over: Partial<InvoiceDocInput> = {}, nLines = 3): InvoiceDocInput {
  const lines = Array.from({ length: nLines }, (_, i) => ({
    description: i === 0 ? 'Design sprint — discovery & “wireframes”' : `Development work package ${i}`,
    quantity: i === 0 ? '1.5' : '10',
    unitRate: '12500.00',
    discountPercent: i === 1 ? '10' : '0',
    order: i,
  }));
  const invoice = { number: 'FYR-0007', currency: 'KES' as const, issueDate: '2026-11-16', dueDate: '2026-11-30', discountPercent: '5', taxRate: '16', taxLabel: 'VAT', notes: 'Thank you <3', paymentInstructions: '' };
  return {
    invoice,
    lines,
    totals: computeInvoiceTotals(lines, invoice, ['10000']),
    issuer,
    client: { name: 'Acme Kenya Ltd', email: 'ap@acme.test', address: 'Westlands', taxId: 'P0009' },
    project: { name: 'Website rebuild' },
    statusLabel: 'Partially paid',
    ...over,
  };
}

describe('helpers', () => {
  it('transliterates text for core PDF fonts', () => {
    expect(pdfSafe('“Smart” — quotes… café Zürich ş 漢')).toBe('"Smart" - quotes... café Zürich s ?');
    expect(pdfSafe(null)).toBe('');
    expect(formatLongDate('2026-11-16')).toBe('16 November 2026');
    expect(formatLongDate(null)).toBe('-');
    expect(hexToRgb('#FF755F')).toEqual([255, 117, 95]);
    expect(hexToRgb('nope', [1, 2, 3])).toEqual([1, 2, 3]);
  });
});

describe('invoicePdf', () => {
  it('produces a PDF with ISO-coded totals, due date, balance and instructions', () => {
    const b = invoicePdf(input(), { compress: false });
    const s = text(b);
    expect(s.startsWith('%PDF')).toBe(true);
    for (const needle of [
      'Invoice FYR-0007',
      'PARTIALLY PAID',
      'Acme Kenya Ltd',
      'Ember Studio',
      'Tax ID: P051234567X',
      'Website rebuild',
      '16 November 2026',
      '30 November 2026',
      'Amount ',
      'KES 256,250.00',
      'KES -12,812.50',
      'KES 38,950.00',
      'KES 282,387.50',
      'Balance due',
      'KES 272,387.50',
      'Please pay KES 272,387.50 by 30 November 2026.',
      'M-PESA Paybill 123456, account FYR',
      'VAT ',
      'Design sprint - discovery & "wireframes"',
    ])
      expect(s, needle).toContain(needle);
    expect(pages(b)).toBe(1);
  });
  it('uses the issuer logo when a data URL is present', () => {
    const s = text(invoicePdf(input({ issuer: { ...issuer, logoDataUrl: PNG_1x1 } }), { compress: false }));
    expect(s).toContain('/Subtype /Image');
    const bad = text(invoicePdf(input({ issuer: { ...issuer, logoDataUrl: 'data:image/png;base64,AAAA' } }), { compress: false }));
    expect(bad.startsWith('%PDF')).toBe(true);
  });
  it('pages long invoices and repeats the table header', () => {
    const b = invoicePdf(input({}, 120), { compress: false });
    expect(pages(b)).toBeGreaterThan(2);
    const headers = (text(b).match(/\(Description\)/g) ?? []).length;
    // every page holding line rows starts with the header (totals may spill onto a final page)
    expect(headers).toBeGreaterThanOrEqual(pages(b) - 1);
    expect(headers).toBeGreaterThan(2);
    expect(text(b)).toContain(`Page 1 of ${pages(b)}`);
  });
  it('compresses by default', () => {
    const c = invoicePdf(input());
    expect(text(c).startsWith('%PDF')).toBe(true);
    expect(text(c)).not.toContain('Acme Kenya Ltd');
  });
  it('labels drafts', () => {
    const s = text(invoicePdf(input({ invoice: { ...input().invoice, number: null }, statusLabel: 'Draft' }), { compress: false }));
    expect(s).toContain('Invoice DRAFT');
  });
});

describe('invoiceHtml', () => {
  it('renders a standalone, escaped, printable document', () => {
    const html = invoiceHtml(input({ client: { name: '<script>alert(1)</script>' } }));
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('KES 272,387.50');
    expect(html).toContain('@media print');
    expect(html).toContain('Thank you &lt;3');
    expect(html).toContain('M-PESA Paybill');
    const withLogo = invoiceHtml(input({ issuer: { ...issuer, logoDataUrl: PNG_1x1 } }));
    expect(withLogo).toContain('<img class="logo" src="data:image/png;base64,');
    const evil = invoiceHtml(input({ issuer: { ...issuer, logoDataUrl: 'data:image/png;base64,"onerror="x', accentColor: 'red;}' } }));
    expect(evil).not.toContain('onerror');
    expect(evil).toContain('--accent:#9F342E');
  });
});

describe('tablePdf', () => {
  it('pages 200 rows with a repeated header row', () => {
    const rows = Array.from({ length: 200 }, (_, i) => [`1.${i + 1}`, `Work package ${i + 1}`, i % 2 ? 'done' : 'ready', `${i}%`]);
    const b = tablePdf({ title: 'WBS export', subtitle: 'Thesis', columns: [{ header: 'Code', width: 1 }, { header: 'Title', width: 4 }, { header: 'Status' }, { header: 'Progress', align: 'right' }], rows }, { compress: false });
    const s = text(b);
    expect(s.startsWith('%PDF')).toBe(true);
    const n = pages(b);
    expect(n).toBeGreaterThan(3);
    expect((s.match(/\(Progress\)/g) ?? []).length).toBe(n);
    expect(s).toContain('Work package 200');
    expect(s).toContain(`Page ${n} of ${n}`);
  });
  it('handles empty tables and landscape', () => {
    const b = tablePdf({ title: 'Empty', columns: [{ header: 'A' }], rows: [], landscape: true }, { compress: false });
    expect(text(b)).toContain('No rows');
    expect(text(b)).toMatch(/\/MediaBox \[0 0 841\.8[89]\d* 595\.2[78]\d*\]/);
  });
});

describe('ganttPdf', () => {
  it('draws bars, milestones, baselines and today across multiple pages', () => {
    const rows = Array.from({ length: 70 }, (_, i) => ({
      code: `1.${i + 1}`,
      title: `Task ${i + 1}`,
      start: `2026-11-${String((i % 20) + 1).padStart(2, '0')}`,
      finish: `2026-12-${String((i % 20) + 5).padStart(2, '0')}`,
      progress: (i * 10) % 100,
      critical: i % 5 === 0,
      milestone: i % 9 === 0,
      baselineStart: '2026-11-01',
      baselineFinish: '2026-11-20',
    }));
    rows.push({ code: '9', title: 'No dates', start: null as unknown as string, finish: null as unknown as string, progress: 0, critical: false, milestone: false, baselineStart: '', baselineFinish: '' });
    const b = ganttPdf({ title: 'Senior project schedule', rows, from: '2026-11-01', to: '2027-01-15', today: '2026-11-16' }, { compress: false });
    const s = text(b);
    expect(s.startsWith('%PDF')).toBe(true);
    expect(pages(b)).toBeGreaterThan(1);
    for (const needle of ['Senior project schedule', 'Task 70', 'Today', 'Nov 2026', 'Dec 2026', 'Jan 2027', 'unscheduled', 'Task 6 \\(critical\\)']) expect(s, needle).toContain(needle);
    expect(s).toMatch(/\/MediaBox \[0 0 841\.8[89]\d* 595\.2[78]\d*\]/);
  });
  it('rejects invalid ranges', () => {
    expect(() => ganttPdf({ title: 'x', rows: [], from: '2026-12-01', to: '2026-11-01' })).toThrow();
  });
});

describe('imagePdf', () => {
  it('embeds the sketch PNG', () => {
    const b = imagePdf({ title: 'Whiteboard', pngDataUrl: PNG_1x1, width: 1200, height: 800 }, { compress: false });
    expect(text(b).startsWith('%PDF')).toBe(true);
    expect(text(b)).toContain('/Subtype /Image');
    expect(text(b)).toContain('Whiteboard');
    expect(() => imagePdf({ title: 'x', pngDataUrl: 'data:text/plain,hi', width: 1, height: 1 })).toThrow();
  });
});

describe('note exports', () => {
  const note = { title: 'Supervisor meeting', body: '- Trim chapter 2\n- Send “draft” Friday', kind: 'text' as const, tags: ['thesis'], context: 'Thesis', updatedAt: '2026-11-16T10:00:00.000Z' };

  it('renders Markdown with a heading, meta line and body', () => {
    const md = noteMarkdown(note);
    expect(md.startsWith('# Supervisor meeting\n\n_Thesis · Updated 16 November 2026 · #thesis_\n\n- Trim chapter 2')).toBe(true);
    expect(md.endsWith('\n')).toBe(true);
    expect(noteMarkdown({ title: ' ', body: '', kind: 'sticky' })).toBe('# Untitled note\n\n\n');
  });

  it('renders a paged PDF with the title and body text', () => {
    const b = notePdf(note, { compress: false });
    const t = text(b);
    expect(t.startsWith('%PDF')).toBe(true);
    expect(t).toContain('Supervisor meeting');
    expect(t).toContain('Trim chapter 2');
    expect(t).toContain('"draft"');
    const long = notePdf({ ...note, body: Array.from({ length: 200 }, (_, i) => `Line ${i}`).join('\n') }, { compress: false });
    expect(pages(long)).toBeGreaterThan(1);
  });
});
