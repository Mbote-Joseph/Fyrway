import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATES, chatOpening, firstName, renderMessage, whatsappSettings, type MessageContext } from './messages';

const ctx = (o: Partial<MessageContext> = {}): MessageContext => ({
  clientName: '~Saeed Alkhanbouli', number: 'FYR-0007', currency: 'USD', total: '95.00', balance: '95.00',
  dueDate: '2026-12-01', today: '2026-11-18', business: 'Mbote Studio',
  paymentMethods: [{ label: 'Bank transfer', details: 'Emirates NBD\nIBAN AE07 0331 2345' }], at: new Date(2026, 10, 18, 9), ...o,
});

describe('WhatsApp messages', () => {
  it('writes the invoice message with first name, amount, due date and how to pay', () => {
    expect(renderMessage(DEFAULT_TEMPLATES.invoice, ctx())).toBe(
      'Good morning Saeed, please find invoice FYR-0007 for USD 95.00, due on 1 December 2026.\n\nBank transfer:\nEmirates NBD\nIBAN AE07 0331 2345\n\nThank you,\nMbote Studio',
    );
  });

  it('uses the contact person’s first name when one is chosen', () => {
    expect(renderMessage('Hi {name}', ctx({ contactName: 'Amina Yusuf' }))).toBe('Hi Amina');
    expect(firstName('B/ ADU Project Butti')).toBe('B/ ADU Project Butti');
    expect(firstName('A ~Saeed')).toBe('A ~Saeed');
  });

  it('phrases reminders for future, today and overdue dates', () => {
    expect(renderMessage('{due_phrase}', ctx({ dueDate: '2026-11-20' }))).toBe('is due on 20 November 2026');
    expect(renderMessage('{due_phrase}', ctx({ dueDate: '2026-11-18' }))).toBe('is due today');
    expect(renderMessage('{due_phrase}', ctx({ dueDate: '2026-11-17' }))).toBe('was due on 17 November 2026 (1 day ago)');
    expect(renderMessage('{due_phrase}', ctx({ dueDate: '2026-11-08' }))).toBe('was due on 8 November 2026 (10 days ago)');
    expect(renderMessage(DEFAULT_TEMPLATES.reminder, ctx({ balance: '45.50', dueDate: '2026-11-08' }))).toContain('invoice FYR-0007 for USD 45.50 was due on 8 November 2026');
  });

  it('writes receipts, drops empty sections and keeps unknown placeholders', () => {
    const m = renderMessage(DEFAULT_TEMPLATES.receipt, ctx({ paidAmount: '95.00', paidDate: '2026-11-17', paymentMethods: [] }));
    expect(m).toBe('Good morning Saeed, thank you! We received USD 95.00 on 17 November 2026 for invoice FYR-0007. Your receipt is attached.\n\nMbote Studio');
    expect(renderMessage('{payment_methods}\n\n\n\nBye {nope}', ctx({ paymentMethods: [] }))).toBe('Bye {nope}');
  });

  it('falls back to default templates and is on by default', () => {
    expect(whatsappSettings(null)).toMatchObject({ enabled: true, invoiceTemplate: DEFAULT_TEMPLATES.invoice });
    expect(whatsappSettings({ whatsapp: { enabled: false, reminderTemplate: '  ' } })).toMatchObject({ enabled: false, reminderTemplate: DEFAULT_TEMPLATES.reminder });
  });

  it('greets by the time where the recipient is', () => {
    // 08:30 UTC: 11:30 in Nairobi, 12:30 in Dubai.
    const at = new Date('2026-11-18T08:30:00Z');
    expect(renderMessage('{greeting} {name}', ctx({ at, recipientPhone: '+254712345678' }))).toBe('Good morning Saeed');
    expect(renderMessage('{greeting} {name}', ctx({ at, recipientPhone: '+971554493363' }))).toBe('Good afternoon Saeed');
    expect(chatOpening('~Saeed Alkhanbouli', '+971554493363', at)).toBe('Good afternoon Saeed, ');
    expect(chatOpening('', '+971554493363', new Date('2026-11-18T20:30:00Z'))).toBe('Hi there, ');
    expect(chatOpening('Saeed', '+971554493363', new Date('2026-11-18T20:30:00Z'))).toBe('Hello Saeed, ');
  });

  it('upgrades a saved copy of the old default greeting but keeps your own wording', () => {
    const old = DEFAULT_TEMPLATES.invoice.replace('{greeting}', 'Hi');
    expect(whatsappSettings({ whatsapp: { invoiceTemplate: old } }).invoiceTemplate).toBe(DEFAULT_TEMPLATES.invoice);
    expect(whatsappSettings({ whatsapp: { invoiceTemplate: 'Dear {name}' } }).invoiceTemplate).toBe('Dear {name}');
  });
});
