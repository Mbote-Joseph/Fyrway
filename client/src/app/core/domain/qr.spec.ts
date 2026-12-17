import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import type { IssuerDetails } from '../model/types';
import { INVOICE_QR_BUDGET, invoiceHtml, invoicePdf, invoiceQrText, receiptHtml, receiptPdf, receiptQrText, type InvoiceDocInput, type ReceiptDocInput } from './export';
import { computeInvoiceTotals } from './money';
import { qrMatrix, qrSvg, utf8Length } from './qr';

/** Renders a module matrix to pixels and decodes it as a phone camera would. */
export function decodeQr(m: boolean[][], scale = 4): string | null {
  const q = 4;
  const n = m.length + 2 * q;
  const px = n * scale;
  const data = new Uint8ClampedArray(px * px * 4);
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const r = Math.floor(y / scale) - q;
      const c = Math.floor(x / scale) - q;
      const dark = r >= 0 && c >= 0 && r < m.length && c < m.length && m[r]?.[c];
      const i = (y * px + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = dark ? 0 : 255;
      data[i + 3] = 255;
    }
  }
  const res = jsQR(data, px, px, { inversionAttempts: 'dontInvert' });
  if (!res) return null;
  return new TextDecoder('utf-8').decode(new Uint8Array(res.binaryData));
}

const issuer: IssuerDetails = {
  businessName: 'Ember Studio',
  phone: '+254700000001',
  email: 'billing@ember.test',
  invoicePrefix: 'FYR',
  defaultCurrency: 'KES',
  defaultPaymentTermsDays: 14,
};

function doc(nLines = 3, over: Partial<InvoiceDocInput> = {}): InvoiceDocInput {
  const lines = Array.from({ length: nLines }, (_, i) => ({
    description: i === 0 ? 'Design sprint — discovery & “wireframes”' : `Development work package ${i}`,
    quantity: i === 0 ? '1.5' : '10',
    unitRate: '12500.00',
    discountPercent: i === 1 ? '10' : '0',
    order: i,
  }));
  const invoice = {
    number: 'FYR-0007', currency: 'KES' as const, issueDate: '2026-11-16', dueDate: '2026-11-30', discountPercent: '5', taxRate: '16',
    taxLabel: 'VAT', notes: '', paymentInstructions: '',
    paymentMethods: [{ id: 'm1', label: 'M-Pesa Paybill', details: 'Paybill 123456\nAccount FYR-0007' }],
  };
  return {
    invoice, lines, totals: computeInvoiceTotals(lines, invoice, ['10000']), issuer,
    client: { name: 'Acme Kenya Ltd' }, project: { name: 'Website rebuild' }, statusLabel: 'Partially paid', ...over,
  };
}

describe('qrMatrix', () => {
  it('round-trips UTF-8 text through a real decoder', () => {
    const t = 'Invoice FYR-0007 · café — شكرا · KES 1,250.00';
    expect(decodeQr(qrMatrix(t))).toBe(t);
  });

  it('svg has an accessible name and escapes it', () => {
    const svg = qrSvg('hello', 'QR <invoice>');
    expect(svg).toContain('aria-label="QR &lt;invoice&gt;"');
    expect(svg.startsWith('<svg')).toBe(true);
  });
});

describe('invoiceQrText', () => {
  it('holds the invoice as it is: number, status, parties, dates, every line, totals and how to pay', () => {
    const t = invoiceQrText(doc());
    expect(t).toBe(
      [
        'INVOICE FYR-0007',
        'Status: Partially paid',
        'From: Ember Studio · +254 700 000 001 · billing@ember.test',
        'Bill to: Acme Kenya Ltd',
        'Project: Website rebuild',
        'Issued: 16 November 2026',
        'Payment due: 30 November 2026',
        '',
        'Items (KES):',
        '1. Design sprint — discovery & “wireframes”: 1.5 x 12,500.00 = 18,750.00',
        '2. Development work package 1: 10 x 12,500.00 -10% = 112,500.00',
        '3. Development work package 2: 10 x 12,500.00 = 125,000.00',
        '',
        'Subtotal: KES 256,250.00',
        'Discount (5%): KES -12,812.50',
        'VAT (16%): KES 38,950.00',
        'Total: KES 282,387.50',
        'Paid: KES 10,000.00',
        'Balance due: KES 272,387.50',
        '',
        'How to pay:',
        'M-Pesa Paybill: Paybill 123456, Account FYR-0007',
      ].join('\n'),
    );
    expect(decodeQr(qrMatrix(t))).toBe(t);
  });

  it('keeps long invoices scannable: later items are counted, totals and payment stay', () => {
    const t = invoiceQrText(doc(60));
    expect(utf8Length(t)).toBeLessThanOrEqual(INVOICE_QR_BUDGET);
    expect(t).toMatch(/…and \d+ more items/);
    expect(t).toContain('Balance due: KES');
    expect(t).toContain('How to pay:');
    expect(decodeQr(qrMatrix(t))).toBe(t);
  });

  it('quotes use their own title and deposit row', () => {
    const d = doc(2, { kind: { title: 'Quote', dueLabel: 'Valid until', deposit: { percent: '50', amount: '100.00' }, noBalance: true } });
    const t = invoiceQrText(d);
    expect(t.startsWith('QUOTE FYR-0007')).toBe(true);
    expect(t).toContain('Valid until: 30 November 2026');
    expect(t).toContain('Deposit to start (50%): KES 100.00');
    expect(t).not.toContain('Balance due');
  });
});

describe('invoice documents carry the QR code', () => {
  const latin = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
  it('PDF prints the code and its caption; can be turned off', () => {
    expect(latin(invoicePdf(doc(), { compress: false }))).toContain('Scan for the invoice details');
    expect(latin(invoicePdf(doc(), { compress: false, qr: false }))).not.toContain('Scan for the invoice details');
  });
  it('PDF of a very long invoice still renders on several pages', () => {
    expect(invoicePdf(doc(120)).length).toBeGreaterThan(1000);
  });
  it('HTML embeds an SVG code', () => {
    const h = invoiceHtml(doc());
    expect(h).toContain('<figure class="qr"><svg');
    expect(h).toContain('aria-label="QR code with the details of invoice FYR-0007"');
  });
});


describe('receipt QR code', () => {
  const latin = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
  const part: ReceiptDocInput = {
    number: 'FYR-0007-R1', issuer, receivedFrom: 'Sample Traders Ltd', project: 'Website', invoiceNumber: 'FYR-0007',
    currency: 'KES', amount: '20000.00', paidDate: '2026-12-10', reference: 'M-Pesa · QJK3XY12AB',
    invoiceTotal: '50000.00', paidToDate: '20000.00', balance: '30000.00', note: 'Deposit for phase 1',
  };
  const full: ReceiptDocInput = { ...part, number: 'FYR-0007-R2', amount: '30000.00', paidDate: '2026-12-16', reference: null, paidToDate: '50000.00', balance: '0.00', note: null };

  it('holds the same details as the printed receipt, and says part payment while a balance remains', () => {
    const t = receiptQrText(part);
    expect(t).toBe([
      'RECEIPT FYR-0007-R1',
      'Status: PART PAYMENT',
      'From: Ember Studio · +254 700 000 001 · billing@ember.test',
      'Amount received: KES 20,000.00',
      'Received from: Sample Traders Ltd',
      'Payment date: 10 December 2026',
      'For invoice: FYR-0007',
      'Project: Website',
      'Paid by: M-Pesa · QJK3XY12AB',
      'Invoice total: KES 50,000.00',
      'Paid to date: KES 20,000.00',
      'Balance remaining: KES 30,000.00',
      'Note: Deposit for phase 1',
    ].join('\n'));
    expect(decodeQr(qrMatrix(t))).toBe(t);
    const f = receiptQrText(full);
    expect(f).toContain('Status: PAID IN FULL');
    expect(f).toContain('Balance remaining: KES 0.00');
    expect(f).not.toContain('Paid by');
    expect(decodeQr(qrMatrix(f))).toBe(f);
  });

  it('a very long note is shortened so the code still fits', () => {
    const t = receiptQrText({ ...part, note: 'word '.repeat(400) });
    expect(utf8Length(t)).toBeLessThanOrEqual(INVOICE_QR_BUDGET);
    expect(t).toContain('Balance remaining: KES 30,000.00');
    expect(decodeQr(qrMatrix(t))).toBe(t);
  });

  it('is always on the PDF and the HTML receipt', () => {
    const pdf = latin(receiptPdf(part, { compress: false }));
    expect(pdf).toContain('Scan for the receipt details');
    expect(pdf).toContain('PART PAYMENT');
    expect(latin(receiptPdf(full, { compress: false }))).toContain('PAID IN FULL');
    const html = receiptHtml(part);
    expect(html).toContain('<svg');
    expect(html).toContain('QR code with the details of receipt FYR-0007-R1');
  });
});
