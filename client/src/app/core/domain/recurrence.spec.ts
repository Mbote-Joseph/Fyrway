import { describe, expect, it } from 'vitest';
import type { RecurrenceRule } from '../model/types';
import {
  describeRule,
  instantToLocal,
  isValidTimeZone,
  localToInstant,
  nextOccurrence,
  occurrenceDates,
  occurrencesBetween,
} from './recurrence';

const iso = (d: Date | null) => d?.toISOString() ?? null;
const daily: RecurrenceRule = { freq: 'daily', interval: 1 };

describe('localToInstant', () => {
  it('converts normal times in each zone', () => {
    expect(iso(localToInstant('2026-06-01', '09:00', 'America/New_York'))).toBe('2026-06-01T13:00:00.000Z');
    expect(iso(localToInstant('2026-01-15', '09:00', 'America/New_York'))).toBe('2026-01-15T14:00:00.000Z');
    expect(iso(localToInstant('2026-06-01', '09:00', 'Europe/London'))).toBe('2026-06-01T08:00:00.000Z');
    expect(iso(localToInstant('2026-01-15', '09:00', 'Europe/London'))).toBe('2026-01-15T09:00:00.000Z');
    expect(iso(localToInstant('2026-03-29', '09:00', 'Asia/Dubai'))).toBe('2026-03-29T05:00:00.000Z');
    expect(iso(localToInstant('2026-11-01', '09:00', 'Africa/Nairobi'))).toBe('2026-11-01T06:00:00.000Z');
  });
  it('shifts nonexistent spring-forward times forward by the gap', () => {
    // New York 2026-03-08 02:00 → 03:00 EDT
    expect(iso(localToInstant('2026-03-08', '02:30', 'America/New_York'))).toBe('2026-03-08T07:30:00.000Z');
    expect(instantToLocal(localToInstant('2026-03-08', '02:30', 'America/New_York'), 'America/New_York').time).toBe('03:30');
    // London 2026-03-29 01:00 → 02:00 BST
    expect(iso(localToInstant('2026-03-29', '01:15', 'Europe/London'))).toBe('2026-03-29T01:15:00.000Z');
    expect(instantToLocal('2026-03-29T01:15:00.000Z', 'Europe/London').time).toBe('02:15');
  });
  it('picks the first instant for ambiguous fall-back times', () => {
    // New York 2026-11-01 01:30 happens at 05:30Z (EDT) and 06:30Z (EST)
    expect(iso(localToInstant('2026-11-01', '01:30', 'America/New_York'))).toBe('2026-11-01T05:30:00.000Z');
    // London 2026-10-25 01:30 happens at 00:30Z (BST) and 01:30Z (GMT)
    expect(iso(localToInstant('2026-10-25', '01:30', 'Europe/London'))).toBe('2026-10-25T00:30:00.000Z');
  });
  it('validates inputs', () => {
    expect(() => localToInstant('2026-02-30', '09:00', 'UTC')).toThrow();
    expect(() => localToInstant('2026-02-01', '24:00', 'UTC')).toThrow();
    expect(() => localToInstant('2026-02-01', '09:00', 'Mars/Base')).toThrow();
    expect(isValidTimeZone('Africa/Nairobi')).toBe(true);
    expect(isValidTimeZone('Nope/Nope')).toBe(false);
  });
});

describe('nextOccurrence across DST', () => {
  it('daily 09:00 New York keeps wall-clock time across spring forward', () => {
    const opts = { startDate: '2026-03-06', localTime: '09:00', timezone: 'America/New_York' };
    const got = occurrencesBetween(daily, { ...opts, from: new Date('2026-03-06T00:00Z'), to: new Date('2026-03-10T00:00Z') });
    expect(got.map(iso)).toEqual([
      '2026-03-06T14:00:00.000Z',
      '2026-03-07T14:00:00.000Z',
      '2026-03-08T13:00:00.000Z',
      '2026-03-09T13:00:00.000Z',
    ]);
  });
  it('daily 02:30 New York: gap day shifts to 03:30, then back to 02:30', () => {
    const opts = { startDate: '2026-03-07', localTime: '02:30', timezone: 'America/New_York' };
    const got = occurrencesBetween(daily, { ...opts, from: new Date('2026-03-07T00:00Z'), to: new Date('2026-03-10T00:00Z') });
    expect(got.map((d) => instantToLocal(d, 'America/New_York').time)).toEqual(['02:30', '03:30', '02:30']);
  });
  it('daily 01:30 New York on fall-back day fires once (first instance)', () => {
    const opts = { startDate: '2026-10-31', localTime: '01:30', timezone: 'America/New_York' };
    const got = occurrencesBetween(daily, { ...opts, from: new Date('2026-10-31T00:00Z'), to: new Date('2026-11-03T00:00Z') });
    expect(got.map(iso)).toEqual(['2026-10-31T05:30:00.000Z', '2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z']);
    // the next after the first 01:30 is the next day, not the repeated hour
    expect(iso(nextOccurrence(daily, { ...opts, after: new Date('2026-11-01T05:30:00Z') }))).toBe('2026-11-02T06:30:00.000Z');
  });
  it('weekly London across the October change', () => {
    const rule: RecurrenceRule = { freq: 'weekly', interval: 1, byWeekday: [1] };
    const opts = { startDate: '2026-10-19', localTime: '08:00', timezone: 'Europe/London' };
    const got = occurrencesBetween(rule, { ...opts, from: new Date('2026-10-01T00:00Z'), to: new Date('2026-11-03T00:00Z') });
    expect(got.map(iso)).toEqual(['2026-10-19T07:00:00.000Z', '2026-10-26T08:00:00.000Z', '2026-11-02T08:00:00.000Z']);
  });
  it('Dubai and Nairobi have fixed offsets all year', () => {
    for (const [tz, h] of [['Asia/Dubai', 5], ['Africa/Nairobi', 6]] as const) {
      const got = occurrencesBetween({ freq: 'monthly', interval: 1 }, { startDate: '2026-01-10', localTime: '09:00', timezone: tz, from: new Date('2026-01-01Z'), to: new Date('2026-12-31Z') });
      expect(got).toHaveLength(12);
      for (const d of got) expect(d.getUTCHours()).toBe(h);
    }
  });
  it('returns null once the series has ended', () => {
    const opts = { startDate: '2026-01-01', localTime: '09:00', timezone: 'UTC' };
    expect(nextOccurrence({ ...daily, count: 3 }, { ...opts, after: new Date('2026-01-03T09:00Z') })).toBeNull();
    expect(iso(nextOccurrence({ ...daily, count: 3 }, { ...opts, after: new Date('2026-01-02T09:00Z') }))).toBe('2026-01-03T09:00:00.000Z');
    expect(nextOccurrence({ ...daily, until: '2026-01-05' }, { ...opts, after: new Date('2026-01-05T09:00Z') })).toBeNull();
    expect(iso(nextOccurrence({ ...daily, until: '2026-01-05' }, { ...opts, after: new Date('2026-01-05T08:59Z') }))).toBe('2026-01-05T09:00:00.000Z');
    expect(nextOccurrence({ ...daily, count: 0 }, { ...opts, after: new Date(0) })).toBeNull();
  });
  it('is strictly after `after` and finds far-future occurrences quickly', () => {
    const opts = { startDate: '2020-01-01', localTime: '07:00', timezone: 'Europe/London' };
    const t0 = performance.now();
    const r = nextOccurrence(daily, { ...opts, after: new Date('2030-07-01T06:00:00Z') });
    expect(iso(r)).toBe('2030-07-02T06:00:00.000Z');
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('occurrenceDates', () => {
  const dates = (rule: RecurrenceRule, start: string, n: number) => {
    const out: string[] = [];
    for (const d of occurrenceDates(rule, start)) {
      out.push(`${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`);
      if (out.length >= n) break;
    }
    return out;
  };
  it('clamps month-end for monthly rules', () => {
    expect(dates({ freq: 'monthly', interval: 1, byMonthDay: 31 }, '2026-01-31', 5)).toEqual([
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31',
    ]);
    expect(dates({ freq: 'monthly', interval: 1, byMonthDay: 30 }, '2028-01-15', 3)).toEqual(['2028-01-30', '2028-02-29', '2028-03-30']);
  });
  it('supports intervals', () => {
    expect(dates({ freq: 'daily', interval: 3 }, '2026-12-30', 3)).toEqual(['2026-12-30', '2027-01-02', '2027-01-05']);
    expect(dates({ freq: 'monthly', interval: 5 }, '2026-11-15', 3)).toEqual(['2026-11-15', '2027-04-15', '2027-09-15']);
    expect(dates({ freq: 'weekly', interval: 2, byWeekday: [1, 3] }, '2026-11-16', 5)).toEqual([
      '2026-11-16', '2026-11-18', '2026-11-30', '2026-12-02', '2026-12-14',
    ]);
  });
  it('weekly skips weekdays before the start date and defaults to start weekday', () => {
    // 2026-11-18 is a Wednesday
    expect(dates({ freq: 'weekly', interval: 1, byWeekday: [1, 5] }, '2026-11-18', 3)).toEqual(['2026-11-20', '2026-11-23', '2026-11-27']);
    expect(dates({ freq: 'weekly', interval: 1 }, '2026-11-18', 2)).toEqual(['2026-11-18', '2026-11-25']);
  });
  it('yearly clamps Feb 29', () => {
    expect(dates({ freq: 'yearly', interval: 1 }, '2028-02-29', 3)).toEqual(['2028-02-29', '2029-02-28', '2030-02-28']);
  });
  it('count includes occurrences from the series start', () => {
    expect(dates({ freq: 'weekly', interval: 1, byWeekday: [0, 6], count: 3 }, '2026-11-21', 10)).toEqual(['2026-11-21', '2026-11-22', '2026-11-28']);
  });
  it('rejects invalid rules', () => {
    expect(() => dates({ freq: 'daily', interval: 0 }, '2026-01-01', 1)).toThrow();
    expect(() => dates({ freq: 'weekly', interval: 1, byWeekday: [7] }, '2026-01-01', 1)).toThrow();
    expect(() => dates({ freq: 'monthly', interval: 1, byMonthDay: 32 }, '2026-01-01', 1)).toThrow();
  });
  it('describes rules', () => {
    expect(describeRule({ freq: 'weekly', interval: 2, byWeekday: [3, 1] })).toBe('Every 2 weeks on Mon, Wed');
    expect(describeRule({ freq: 'daily', interval: 1, count: 5 })).toBe('Every day, 5 times');
  });
});
