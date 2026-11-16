import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CALENDAR,
  WorkCalendar,
  WorkingDayIndex,
  addDays,
  addMonths,
  addWorkingDays,
  dayOfWeek,
  diffDays,
  formatISODate,
  humanDate,
  instantToISODate,
  isValidISODate,
  isWorkingDay,
  parseISODate,
  startOfWeek,
  todayISO,
  weekDates,
  workingDaysBetween,
} from './dates';

const cal: WorkCalendar = { workingDays: [1, 2, 3, 4, 5], holidays: ['2026-11-26'] }; // Thanksgiving (Thu)

describe('date parsing', () => {
  it('round-trips calendar dates through UTC', () => {
    expect(formatISODate(parseISODate('2026-11-16'))).toBe('2026-11-16');
    expect(parseISODate('2026-03-08').toISOString()).toBe('2026-03-08T00:00:00.000Z');
  });
  it('rejects impossible dates', () => {
    expect(isValidISODate('2026-02-29')).toBe(false);
    expect(isValidISODate('2024-02-29')).toBe(true);
    expect(isValidISODate('2026-13-01')).toBe(false);
    expect(isValidISODate('2026-1-01')).toBe(false);
    expect(() => parseISODate('nope')).toThrow(/Invalid date/);
  });
});

describe('calendar arithmetic', () => {
  it('adds days across DST changes and year ends without drift', () => {
    expect(addDays('2026-03-07', 1)).toBe('2026-03-08'); // US DST start
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30'); // EU DST start
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02'); // US DST end
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('diffDays is a − b', () => {
    expect(diffDays('2026-11-20', '2026-11-16')).toBe(4);
    expect(diffDays('2026-11-16', '2026-11-20')).toBe(-4);
    expect(diffDays('2027-01-01', '2026-01-01')).toBe(365);
  });
  it('addMonths clamps to month end', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
  });
  it('weekday helpers are Monday-based weeks', () => {
    expect(dayOfWeek('2026-11-16')).toBe(1);
    expect(startOfWeek('2026-11-22')).toBe('2026-11-16'); // Sunday belongs to the week that started Monday
    expect(startOfWeek('2026-11-16')).toBe('2026-11-16');
    expect(weekDates('2026-11-18')).toEqual([
      '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22',
    ]);
    expect(humanDate('2026-11-16')).toBe('Mon, Nov 16');
  });
});

describe('working days', () => {
  it('knows weekends and holidays', () => {
    expect(isWorkingDay('2026-11-16', cal)).toBe(true);
    expect(isWorkingDay('2026-11-21', cal)).toBe(false);
    expect(isWorkingDay('2026-11-26', cal)).toBe(false);
  });
  it('addWorkingDays forward, backward and zero', () => {
    expect(addWorkingDays('2026-11-20', 1, cal)).toBe('2026-11-23'); // Fri → Mon
    expect(addWorkingDays('2026-11-25', 1, cal)).toBe('2026-11-27'); // skips holiday
    expect(addWorkingDays('2026-11-23', -1, cal)).toBe('2026-11-20');
    expect(addWorkingDays('2026-11-27', -1, cal)).toBe('2026-11-25');
    expect(addWorkingDays('2026-11-21', 0, cal)).toBe('2026-11-23'); // Sat → Mon
    expect(addWorkingDays('2026-11-18', 0, cal)).toBe('2026-11-18');
    expect(addWorkingDays('2026-11-21', 1, cal)).toBe('2026-11-23'); // first working day after Sat
    expect(addWorkingDays('2026-11-16', 10, cal)).toBe('2026-12-01');
  });
  it('workingDaysBetween is inclusive and holiday-aware', () => {
    expect(workingDaysBetween('2026-11-16', '2026-11-20', cal)).toBe(5);
    expect(workingDaysBetween('2026-11-23', '2026-11-29', cal)).toBe(4);
    expect(workingDaysBetween('2026-11-21', '2026-11-22', cal)).toBe(0);
    expect(workingDaysBetween('2026-11-20', '2026-11-16', cal)).toBe(0);
    expect(workingDaysBetween('2026-01-01', '2026-12-31', DEFAULT_CALENDAR)).toBe(261);
  });
  it('treats an empty working-day list as every day working', () => {
    const all: WorkCalendar = { workingDays: [], holidays: [] };
    expect(isWorkingDay('2026-11-21', all)).toBe(true);
    expect(addWorkingDays('2026-11-21', 1, all)).toBe('2026-11-22');
  });
  it('supports non-Western weekends (Sun–Thu)', () => {
    const uae: WorkCalendar = { workingDays: [0, 1, 2, 3, 4], holidays: [] };
    expect(addWorkingDays('2026-11-19', 1, uae)).toBe('2026-11-22'); // Thu → Sun
  });
  it('notices holidays added after first use', () => {
    const c: WorkCalendar = { workingDays: [1, 2, 3, 4, 5], holidays: [] };
    expect(isWorkingDay('2026-12-25', c)).toBe(true);
    c.holidays.push('2026-12-25');
    expect(isWorkingDay('2026-12-25', c)).toBe(false);
  });
});

describe('WorkingDayIndex', () => {
  const idx = new WorkingDayIndex('2026-11-18', cal); // Wed
  it('maps slots both directions', () => {
    expect(idx.dateOfSlot(0)).toBe('2026-11-18');
    expect(idx.dateOfSlot(2)).toBe('2026-11-20');
    expect(idx.dateOfSlot(3)).toBe('2026-11-23');
    expect(idx.dateOfSlot(-1)).toBe('2026-11-17');
    expect(idx.dateOfSlot(-3)).toBe('2026-11-13');
  });
  it('finds slots on/after and on/before non-working days', () => {
    expect(idx.slotOnOrAfter('2026-11-21')).toBe(3);
    expect(idx.slotOnOrBefore('2026-11-21')).toBe(2);
    expect(idx.slotOnOrAfter('2026-11-14')).toBe(-2); // Sat → Mon 16
    expect(idx.slotOnOrBefore('2026-11-14')).toBe(-3); // Fri 13
    expect(idx.slotOnOrAfter('2026-11-26')).toBe(idx.slotOnOrAfter('2026-11-27'));
  });
});

describe('time zones', () => {
  const instant = new Date('2026-11-16T22:30:00.000Z');
  it('todayISO uses the requested zone', () => {
    expect(todayISO('UTC', instant)).toBe('2026-11-16');
    expect(todayISO('Asia/Dubai', instant)).toBe('2026-11-17');
    expect(todayISO('America/Los_Angeles', instant)).toBe('2026-11-16');
    expect(todayISO('Not/AZone', instant)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it('instantToISODate converts instants to local dates', () => {
    expect(instantToISODate('2026-11-16T22:30:00.000Z', 'Africa/Nairobi')).toBe('2026-11-17');
    expect(instantToISODate('2026-11-16T22:30:00.000Z')).toBe('2026-11-16');
  });
});
