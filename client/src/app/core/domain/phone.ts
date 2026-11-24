/**
 * Phone numbers: stored in international form ("+254712345678"), shown grouped,
 * searchable in every common way people type them, and opened in WhatsApp.
 */
import type { CurrencyCode } from '../model/types';

export interface CallingCode {
  code: string;
  country: string;
}

/** Common calling codes first (Kenya, UAE, US), then the region, then the rest alphabetically. */
export const CALLING_CODES: readonly CallingCode[] = [
  { code: '254', country: 'Kenya' },
  { code: '971', country: 'United Arab Emirates' },
  { code: '1', country: 'United States / Canada' },
  { code: '255', country: 'Tanzania' },
  { code: '256', country: 'Uganda' },
  { code: '250', country: 'Rwanda' },
  { code: '251', country: 'Ethiopia' },
  { code: '252', country: 'Somalia' },
  { code: '211', country: 'South Sudan' },
  { code: '257', country: 'Burundi' },
  { code: '27', country: 'South Africa' },
  { code: '234', country: 'Nigeria' },
  { code: '233', country: 'Ghana' },
  { code: '20', country: 'Egypt' },
  { code: '966', country: 'Saudi Arabia' },
  { code: '974', country: 'Qatar' },
  { code: '968', country: 'Oman' },
  { code: '973', country: 'Bahrain' },
  { code: '965', country: 'Kuwait' },
  { code: '44', country: 'United Kingdom' },
  { code: '353', country: 'Ireland' },
  { code: '49', country: 'Germany' },
  { code: '33', country: 'France' },
  { code: '31', country: 'Netherlands' },
  { code: '46', country: 'Sweden' },
  { code: '41', country: 'Switzerland' },
  { code: '39', country: 'Italy' },
  { code: '34', country: 'Spain' },
  { code: '91', country: 'India' },
  { code: '92', country: 'Pakistan' },
  { code: '86', country: 'China' },
  { code: '81', country: 'Japan' },
  { code: '65', country: 'Singapore' },
  { code: '61', country: 'Australia' },
  { code: '64', country: 'New Zealand' },
  { code: '55', country: 'Brazil' },
  { code: '52', country: 'Mexico' },
];

const REGION_CODES: Record<string, string> = {
  KE: '254', AE: '971', US: '1', CA: '1', TZ: '255', UG: '256', RW: '250', ET: '251', SO: '252', SS: '211', BI: '257',
  ZA: '27', NG: '234', GH: '233', EG: '20', SA: '966', QA: '974', OM: '968', BH: '973', KW: '965', GB: '44', IE: '353',
  DE: '49', FR: '33', NL: '31', SE: '46', CH: '41', IT: '39', ES: '34', IN: '91', PK: '92', CN: '86', JP: '81', SG: '65',
  AU: '61', NZ: '64', BR: '55', MX: '52',
};

/** Calling code for a locale such as "en-KE" or "sw-KE" (null when the region is unknown). */
export function callingCodeForLocale(locale: string | null | undefined): string | null {
  const region = /[-_]([A-Za-z]{2})\b/.exec(locale ?? '')?.[1]?.toUpperCase();
  return (region && REGION_CODES[region]) || null;
}

/**
 * Default calling code: the one used last on this device, else the device region,
 * else the workspace currency (KES → Kenya, AED → UAE, USD → US).
 */
export function defaultCallingCode(currency: CurrencyCode | null | undefined, opts: { lastUsed?: string | null; locale?: string | null } = {}): string {
  if (opts.lastUsed && CALLING_CODES.some((c) => c.code === opts.lastUsed)) return opts.lastUsed;
  const fromLocale = callingCodeForLocale(opts.locale);
  if (fromLocale) return fromLocale;
  return currency === 'AED' ? '971' : currency === 'USD' ? '1' : '254';
}

/** Longest known calling code that prefixes `digits` (for display and editing). */
export function splitCallingCode(e164: string): { code: string; national: string } | null {
  const digits = e164.replace(/\D/g, '');
  if (!digits) return null;
  const match = [...CALLING_CODES].sort((a, b) => b.code.length - a.code.length).find((c) => digits.startsWith(c.code));
  if (!match) return { code: digits.slice(0, Math.min(3, digits.length - 1)), national: digits.slice(Math.min(3, digits.length - 1)) };
  return { code: match.code, national: digits.slice(match.code.length) };
}

/**
 * Normalise what someone typed to "+<code><number>", or null when it can't be a phone number.
 * - "+254 712 345 678", "00254712345678" → as given (international).
 * - "0712 345 678" → national with trunk 0, prefixed with `callingCode`.
 * - "712345678" → prefixed with `callingCode`.
 * - "254712345678" with callingCode 254 → already international.
 */
/**
 * Clean text pasted from WhatsApp, Contacts, web pages or Arabic keyboards: drop invisible
 * direction marks (U+202A…U+202E, U+200E/F, U+2066…U+2069) and zero-width characters, turn any
 * Unicode space or dash into a plain one, and Arabic-Indic / full-width digits and "＋" into ASCII.
 */
export function cleanPhoneText(input: string | null | undefined): string {
  return (input ?? '')
    .normalize('NFKC')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Zs}\t]/gu, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .trim();
}

/** Already in international form ("+" and 8–15 digits)? */
export function isInternationalPhone(s: string | null | undefined): boolean {
  return /^\+[1-9]\d{7,14}$/.test(s ?? '');
}

export function normalizePhone(input: string | null | undefined, callingCode: string): string | null {
  const raw = cleanPhoneText(input);
  if (!raw) return null;
  if (/[^\d\s+().\-/]/.test(raw)) return null; // letters etc.
  let digits = raw.replace(/\D/g, '');
  const cc = callingCode.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    // international as typed
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = cc + digits.replace(/^0+/, '');
  } else if (!(cc && digits.startsWith(cc) && digits.length - cc.length >= 7)) {
    digits = cc + digits;
  }
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return null;
  return `+${digits}`;
}

/**
 * National number grouped the way it is written in that country:
 * UAE "54 000 0848" / "4 123 4567", Kenya "712 345 678", US "415 555 0134",
 * UK "7700 900123", Qatar "5512 3456"; otherwise threes with a final group of up to four.
 */
export function groupNational(code: string, national: string): string {
  const n = national.replace(/\D/g, '');
  const by = (sizes: number[]) => {
    const out: string[] = [];
    let i = 0;
    for (const size of sizes) {
      if (i >= n.length) break;
      out.push(n.slice(i, i + size));
      i += size;
    }
    if (i < n.length) out.push(n.slice(i));
    return out.join(' ');
  };
  if ((code === '971' || code === '966') && n.length === 9) return by([2, 3, 4]);
  if (code === '971' && n.length === 8) return by([1, 3, 4]);
  if ((code === '254' || code === '255' || code === '256' || code === '250') && n.length === 9) return by([3, 3, 3]);
  if (code === '1' && n.length === 10) return by([3, 3, 4]);
  if (code === '44' && n.length === 10) return by([4, 6]);
  if ((code === '974' || code === '973' || code === '968' || code === '965') && n.length === 8) return by([4, 4]);
  if (code === '91' && n.length === 10) return by([5, 5]);
  const groups: string[] = [];
  let i = 0;
  while (n.length - i > 4) {
    groups.push(n.slice(i, i + 3));
    i += 3;
  }
  groups.push(n.slice(i));
  return groups.filter(Boolean).join(' ');
}

/** "+971540000848" → "+971 54 000 0848"; "+254712345678" → "+254 712 345 678". */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return '';
  // Older free-text numbers (e.g. two numbers in one field) are shown exactly as entered.
  if (!isInternationalPhone(e164)) return e164;
  const parts = splitCallingCode(e164);
  if (!parts) return e164;
  return `+${parts.code} ${groupNational(parts.code, parts.national)}`.trim();
}

/** WhatsApp chat link (opens the app on phones, WhatsApp Web/Desktop elsewhere). */
export function whatsappUrl(e164: string | null | undefined): string | null {
  return isInternationalPhone(e164) ? `https://wa.me/${e164!.slice(1)}` : null;
}

export function telUrl(e164: string | null | undefined): string | null {
  const digits = (e164 ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? `tel:+${digits}` : null;
}

/** Every way a number is commonly written, as single search tokens ("254712345678", "0712345678", "712345678"). */
export function phoneSearchForms(phone: string | null | undefined): string[] {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (!digits) return [];
  const forms = new Set([digits]);
  const parts = splitCallingCode(`+${digits}`);
  if (parts?.national) {
    forms.add(parts.national);
    forms.add(`0${parts.national}`);
  }
  return [...forms];
}

/** A search query that is a phone number ("0712 345 678", "+254-712…") → its digits; else null. */
export function phoneQueryDigits(q: string): string | null {
  const t = cleanPhoneText(q);
  if (!/^[+\d\s().\-/]+$/.test(t)) return null;
  const digits = t.replace(/\D/g, '');
  // Only collapse when there were separators or a "+" and it's long enough to be a phone number.
  return digits.length >= 6 && /[\s().\-/+]/.test(t) ? (t.startsWith('00') ? digits.slice(2) : digits) : null;
}
