/**
 * vCard 3.0 contact cards. WhatsApp shows the name saved in the phone's contacts, so saving
 * a client's card makes chats show the name used in Fyrway instead of a bare number.
 */
import type { Client } from '../model/types';
import { isInternationalPhone } from './phone';

export interface ContactCard {
  name: string;
  phone: string;
  email?: string | null;
  /** Organisation (group client the person belongs to). */
  org?: string | null;
  role?: string | null;
}

function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
}

/** Display name without the "~" WhatsApp puts before unsaved profile names. */
export function contactName(name: string): string {
  return name.replace(/^[~\s]+/, '').replace(/\s+/g, ' ').trim();
}

function nameParts(name: string): { family: string; given: string } {
  const words = name.split(' ');
  return words.length < 2 ? { given: name, family: '' } : { given: words.slice(0, -1).join(' '), family: words[words.length - 1] };
}

export function vcard(c: ContactCard): string {
  const fn = contactName(c.name) || c.phone;
  const { family, given } = nameParts(fn);
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${esc(fn)}`, `N:${esc(family)};${esc(given)};;;`, `TEL;TYPE=CELL;waid=${c.phone.slice(1)}:${c.phone}`];
  if (c.org?.trim()) lines.push(`ORG:${esc(c.org.trim())}`);
  if (c.role?.trim()) lines.push(`TITLE:${esc(c.role.trim())}`);
  if (c.email?.trim()) lines.push(`EMAIL;TYPE=INTERNET:${esc(c.email.trim())}`);
  lines.push('END:VCARD');
  return lines.join('\r\n') + '\r\n';
}

/** One file for any number of people (one card per phone number). */
export function vcards(cards: readonly ContactCard[]): string {
  const seen = new Set<string>();
  return cards
    .filter((c) => isInternationalPhone(c.phone) && !seen.has(c.phone) && !!seen.add(c.phone))
    .map(vcard)
    .join('');
}

/** Cards for a client and, for groups, its members. */
export function clientCards(c: Pick<Client, 'name' | 'kind' | 'phone' | 'email' | 'members'>): ContactCard[] {
  if (c.kind === 'self') return [];
  const out: ContactCard[] = [];
  if (isInternationalPhone(c.phone)) out.push({ name: c.name, phone: c.phone!, email: c.email, org: c.kind === 'group' ? c.name : null });
  for (const m of c.members ?? []) if (isInternationalPhone(m.phone)) out.push({ name: m.name, phone: m.phone!, email: m.email, org: c.name, role: m.role });
  return out;
}

/** Person or client whose saved number is this one (name in Fyrway for an unsaved WhatsApp number). */
export function nameForPhone(clients: readonly Pick<Client, 'name' | 'phone' | 'members'>[], e164: string | null | undefined): string | null {
  if (!isInternationalPhone(e164)) return null;
  for (const c of clients) if (c.phone === e164) return contactName(c.name);
  for (const c of clients) for (const m of c.members ?? []) if (m.phone === e164) return contactName(m.name);
  return null;
}
