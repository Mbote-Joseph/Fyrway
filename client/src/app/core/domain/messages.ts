/**
 * Ready-written WhatsApp messages for invoices, payment reminders and receipts.
 * Templates are plain text with {placeholders}; unknown placeholders are left as typed.
 */
import type { CurrencyCode, IssuerDetails } from '../model/types';
import { formatMoney } from './money';

export type MessageKind = 'invoice' | 'reminder' | 'receipt' | 'quote';

export interface WhatsAppSettings {
  /** Show the WhatsApp buttons (they are always optional; nothing is sent automatically). */
  enabled: boolean;
  invoiceTemplate: string;
  reminderTemplate: string;
  receiptTemplate: string;
  quoteTemplate: string;
}

export const DEFAULT_TEMPLATES: Record<MessageKind, string> = {
  invoice: 'Hi {name}, please find invoice {number} for {total}, due on {due_date}.\n\n{payment_methods}\n\nThank you,\n{business}',
  reminder:
    'Hi {name}, a friendly reminder that invoice {number} for {balance} {due_phrase}. If you have already paid, please ignore this message. Thank you!\n\n{payment_methods}\n\n{business}',
  receipt: 'Hi {name}, thank you! We received {paid_amount} on {paid_date} for invoice {number}. Your receipt is attached.\n\n{business}',
  quote: 'Hi {name}, please find quote {number} for {total}, valid until {due_date}.{deposit_phrase}\n\nLet me know if you have any questions.\n{business}',
};

export const PLACEHOLDER_HELP: { key: string; meaning: string }[] = [
  { key: '{name}', meaning: 'first name of the contact person, else the client' },
  { key: '{client}', meaning: 'client name' },
  { key: '{number}', meaning: 'invoice number' },
  { key: '{total}', meaning: 'invoice total' },
  { key: '{balance}', meaning: 'amount still due' },
  { key: '{due_date}', meaning: 'due date' },
  { key: '{due_phrase}', meaning: '“is due on …” or “was due on … (N days ago)”' },
  { key: '{payment_methods}', meaning: 'how to pay (methods on the invoice)' },
  { key: '{paid_amount}', meaning: 'payment received (receipts)' },
  { key: '{deposit_phrase}', meaning: '“A deposit of … is needed to start.” (quotes with a deposit)' },
  { key: '{paid_date}', meaning: 'payment date (receipts)' },
  { key: '{business}', meaning: 'your business name' },
];

export function whatsappSettings(issuer: Pick<IssuerDetails, 'whatsapp'> | null | undefined): WhatsAppSettings {
  const w = issuer?.whatsapp;
  return {
    enabled: w?.enabled ?? true,
    invoiceTemplate: w?.invoiceTemplate?.trim() ? w.invoiceTemplate : DEFAULT_TEMPLATES.invoice,
    reminderTemplate: w?.reminderTemplate?.trim() ? w.reminderTemplate : DEFAULT_TEMPLATES.reminder,
    receiptTemplate: w?.receiptTemplate?.trim() ? w.receiptTemplate : DEFAULT_TEMPLATES.receipt,
    quoteTemplate: w?.quoteTemplate?.trim() ? w.quoteTemplate : DEFAULT_TEMPLATES.quote,
  };
}

export interface MessageContext {
  clientName: string;
  /** Contact person ("Attn") if chosen. */
  contactName?: string | null;
  number: string;
  currency: CurrencyCode;
  total: string;
  balance: string;
  dueDate?: string | null;
  today: string;
  business: string;
  paymentMethods?: readonly { label: string; details: string }[] | null;
  paidAmount?: string | null;
  paidDate?: string | null;
  /** Quotes: deposit needed to start (with tax). */
  deposit?: string | null;
}

const LONG_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export function longDate(iso: string | null | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '';
  return LONG_DATE.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** First word of a person's name; client names with no clear first name are used whole. */
export function firstName(name: string): string {
  const clean = name.replace(/^[~\s]+/, '').trim();
  const first = clean.split(/\s+/)[0] ?? '';
  return first.length >= 2 && /^[\p{L}'’-]+$/u.test(first) ? first : clean;
}

export function renderMessage(template: string, c: MessageContext): string {
  const days = c.dueDate ? daysBetween(c.dueDate.slice(0, 10), c.today) : 0;
  const due = longDate(c.dueDate);
  const duePhrase = !due
    ? 'is due'
    : days > 0
      ? `was due on ${due} (${days} ${days === 1 ? 'day' : 'days'} ago)`
      : days === 0
        ? 'is due today'
        : `is due on ${due}`;
  const methods = (c.paymentMethods ?? [])
    .filter((m) => m.label.trim() || m.details.trim())
    .map((m) => `${m.label.trim()}:\n${m.details.trim()}`)
    .join('\n\n');
  const values: Record<string, string> = {
    name: firstName(c.contactName?.trim() || c.clientName),
    client: c.clientName,
    number: c.number,
    total: formatMoney(c.total, c.currency),
    balance: formatMoney(c.balance, c.currency),
    due_date: due || 'on receipt',
    due_phrase: duePhrase,
    payment_methods: methods,
    paid_amount: c.paidAmount ? formatMoney(c.paidAmount, c.currency) : '',
    paid_date: longDate(c.paidDate),
    business: c.business,
    deposit_phrase: c.deposit && Number(c.deposit) > 0 ? ` A deposit of ${formatMoney(c.deposit, c.currency)} is needed to start.` : '',
  };
  return template
    .replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in values ? values[k] : m))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
