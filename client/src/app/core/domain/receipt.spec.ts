import { describe, expect, it } from 'vitest';
import type { Invoice, IssuerDetails, Payment } from '../model/types';
import { receiptHtml, receiptPdf } from './export';
import { buildReceipt, orderedPayments, receiptDefaults, receiptNumber } from './receipt';

const base = { workspaceId: 'w', version: 1, deletedAt: null };
const pay = (id: string, date: string, amount: string, createdAt = `${date}T10:00:00Z`): Payment => ({
  ...base, id, invoiceId: 'i1', date, amount, reference: id === 'p2' ? 'M-Pesa Paybill · QJK3XY12AB' : '', paymentKey: id, createdAt, updatedAt: createdAt,
});
const inv: Invoice = {
  ...base, id: 'i1', clientId: 'c1', number: 'FYR-0007', currency: 'AED', status: 'partially_paid', discountPercent: '0', taxRate: '0',
  taxLabel: 'VAT', notes: '', paymentInstructions: '', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
  clientSnapshot: { name: '~Saeed Alkhanbouli' }, attention: null,
};
const issuer: IssuerDetails = { businessName: 'Mbote Studio', invoicePrefix: 'FYR', defaultCurrency: 'AED', defaultPaymentTermsDays: 14, phone: '+971547100848' };
const payments = [pay('p2', '2026-11-10', '300.00'), pay('p1', '2026-11-05', '200.00'), pay('p3', '2026-11-10', '500.00', '2026-11-10T12:00:00Z')];

describe('receipts', () => {
  it('numbers receipts in payment order and keeps running totals', () => {
    const ordered = orderedPayments(payments, 'i1');
    expect(ordered.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    expect(receiptNumber('FYR-0007', ordered, 'p2')).toBe('FYR-0007-R2');
    const r = buildReceipt({ invoice: inv, issuer, payment: payments[0], payments, invoiceTotal: '1000.00', defaults: receiptDefaults(inv, 'Saeed', 'Villa fit-out') });
    expect(r).toMatchObject({ number: 'FYR-0007-R2', amount: '300.00', paidToDate: '500.00', balance: '500.00', receivedFrom: '~Saeed Alkhanbouli', project: 'Villa fit-out' });
    const last = buildReceipt({ invoice: inv, issuer, payment: payments[2], payments, invoiceTotal: '1000.00', defaults: receiptDefaults(inv, null, null) });
    expect(last).toMatchObject({ number: 'FYR-0007-R3', paidToDate: '1000.00', balance: '0.00', project: '' });
  });

  it('uses the edited name and project (an empty project hides it), else the contact person', () => {
    const withContact = { ...inv, attention: { name: 'Amina Yusuf' } };
    const d = receiptDefaults(withContact, 'Client', 'Project A');
    expect(d.receivedFrom).toBe('Amina Yusuf');
    const r = buildReceipt({ invoice: withContact, issuer, payment: payments[1], payments, invoiceTotal: '1000.00', defaults: d, override: { receivedFrom: 'Saeed Holdings LLC', project: '' } });
    expect(r.receivedFrom).toBe('Saeed Holdings LLC');
    expect(r.project).toBe('');
    const r2 = buildReceipt({ invoice: withContact, issuer, payment: payments[1], payments, invoiceTotal: '1000.00', defaults: d, override: { receivedFrom: '  ', project: 'Phase 2 handover' } });
    expect(r2).toMatchObject({ receivedFrom: 'Amina Yusuf', project: 'Phase 2 handover' });
  });

  it('renders a PDF and escaped HTML with the receipt details', () => {
    const r = buildReceipt({ invoice: inv, issuer, payment: payments[0], payments, invoiceTotal: '1000.00', defaults: { receivedFrom: '<b>Saeed</b>', project: 'Villa' } });
    const pdf = new TextDecoder('latin1').decode(receiptPdf(r, { compress: false }));
    expect(pdf.startsWith('%PDF')).toBe(true);
    for (const s of ['(Receipt FYR-0007-R2)', '(AED 300.00)', '(Villa)', '(M-Pesa Paybill \\267 QJK3XY12AB)']) expect(pdf.includes(s) || pdf.includes(s.replace('\\267', '·'))).toBe(true);
    const html = receiptHtml(r);
    expect(html).toContain('&lt;b&gt;Saeed&lt;/b&gt;');
    expect(html).toContain('AED 500.00'); // balance remaining
    expect(html).toContain('+971 54 710 0848');
  });
});
