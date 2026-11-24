import { describe, expect, it } from 'vitest';
import { dayPeriod, hourIn, msUntilNextPeriod, periodForHour, salutation, timezoneForPhone } from './salutation';

const at = (h: number, m = 0, s = 0) => new Date(2026, 10, 23, h, m, s);

describe('salutation', () => {
  it('follows the exact time windows', () => {
    const cases: [Date, string][] = [
      [at(4, 59, 59), 'Hello'],
      [at(5), 'Good morning'],
      [at(11, 59, 59), 'Good morning'],
      [at(12), 'Good afternoon'],
      [at(16, 59, 59), 'Good afternoon'],
      [at(17), 'Good evening'],
      [at(21, 59, 59), 'Good evening'],
      [at(22), 'Hello'],
      [at(0), 'Hello'],
      [at(2), 'Hello'],
    ];
    for (const [d, text] of cases) expect(salutation(d), d.toTimeString()).toBe(text);
  });

  it('says "Hi there" at night when there is no name', () => {
    expect(salutation(at(23), { named: false })).toBe('Hi there');
    expect(salutation(at(9), { named: false })).toBe('Good morning');
  });

  it('covers every hour', () => {
    const all = Array.from({ length: 24 }, (_, h) => periodForHour(h));
    expect(all.filter((p) => p === 'morning')).toHaveLength(7);
    expect(all.filter((p) => p === 'afternoon')).toHaveLength(5);
    expect(all.filter((p) => p === 'evening')).toHaveLength(5);
    expect(all.filter((p) => p === 'night')).toHaveLength(7);
  });

  it('uses the zone asked for, including midnight', () => {
    const noonUtc = new Date('2026-11-23T08:30:00Z');
    expect(hourIn(noonUtc, 'Africa/Nairobi')).toBe(11);
    expect(salutation(noonUtc, { timezone: 'Africa/Nairobi' })).toBe('Good morning');
    expect(salutation(noonUtc, { timezone: 'Asia/Dubai' })).toBe('Good afternoon');
    expect(hourIn(new Date('2026-11-23T21:10:00Z'), 'Africa/Nairobi')).toBe(0);
    expect(dayPeriod(new Date('2026-11-23T21:10:00Z'), 'Africa/Nairobi')).toBe('night');
  });

  it('falls back to the device clock for an unknown zone', () => {
    expect(hourIn(at(9), 'Nowhere/City')).toBe(9);
  });

  it('knows when the greeting changes next', () => {
    expect(msUntilNextPeriod(at(11, 59, 30))).toBe(30_000);
    expect(msUntilNextPeriod(at(16, 0))).toBe(3_600_000);
    expect(msUntilNextPeriod(at(23, 0))).toBe(6 * 3_600_000);
    expect(msUntilNextPeriod(at(4, 59, 59))).toBe(1000);
  });

  it('derives the recipient zone from the phone country, never guessing for wide countries', () => {
    expect(timezoneForPhone('+254712345678')).toBe('Africa/Nairobi');
    expect(timezoneForPhone('+971550001234')).toBe('Asia/Dubai');
    expect(timezoneForPhone('+14155550134')).toBeNull();
    expect(timezoneForPhone('+61412345678')).toBeNull();
    expect(timezoneForPhone('0712345678')).toBeNull();
    expect(timezoneForPhone(null)).toBeNull();
  });
});
