import { describe, expect, it } from 'vitest';
import { defaultCallingCode, formatPhone, normalizePhone, phoneQueryDigits, phoneSearchForms, splitCallingCode, whatsappUrl } from './phone';

describe('phone numbers', () => {
  it('normalises the ways people type numbers to international form', () => {
    expect(normalizePhone('0712 345 678', '254')).toBe('+254712345678');
    expect(normalizePhone('712345678', '254')).toBe('+254712345678');
    expect(normalizePhone('+254 712-345-678', '971')).toBe('+254712345678');
    expect(normalizePhone('00971 50 123 4567', '254')).toBe('+971501234567');
    expect(normalizePhone('254712345678', '254')).toBe('+254712345678');
    expect(normalizePhone('(050) 123 4567', '971')).toBe('+971501234567');
    expect(normalizePhone('415 555 0134', '1')).toBe('+14155550134');
    // The UAE mobile number from the user, in every way it is written.
    for (const typed of ['+971 54 710 0848', '+971547100848', '00971 54 710 0848', '054 710 0848', '54 710 0848', '+971-54-710-0848', '(054) 710 0848'])
      expect(normalizePhone(typed, typed.startsWith('+') || typed.startsWith('00') ? '254' : '971')).toBe('+971547100848');
  });

  it('accepts numbers pasted from WhatsApp, Contacts or an Arabic keyboard', () => {
    expect(normalizePhone('\u202A+971 54 710 0848\u202C', '254')).toBe('+971547100848'); // WhatsApp "copy number"
    expect(normalizePhone('\u200E+971 54 710 0848\u200F', '254')).toBe('+971547100848');
    expect(normalizePhone('\u2066+971\u00A054\u202F710\u20090848\u2069', '254')).toBe('+971547100848');
    expect(normalizePhone('+٩٧١ ٥٤ ٧١٠ ٠٨٤٨', '254')).toBe('+971547100848');
    expect(normalizePhone('۰۵۴ ۷۱۰ ۰۸۴۸', '971')).toBe('+971547100848');
    expect(normalizePhone('＋９７１ ５４ ７１０ ０８４８', '254')).toBe('+971547100848');
    expect(normalizePhone('+971\u201154\u2013710\u20140848', '254')).toBe('+971547100848');
    expect(phoneQueryDigits('\u202A+971 54 710 0848\u202C')).toBe('971547100848');
  });

  it('shows older free-text numbers as entered and only links valid ones to WhatsApp', () => {
    expect(formatPhone('0581804900 / 0544454040')).toBe('0581804900 / 0544454040');
    expect(whatsappUrl('0581804900 / 0544454040')).toBeNull();
  });

  it('rejects things that are not phone numbers', () => {
    expect(normalizePhone('', '254')).toBeNull();
    expect(normalizePhone('call me', '254')).toBeNull();
    expect(normalizePhone('123', '254')).toBeNull();
    expect(normalizePhone('+1234567890123456', '254')).toBeNull();
  });

  it('formats for display and splits the calling code', () => {
    expect(formatPhone('+254712345678')).toBe('+254 712 345 678');
    expect(formatPhone('+971501234567')).toBe('+971 50 123 4567');
    expect(formatPhone('+971547100848')).toBe('+971 54 710 0848');
    expect(formatPhone('+97142345678')).toBe('+971 4 234 5678');
    expect(formatPhone('+447700900123')).toBe('+44 7700 900123');
    expect(formatPhone('+97455123456')).toBe('+974 5512 3456');
    expect(formatPhone('+14155550134')).toBe('+1 415 555 0134');
    expect(splitCallingCode('+971501234567')).toEqual({ code: '971', national: '501234567' });
  });

  it('builds WhatsApp links and search forms', () => {
    expect(whatsappUrl('+254712345678')).toBe('https://wa.me/254712345678');
    expect(whatsappUrl('12')).toBeNull();
    expect(phoneSearchForms('+254712345678')).toEqual(['254712345678', '712345678', '0712345678']);
  });

  it('recognises phone-number searches', () => {
    expect(phoneQueryDigits('0712 345 678')).toBe('0712345678');
    expect(phoneQueryDigits('+254-712-345-678')).toBe('254712345678');
    expect(phoneQueryDigits('0712345678')).toBeNull(); // plain digits already match as one token
    expect(phoneQueryDigits('1,500.00')).toBeNull();
    expect(phoneQueryDigits('Acme')).toBeNull();
  });

  it('picks a default calling code from the workspace currency', () => {
    expect(defaultCallingCode('KES')).toBe('254');
    expect(defaultCallingCode('AED')).toBe('971');
    expect(defaultCallingCode('USD')).toBe('1');
  });
});

describe('default calling code', () => {
  it('prefers the last used code, then the device region, then the currency', async () => {
    const { defaultCallingCode, callingCodeForLocale } = await import('./phone');
    expect(callingCodeForLocale('en-KE')).toBe('254');
    expect(callingCodeForLocale('ar_AE')).toBe('971');
    expect(callingCodeForLocale('en')).toBeNull();
    expect(defaultCallingCode('USD', { lastUsed: '254', locale: 'en-US' })).toBe('254');
    expect(defaultCallingCode('USD', { locale: 'en-KE' })).toBe('254');
    expect(defaultCallingCode('AED', { locale: 'en' })).toBe('971');
    expect(defaultCallingCode('USD', { lastUsed: '999' })).toBe('1');
  });
});
